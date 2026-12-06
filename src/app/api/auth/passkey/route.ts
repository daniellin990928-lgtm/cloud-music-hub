import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { readPasskeys, writePasskeys } from "@/lib/passkeys";

export async function GET(req: NextRequest) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "未授權" }, { status: 401 });
  }

  try {
    const passkeys = await readPasskeys();
    return NextResponse.json({
      passkeys: passkeys.map((p) => ({
        id: p.id,
        deviceName: p.deviceName || "我的裝置",
        createdAt: p.createdAt,
      })),
    });
  } catch (err) {
    console.error("Read passkeys error:", err);
    return NextResponse.json({ error: "無法讀取密碼金鑰清單" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "未授權" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const id = String(body.id || "").trim();
    if (!id) {
      return NextResponse.json({ error: "缺少密碼金鑰 ID" }, { status: 400 });
    }

    const passkeys = await readPasskeys();
    const next = passkeys.filter((p) => p.id !== id);
    await writePasskeys(next);

    return NextResponse.json({
      ok: true,
      passkeys: next.map((p) => ({
        id: p.id,
        deviceName: p.deviceName || "我的裝置",
        createdAt: p.createdAt,
      })),
    });
  } catch (err) {
    console.error("Delete passkey error:", err);
    return NextResponse.json({ error: "刪除密碼金鑰失敗" }, { status: 500 });
  }
}
