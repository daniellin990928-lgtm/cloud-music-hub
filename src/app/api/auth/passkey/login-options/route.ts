import { generateAuthenticationOptions } from "@simplewebauthn/server";
import { NextRequest, NextResponse } from "next/server";
import { CHALLENGE_COOKIE_NAME, createChallengeToken } from "@/lib/auth";
import { readPasskeys } from "@/lib/passkeys";

export async function POST(req: NextRequest) {
  try {
    const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "localhost:3000";
    const rpID = host.split(":")[0];
    const existing = await readPasskeys();

    if (existing.length === 0) {
      return NextResponse.json(
        { error: "尚未設定任何密碼金鑰，請先以密碼登入後新增" },
        { status: 400 }
      );
    }

    const options = await generateAuthenticationOptions({
      rpID,
      allowCredentials: existing.map((p) => ({
        id: p.id,
        transports: p.transports as AuthenticatorTransport[] | undefined,
      })),
      userVerification: "preferred",
    });

    const challengeToken = createChallengeToken(options.challenge);
    const res = NextResponse.json(options);
    res.cookies.set(CHALLENGE_COOKIE_NAME, challengeToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 300,
    });
    return res;
  } catch (err) {
    console.error("Passkey login-options error:", err);
    return NextResponse.json(
      { error: "無法建立密碼金鑰登入請求" },
      { status: 500 }
    );
  }
}
