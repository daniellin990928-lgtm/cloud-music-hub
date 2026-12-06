import { NextRequest, NextResponse } from "next/server";
import {
  createSessionToken,
  getConfiguredPassword,
  SESSION_COOKIE_NAME,
} from "@/lib/auth";

const MAX_ATTEMPTS = 5;
const WINDOW_MS = 5 * 60 * 1000;
const failedAttempts = new Map<string, { count: number; resetAt: number }>();

function getClientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

export async function POST(req: NextRequest) {
  const expected = getConfiguredPassword();
  if (!expected) {
    return NextResponse.json({ ok: true });
  }

  const ip = getClientIp(req);
  const now = Date.now();
  const record = failedAttempts.get(ip);

  if (record && record.resetAt > now && record.count >= MAX_ATTEMPTS) {
    const waitSec = Math.ceil((record.resetAt - now) / 1000);
    return NextResponse.json(
      { error: `密碼嘗試次數過多，請於 ${waitSec} 秒後再試` },
      { status: 429 }
    );
  }

  try {
    const body = await req.json();
    const password = String(body.password || "").trim();

    if (password !== expected) {
      const nextCount = record && record.resetAt > now ? record.count + 1 : 1;
      failedAttempts.set(ip, {
        count: nextCount,
        resetAt: record && record.resetAt > now ? record.resetAt : now + WINDOW_MS,
      });
      return NextResponse.json({ error: "密碼錯誤，請再試一次" }, { status: 401 });
    }

    failedAttempts.delete(ip);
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
