import { NextRequest } from "next/server";
import { getDb } from "@/db";
import { trackOrder } from "@/domain/orders";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

const TERMINAL_STATUSES = new Set(["DELIVERED", "CANCELLED"]);

/**
 * G3 Live order tracking over SSE.
 * Serverless-safe bounded loop (~50s) with `retry: 3000` so EventSource reconnects cleanly
 * on Vercel without hanging indefinitely or needing a separate WebSocket broker.
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { user } = await requireAuth(req);
    const { id } = await context.params;
    const db = getDb();

    // Verify ownership before opening stream (returns 404 if missing or another user's order).
    const initial = await trackOrder(db, user, id);

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const sendEvent = (event: string, data: unknown, eventId?: string) => {
          const idLine = eventId ? `id: ${eventId}\n` : "";
          controller.enqueue(
            encoder.encode(`${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        };

        // Tell browser EventSource to reconnect cleanly after 3s if disconnected.
        controller.enqueue(encoder.encode("retry: 3000\n\n"));

        let lastSignature = `${initial.order.status}:${initial.events.length}`;
        sendEvent("order_status", initial, lastSignature);

        if (TERMINAL_STATUSES.has(initial.order.status)) {
          controller.close();
          return;
        }

        const startedAt = Date.now();
        const maxDurationMs = 50_000;
        let ticks = 0;

        while (!req.signal.aborted && Date.now() - startedAt < maxDurationMs) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          if (req.signal.aborted) break;

          ticks += 1;
          try {
            const latest = await trackOrder(db, user, id);
            const sig = `${latest.order.status}:${latest.events.length}`;
            if (sig !== lastSignature) {
              lastSignature = sig;
              sendEvent("order_status", latest, sig);
            } else if (ticks % 5 === 0) {
              controller.enqueue(encoder.encode(": heartbeat\n\n"));
            }
            if (TERMINAL_STATUSES.has(latest.order.status)) {
              break;
            }
          } catch {
            sendEvent("error", { message: "Temporary tracking interruption; reconnecting." });
            break;
          }
        }

        try {
          controller.close();
        } catch {
          // Stream may already be closed by client abort.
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
