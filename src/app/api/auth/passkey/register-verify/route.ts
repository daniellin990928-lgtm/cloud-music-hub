import { verifyRegistrationResponse } from "@simplewebauthn/server";
import { NextRequest, NextResponse } from "next/server";
import {
  CHALLENGE_COOKIE_NAME,
  verifyAdminRequest,
  verifyChallengeToken,
} from "@/lib/auth";
import { readPasskeys, StoredPasskey, writePasskeys } from "@/lib/passkeys";

function getExpectedOriginAndRp(req: NextRequest) {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "localhost:3000";
  const proto = req.headers.get("x-forwarded-proto") || (host.startsWith("localhost") ? "http" : "https");
  const rpID = host.split(":")[0];
  const origin = `${proto}://${host}`;
  return { rpID, origin };
}

export async function POST(req: NextRequest) {
  if (!verifyAdminRequest(req)) {
    return NextResponse.json({ error: "未授權" }, { status: 401 });
  }

  try {
    const challengeCookie = req.cookies.get(CHALLENGE_COOKIE_NAME)?.value;
    const expectedChallenge = verifyChallengeToken(challengeCookie);
    if (!expectedChallenge) {
      return NextResponse.json({ error: "驗證逾時，請重試" }, { status: 400 });
    }

    const body = await req.json();
    const { rpID, origin } = getExpectedOriginAndRp(req);

    const verification = await verifyRegistrationResponse({
      response: body.response,
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
    });

    if (!verification.verified || !verification.registrationInfo) {
      return NextResponse.json({ error: "密碼金鑰驗證失敗" }, { status: 400 });
    }

    const { credential } = verification.registrationInfo;
    const existing = await readPasskeys();

    const newKey: StoredPasskey = {
      id: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString("base64url"),
      counter: credential.counter,
      transports: credential.transports,
      deviceName: body.deviceName || "我的裝置",
      createdAt: new Date().toISOString(),
    };

    const next = [...existing.filter((p) => p.id !== newKey.id), newKey];
    await writePasskeys(next);

    const res = NextResponse.json({ ok: true, passkeyCount: next.length });
    res.cookies.delete(CHALLENGE_COOKIE_NAME);
    return res;
  } catch (err) {
    console.error("Passkey register-verify error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "儲存密碼金鑰失敗" },
      { status: 500 }
    );
  }
}
