import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { parseLyrics } from "@/lib/lyrics";
import { readCatalog, writeCatalog } from "@/lib/storage";
import { Track } from "@/lib/types";

export async function POST(req: NextRequest) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "管理密碼錯誤或未授權" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const incomingTracks: Track[] = Array.isArray(body.tracks)
      ? body.tracks
      : body.track
      ? [body.track]
      : [];

    if (incomingTracks.length === 0) {
      return NextResponse.json({ error: "沒有曲目資料" }, { status: 400 });
    }

    const catalog = await readCatalog();
    const normalized: Track[] = incomingTracks.map((t) => {
      const parsed = parseLyrics(t.lyrics);
      return {
        ...t,
        id: t.id || crypto.randomUUID(),
        title: t.title?.trim() || "未命名曲目",
        artist: t.artist?.trim() || "未知歌手",
        album: t.album?.trim() || "未知專輯",
        hasSyncedLyrics: parsed.isSynced,
        createdAt: t.createdAt || new Date().toISOString(),
      };
    });

    catalog.tracks = [...normalized, ...catalog.tracks];
    await writeCatalog(catalog);

    return NextResponse.json({ added: normalized, tracks: catalog.tracks });
  } catch (err) {
    console.error("Save tracks error:", err);
    return NextResponse.json({ error: "寫入音樂庫失敗" }, { status: 500 });
  }
}
