import { NextRequest, NextResponse } from "next/server";
import { isAdminProtected, verifyAdminRequest } from "@/lib/auth";
import { readPasskeys } from "@/lib/passkeys";

export async function GET(req: NextRequest) {
  const authEnabled = isAdminProtected();
  const authenticated = verifyAdminRequest(req);
  let passkeyCount = 0;

  try {
    const passkeys = await readPasskeys();
    passkeyCount = passkeys.length;
  } catch {
    passkeyCount = 0;
  }

  return NextResponse.json({
    authEnabled,
    authenticated,
    passkeyCount,
  });
}
