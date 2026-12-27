import { NextRequest, NextResponse } from "next/server";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { chatMessages, orderConfirmations } from "@/db/schema";
import { placeOrder } from "@/domain/orders";
import { DomainError, HIGH_VALUE_ORDER_THRESHOLD_INR } from "@/domain/types";
import { handleRouteError, requireAuth } from "@/lib/http";
import { randomUUID } from "node:crypto";

export const dynamic = "force-dynamic";

const confirmBodySchema = z.object({
  confirmation_id: z.string().trim().min(16).max(128),
  acknowledged_total: z.number().int().positive().max(1_000_000).optional(),
});

/**
 * Deterministic Confirm-button endpoint for Genie web (Safety #6).
 * Marks `web_approved_at` (and `web_high_value_ack_total` when total > ₹2,000 and exact total matches)
 * for THIS exact confirmation_id, then places the order atomically without an extra LLM round-trip.
 */
export async function POST(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const body = confirmBodySchema.parse(await req.json());
    const db = getDb();
    const now = new Date();

    const [preview] = await db
      .select()
      .from(orderConfirmations)
      .where(
        and(
          eq(orderConfirmations.id, body.confirmation_id),
          eq(orderConfirmations.userId, user.id),
          isNull(orderConfirmations.consumedAt),
          gt(orderConfirmations.expiresAt, now),
        ),
      )
      .limit(1);

    if (!preview) {
      throw new DomainError(
        "CONFIRMATION_NOT_FOUND",
        "Preview not found or expired. Please preview your order again.",
        409,
      );
    }

    if (
      preview.total > HIGH_VALUE_ORDER_THRESHOLD_INR &&
      body.acknowledged_total !== preview.total
    ) {
      throw new DomainError(
        "HIGH_VALUE_CONFIRMATION_REQUIRED",
        `Total ₹${preview.total} exceeds ₹${HIGH_VALUE_ORDER_THRESHOLD_INR}. Confirm the exact total to place this order.`,
        428,
        { total: preview.total, threshold: HIGH_VALUE_ORDER_THRESHOLD_INR },
      );
    }

    await db
      .update(orderConfirmations)
      .set({
        webApprovedAt: now,
        webApprovalSource: "button",
        webHighValueAckTotal:
          preview.total > HIGH_VALUE_ORDER_THRESHOLD_INR ? body.acknowledged_total : null,
      })
      .where(eq(orderConfirmations.id, preview.id));

    const result = await placeOrder(
      db,
      user,
      {
        confirmation_id: preview.id,
        acknowledged_total: body.acknowledged_total,
      },
      {
        channel: "web",
        chatSessionId: preview.chatSessionId,
        now,
      },
    );

    if (preview.chatSessionId) {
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
