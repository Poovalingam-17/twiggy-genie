import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { signupUser } from "@/domain/auth";
import { signupRequestSchema } from "@/domain/schemas";
import { enforceRateLimit, handleRouteError, setSessionCookie } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const limited = enforceRateLimit(req, "signup", 20, 60_000);
  if (limited) return limited;

  try {
    const body = signupRequestSchema.parse(await req.json());
    const { user, token, expiresAt } = await signupUser(getDb(), body);
    const res = NextResponse.json({ ok: true, user }, { status: 201 });
    setSessionCookie(res, token, expiresAt);
    return res;
  } catch (err) {
    return handleRouteError(err);
  }
}
