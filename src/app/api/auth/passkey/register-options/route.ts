import { generateRegistrationOptions } from "@simplewebauthn/server";
import { NextRequest, NextResponse } from "next/server";
import {
  CHALLENGE_COOKIE_NAME,
  createChallengeToken,
  verifyAdminRequest,
} from "@/lib/auth";
import { readPasskeys } from "@/lib/passkeys";

function getRpInfo(req: NextRequest) {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "localhost:3000";
  const rpID = host.split(":")[0];
  return { rpID, rpName: "Cloud Music Hub" };
}

export async function POST(req: NextRequest) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "請先登入後再設定密碼金鑰" }, { status: 401 });
  }

  try {
    const { rpID, rpName } = getRpInfo(req);
    const existing = await readPasskeys();

    const options = await generateRegistrationOptions({
      rpName,
      rpID,
      userName: "owner@cloud-music-hub",
      userDisplayName: "音樂庫擁有者",
      attestationType: "none",
      excludeCredentials: existing.map((p) => ({
        id: p.id,
        transports: p.transports as AuthenticatorTransport[] | undefined,
      })),
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "preferred",
      },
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
    console.error("Passkey register-options error:", err);
    return NextResponse.json(
      { error: "無法產生密碼金鑰註冊請求" },
      { status: 500 }
    );
  }
}
