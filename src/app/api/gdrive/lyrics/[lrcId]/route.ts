import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { fetchGDriveMedia } from "@/lib/gdrive";
import { parseLyrics } from "@/lib/lyrics";
import { readZipEntryBuffer, resolveZipEntryDataStart } from "@/lib/zip-remote";

function decodeLyricsBuffer(buf: Uint8Array): string {
  for (const encoding of ["utf-8", "big5", "gbk"] as const) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(buf);
    } catch {
      // try next
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(buf);
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ lrcId: string }> }
) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "請先登入" }, { status: 401 });
  }
  try {
    const { lrcId } = await context.params;

    if (lrcId === "zip") {
      const sp = req.nextUrl.searchParams;
      const zipId = sp.get("zipId") || "";
      const off = Number(sp.get("off") || "-1");
      const m = Number(sp.get("m") || "0");
      const cs = Number(sp.get("cs") || "0");
      const us = Number(sp.get("us") || "0");

      if (!zipId || off < 0 || us <= 0) {
        return NextResponse.json({ error: "無效的 ZIP 歌詞參數" }, { status: 400 });
      }

      const dataStart = await resolveZipEntryDataStart(zipId, off);
      const buf = await readZipEntryBuffer(
        zipId,
        {
          dataStart,
          compressionMethod: m,
          compressedSize: cs,
          uncompressedSize: us,
        },
        1024 * 1024
      );
      const text = decodeLyricsBuffer(buf);
      const parsed = parseLyrics(text);
      return NextResponse.json({
        lyrics: text,
        hasSyncedLyrics: parsed.isSynced,
      });
    }

    const res = await fetchGDriveMedia(lrcId);
    if (!res.ok) {
      return NextResponse.json({ error: "無法讀取歌詞檔" }, { status: res.status });
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    const text = decodeLyricsBuffer(buf);
    const parsed = parseLyrics(text);
    return NextResponse.json({
      lyrics: text,
      hasSyncedLyrics: parsed.isSynced,
    });
  } catch (err) {
    console.error("GDrive lyrics fetch error:", err);
    return NextResponse.json({ error: "讀取歌詞失敗" }, { status: 500 });
  }
}
