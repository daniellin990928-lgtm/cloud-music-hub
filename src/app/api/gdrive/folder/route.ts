import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { renameGDriveFolder, trashGDriveFile } from "@/lib/gdrive";

export async function PATCH(req: NextRequest) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "未授權" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const folderId = String(body.folderId || "").trim();
    const newName = String(body.name || "").trim();
    if (!folderId || !newName) {
      return NextResponse.json({ error: "請提供資料夾 ID 與新名稱" }, { status: 400 });
    }

    await renameGDriveFolder(folderId, newName);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "重新命名失敗";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "未授權" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const folderId = String(body.folderId || "").trim();
    if (!folderId) {
      return NextResponse.json({ error: "請提供資料夾 ID" }, { status: 400 });
    }

    await trashGDriveFile(folderId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "刪除資料夾失敗";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
