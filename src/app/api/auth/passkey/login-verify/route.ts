import { verifyAuthenticationResponse } from "@simplewebauthn/server";
import { NextRequest, NextResponse } from "next/server";
import {
  CHALLENGE_COOKIE_NAME,
  createSessionToken,
  SESSION_COOKIE_NAME,
  verifyChallengeToken,
} from "@/lib/auth";
import { readPasskeys, writePasskeys } from "@/lib/passkeys";

export async function POST(req: NextRequest) {
  try {
    const challengeCookie = req.cookies.get(CHALLENGE_COOKIE_NAME)?.value;
    const expectedChallenge = verifyChallengeToken(challengeCookie);
    if (!expectedChallenge) {
      return NextResponse.json({ error: "驗證逾時，請重試" }, { status: 400 });
    }

    const body = await req.json();
    const credentialId = body.id;
    const passkeys = await readPasskeys();
    const stored = passkeys.find((p) => p.id === credentialId);

    if (!stored) {
      return NextResponse.json({ error: "找不到對應的密碼金鑰" }, { status: 401 });
    }

    const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "localhost:3000";
    const proto = req.headers.get("x-forwarded-proto") || (host.startsWith("localhost") ? "http" : "https");
    const rpID = host.split(":")[0];
    const origin = `${proto}://${host}`;

    const verification = await verifyAuthenticationResponse({
      response: body,
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      credential: {
        id: stored.id,
        publicKey: new Uint8Array(Buffer.from(stored.publicKey, "base64url")),
        counter: stored.counter,
        transports: stored.transports as AuthenticatorTransport[] | undefined,
      },
    });

    if (!verification.verified) {
      return NextResponse.json({ error: "密碼金鑰驗證失敗" }, { status: 401 });
    }

    // Update counter best-effort
    try {
      const updated = passkeys.map((p) =>
        p.id === stored.id
          ? { ...p, counter: verification.authenticationInfo.newCounter }
          : p
      );
      await writePasskeys(updated);
    } catch {
      // ignore if read-only storage
    }

    const sessionToken = createSessionToken();
    const res = NextResponse.json({ ok: true });
    res.cookies.delete(CHALLENGE_COOKIE_NAME);
    res.cookies.set(SESSION_COOKIE_NAME, sessionToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    return res;
  } catch (err) {
    console.error("Passkey login-verify error:", err);
    return NextResponse.json({ error: "密碼金鑰登入失敗" }, { status: 500 });
  }
}
