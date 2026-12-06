import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { createPresignedUploadUrl } from "@/lib/storage";

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]/g, "_");
}

export async function POST(req: NextRequest) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "管理密碼錯誤或未授權" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const trackId = String(body.trackId || crypto.randomUUID());
    const audioFilename = sanitizeFilename(String(body.audioFilename || "audio.mp3"));
    const audioContentType = String(body.audioContentType || "application/octet-stream");
    const coverMimeType = body.coverMimeType ? String(body.coverMimeType) : undefined;

    const audioKey = `tracks/${trackId}/${audioFilename}`;
    const audioUploadUrl = await createPresignedUploadUrl(audioKey, audioContentType);

    let coverKey: string | undefined;
    let coverUploadUrl: string | undefined;

    if (coverMimeType) {
      const ext = coverMimeType.includes("png") ? "png" : "jpg";
      coverKey = `covers/${trackId}.${ext}`;
      coverUploadUrl = await createPresignedUploadUrl(coverKey, coverMimeType);
    }

    return NextResponse.json({
      trackId,
      audioKey,
      audioUploadUrl,
      coverKey,
      coverUploadUrl,
    });
  } catch (err) {
    console.error("Presign error:", err);
    return NextResponse.json(
      { error: "產生上傳網址失敗，請檢查 R2 環境變數設定" },
      { status: 500 }
    );
  }
}
