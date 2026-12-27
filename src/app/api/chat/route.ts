import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { ModelMessage } from "ai";
import { and, asc, desc, eq, gt, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { chatMessages, chatSessions, orderConfirmations } from "@/db/schema";
import { explicitlyAcknowledgesTotal, isExplicitApproval } from "@/domain/approval";
import { extractRequestBudgetInr } from "@/domain/budget";
import { addSessionAllergen, viewCart } from "@/domain/cart";
import { parseHinglishConstraints, tightenDiet } from "@/domain/hinglish";
import { HIGH_VALUE_ORDER_THRESHOLD_INR } from "@/domain/types";
import { runGenieTurn, type GenieStreamEvent } from "@/agent/genie";
import { enforceRateLimit, handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

const chatRequestSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  session_id: z.string().trim().min(1).max(128).optional(),
});

/**
 * Streaming SSE Genie chat endpoint.
 * - Uses the exact same shared tools as `/mcp`, with `channel: 'web'`.
 * - Enforces Safety #6 on the server BEFORE calling the LLM: only an explicit approval
 *   message sent AFTER a confirmation's `created_at` marks `web_approved_at`.
 */
export async function POST(req: NextRequest) {
  const limited = enforceRateLimit(req, "chat", 40, 60_000);
  if (limited) return limited;

  try {
    const { user } = await requireAuth(req);
    const body = chatRequestSchema.parse(await req.json());
    const db = getDb();
    const now = new Date();

    // Load or create session
    let session = body.session_id
      ? (
          await db
            .select()
            .from(chatSessions)
            .where(and(eq(chatSessions.id, body.session_id), eq(chatSessions.userId, user.id)))
            .limit(1)
        )[0]
      : undefined;

    if (!session) {
      const [created] = await db
        .insert(chatSessions)
        .values({
          id: randomUUID(),
          userId: user.id,
          title: body.message.slice(0, 60),
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      session = created!;
    } else {
      await db
        .update(chatSessions)
        .set({ updatedAt: now })
        .where(eq(chatSessions.id, session.id));
    }

    // Persist incoming user message BEFORE approval check so timestamps strictly order approval.
    const userMessageId = randomUUID();
    const [savedUserMsg] = await db
      .insert(chatMessages)
      .values({
        id: userMessageId,
        sessionId: session.id,
        role: "user",
        content: body.message,
        createdAt: now,
      })
      .returning();

    // Server-side Safety #6 approval check (never left solely to the prompt)
    let approvedPreview: {
      confirmation_id: string;
      total: number;
      requires_high_value_confirmation: boolean;
      high_value_acknowledged: boolean;
    } | null = null;

    if (isExplicitApproval(body.message)) {
      const [pending] = await db
        .select()
        .from(orderConfirmations)
        .where(
          and(
            eq(orderConfirmations.userId, user.id),
            eq(orderConfirmations.chatSessionId, session.id),
            isNull(orderConfirmations.consumedAt),
            gt(orderConfirmations.expiresAt, now),
            lt(orderConfirmations.createdAt, savedUserMsg!.createdAt),
          ),
        )
        .orderBy(desc(orderConfirmations.createdAt))
        .limit(1);

      if (pending) {
        const isHighValue = pending.total > HIGH_VALUE_ORDER_THRESHOLD_INR;
        const ackTotal =
          isHighValue && explicitlyAcknowledgesTotal(body.message, pending.total)
            ? pending.total
            : null;
        await db
          .update(orderConfirmations)
          .set({
            webApprovedAt: now,
            webApprovalSource: "message",
            ...(ackTotal !== null ? { webHighValueAckTotal: ackTotal } : {}),
          })
          .where(eq(orderConfirmations.id, pending.id));

        approvedPreview = {
          confirmation_id: pending.id,
          total: pending.total,
          requires_high_value_confirmation: isHighValue,
          high_value_acknowledged: isHighValue ? ackTotal === pending.total : true,
        };
      }
    }

    // Load recent conversation history for multi-turn edits
    const historyRows = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.sessionId, session.id))
      .orderBy(asc(chatMessages.createdAt));

    const modelMessages: ModelMessage[] = historyRows
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-24)
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));

    // Bonus 1 (Hinglish): enforce stated/negated allergens & tighten-only diet IN CODE
    // before the LLM executes — even if the model forgets to call add_session_allergen.
    const hinglish = parseHinglishConstraints(body.message);

    // Tighten diet monotonically across the current session if any earlier user message tightened it.
    let sessionTightenedDiet = tightenDiet(user.diet, hinglish.diet);
    for (let i = historyRows.length - 1; i >= 0; i -= 1) {
      const m = historyRows[i];
      if (m?.role === "user") {
        const prev = parseHinglishConstraints(m.content);
        sessionTightenedDiet = tightenDiet(sessionTightenedDiet, prev.diet);
      }
    }
    const effectiveUser =
      sessionTightenedDiet !== user.diet ? { ...user, diet: sessionTightenedDiet } : user;

    // Use the latest explicit budget limit stated in this session (e.g. "under ₹300" / "300 ke andar"),
    // never lowering or mutating the saved profile default_budget.
    let budgetOverride: number | null = hinglish.budget_inr;
    if (budgetOverride === null) {
      for (let i = historyRows.length - 1; i >= 0; i -= 1) {
        const m = historyRows[i];
        if (m?.role === "user") {
          const found = extractRequestBudgetInr(m.content);
          if (found !== null) {
            budgetOverride = found;
            break;
          }
        }
      }
    }

    let updatedCartForStream: Awaited<ReturnType<typeof viewCart>> | null = null;
    if (hinglish.allergens.length > 0) {
      const prevCart = await viewCart(db, effectiveUser, { budgetOverride });
      const prevSet = new Set(prevCart.session_allergens);
      const added = await addSessionAllergen(db, effectiveUser, hinglish.allergens);
      const changed =
        added.removed_items.length > 0 || added.session_allergens.some((a) => !prevSet.has(a));
      if (changed) {
        updatedCartForStream = await viewCart(db, effectiveUser, { budgetOverride });
      }
    }

    const sessionId = session.id;
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: GenieStreamEvent) => {
          controller.enqueue(
            encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`),
          );
        };

        send({ type: "session", session_id: sessionId });
        if (updatedCartForStream) {
          send({ type: "cart", cart: updatedCartForStream });
        }

        const turn = await runGenieTurn({
          db,
          user: effectiveUser,
          chatSessionId: sessionId,
          messages: modelMessages,
          channel: "web",
          approvedPreview,
          budgetOverride,
          onEvent: send,
        });

        await db.insert(chatMessages).values({
          id: randomUUID(),
          sessionId,
          role: "assistant",
          content: turn.text,
          toolCalls: turn.traces,
          createdAt: new Date(),
        });

        try {
          controller.close();
        } catch {
          // Client already closed stream
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
