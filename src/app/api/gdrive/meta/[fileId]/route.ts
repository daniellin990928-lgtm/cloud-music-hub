import { parseBuffer } from "music-metadata";
import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { fetchGDriveMedia } from "@/lib/gdrive";
import { parseLyrics } from "@/lib/lyrics";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ fileId: string }> }
) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "請先登入" }, { status: 401 });
  }
  try {
    const { fileId } = await context.params;
    const res = await fetchGDriveMedia(fileId, "bytes=0-524287");
    if (!res.ok && res.status !== 206) {
      return NextResponse.json({ error: "無法讀取音訊標籤" }, { status: res.status });
    }

    const arr = new Uint8Array(await res.arrayBuffer());
    const meta = await parseBuffer(arr);
    const { common, format } = meta;

    let embeddedLyrics: string | undefined;
    if (common.lyrics && common.lyrics.length > 0) {
      const first = common.lyrics[0] as unknown;
      if (typeof first === "string") {
        embeddedLyrics = first.trim() || undefined;
      } else if (first && typeof first === "object") {
        const tag = first as {
          text?: string;
          syncText?: Array<{ timestamp?: number; text: string }>;
        };
        if (tag.syncText && tag.syncText.length > 0) {
          embeddedLyrics = tag.syncText
            .map((item) => {
              const totalSec = (item.timestamp ?? 0) / 1000;
              const mins = Math.floor(totalSec / 60);
              const secs = (totalSec % 60).toFixed(2).padStart(5, "0");
              return `[${mins.toString().padStart(2, "0")}:${secs}]${item.text}`;
            })
            .join("\n");
        } else if (tag.text?.trim()) {
          embeddedLyrics = tag.text.trim();
        }
      }
    }

    const parsed = parseLyrics(embeddedLyrics);

    return NextResponse.json({
      title: common.title?.trim() || undefined,
      artist: common.artist?.trim() || undefined,
      album: common.album?.trim() || undefined,
      albumArtist: common.albumArtist?.trim() || undefined,
      duration: format.duration ? Math.round(format.duration) : undefined,
      sampleRate: format.sampleRate || undefined,
      bitrate: format.bitrate ? Math.round(format.bitrate / 1000) : undefined,
      lossless: typeof format.lossless === "boolean" ? format.lossless : undefined,
      lyrics: embeddedLyrics,
      hasSyncedLyrics: parsed.isSynced,
    });
  } catch (err) {
    console.error("GDrive meta error:", err);
    return NextResponse.json({ error: "解析音訊標籤失敗" }, { status: 500 });
  }
}
