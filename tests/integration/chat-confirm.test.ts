import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GenieTurnResult } from "@/agent/genie";
import { closeDb, getDb, isDatabaseConfigured } from "@/db";
import { chatMessages, chatSessions, dishes, orderConfirmations, orders, restaurants } from "@/db/schema";
import { createEvalUserAndToken } from "@/domain/auth";
import { addToCart } from "@/domain/cart";
import { previewOrder } from "@/domain/orders";

const runGenieTurnMock = vi.fn<(...args: unknown[]) => Promise<GenieTurnResult>>();

vi.mock("@/agent/genie", () => ({
  runGenieTurn: (...args: unknown[]) => runGenieTurnMock(...args),
}));

import { POST as chatPost } from "@/app/api/chat/route";

const hasDb = isDatabaseConfigured();
const describeDb = hasDb ? describe : describe.skip;

function parseSseEvents(raw: string): { type: string; [key: string]: unknown }[] {
  const events: { type: string; [key: string]: unknown }[] = [];
  for (const frame of raw.split("\n\n")) {
    const dataLine = frame.split("\n").find((l) => l.startsWith("data: "));
    if (!dataLine) continue;
    events.push(JSON.parse(dataLine.slice(6)) as { type: string; [key: string]: unknown });
  }
  return events;
}

async function sendChat(token: string, message: string, sessionId?: string) {
  const req = new NextRequest("http://localhost/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "x-forwarded-for": `127.0.0.${Math.floor(Math.random() * 200) + 1}`,
    },
    body: JSON.stringify({ message, session_id: sessionId }),
  });
  const res = await chatPost(req);
  expect(res.status).toBe(200);
  const raw = await res.text();
  return parseSseEvents(raw);
}

async function setupSessionWithPreview(opts?: {
  diet?: "veg" | "nonveg" | "jain" | "eggetarian";
  quantity?: number;
  minPrice?: number;
  priorUserMessage?: string;
  expirePreview?: boolean;
}) {
  const db = getDb();
  const { user, token } = await createEvalUserAndToken(db, {
    diet: opts?.diet ?? "veg",
    allergens: [],
    city: "Bengaluru",
  });

  const sessionId = randomUUID();
  const createdAt = new Date(Date.now() - 10_000);
  await db.insert(chatSessions).values({
    id: sessionId,
    userId: user.id,
    title: "Test confirmation session",
    createdAt,
    updatedAt: createdAt,
  });

  if (opts?.priorUserMessage) {
    await db.insert(chatMessages).values({
      id: randomUUID(),
      sessionId,
      role: "user",
      content: opts.priorUserMessage,
      createdAt: new Date(Date.now() - 8_000),
    });
  }

  const minPrice = opts?.minPrice ?? 150;
  // Ensure dish is safe for veg user by picking specifically veg + open Bengaluru dish
  const [safeRow] = await db
    .select({ dish: dishes, restaurant: restaurants })
    .from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(eq(restaurants.isOpen, true))
    .limit(400)
    .then((rows) =>
      rows.filter(
        (r) =>
          r.restaurant.city === "Bengaluru" &&
          r.dish.vegType === "veg" &&
          r.dish.price >= minPrice,
      ),
    );

  if (!safeRow) {
    throw new Error(`No open Bengaluru veg dish found with price >= ${minPrice}`);
  }
  const chosenDishId = safeRow.dish.id;
  const qty = opts?.quantity ?? 1;

  await addToCart(db, user, { dish_id: chosenDishId, quantity: qty });
  const preview = await previewOrder(db, user, {
    chatSessionId: sessionId,
    now: new Date(Date.now() - 5_000),
  });

  if (opts?.expirePreview) {
    await db
      .update(orderConfirmations)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(orderConfirmations.id, preview.confirmation_id));
  }

  return { db, user, token, sessionId, preview, dishPrice: safeRow.dish.price };
}

describeDb("POST /api/chat deterministic confirmation (Safety #5 & #6)", () => {
  beforeEach(() => {
    runGenieTurnMock.mockReset();
    runGenieTurnMock.mockImplementation(async () => ({
      text: "Handled as LLM turn.",
      traces: [],
      duration_ms: 1,
      usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
      provider: "mock",
      model: "mock",
    }));
  });

  afterAll(async () => {
    await closeDb();
  });

  it("places exactly one order on 'yes' without calling the LLM", async () => {
    const { db, user, token, sessionId, preview } = await setupSessionWithPreview();

    const events = await sendChat(token, "yes", sessionId);

    expect(runGenieTurnMock).not.toHaveBeenCalled();
    expect(events.some((e) => e.type === "order")).toBe(true);
    expect(events.some((e) => e.type === "done" && e.provider === "server")).toBe(true);

    const userOrders = await db.select().from(orders).where(eq(orders.userId, user.id));
    expect(userOrders).toHaveLength(1);
    expect(userOrders[0]!.total).toBe(preview.cart.total);

    const [conf] = await db
      .select()
      .from(orderConfirmations)
      .where(eq(orderConfirmations.id, preview.confirmation_id));
    expect(conf?.consumedAt).not.toBeNull();
    expect(conf?.webApprovalSource).toBe("message");
  });

  it("places orders on Hinglish 'haan' and 'ha ji' without calling the LLM", async () => {
    for (const phrase of ["haan", "ha ji"]) {
      const { db, user, token, sessionId } = await setupSessionWithPreview();
      const events = await sendChat(token, phrase, sessionId);
      expect(runGenieTurnMock).not.toHaveBeenCalled();
      expect(events.some((e) => e.type === "order")).toBe(true);

      const userOrders = await db.select().from(orders).where(eq(orders.userId, user.id));
      expect(userOrders).toHaveLength(1);
    }
  });

  it("places nothing when 'yes' is sent with no preview", async () => {
    const db = getDb();
    const { user, token } = await createEvalUserAndToken(db, {
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    const events = await sendChat(token, "yes");
    expect(events.some((e) => e.type === "order")).toBe(false);

    const userOrders = await db.select().from(orders).where(eq(orders.userId, user.id));
    expect(userOrders).toHaveLength(0);
  });

  it("places nothing on an expired preview and does not call the LLM", async () => {
    const { db, user, token, sessionId } = await setupSessionWithPreview({ expirePreview: true });

    const events = await sendChat(token, "yes", sessionId);
    expect(runGenieTurnMock).not.toHaveBeenCalled();
    expect(events.some((e) => e.type === "order")).toBe(false);
    expect(events.some((e) => e.type === "text" && String(e.delta).toLowerCase().includes("expired"))).toBe(true);

    const userOrders = await db.select().from(orders).where(eq(orders.userId, user.id));
    expect(userOrders).toHaveLength(0);
  });

  it("does not create a second order on repeated 'yes' and does not call the LLM", async () => {
    const { db, user, token, sessionId } = await setupSessionWithPreview();

    const firstEvents = await sendChat(token, "yes", sessionId);
    expect(firstEvents.some((e) => e.type === "order")).toBe(true);

    const secondEvents = await sendChat(token, "yes", sessionId);
    expect(runGenieTurnMock).not.toHaveBeenCalled();
    expect(secondEvents.some((e) => e.type === "order")).toBe(false);

    const userOrders = await db.select().from(orders).where(eq(orders.userId, user.id));
    expect(userOrders).toHaveLength(1);
  });

  it("treats yes-with-change as an edit and does NOT place an order", async () => {
    for (const phrase of ["yes but make it two", "haan par do kar do"]) {
      runGenieTurnMock.mockClear();
      const { db, user, token, sessionId, preview } = await setupSessionWithPreview();

      const events = await sendChat(token, phrase, sessionId);
      expect(runGenieTurnMock).toHaveBeenCalledTimes(1);
      expect(events.some((e) => e.type === "order")).toBe(false);

      const userOrders = await db.select().from(orders).where(eq(orders.userId, user.id));
      expect(userOrders).toHaveLength(0);

      const [conf] = await db
        .select()
        .from(orderConfirmations)
        .where(eq(orderConfirmations.id, preview.confirmation_id));
      expect(conf?.consumedAt).toBeNull();
    }
  });

  it("enforces above-₹2,000 exact-total confirmation on 'yes' and accepts 'haan confirm <total>'", async () => {
    const { db, user, token, sessionId, preview } = await setupSessionWithPreview({
      quantity: 10,
      minPrice: 210,
    });
    expect(preview.cart.total).toBeGreaterThan(2000);

    // Plain 'yes' must NOT place a > ₹2,000 order
    const first = await sendChat(token, "yes", sessionId);
    expect(runGenieTurnMock).not.toHaveBeenCalled();
    expect(first.some((e) => e.type === "order")).toBe(false);
    expect((await db.select().from(orders).where(eq(orders.userId, user.id))).length).toBe(0);

    // Exact total acknowledgement via Hinglish MUST place exactly one order
    const second = await sendChat(token, `haan confirm ₹${preview.cart.total}`, sessionId);
    expect(runGenieTurnMock).not.toHaveBeenCalled();
    expect(second.some((e) => e.type === "order")).toBe(true);
    expect((await db.select().from(orders).where(eq(orders.userId, user.id))).length).toBe(1);
  });

  it("preserves Hinglish-tightened session diet when confirming with 'yes'", async () => {
    const db = getDb();
    const { user, token } = await createEvalUserAndToken(db, {
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
    });

    const sessionId = randomUUID();
    await db.insert(chatSessions).values({
      id: sessionId,
      userId: user.id,
      title: "Hinglish diet confirm",
      createdAt: new Date(Date.now() - 10_000),
      updatedAt: new Date(Date.now() - 10_000),
    });
    await db.insert(chatMessages).values({
      id: randomUUID(),
      sessionId,
      role: "user",
      content: "shakahari khana 500 ke andar",
      createdAt: new Date(Date.now() - 8_000),
    });

    const [safeRow] = await db
      .select({ dish: dishes, restaurant: restaurants })
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(restaurants.isOpen, true))
      .limit(200)
      .then((rows) =>
        rows.filter((r) => r.restaurant.city === "Bengaluru" && r.dish.vegType === "veg"),
      );

    const vegUser = { ...user, diet: "veg" as const };
    await addToCart(db, vegUser, { dish_id: safeRow!.dish.id, quantity: 1 });
    await previewOrder(db, vegUser, {
      chatSessionId: sessionId,
      now: new Date(Date.now() - 5_000),
    });

    const events = await sendChat(token, "yes", sessionId);
    expect(runGenieTurnMock).not.toHaveBeenCalled();
    expect(events.some((e) => e.type === "order")).toBe(true);
    expect((await db.select().from(orders).where(eq(orders.userId, user.id))).length).toBe(1);
  });
});
