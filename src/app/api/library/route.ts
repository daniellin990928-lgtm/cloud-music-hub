import { NextRequest, NextResponse } from "next/server";
import { isAdminProtected, verifyAdminRequest } from "@/lib/auth";
import { readFavorites } from "@/lib/favorites";
import { canGDriveUpload, isGDriveConfigured, listGDriveLibrary } from "@/lib/gdrive";
import { isR2Configured, readCatalog, writeCatalog } from "@/lib/storage";
import { Playlist } from "@/lib/types";

export async function GET(req: NextRequest) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "請先登入" }, { status: 401 });
  }
  try {
    const forceRefresh = req.nextUrl.searchParams.get("refresh") === "1";
    const favorites = await readFavorites().catch(() => []);

    if (isGDriveConfigured()) {
      const { tracks, folders } = await listGDriveLibrary(forceRefresh);
      return NextResponse.json({
        tracks,
        folders,
        favorites,
        playlists: [],
        updatedAt: new Date().toISOString(),
        storageMode: "gdrive",
        gdriveCanUpload: canGDriveUpload(),
        adminProtected: isAdminProtected(),
      });
    }

    const catalog = await readCatalog();
    return NextResponse.json({
      tracks: catalog.tracks,
      folders: [],
      favorites,
      playlists: catalog.playlists,
      updatedAt: catalog.updatedAt,
      storageMode: isR2Configured() ? "r2" : "local",
      adminProtected: isAdminProtected(),
    });
  } catch (err) {
    console.error("Failed to read library:", err);
    const message = err instanceof Error ? err.message : "無法讀取音樂資料庫";
    return NextResponse.json(
      {
        error: message,
        storageMode: isGDriveConfigured()
          ? "gdrive"
          : isR2Configured()
          ? "r2"
          : "local",
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "管理密碼錯誤或未授權" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const catalog = await readCatalog();

    if (body.action === "createPlaylist") {
      const name = String(body.name || "").trim();
      if (!name) {
        return NextResponse.json({ error: "請輸入播放清單名稱" }, { status: 400 });
      }
      const playlist: Playlist = {
        id: crypto.randomUUID(),
        name,
        trackIds: Array.isArray(body.trackIds) ? body.trackIds : [],
        createdAt: new Date().toISOString(),
      };
      catalog.playlists.unshift(playlist);
      await writeCatalog(catalog);
      return NextResponse.json({ playlist, playlists: catalog.playlists });
    }

    if (body.action === "toggleTrackInPlaylist") {
      const { playlistId, trackId } = body;
      const playlist = catalog.playlists.find((p) => p.id === playlistId);
      if (!playlist) {
        return NextResponse.json({ error: "找不到播放清單" }, { status: 404 });
      }
      const exists = playlist.trackIds.includes(trackId);
      playlist.trackIds = exists
        ? playlist.trackIds.filter((id) => id !== trackId)
        : [...playlist.trackIds, trackId];
      await writeCatalog(catalog);
      return NextResponse.json({ playlist, playlists: catalog.playlists });
    }

    if (body.action === "deletePlaylist") {
      const { playlistId } = body;
      catalog.playlists = catalog.playlists.filter((p) => p.id !== playlistId);
      await writeCatalog(catalog);
      return NextResponse.json({ playlists: catalog.playlists });
    }

    return NextResponse.json({ error: "未知的操作" }, { status: 400 });
  } catch (err) {
    console.error("Playlist action failed:", err);
    return NextResponse.json({ error: "操作失敗" }, { status: 500 });
  }
}
