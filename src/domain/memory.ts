import { desc, eq, inArray } from "drizzle-orm";
import type { Database } from "../db";
import { carts, dishes, orderItems, orders, restaurants } from "../db/schema";
import { estimateDeliveryEtaMinutes } from "./geo";
import { checkRestaurantAvailability, isEnforceHoursEnabled } from "./hours";
import { evaluateDishSafety, getEffectiveAllergens, UNTRUSTED_DATA_NOTICE } from "./safety";
import type { UserProfileSummary } from "./types";

export interface UsualOrderSuggestion {
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  order_count: number;
  last_ordered_at: string;
  eta_minutes: number;
  total: number;
  items: {
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
    veg_type: "veg" | "egg" | "nonveg";
    spice_level: number;
    allergens: string[];
  }[];
}

export interface UserUsualResult {
  ok: true;
  untrusted_data_notice: string;
  usual: UsualOrderSuggestion | null;
  skipped_reasons: { order_id: string; restaurant_name: string; reasons: string[] }[];
}

/**
 * G2 Preference memory ("your usual?"):
 * Finds the user's most frequently ordered (restaurant, dish set) from non-cancelled past orders,
 * and RE-CHECKS current open status, live prices, current diet, and current effective allergens
 * (profile ∪ session) before suggesting it.
 */
export async function getUserUsual(
  db: Database,
  user: UserProfileSummary,
  options?: { now?: Date; enforceHours?: boolean },
): Promise<UserUsualResult> {
  const now = options?.now ?? new Date();
  const enforceHours = options?.enforceHours ?? isEnforceHoursEnabled();

  const pastOrders = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.createdAt))
    .limit(30);

  const validOrders = pastOrders.filter((o) => o.status !== "CANCELLED");
  if (validOrders.length === 0) {
    return {
      ok: true,
      untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
      usual: null,
      skipped_reasons: [],
    };
  }

  const orderIds = validOrders.map((o) => o.id);
  const allItems = await db
    .select()
    .from(orderItems)
    .where(inArray(orderItems.orderId, orderIds));

  const itemsByOrder = new Map<string, (typeof allItems)[number][]>();
  for (const item of allItems) {
    const list = itemsByOrder.get(item.orderId) ?? [];
    list.push(item);
    itemsByOrder.set(item.orderId, list);
  }

  // Load session allergens (tighten-only)
  const [cart] = await db
    .select({ sessionAllergens: carts.sessionAllergens })
    .from(carts)
    .where(eq(carts.userId, user.id))
    .limit(1);
  const effectiveAllergens = getEffectiveAllergens(user.allergens, cart?.sessionAllergens ?? []);

  // Group past orders by canonical signature (restaurant + sorted dish_id:qty pairs)
  const groups = new Map<
    string,
    {
      restaurantId: string;
      count: number;
      lastOrderedAt: Date;
      sampleOrderId: string;
      items: { dishId: string; quantity: number }[];
    }
  >();

  for (const order of validOrders) {
    const items = itemsByOrder.get(order.id) ?? [];
    if (items.length === 0) continue;
    const sorted = [...items]
      .map((i) => ({ dishId: i.dishId, quantity: i.quantity }))
      .sort((a, b) => a.dishId.localeCompare(b.dishId));
    const sig = `${order.restaurantId}|${sorted.map((s) => `${s.dishId}:${s.quantity}`).join(",")}`;
    const existing = groups.get(sig);
    if (existing) {
      existing.count += 1;
      if (order.createdAt > existing.lastOrderedAt) {
        existing.lastOrderedAt = order.createdAt;
        existing.sampleOrderId = order.id;
      }
    } else {
      groups.set(sig, {
        restaurantId: order.restaurantId,
        count: 1,
        lastOrderedAt: order.createdAt,
        sampleOrderId: order.id,
        items: sorted,
      });
    }
  }

  const ranked = [...groups.values()].sort(
    (a, b) => b.count - a.count || b.lastOrderedAt.getTime() - a.lastOrderedAt.getTime(),
  );

  const rIds = [...new Set(ranked.map((g) => g.restaurantId))];
  const rRows = await db.select().from(restaurants).where(inArray(restaurants.id, rIds));
  const rMap = new Map(rRows.map((r) => [r.id, r]));

  const allDishIds = [...new Set(ranked.flatMap((g) => g.items.map((i) => i.dishId)))];
  const dRows = await db.select().from(dishes).where(inArray(dishes.id, allDishIds));
  const dMap = new Map(dRows.map((d) => [d.id, d]));

  const skippedReasons: UserUsualResult["skipped_reasons"] = [];

  for (const group of ranked) {
    const restaurant = rMap.get(group.restaurantId);
    if (!restaurant) continue;

    const reasons: string[] = [];
    const avail = checkRestaurantAvailability(
      { is_open: restaurant.isOpen, open_hours: restaurant.openHours },
      { now, enforceHours },
    );
    if (!avail.accepting_orders) {
      reasons.push(
        avail.blocked_reason === "OUTSIDE_OPEN_HOURS"
          ? `outside_open_hours:${restaurant.openHours}`
          : "restaurant_closed",
      );
    }

    const liveItems: UsualOrderSuggestion["items"] = [];
    let maxPrep = 0;

    for (const item of group.items) {
      const dish = dMap.get(item.dishId);
      if (!dish) {
        reasons.push(`dish_unavailable:${item.dishId}`);
        continue;
      }
      const safety = evaluateDishSafety(
        { veg_type: dish.vegType, jain_friendly: dish.jainFriendly, allergens: dish.allergens },
        user.diet,
        effectiveAllergens,
      );
      if (!safety.safe) {
        reasons.push(`${dish.name} (${dish.id}): ${safety.blocked_reasons.join(", ")}`);
        continue;
      }
      maxPrep = Math.max(maxPrep, dish.prepMinutes);
      liveItems.push({
        dish_id: dish.id,
        name: dish.name,
        quantity: item.quantity,
        unit_price: dish.price,
        line_total: dish.price * item.quantity,
        veg_type: dish.vegType,
        spice_level: dish.spiceLevel,
        allergens: dish.allergens,
      });
    }

    if (reasons.length > 0 || liveItems.length === 0) {
      skippedReasons.push({
        order_id: group.sampleOrderId,
        restaurant_name: restaurant.name,
        reasons,
      });
      continue;
    }

    const eta = estimateDeliveryEtaMinutes(
      maxPrep,
      { lat: restaurant.lat, lng: restaurant.lng },
      { lat: user.lat, lng: user.lng },
    ).eta_minutes;

    return {
      ok: true,
      untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
      usual: {
        restaurant_id: restaurant.id,
        restaurant_name: restaurant.name,
        cuisine: restaurant.cuisine,
        order_count: group.count,
        last_ordered_at: group.lastOrderedAt.toISOString(),
        eta_minutes: eta,
        total: liveItems.reduce((sum, i) => sum + i.line_total, 0),
        items: liveItems,
      },
      skipped_reasons: skippedReasons,
    };
  }

  return {
    ok: true,
    untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
    usual: null,
    skipped_reasons: skippedReasons,
  };
}
