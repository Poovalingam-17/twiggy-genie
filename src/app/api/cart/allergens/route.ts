import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { addSessionAllergen } from "@/domain/cart";
import { addSessionAllergenInputSchema } from "@/domain/schemas";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const body = addSessionAllergenInputSchema.parse(await req.json());
    const result = await addSessionAllergen(getDb(), user, body.allergens);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return handleRouteError(err);
  }
}
