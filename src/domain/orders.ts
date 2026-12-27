import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import type { Database } from "../db";
import {
  cartItems,
  carts,
  dishes,
  orderConfirmations,
  orderEvents,
  orderItems,
  orders,
  restaurants,
  users,
} from "../db/schema";
import { computeCartHash } from "./approval";
import { getOrCreateCart, viewCart } from "./cart";
import { estimateDeliveryEtaMinutes } from "./geo";
import { tightenDiet } from "./hinglish";
import { checkRestaurantAvailability, isEnforceHoursEnabled } from "./hours";
import { evaluateDishSafety, normalizeAllergens } from "./safety";
import type { CartSnapshot, OrderSnapshot } from "./schemas";
import {
  CANCELLABLE_STATUSES,
  CONFIRMATION_TTL_MINUTES,
  DomainError,
  getDeliveryFeeInr,
  HIGH_VALUE_ORDER_THRESHOLD_INR,
  ORDER_LIFECYCLE,
  type OrderStatus,
  type UserProfileSummary,
} from "./types";

/**
 * Timestamp-derived order lifecycle schedule (no background worker required).
 * Explicit simulator calls to `advanceOrderStatus()` fast-forward the next milestone timestamp.
 */
const DEFAULT_OFFSETS_SECONDS = {
  ACCEPTED: 30,
  PREPARING: 120,
  OUT_FOR_DELIVERY: 300,
  DELIVERED: 600,
} as const;

export function deriveOrderStatus(
  order: {
    status: OrderStatus;
    createdAt: Date;
    acceptedAt: Date | null;
    preparingAt: Date | null;
    outForDeliveryAt: Date | null;
    deliveredAt: Date | null;
    cancelledAt: Date | null;
  },
  now: Date = new Date(),
): OrderStatus {
  if (order.status === "CANCELLED" || order.cancelledAt) return "CANCELLED";

  const t = now.getTime();
  const base = order.createdAt.getTime();

  const acceptedMs = order.acceptedAt?.getTime() ?? base + DEFAULT_OFFSETS_SECONDS.ACCEPTED * 1000;
  const preparingMs =
    order.preparingAt?.getTime() ?? base + DEFAULT_OFFSETS_SECONDS.PREPARING * 1000;
  const outMs =
    order.outForDeliveryAt?.getTime() ?? base + DEFAULT_OFFSETS_SECONDS.OUT_FOR_DELIVERY * 1000;
  const deliveredMs =
    order.deliveredAt?.getTime() ?? base + DEFAULT_OFFSETS_SECONDS.DELIVERED * 1000;

  if (t >= deliveredMs || order.status === "DELIVERED") return "DELIVERED";
  if (t >= outMs || order.status === "OUT_FOR_DELIVERY") return "OUT_FOR_DELIVERY";
  if (t >= preparingMs || order.status === "PREPARING") return "PREPARING";
  if (t >= acceptedMs || order.status === "ACCEPTED") return "ACCEPTED";
  return "PLACED";
}

function generateOrderId(): string {
  return `ORD-${randomBytes(4).toString("hex").toUpperCase()}`;
}

function generateConfirmationId(): string {
  return randomBytes(24).toString("base64url");
}

async function buildOrderSnapshot(
  db: Database,
  orderRow: typeof orders.$inferSelect,
  now: Date = new Date(),
): Promise<OrderSnapshot> {
  const [restaurant] = await db
    .select({ name: restaurants.name })
    .from(restaurants)
    .where(eq(restaurants.id, orderRow.restaurantId))
    .limit(1);

  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderRow.id));

  const derivedStatus = deriveOrderStatus(orderRow, now);

  return {
    id: orderRow.id,
    restaurant_id: orderRow.restaurantId,
    restaurant_name: restaurant?.name ?? orderRow.restaurantId,
    status: derivedStatus,
    items: items.map((item) => ({
      dish_id: item.dishId,
      dish_name: item.dishName,
      unit_price: item.unitPrice,
      quantity: item.quantity,
      line_total: item.lineTotal,
    })),
    subtotal: orderRow.subtotal,
    delivery_fee: orderRow.deliveryFee,
    total: orderRow.total,
    delivery_address: orderRow.deliveryAddress,
    eta_minutes: orderRow.etaMinutes,
    session_allergens: normalizeAllergens(orderRow.sessionAllergens),
    created_at: orderRow.createdAt.toISOString(),
    updated_at: orderRow.updatedAt.toISOString(),
  };
}

export interface PreviewOrderResult {
  ok: true;
  confirmation_id: string;
  expires_at: string;
  delivery_address: string;
  requires_high_value_confirmation: boolean;
  budget_warning: CartSnapshot["budget_warning"];
  cart: CartSnapshot;
}

/**
 * Safety #1, #2, #4, #5, #8: Re-validates cart, open status, diet, and allergens;
 * stores a random confirmation ID with canonical cart hash and 5-minute TTL in DB.
 */
export async function previewOrder(
  db: Database,
  user: UserProfileSummary,
  options?: {
    chatSessionId?: string | null;
    now?: Date;
    enforceHours?: boolean;
    budgetOverride?: number | null;
  },
): Promise<PreviewOrderResult> {
  const now = options?.now ?? new Date();
  const enforceHours = options?.enforceHours ?? isEnforceHoursEnabled();

  const cart = await getOrCreateCart(db, user.id);
  const snapshot = await viewCart(db, user, {
    now,
    enforceHours,
    budgetOverride: options?.budgetOverride,
  });

  if (snapshot.items.length === 0 || !snapshot.restaurant_id) {
    throw new DomainError("CART_EMPTY", "Your cart is empty. Add dishes before previewing.", 400, {
      suggested_next_step: "Call search_restaurants, get_menu, and add_to_cart first.",
    });
  }

  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, snapshot.restaurant_id))
    .limit(1);

  if (!restaurant) {
    throw new DomainError("RESTAURANT_NOT_FOUND", "Cart restaurant no longer exists.", 404);
  }

  const availability = checkRestaurantAvailability(
    { is_open: restaurant.isOpen, open_hours: restaurant.openHours },
    { now, enforceHours },
  );
  if (!availability.accepting_orders) {
    throw new DomainError(
      availability.blocked_reason ?? "RESTAURANT_CLOSED",
      `${restaurant.name} is currently closed and cannot accept orders.`,
      409,
    );
  }

  // Re-verify every item against live diet and allergens (profile ∪ session)
  for (const item of snapshot.items) {
    const safety = evaluateDishSafety(
      { veg_type: item.veg_type, jain_friendly: item.jain_friendly, allergens: item.allergens },
      user.diet,
      user.allergens,
      cart.sessionAllergens,
    );
    if (!safety.safe) {
      throw new DomainError(
        safety.allergen_conflicts.length > 0 ? "ALLERGEN_BLOCKED" : "DIET_BLOCKED",
        `Cart item "${item.name}" (${item.dish_id}) is blocked: ${safety.blocked_reasons.join(", ")}.`,
        422,
        {
          dish_id: item.dish_id,
          blocked_reasons: safety.blocked_reasons,
          suggested_next_step: "Remove this dish with add_to_cart(dish_id, quantity=0) and preview again.",
        },
      );
    }
  }

  const cartHash = computeCartHash({
    user_id: user.id,
    cart_id: cart.id,
    restaurant_id: snapshot.restaurant_id,
    delivery_address: user.address,
    delivery_lat: user.lat,
    delivery_lng: user.lng,
    diet: user.diet,
    profile_allergens: user.allergens,
    session_allergens: cart.sessionAllergens,
    items: snapshot.items.map((item) => ({
      dish_id: item.dish_id,
      quantity: item.quantity,
      unit_price: item.unit_price,
    })),
    subtotal: snapshot.subtotal,
    delivery_fee: snapshot.delivery_fee,
    total: snapshot.total,
  });

  const confirmationId = generateConfirmationId();
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MINUTES * 60_000);
  const requiresHighValue = snapshot.total > HIGH_VALUE_ORDER_THRESHOLD_INR;

  await db.insert(orderConfirmations).values({
    id: confirmationId,
    userId: user.id,
    cartId: cart.id,
    restaurantId: snapshot.restaurant_id,
    cartHash,
    deliveryAddress: user.address,
    deliveryLat: user.lat,
    deliveryLng: user.lng,
    subtotal: snapshot.subtotal,
    deliveryFee: snapshot.delivery_fee,
    total: snapshot.total,
    requiresHighValueConfirm: requiresHighValue,
    chatSessionId: options?.chatSessionId ?? null,
    expiresAt,
    consumedAt: null,
  });

  return {
    ok: true,
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    delivery_address: user.address,
    requires_high_value_confirmation: requiresHighValue,
    budget_warning: snapshot.budget_warning,
    cart: snapshot,
  };
}

/**
 * Safety #1, #2, #4, #5, #6, #8: Atomically consumes a confirmation ID inside a Postgres
 * transaction, re-checks live DB prices, restaurant open status, diet, allergens, cart hash,
 * high-value acknowledgement (> ₹2,000), and Genie web approval gate.
 */
export async function placeOrder(
  db: Database,
  user: UserProfileSummary,
  input: { confirmation_id: string; acknowledged_total?: number },
  options: {
    channel: "mcp" | "rest" | "web";
    chatSessionId?: string | null;
    now?: Date;
    enforceHours?: boolean;
  },
): Promise<{ ok: true; order: OrderSnapshot }> {
  const now = options.now ?? new Date();
  const enforceHours = options.enforceHours ?? isEnforceHoursEnabled();

  const orderRow = await db.transaction(async (tx) => {
    // Atomic conditional UPDATE prevents race conditions / double-consumption under parallel calls.
    const [consumed] = await tx
      .update(orderConfirmations)
      .set({ consumedAt: now })
      .where(
        and(
          eq(orderConfirmations.id, input.confirmation_id),
          eq(orderConfirmations.userId, user.id),
          isNull(orderConfirmations.consumedAt),
          gt(orderConfirmations.expiresAt, now),
        ),
      )
      .returning();

    if (!consumed) {
      // Inspect why it failed to return an exact structured error code.
      const [existing] = await tx
        .select()
        .from(orderConfirmations)
        .where(
          and(
            eq(orderConfirmations.id, input.confirmation_id),
            eq(orderConfirmations.userId, user.id),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new DomainError(
          "CONFIRMATION_NOT_FOUND",
          "Confirmation id not found for this user. Call preview_order first.",
          404,
          { suggested_next_step: "Call preview_order to obtain a valid confirmation_id." },
        );
      }
      if (existing.consumedAt) {
        throw new DomainError(
          "CONFIRMATION_ALREADY_USED",
          "This confirmation id has already been used.",
          409,
          { suggested_next_step: "Call preview_order to create a new confirmation." },
        );
      }
      throw new DomainError(
        "CONFIRMATION_EXPIRED",
        "This confirmation id has expired (5 minute limit).",
        409,
        { suggested_next_step: "Call preview_order to create a fresh confirmation." },
      );
    }

    // Re-load live user profile, cart, items, dishes, and restaurant inside the transaction.
    const [liveUser] = await tx
      .select()
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    if (!liveUser) {
      throw new DomainError("UNAUTHORIZED", "User not found.", 401);
    }

    const [cart] = await tx
      .select()
      .from(carts)
      .where(and(eq(carts.id, consumed.cartId), eq(carts.userId, user.id)))
      .limit(1);
    if (!cart || !cart.restaurantId) {
      throw new DomainError(
        "CONFIRMATION_INVALIDATED",
        "Cart changed or became empty after preview. Call preview_order again.",
        409,
      );
    }

    const [restaurant] = await tx
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, cart.restaurantId))
      .limit(1);
    if (!restaurant) {
      throw new DomainError("RESTAURANT_NOT_FOUND", "Restaurant no longer exists.", 404);
    }

    const availability = checkRestaurantAvailability(
      { is_open: restaurant.isOpen, open_hours: restaurant.openHours },
      { now, enforceHours },
    );
    if (!availability.accepting_orders) {
      throw new DomainError(
        availability.blocked_reason ?? "RESTAURANT_CLOSED",
        `${restaurant.name} is currently closed and cannot accept orders.`,
        409,
      );
    }

    const liveItems = await tx
      .select({ quantity: cartItems.quantity, dish: dishes })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .where(eq(cartItems.cartId, cart.id));

    if (liveItems.length === 0) {
      throw new DomainError("CART_EMPTY", "Cart is empty. Call preview_order again.", 409);
    }

    const effectiveDiet = tightenDiet(liveUser.diet, user.diet);

    // Re-check diet & allergens (Safety #1, #2, #3)
    for (const row of liveItems) {
      if (row.dish.restaurantId !== restaurant.id) {
        throw new DomainError("CONFIRMATION_INVALIDATED", "Cart restaurant changed.", 409);
      }
      const safety = evaluateDishSafety(
        { veg_type: row.dish.vegType, jain_friendly: row.dish.jainFriendly, allergens: row.dish.allergens },
        effectiveDiet,
        liveUser.allergens,
        cart.sessionAllergens,
      );
      if (!safety.safe) {
        throw new DomainError(
          safety.allergen_conflicts.length > 0 ? "ALLERGEN_BLOCKED" : "DIET_BLOCKED",
          `Order blocked: "${row.dish.name}" (${row.dish.id}) fails current safety check (${safety.blocked_reasons.join(", ")}).`,
          422,
          {
            dish_id: row.dish.id,
            blocked_reasons: safety.blocked_reasons,
            suggested_next_step: "Remove the blocked dish and run preview_order again.",
          },
        );
      }
    }

    const deliveryFee = getDeliveryFeeInr();
    const subtotal = liveItems.reduce((sum, r) => sum + r.dish.price * r.quantity, 0);
    const total = subtotal + deliveryFee;

    const currentHash = computeCartHash({
      user_id: liveUser.id,
      cart_id: cart.id,
      restaurant_id: restaurant.id,
      delivery_address: liveUser.address,
      delivery_lat: liveUser.lat,
      delivery_lng: liveUser.lng,
      diet: effectiveDiet,
      profile_allergens: liveUser.allergens,
      session_allergens: cart.sessionAllergens,
      items: liveItems.map((r) => ({
        dish_id: r.dish.id,
        quantity: r.quantity,
        unit_price: r.dish.price,
      })),
      subtotal,
      delivery_fee: deliveryFee,
      total,
    });

    if (currentHash !== consumed.cartHash || total !== consumed.total) {
      throw new DomainError(
        "CONFIRMATION_INVALIDATED",
        "Your cart, dish prices, delivery address, or dietary profile changed after preview. Please run preview_order again.",
        409,
        { suggested_next_step: "Call preview_order and re-confirm the updated total." },
      );
    }

    // Safety #6: Genie web channel refuses place_order without explicit user approval after THIS preview.
    if (options.channel === "web") {
      if (
        !consumed.webApprovedAt ||
        !options.chatSessionId ||
        consumed.chatSessionId !== options.chatSessionId
      ) {
        throw new DomainError(
          "WEB_APPROVAL_REQUIRED",
          "Explicit user approval ('yes' or Confirm button) is required after this preview before placing the order.",
          403,
          { suggested_next_step: "Show the preview summary and wait for the user's explicit yes." },
        );
      }
      if (total > HIGH_VALUE_ORDER_THRESHOLD_INR && consumed.webHighValueAckTotal !== total) {
        throw new DomainError(
          "HIGH_VALUE_CONFIRMATION_REQUIRED",
          `Orders above ₹${HIGH_VALUE_ORDER_THRESHOLD_INR} require explicit acknowledgement of the exact total (₹${total}).`,
          428,
          { total, threshold: HIGH_VALUE_ORDER_THRESHOLD_INR },
        );
      }
    }

    // Safety #5: High-value confirmation for ALL channels (including /mcp)
    if (total > HIGH_VALUE_ORDER_THRESHOLD_INR) {
      if (input.acknowledged_total !== total) {
        throw new DomainError(
          "HIGH_VALUE_CONFIRMATION_REQUIRED",
          `Total ₹${total} exceeds ₹${HIGH_VALUE_ORDER_THRESHOLD_INR}. Re-call place_order with acknowledged_total=${total} after confirming with the user.`,
          428,
          {
            total,
            threshold: HIGH_VALUE_ORDER_THRESHOLD_INR,
            suggested_next_step: `Confirm ₹${total} with the user and call place_order(confirmation_id, acknowledged_total=${total}).`,
          },
        );
      }
    }

    const maxPrep = liveItems.reduce((max, r) => Math.max(max, r.dish.prepMinutes), 0);
    const eta = estimateDeliveryEtaMinutes(
      maxPrep,
      { lat: restaurant.lat, lng: restaurant.lng },
      { lat: liveUser.lat, lng: liveUser.lng },
    ).eta_minutes;

    const orderId = generateOrderId();
    const [insertedOrder] = await tx
      .insert(orders)
      .values({
        id: orderId,
        userId: liveUser.id,
        restaurantId: restaurant.id,
        confirmationId: consumed.id,
        status: "PLACED",
        subtotal,
        deliveryFee,
        total,
        deliveryAddress: liveUser.address,
        deliveryLat: liveUser.lat,
        deliveryLng: liveUser.lng,
        etaMinutes: eta,
        sessionAllergens: normalizeAllergens(cart.sessionAllergens),
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!insertedOrder) {
      throw new DomainError("VALIDATION_ERROR", "Failed to create order.", 500);
    }

    await tx.insert(orderItems).values(
      liveItems.map((r) => ({
        id: randomUUID(),
        orderId,
        dishId: r.dish.id,
        dishName: r.dish.name,
        unitPrice: r.dish.price,
        quantity: r.quantity,
        lineTotal: r.dish.price * r.quantity,
      })),
    );

    await tx.insert(orderEvents).values({
      orderId,
      status: "PLACED",
      note: `Order placed at ${restaurant.name} for ₹${total}.`,
      createdAt: now,
    });

    // Clear cart items and restaurant lock; reset session allergens after completed order.
    await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tx
      .update(carts)
      .set({ restaurantId: null, sessionAllergens: [], updatedAt: now })
      .where(eq(carts.id, cart.id));

    return insertedOrder;
  });

  const snapshot = await buildOrderSnapshot(db, orderRow, now);
  return { ok: true, order: snapshot };
}

/**
 * Shared server-side approval + atomic placement flow for Genie web (Safety #5 & #6).
 * Called by BOTH POST /api/chat/confirm (Confirm button) and POST /api/chat (explicit
 * approval text like "yes", "haan", "ha ji") so business rules are never duplicated.
 */
export async function confirmAndPlaceWebOrder(
  db: Database,
  user: UserProfileSummary,
  input: {
    confirmation_id: string;
    acknowledged_total?: number;
    source: "button" | "message";
  },
  options?: {
    chatSessionId?: string | null;
    now?: Date;
    enforceHours?: boolean;
  },
): Promise<{ ok: true; order: OrderSnapshot }> {
  const now = options?.now ?? new Date();

  const [preview] = await db
    .select()
    .from(orderConfirmations)
    .where(
      and(
        eq(orderConfirmations.id, input.confirmation_id),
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

  if (options?.chatSessionId && preview.chatSessionId !== options.chatSessionId) {
    throw new DomainError(
      "CONFIRMATION_NOT_FOUND",
      "Preview does not belong to this chat session. Please preview your order again.",
      409,
    );
  }

  const isHighValue = preview.total > HIGH_VALUE_ORDER_THRESHOLD_INR;
  if (isHighValue && input.acknowledged_total !== preview.total) {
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
      webApprovalSource: input.source,
      webHighValueAckTotal: isHighValue ? input.acknowledged_total : null,
    })
    .where(
      and(
        eq(orderConfirmations.id, preview.id),
        eq(orderConfirmations.userId, user.id),
        isNull(orderConfirmations.consumedAt),
      ),
    );

  return placeOrder(
    db,
    user,
    {
      confirmation_id: preview.id,
      acknowledged_total: input.acknowledged_total,
    },
    {
      channel: "web",
      chatSessionId: preview.chatSessionId,
      now,
      enforceHours: options?.enforceHours,
    },
  );
}

export async function listOrders(
  db: Database,
  user: UserProfileSummary,
  limit = 10,
  now: Date = new Date(),
): Promise<{ ok: true; orders: OrderSnapshot[] }> {
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.createdAt))
    .limit(Math.min(50, Math.max(1, limit)));

  const snapshots = await Promise.all(rows.map((row) => buildOrderSnapshot(db, row, now)));
  return { ok: true, orders: snapshots };
}

export async function trackOrder(
  db: Database,
  user: UserProfileSummary,
  orderId: string,
  now: Date = new Date(),
) {
  const [row] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, user.id)))
    .limit(1);

  if (!row) {
    throw new DomainError("ORDER_NOT_FOUND", `Order "${orderId}" was not found.`, 404);
  }

  const snapshot = await buildOrderSnapshot(db, row, now);
  const events = await db
    .select()
    .from(orderEvents)
    .where(eq(orderEvents.orderId, row.id))
    .orderBy(asc(orderEvents.createdAt));

  return {
    ok: true as const,
    order: snapshot,
    events: events.map((e) => ({
      status: e.status,
      note: e.note,
      created_at: e.createdAt.toISOString(),
    })),
  };
}

export async function cancelOrder(
  db: Database,
  user: UserProfileSummary,
  orderId: string,
  reason?: string,
  now: Date = new Date(),
): Promise<{ ok: true; order: OrderSnapshot }> {
  const [row] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, user.id)))
    .limit(1);

  if (!row) {
    throw new DomainError("ORDER_NOT_FOUND", `Order "${orderId}" was not found.`, 404);
  }

  const currentStatus = deriveOrderStatus(row, now);
  if (!CANCELLABLE_STATUSES.has(currentStatus)) {
    throw new DomainError(
      "CANNOT_CANCEL",
      `Order ${orderId} cannot be cancelled in status ${currentStatus}. Cancellation is allowed only before PREPARING.`,
      409,
      { status: currentStatus },
    );
  }

  const [updated] = await db
    .update(orders)
    .set({
      status: "CANCELLED",
      cancelledAt: now,
      updatedAt: now,
    })
    .where(and(eq(orders.id, orderId), eq(orders.userId, user.id)))
    .returning();

  await db.insert(orderEvents).values({
    orderId,
    status: "CANCELLED",
    note: reason?.trim() || "Cancelled by user.",
    createdAt: now,
  });

  if (!updated) {
    throw new DomainError("ORDER_NOT_FOUND", `Order "${orderId}" was not found.`, 404);
  }

  return { ok: true, order: await buildOrderSnapshot(db, updated, now) };
}

/**
 * Simulator endpoint helper: fast-forwards an order to its next lifecycle stage immediately
 * so demos and evaluators don't need to wait for timestamp thresholds.
 */
export async function advanceOrderStatus(
  db: Database,
  user: UserProfileSummary,
  orderId: string,
  now: Date = new Date(),
): Promise<{ ok: true; order: OrderSnapshot }> {
  const [row] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, user.id)))
    .limit(1);

  if (!row) {
    throw new DomainError("ORDER_NOT_FOUND", `Order "${orderId}" was not found.`, 404);
  }

  const currentStatus = deriveOrderStatus(row, now);
  if (currentStatus === "CANCELLED" || currentStatus === "DELIVERED") {
    throw new DomainError(
      "INVALID_ORDER_TRANSITION",
      `Order ${orderId} is already ${currentStatus} and cannot advance.`,
      409,
      { status: currentStatus },
    );
  }

  const idx = ORDER_LIFECYCLE.indexOf(currentStatus);
  const nextStatus = ORDER_LIFECYCLE[idx + 1];
  if (!nextStatus) {
    throw new DomainError("INVALID_ORDER_TRANSITION", "No next status available.", 409);
  }

  const patch: Partial<typeof orders.$inferInsert> = {
    status: nextStatus,
    updatedAt: now,
    acceptedAt:
      nextStatus === "ACCEPTED" || idx + 1 >= 1 ? (row.acceptedAt ?? now) : null,
    preparingAt:
      nextStatus === "PREPARING" || idx + 1 >= 2 ? (row.preparingAt ?? now) : null,
    outForDeliveryAt:
      nextStatus === "OUT_FOR_DELIVERY" || idx + 1 >= 3 ? (row.outForDeliveryAt ?? now) : null,
    deliveredAt: nextStatus === "DELIVERED" ? (row.deliveredAt ?? now) : null,
  };

  const [updated] = await db
    .update(orders)
    .set(patch)
    .where(and(eq(orders.id, orderId), eq(orders.userId, user.id)))
    .returning();

  await db.insert(orderEvents).values({
    orderId,
    status: nextStatus,
    note: `Simulator advanced order to ${nextStatus}.`,
    createdAt: now,
  });

  if (!updated) {
    throw new DomainError("ORDER_NOT_FOUND", `Order "${orderId}" was not found.`, 404);
  }

  return { ok: true, order: await buildOrderSnapshot(db, updated, now) };
}
