import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { trashGDriveFile } from "@/lib/gdrive";
import { parseLyrics } from "@/lib/lyrics";
import { deleteStorageObject, readCatalog, writeCatalog } from "@/lib/storage";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "管理密碼錯誤或未授權" }, { status: 401 });
  }

  try {
    const { id } = await context.params;
    const body = await req.json();
    const catalog = await readCatalog();
    const idx = catalog.tracks.findIndex((t) => t.id === id);

    if (idx === -1) {
      return NextResponse.json({ error: "找不到曲目" }, { status: 404 });
    }

    const current = catalog.tracks[idx];
    const nextLyrics =
      typeof body.lyrics === "string" ? body.lyrics : current.lyrics;
    const parsed = parseLyrics(nextLyrics);

    catalog.tracks[idx] = {
      ...current,
      title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : current.title,
      artist: typeof body.artist === "string" && body.artist.trim() ? body.artist.trim() : current.artist,
      album: typeof body.album === "string" && body.album.trim() ? body.album.trim() : current.album,
      lyrics: nextLyrics,
      hasSyncedLyrics: parsed.isSynced,
    };

    await writeCatalog(catalog);
    return NextResponse.json({ track: catalog.tracks[idx], tracks: catalog.tracks });
  } catch (err) {
    console.error("Update track error:", err);
    return NextResponse.json({ error: "更新曲目失敗" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "管理密碼錯誤或未授權" }, { status: 401 });
  }

  try {
    const { id } = await context.params;
    if (id.startsWith("gd_")) {
      await trashGDriveFile(id.slice(3));
      return NextResponse.json({ ok: true });
    }

    const catalog = await readCatalog();
    const track = catalog.tracks.find((t) => t.id === id);

    if (!track) {
      return NextResponse.json({ error: "找不到曲目" }, { status: 404 });
    }

    await deleteStorageObject(track.audioKey);
    if (track.coverKey) {
      await deleteStorageObject(track.coverKey);
    }

    catalog.tracks = catalog.tracks.filter((t) => t.id !== id);
    catalog.playlists = catalog.playlists.map((p) => ({
      ...p,
      trackIds: p.trackIds.filter((tid) => tid !== id),
    }));

    await writeCatalog(catalog);
    return NextResponse.json({ ok: true, tracks: catalog.tracks, playlists: catalog.playlists });
  } catch (err) {
    console.error("Delete track error:", err);
    return NextResponse.json({ error: "刪除曲目失敗" }, { status: 500 });
  }
}
