import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { revokeToken } from "@/domain/auth";
import { clearSessionCookie, extractToken, handleRouteError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const token = extractToken(req);
    if (token) {
      await revokeToken(getDb(), token);
    }
    const res = NextResponse.json({ ok: true });
    clearSessionCookie(res);
    return res;
  } catch (err) {
    return handleRouteError(err);
  }
}
