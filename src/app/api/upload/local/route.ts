import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { isR2Configured, saveLocalFile } from "@/lib/storage";

export async function PUT(req: NextRequest) {
  if (isR2Configured()) {
    return NextResponse.json({ error: "R2 已啟用，請直接上傳至 R2" }, { status: 400 });
  }

  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "管理密碼錯誤或未授權" }, { status: 401 });
  }

  const key = req.nextUrl.searchParams.get("key");
  if (!key) {
    return NextResponse.json({ error: "缺少檔案 key" }, { status: 400 });
  }

  try {
    const arrayBuffer = await req.arrayBuffer();
    await saveLocalFile(key, Buffer.from(arrayBuffer));
    return NextResponse.json({ ok: true, key });
  } catch (err) {
    console.error("Local upload error:", err);
    return NextResponse.json({ error: "本機儲存失敗" }, { status: 500 });
  }
}
