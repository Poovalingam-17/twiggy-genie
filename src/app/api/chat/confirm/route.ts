import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { chatMessages, orderConfirmations } from "@/db/schema";
import { confirmAndPlaceWebOrder } from "@/domain/orders";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

const confirmBodySchema = z.object({
  confirmation_id: z.string().trim().min(16).max(128),
  acknowledged_total: z.number().int().positive().max(1_000_000).optional(),
});

/**
 * Deterministic Confirm-button endpoint for Genie web (Safety #6).
 * Delegates to the shared `confirmAndPlaceWebOrder` domain helper so the button
 * and explicit chat approval ("yes", "haan", "ha ji") enforce identical checks.
 */
export async function POST(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const body = confirmBodySchema.parse(await req.json());
    const db = getDb();
    const now = new Date();

    const result = await confirmAndPlaceWebOrder(
      db,
      user,
      {
        confirmation_id: body.confirmation_id,
        acknowledged_total: body.acknowledged_total,
        source: "button",
      },
      { now },
    );

    const [preview] = await db
      .select({ chatSessionId: orderConfirmations.chatSessionId })
      .from(orderConfirmations)
      .where(eq(orderConfirmations.id, body.confirmation_id))
      .limit(1);

    if (preview?.chatSessionId) {
      await db.insert(chatMessages).values({
        id: randomUUID(),
        sessionId: preview.chatSessionId,
        role: "assistant",
        content: `Confirmed! Order ${result.order.id} placed at ${result.order.restaurant_name} for ₹${result.order.total} (ETA ~${result.order.eta_minutes} min).`,
        createdAt: now,
      });
    }

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return handleRouteError(err);
  }
}
