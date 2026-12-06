import { NextRequest } from "next/server";

export function isAdminProtected(): boolean {
  return Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim());
}

export function verifyAdminRequest(req: NextRequest): boolean {
  const expected = process.env.ADMIN_PASSWORD?.trim();
  if (!expected) return true;
  const provided = req.headers.get("x-admin-password")?.trim();
  return provided === expected;
}
