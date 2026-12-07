import { parseBuffer, parseWebStream, type IAudioMetadata } from "music-metadata";
import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { fetchGDriveMedia, probeGDriveFileSize } from "@/lib/gdrive";
import { parseLyrics } from "@/lib/lyrics";
import { getMimeHint, parseRemoteAudio } from "@/lib/remote-tokenizer";
import {
  createZipEntryWebStream,
  parseZipTrackId,
  readZipEntryBuffer,
  resolveZipEntryDataStart,
} from "@/lib/zip-remote";

function extractLyricsText(meta: IAudioMetadata): string | undefined {
  const { common } = meta;
  if (!common.lyrics || common.lyrics.length === 0) return undefined;
  const first = common.lyrics[0] as unknown;
  if (typeof first === "string") {
    return first.trim() || undefined;
  }
  if (first && typeof first === "object") {
    const tag = first as {
      text?: string;
      syncText?: Array<{ timestamp?: number; text: string }>;
    };
    if (tag.syncText && tag.syncText.length > 0) {
      return tag.syncText
        .map((item) => {
          const totalSec = (item.timestamp ?? 0) / 1000;
          const mins = Math.floor(totalSec / 60);
          const secs = (totalSec % 60).toFixed(2).padStart(5, "0");
          return `[${mins.toString().padStart(2, "0")}:${secs}]${item.text}`;
        })
        .join("\n");
    }
    if (tag.text?.trim()) {
      return tag.text.trim();
    }
  }
  return undefined;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ fileId: string }> }
) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "請先登入" }, { status: 401 });
  }
  try {
    const { fileId: rawParam } = await context.params;
    const sp = req.nextUrl.searchParams;
    const fmt = (sp.get("fmt") || "").toUpperCase();
    const mimeHint = getMimeHint(fmt);

    let meta: IAudioMetadata | null = null;
    let fileSize = 0;

    if (rawParam.startsWith("gdz_")) {
      const parsedId = parseZipTrackId(rawParam);
      const m = Number(sp.get("m") || "0");
      const cs = Number(sp.get("cs") || "0");
      const us = Number(sp.get("us") || "0");
      fileSize = us;

      if (!parsedId || us <= 0) {
        return NextResponse.json({ error: "無效的 ZIP 曲目參數" }, { status: 400 });
      }

      const dataStart = await resolveZipEntryDataStart(
        parsedId.zipFileId,
        parsedId.localHeaderOffset
      );

      if (m === 0) {
        const res = await parseRemoteAudio(
          async (rStart, rEnd) => {
            const r = await fetchGDriveMedia(
              parsedId.zipFileId,
              `bytes=${dataStart + rStart}-${dataStart + rEnd}`,
              false
            );
            if (!r.ok && r.status !== 206) {
              throw new Error(`Range read failed (${r.status})`);
            }
            return new Uint8Array(await r.arrayBuffer());
          },
          us,
          mimeHint,
          { skipCovers: true, duration: true }
        );
        meta = res.meta;
      } else if (m === 8) {
        try {
          const webStream = createZipEntryWebStream(
            parsedId.zipFileId,
            {
              dataStart,
              compressionMethod: 8,
              compressedSize: cs,
              uncompressedSize: us,
            },
            0,
            Math.min(us - 1, 2 * 1024 * 1024 - 1),
            false
          );
          meta = await parseWebStream(
            webStream as unknown as Parameters<typeof parseWebStream>[0],
            mimeHint ? { mimeType: mimeHint } : undefined,
            { skipPostHeaders: true, skipCovers: true, duration: true }
          );
          webStream.cancel().catch(() => {});
        } catch {
          if (us <= 25 * 1024 * 1024) {
            const fullBuf = await readZipEntryBuffer(
              parsedId.zipFileId,
              {
                dataStart,
                compressionMethod: 8,
                compressedSize: cs,
                uncompressedSize: us,
              },
              25 * 1024 * 1024
            );
            meta = await parseBuffer(
              fullBuf,
              mimeHint ? { mimeType: mimeHint } : undefined,
              { skipCovers: true, duration: true }
            );
          }
        }
      }
    } else {
      const driveId = rawParam.startsWith("gd_") ? rawParam.slice(3) : rawParam;
      const sz = Number(sp.get("sz") || "0");
      fileSize = sz > 0 ? sz : await probeGDriveFileSize(driveId);

      if (fileSize <= 0) {
        return NextResponse.json({ error: "無法取得檔案大小" }, { status: 404 });
      }

      const res = await parseRemoteAudio(
        async (rStart, rEnd) => {
          const r = await fetchGDriveMedia(
            driveId,
            `bytes=${rStart}-${rEnd}`,
            false
          );
          if (!r.ok && r.status !== 206) {
            throw new Error(`Range read failed (${r.status})`);
          }
          return new Uint8Array(await r.arrayBuffer());
        },
        fileSize,
        mimeHint,
        { skipCovers: true, duration: true }
      );
      meta = res.meta;
    }

    if (!meta) {
      return NextResponse.json({ error: "無法解析音訊標籤" }, { status: 500 });
    }

    const { common, format } = meta;
    const durationSec = format.duration ? Math.round(format.duration) : undefined;
    const realBitrate =
      durationSec && durationSec > 0 && fileSize > 0
        ? Math.round((fileSize * 8) / durationSec / 1000)
        : format.bitrate
        ? Math.round(format.bitrate / 1000)
        : undefined;

    const embeddedLyrics = extractLyricsText(meta);
    const parsed = parseLyrics(embeddedLyrics);

    return NextResponse.json({
      title: common.title?.trim() || undefined,
      artist: common.artist?.trim() || undefined,
      album: common.album?.trim() || undefined,
      albumArtist: common.albumArtist?.trim() || undefined,
      duration: durationSec,
      sampleRate: format.sampleRate || undefined,
      bitrate: realBitrate,
      lossless:
        typeof format.lossless === "boolean" ? format.lossless : undefined,
      lyrics: embeddedLyrics,
      hasSyncedLyrics: parsed.isSynced,
    });
  } catch (err) {
    console.error("GDrive meta error:", err);
    return NextResponse.json({ error: "解析音訊標籤失敗" }, { status: 500 });
  }
}
