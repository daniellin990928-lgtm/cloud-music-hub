import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { readFavorites, writeFavorites } from "@/lib/favorites";

export async function POST(req: NextRequest) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "未授權" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const trackId = String(body.trackId || "").trim();
    if (!trackId) {
      return NextResponse.json({ error: "缺少曲目 ID" }, { status: 400 });
    }

    const current = await readFavorites();
    const exists = current.includes(trackId);
    const next = exists
      ? current.filter((id) => id !== trackId)
      : [trackId, ...current];

    await writeFavorites(next);
    return NextResponse.json({ favorites: next, isFavorite: !exists });
  } catch (err) {
    console.error("Toggle favorite error:", err);
    return NextResponse.json({ error: "無法更新我的最愛" }, { status: 500 });
  }
}
