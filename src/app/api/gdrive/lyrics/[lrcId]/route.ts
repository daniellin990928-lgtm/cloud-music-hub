import { NextRequest, NextResponse } from "next/server";
import { fetchGDriveMedia } from "@/lib/gdrive";
import { parseLyrics } from "@/lib/lyrics";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ lrcId: string }> }
) {
  try {
    const { lrcId } = await context.params;
    const res = await fetchGDriveMedia(lrcId);
    if (!res.ok) {
      return NextResponse.json({ error: "無法讀取歌詞檔" }, { status: res.status });
    }
    const text = await res.text();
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
