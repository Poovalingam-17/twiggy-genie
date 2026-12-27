import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { createEvalUserAndToken } from "@/domain/auth";
import { evalTokenRequestSchema } from "@/domain/schemas";
import { enforceRateLimit, handleRouteError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const limited = enforceRateLimit(req, "eval_token", 120, 60_000);
  if (limited) return limited;

  try {
    const body = evalTokenRequestSchema.parse(await req.json());
    const { token, user } = await createEvalUserAndToken(getDb(), body);
    return NextResponse.json(
      {
        token,
        user_id: user.id,
        profile: user,
      },
      { status: 201 },
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
