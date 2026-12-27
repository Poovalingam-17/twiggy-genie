import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { getProfile, updateProfile } from "@/domain/profile";
import { updateProfileRequestSchema } from "@/domain/schemas";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const profile = await getProfile(getDb(), user.id);
    return NextResponse.json({ ok: true, profile });
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const patch = updateProfileRequestSchema.parse(await req.json());
    const profile = await updateProfile(getDb(), user.id, patch);
    return NextResponse.json({ ok: true, profile });
  } catch (err) {
    return handleRouteError(err);
  }
}
