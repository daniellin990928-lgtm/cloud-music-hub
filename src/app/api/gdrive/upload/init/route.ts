import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import {
  canGDriveUpload,
  ensureGDriveFolderPath,
  getGDriveAccessToken,
} from "@/lib/gdrive";

export async function POST(req: NextRequest) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "管理密碼錯誤或未授權" }, { status: 401 });
  }

  if (!canGDriveUpload()) {
    return NextResponse.json(
      {
        error:
          "尚未設定 Google Drive 上傳憑證（需設定 GOOGLE_CLIENT_ID、GOOGLE_CLIENT_SECRET、GOOGLE_REFRESH_TOKEN）",
      },
      { status: 400 }
    );
  }

  try {
    const body = await req.json();
    const filename = String(body.filename || "audio.mp3").trim();
    const mimeType = String(body.mimeType || "application/octet-stream");
    const fileSize = body.fileSize ? Number(body.fileSize) : undefined;
    const folderPath = body.folderPath ? String(body.folderPath) : "";
    const targetFolderId = await ensureGDriveFolderPath(folderPath);

    const accessToken = await getGDriveAccessToken();
    if (!accessToken) {
      return NextResponse.json({ error: "無法取得 Google 授權 Token" }, { status: 500 });
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": mimeType,
    };
    if (fileSize && Number.isFinite(fileSize)) {
      headers["X-Upload-Content-Length"] = String(fileSize);
    }
    const origin = req.headers.get("origin");
    if (origin) {
      headers["Origin"] = origin;
    }

    const res = await fetch(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: filename,
          parents: [targetFolderId],
        }),
      }
    );

    if (!res.ok) {
      const errText = await res.text();
      return NextResponse.json(
        { error: `建立 Google Drive 上傳工作階段失敗 (${res.status}): ${errText}` },
        { status: res.status }
      );
    }

    const uploadUrl = res.headers.get("location");
    if (!uploadUrl) {
      return NextResponse.json(
        { error: "Google Drive 未回傳上傳網址" },
        { status: 500 }
      );
    }

    return NextResponse.json({ uploadUrl });
  } catch (err) {
    console.error("GDrive upload init error:", err);
    return NextResponse.json({ error: "初始化 Google Drive 上傳失敗" }, { status: 500 });
  }
}
