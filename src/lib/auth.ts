import crypto from "crypto";
import { NextRequest } from "next/server";

export const SESSION_COOKIE_NAME = "cmh_session";
export const CHALLENGE_COOKIE_NAME = "cmh_webauthn_challenge";

export function getConfiguredPassword(): string {
  return (
    process.env.SITE_PASSWORD?.trim() ||
    process.env.ADMIN_PASSWORD?.trim() ||
    ""
  );
}

export function isAdminProtected(): boolean {
  return Boolean(getConfiguredPassword());
}

function getSigningSecret(): string {
  const pw = getConfiguredPassword();
  return process.env.AUTH_SECRET?.trim() || `${pw || "local-dev"}::cmh-hmac-secret`;
}

function signPayload(payloadB64: string): string {
  return crypto
    .createHmac("sha256", getSigningSecret())
    .update(payloadB64)
    .digest("base64url");
}

export function createSessionToken(ttlSeconds = 60 * 60 * 24 * 30): string {
  const payload = {
    sub: "owner",
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = signPayload(payloadB64);
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token?: string | null): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payloadB64, sig] = parts;
  const expectedSig = signPayload(payloadB64);
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return false;
    }
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf-8"));
    return typeof payload.exp === "number" && payload.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

export function createChallengeToken(challenge: string): string {
  const payload = {
    challenge,
    exp: Math.floor(Date.now() / 1000) + 300, // 5 minutes
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = signPayload(payloadB64);
  return `${payloadB64}.${sig}`;
}

export function verifyChallengeToken(token?: string | null): string | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expectedSig = signPayload(payloadB64);
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf-8"));
    if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return typeof payload.challenge === "string" ? payload.challenge : null;
  } catch {
    return null;
  }
}

export function verifyAdminRequest(req: NextRequest): boolean {
  const expected = getConfiguredPassword();
  if (!expected) return true;

  // 1. Check HttpOnly signed session cookie
  const sessionCookie = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (verifySessionToken(sessionCookie)) {
    return true;
  }

  // 2. Fallback: check x-admin-password header
  const provided = req.headers.get("x-admin-password")?.trim();
  return provided === expected;
}
