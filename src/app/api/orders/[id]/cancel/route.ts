import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { cancelOrder } from "@/domain/orders";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

const cancelBodySchema = z
  .object({ reason: z.string().trim().max(240).optional() })
  .optional();

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { user } = await requireAuth(req);
    const { id } = await context.params;
    const rawText = await req.text();
    const parsed = rawText.trim() ? cancelBodySchema.parse(JSON.parse(rawText)) : undefined;
    const result = await cancelOrder(getDb(), user, id, parsed?.reason);
    return NextResponse.json(result);
  } catch (err) {
    return handleRouteError(err);
  }
}
