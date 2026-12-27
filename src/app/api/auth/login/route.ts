import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { loginUser } from "@/domain/auth";
import { loginRequestSchema } from "@/domain/schemas";
import { enforceRateLimit, handleRouteError, setSessionCookie } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const limited = enforceRateLimit(req, "login", 20, 60_000);
  if (limited) return limited;

  try {
    const body = loginRequestSchema.parse(await req.json());
    const { user, token, expiresAt } = await loginUser(getDb(), body);
    const res = NextResponse.json({ ok: true, user });
    setSessionCookie(res, token, expiresAt);
    return res;
  } catch (err) {
    return handleRouteError(err);
  }
}
