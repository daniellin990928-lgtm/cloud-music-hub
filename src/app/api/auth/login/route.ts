import { NextRequest, NextResponse } from "next/server";
import {
  createSessionToken,
  getConfiguredPassword,
  SESSION_COOKIE_NAME,
} from "@/lib/auth";

export async function POST(req: NextRequest) {
  const expected = getConfiguredPassword();
  if (!expected) {
    return NextResponse.json({ ok: true });
  }

  try {
    const body = await req.json();
    const password = String(body.password || "").trim();

    if (password !== expected) {
      return NextResponse.json({ error: "密碼錯誤，請再試一次" }, { status: 401 });
    }

    const token = createSessionToken();
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    return res;
  } catch {
    return NextResponse.json({ error: "登入請求格式錯誤" }, { status: 400 });
  }
}
