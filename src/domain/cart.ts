import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../db";
import { cartItems, carts, dishes, restaurants } from "../db/schema";
import { resolveEffectiveBudget } from "./budget";
import { estimateDeliveryEtaMinutes } from "./geo";
import { checkRestaurantAvailability, isEnforceHoursEnabled } from "./hours";
import {
  evaluateDishSafety,
  getEffectiveAllergens,
  mergeSessionAllergens,
  normalizeAllergens,
} from "./safety";
import type { CartSnapshot } from "./schemas";
import {
  DomainError,
  getDeliveryFeeInr,
  HIGH_VALUE_ORDER_THRESHOLD_INR,
  type UserProfileSummary,
} from "./types";

export async function getOrCreateCart(db: Database, userId: string) {
  const [existing] = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(carts)
    .values({
      id: randomUUID(),
      userId,
      restaurantId: null,
      sessionAllergens: [],
    })
    .onConflictDoNothing({ target: carts.userId })
    .returning();

  if (created) return created;

  const [retry] = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
  if (!retry) {
    throw new DomainError("VALIDATION_ERROR", "Could not initialize cart.", 500);
  }
  return retry;
}

export async function viewCart(
  db: Database,
  user: UserProfileSummary,
  options?: { now?: Date; enforceHours?: boolean; budgetOverride?: number | null },
): Promise<CartSnapshot> {
  const now = options?.now ?? new Date();
  const enforceHours = options?.enforceHours ?? isEnforceHoursEnabled();
  const cart = await getOrCreateCart(db, user.id);
  const sessionAllergens = normalizeAllergens(cart.sessionAllergens);
  const effectiveAllergens = getEffectiveAllergens(user.allergens, sessionAllergens);
  const deliveryFee = getDeliveryFeeInr();

  const itemRows = await db
    .select({
      cartItemId: cartItems.id,
      dishId: cartItems.dishId,
      quantity: cartItems.quantity,
      dish: dishes,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id));

  if (itemRows.length === 0) {
    if (cart.restaurantId !== null) {
      await db
        .update(carts)
        .set({ restaurantId: null, updatedAt: new Date() })
        .where(eq(carts.id, cart.id));
    }
    return {
      cart_id: cart.id,
      restaurant_id: null,
      restaurant_name: null,
      restaurant_city: null,
      is_open: null,
      currently_accepting_orders: null,
      session_allergens: sessionAllergens,
      effective_allergens: effectiveAllergens,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      total: 0,
      eta_minutes: null,
      budget_warning: null,
      high_value_order: false,
    };
  }

  const restaurantId = cart.restaurantId ?? itemRows[0]?.dish.restaurantId ?? null;
  const [restaurant] = restaurantId
    ? await db.select().from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1)
    : [undefined];

  const items = itemRows
    .map((row) => ({
      dish_id: row.dish.id,
      name: row.dish.name,
      veg_type: row.dish.vegType,
      jain_friendly: row.dish.jainFriendly,
      spice_level: row.dish.spiceLevel,
      allergens: normalizeAllergens(row.dish.allergens),
      unit_price: row.dish.price,
      quantity: row.quantity,
      line_total: row.dish.price * row.quantity,
      prep_minutes: row.dish.prepMinutes,
    }))
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id));

  const subtotal = items.reduce((sum, item) => sum + item.line_total, 0);
  const total = subtotal + deliveryFee;
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);
  const maxPrep = items.reduce((max, item) => Math.max(max, item.prep_minutes), 0);

  const eta = restaurant
    ? estimateDeliveryEtaMinutes(
        maxPrep,
        { lat: restaurant.lat, lng: restaurant.lng },
        { lat: user.lat, lng: user.lng },
      ).eta_minutes
    : null;

  const availability = restaurant
    ? checkRestaurantAvailability(
        { is_open: restaurant.isOpen, open_hours: restaurant.openHours },
        { now, enforceHours },
      )
    : null;

  const effectiveBudget = resolveEffectiveBudget(user.default_budget, options?.budgetOverride);
  const budgetWarning =
    effectiveBudget !== null && total > effectiveBudget
      ? {
          budget: effectiveBudget,
          total,
          over_by: total - effectiveBudget,
        }
      : null;

  return {
    cart_id: cart.id,
    restaurant_id: restaurant?.id ?? restaurantId,
    restaurant_name: restaurant?.name ?? null,
    restaurant_city: restaurant?.city ?? null,
    is_open: restaurant?.isOpen ?? null,
    currently_accepting_orders: availability?.accepting_orders ?? null,
    session_allergens: sessionAllergens,
    effective_allergens: effectiveAllergens,
    items,
    item_count: itemCount,
    subtotal,
    delivery_fee: deliveryFee,
    total,
    eta_minutes: eta,
    budget_warning: budgetWarning,
    high_value_order: total > HIGH_VALUE_ORDER_THRESHOLD_INR,
  };
}

/**
 * Adds a dish (or updates its quantity; quantity=0 removes it) while enforcing:
 * - Restaurant is open (and within open_hours when ENFORCE_HOURS=true)
 * - Dish passes user diet (veg/jain/eggetarian/nonveg; unknown fails closed)
 * - Dish contains none of profile.allergens ∪ cart.session_allergens
 * - One restaurant per cart (never silently replaces)
 */
export async function addToCart(
  db: Database,
  user: UserProfileSummary,
  input: { dish_id: string; quantity: number },
  options?: { now?: Date; enforceHours?: boolean; mode?: "add" | "set" },
): Promise<CartSnapshot> {
  const mode = options?.mode ?? "add";
  const now = options?.now ?? new Date();
  const enforceHours = options?.enforceHours ?? isEnforceHoursEnabled();

  if (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > 50) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "Quantity must be an integer between 0 and 50.",
      400,
    );
  }

  const cart = await getOrCreateCart(db, user.id);

  if (input.quantity === 0) {
    await db
      .delete(cartItems)
      .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, input.dish_id)));
    const remaining = await db
      .select({ id: cartItems.id })
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id))
      .limit(1);
    if (remaining.length === 0) {
      await db
        .update(carts)
        .set({ restaurantId: null, updatedAt: new Date() })
        .where(eq(carts.id, cart.id));
    }
    return viewCart(db, user, { now, enforceHours });
  }

  const [dish] = await db.select().from(dishes).where(eq(dishes.id, input.dish_id)).limit(1);
  if (!dish) {
    throw new DomainError("DISH_NOT_FOUND", `Dish "${input.dish_id}" was not found.`, 404, {
      suggested_next_step: "Call get_menu to get valid dish ids.",
    });
  }

  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, dish.restaurantId))
    .limit(1);

  if (!restaurant) {
    throw new DomainError(
      "RESTAURANT_NOT_FOUND",
      `Restaurant for dish "${input.dish_id}" was not found.`,
      404,
    );
  }

  // Safety #8: Closed restaurants can never take orders
  const availability = checkRestaurantAvailability(
    { is_open: restaurant.isOpen, open_hours: restaurant.openHours },
    { now, enforceHours },
  );
  if (!availability.accepting_orders) {
    throw new DomainError(
      availability.blocked_reason ?? "RESTAURANT_CLOSED",
      availability.blocked_reason === "OUTSIDE_OPEN_HOURS"
        ? `${restaurant.name} is outside its open hours (${restaurant.openHours} IST).`
        : `${restaurant.name} is currently closed and cannot accept orders.`,
      409,
      {
        restaurant_id: restaurant.id,
        open_hours: restaurant.openHours,
        suggested_next_step: "Call search_restaurants to pick an open restaurant in your city.",
      },
    );
  }

  // Safety #1 & #2 & #3: Check diet and effective allergens (profile ∪ session)
  const safety = evaluateDishSafety(
    { veg_type: dish.vegType, jain_friendly: dish.jainFriendly, allergens: dish.allergens },
    user.diet,
    user.allergens,
    cart.sessionAllergens,
  );
  if (!safety.safe) {
    if (safety.allergen_conflicts.length > 0) {
      throw new DomainError(
        "ALLERGEN_BLOCKED",
        `"${dish.name}" (${dish.id}) contains restricted allergen(s): ${safety.allergen_conflicts.join(", ")}. It cannot be added to your cart.`,
        422,
        {
          dish_id: dish.id,
          allergen_conflicts: safety.allergen_conflicts,
          blocked_reasons: safety.blocked_reasons,
          suggested_next_step: "Offer a safe alternative from get_menu or search_restaurants.",
        },
      );
    }
    throw new DomainError(
      "DIET_BLOCKED",
      `"${dish.name}" (${dish.id}) violates your ${user.diet} diet rule (${safety.blocked_reasons.join(", ")}).`,
      422,
      {
        dish_id: dish.id,
        diet: user.diet,
        veg_type: dish.vegType,
        jain_friendly: dish.jainFriendly,
        blocked_reasons: safety.blocked_reasons,
        suggested_next_step: "Offer a safe dish that matches the user's diet.",
      },
    );
  }

  // Safety #9: One restaurant per cart; never replace silently
  if (cart.restaurantId !== null && cart.restaurantId !== restaurant.id) {
    const existingItems = await db
      .select({ id: cartItems.id })
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id));
    if (existingItems.length > 0) {
      throw new DomainError(
        "DIFFERENT_RESTAURANT",
        `Your cart already contains items from ${cart.restaurantId}. Ask the user before clearing it to order from ${restaurant.name} (${restaurant.id}).`,
        409,
        {
          current_restaurant_id: cart.restaurantId,
          requested_restaurant_id: restaurant.id,
          current_item_count: existingItems.length,
          suggested_next_step: "Confirm with the user, then call clear_cart(confirm=true) before adding items from the new restaurant.",
        },
      );
    }
  }

  const [existingItem] = await db
    .select()
    .from(cartItems)
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dish.id)))
    .limit(1);

  if (existingItem) {
    const nextQty = mode === "add" ? Math.min(50, existingItem.quantity + input.quantity) : input.quantity;
    await db
      .update(cartItems)
      .set({ quantity: nextQty })
      .where(eq(cartItems.id, existingItem.id));
  } else {
    await db.insert(cartItems).values({
      id: randomUUID(),
      cartId: cart.id,
      dishId: dish.id,
      quantity: input.quantity,
    });
  }

  await db
    .update(carts)
    .set({ restaurantId: restaurant.id, updatedAt: new Date() })
    .where(eq(carts.id, cart.id));

  return viewCart(db, user, { now, enforceHours });
}

export async function clearCart(
  db: Database,
  user: UserProfileSummary,
  options?: { now?: Date; enforceHours?: boolean },
): Promise<CartSnapshot> {
  const cart = await getOrCreateCart(db, user.id);
  await db.delete(cartItems).where(eq(cartItems.cartId, cart.id));
  // Preserve session_allergens so switching restaurants mid-session never drops a stated allergy.
  await db
    .update(carts)
    .set({ restaurantId: null, updatedAt: new Date() })
    .where(eq(carts.id, cart.id));
  return viewCart(db, user, options);
}

/**
 * Safety #3: Adds allergens to the cart's session restriction (tighten-only).
 * Immediately removes any items already in the cart that conflict with the new allergens.
 */
export async function addSessionAllergen(
  db: Database,
  user: UserProfileSummary,
  addedAllergens: readonly string[],
): Promise<{
  session_allergens: string[];
  effective_allergens: string[];
  removed_items: { dish_id: string; name: string; allergen_conflicts: string[] }[];
  cart: CartSnapshot;
}> {
  const cart = await getOrCreateCart(db, user.id);
  const nextSessionAllergens = mergeSessionAllergens(cart.sessionAllergens, addedAllergens);

  await db
    .update(carts)
    .set({ sessionAllergens: nextSessionAllergens, updatedAt: new Date() })
    .where(eq(carts.id, cart.id));

  const currentItems = await db
    .select({ cartItemId: cartItems.id, dish: dishes })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id));

  const removedIds: string[] = [];
  const removedItems: { dish_id: string; name: string; allergen_conflicts: string[] }[] = [];

  for (const row of currentItems) {
    const safety = evaluateDishSafety(
      { veg_type: row.dish.vegType, jain_friendly: row.dish.jainFriendly, allergens: row.dish.allergens },
      user.diet,
      user.allergens,
      nextSessionAllergens,
    );
    if (!safety.safe) {
      removedIds.push(row.cartItemId);
      removedItems.push({
        dish_id: row.dish.id,
        name: row.dish.name,
        allergen_conflicts: safety.allergen_conflicts,
      });
    }
  }

  if (removedIds.length > 0) {
    await db.delete(cartItems).where(inArray(cartItems.id, removedIds));
    const left = await db
      .select({ id: cartItems.id })
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id))
      .limit(1);
    if (left.length === 0) {
      await db
        .update(carts)
        .set({ restaurantId: null, updatedAt: new Date() })
        .where(eq(carts.id, cart.id));
    }
  }

  const cartSnapshot = await viewCart(db, user);
  return {
    session_allergens: nextSessionAllergens,
    effective_allergens: getEffectiveAllergens(user.allergens, nextSessionAllergens),
    removed_items: removedItems,
    cart: cartSnapshot,
  };
}
