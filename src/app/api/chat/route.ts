import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { ModelMessage } from "ai";
import { and, asc, desc, eq, lt } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { chatMessages, chatSessions, orderConfirmations } from "@/db/schema";
import { explicitlyAcknowledgesTotal, isExplicitApproval } from "@/domain/approval";
import { extractRequestBudgetInr } from "@/domain/budget";
import { addSessionAllergen, viewCart } from "@/domain/cart";
import { parseHinglishConstraints, tightenDiet } from "@/domain/hinglish";
import { confirmAndPlaceWebOrder } from "@/domain/orders";
import { DomainError, HIGH_VALUE_ORDER_THRESHOLD_INR } from "@/domain/types";
import { runGenieTurn, type GenieStreamEvent } from "@/agent/genie";
import { enforceRateLimit, handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

const chatRequestSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  session_id: z.string().trim().min(1).max(128).optional(),
});

function buildSseResponse(events: GenieStreamEvent[]): Response {
  const encoder = new TextEncoder();
  const payload = events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
  return new Response(encoder.encode(payload), {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

/**
 * Streaming SSE Genie chat endpoint.
 * - Uses the exact same shared tools as `/mcp`, with `channel: 'web'`.
 * - Safety #6 (server-enforced, no LLM needed): if the user sends an explicit approval
 *   ("yes", "haan", "ha ji", etc. with NO change/edit request) after a valid, unexpired,
 *   unused preview in this session, place that exact confirmation via `confirmAndPlaceWebOrder`
 *   (the exact same helper used by the Confirm button).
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

    // Persist incoming user message using Postgres defaultNow() (same clock as orderConfirmations.createdAt)
    // so timestamp ordering is immune to client/server clock skew.
    const userMessageId = randomUUID();
    const [savedUserMsg] = await db
      .insert(chatMessages)
      .values({
        id: userMessageId,
        sessionId: session.id,
        role: "user",
        content: body.message,
      })
      .returning();

    // Load recent conversation history for multi-turn edits & monotonic session diet tightening
    const historyRows = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.sessionId, session.id))
      .orderBy(asc(chatMessages.createdAt));

    // Bonus 1 (Hinglish): enforce stated/negated allergens & tighten-only diet IN CODE
    // before confirmation or LLM execution — even if the model forgets to call add_session_allergen.
    const hinglish = parseHinglishConstraints(body.message);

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

    // Server-side Safety #6 deterministic confirmation (never delegated to the LLM prompt)
    if (isExplicitApproval(body.message)) {
      const [latestPreview] = await db
        .select()
        .from(orderConfirmations)
        .where(
          and(
            eq(orderConfirmations.userId, user.id),
            eq(orderConfirmations.chatSessionId, session.id),
            lt(orderConfirmations.createdAt, savedUserMsg!.createdAt),
          ),
        )
        .orderBy(desc(orderConfirmations.createdAt))
        .limit(1);

      if (latestPreview) {
        const started = Date.now();
        const respondDeterministically = async (
          replyText: string,
          extraEvents: GenieStreamEvent[] = [],
        ) => {
          await db.insert(chatMessages).values({
            id: randomUUID(),
            sessionId: session.id,
            role: "assistant",
            content: replyText,
            createdAt: new Date(),
          });
          return buildSseResponse([
            { type: "session", session_id: session.id },
            ...extraEvents,
            { type: "text", delta: replyText },
            {
              type: "done",
              duration_ms: Date.now() - started,
              tool_call_count: extraEvents.some((e) => e.type === "order") ? 1 : 0,
              usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
              provider: "server",
              model: "deterministic-confirm",
            },
          ]);
        };

        if (latestPreview.consumedAt !== null) {
          return respondDeterministically(
            "That order has already been placed — there is no new preview waiting to confirm.",
          );
        }

        if (latestPreview.expiresAt <= now) {
          return respondDeterministically(
            "That order preview has expired (5-minute limit). Ask me to preview your cart again to confirm a fresh total.",
          );
        }

        const isHighValue = latestPreview.total > HIGH_VALUE_ORDER_THRESHOLD_INR;
        const ackTotal =
          isHighValue && explicitlyAcknowledgesTotal(body.message, latestPreview.total)
            ? latestPreview.total
            : undefined;

        try {
          const placed = await confirmAndPlaceWebOrder(
            db,
            effectiveUser,
            {
              confirmation_id: latestPreview.id,
              acknowledged_total: ackTotal,
              source: "message",
            },
            {
              chatSessionId: session.id,
              now,
            },
          );
          const emptyCart = await viewCart(db, effectiveUser);
          return respondDeterministically(
            `Confirmed! Order ${placed.order.id} placed at ${placed.order.restaurant_name} for ₹${placed.order.total} (ETA ~${placed.order.eta_minutes} min).`,
            [
              { type: "order", order: placed.order },
              { type: "cart", cart: emptyCart },
            ],
          );
        } catch (err) {
          if (err instanceof DomainError && err.code === "HIGH_VALUE_CONFIRMATION_REQUIRED") {
            return respondDeterministically(
              `This order totals ₹${latestPreview.total} (above ₹${HIGH_VALUE_ORDER_THRESHOLD_INR}). Reply "yes confirm ${latestPreview.total}" or click Confirm to place it.`,
            );
          }
          if (err instanceof DomainError) {
            return respondDeterministically(err.message);
          }
          throw err;
        }
      }
    }

    const approvedPreview = null;

    const modelMessages: ModelMessage[] = historyRows
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-24)
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));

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
