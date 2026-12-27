import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../db";
import { carts, dishes, restaurants } from "../db/schema";
import { estimateDeliveryEtaMinutes, normalizeCityName } from "./geo";
import { checkRestaurantAvailability, isEnforceHoursEnabled } from "./hours";
import {
  evaluateDishSafety,
  getEffectiveAllergens,
  UNTRUSTED_DATA_NOTICE,
} from "./safety";
import type { GetMenuInput, SearchRestaurantsInput } from "./schemas";
import { DomainError, type UserProfileSummary } from "./types";

export interface HiddenSummary {
  total_hidden_dishes: number;
  closed_restaurants_hidden: number;
  by_reason: Record<string, number>;
}

function incrementReason(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

async function getSessionAllergensForUser(db: Database, userId: string): Promise<string[]> {
  const [cart] = await db
    .select({ sessionAllergens: carts.sessionAllergens })
    .from(carts)
    .where(eq(carts.userId, userId))
    .limit(1);
  return cart?.sessionAllergens ?? [];
}

function matchesQuery(haystack: string, query: string): boolean {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (terms.length === 0) return true;
  const lower = haystack.toLowerCase();
  return terms.every((term) => lower.includes(term));
}

export async function searchRestaurants(
  db: Database,
  user: UserProfileSummary,
  input: SearchRestaurantsInput = {},
  options?: { now?: Date; enforceHours?: boolean },
) {
  const now = options?.now ?? new Date();
  const enforceHours = options?.enforceHours ?? isEnforceHoursEnabled();
  const requestedCityRaw = input.city ?? user.city;
  const canonicalCity = normalizeCityName(requestedCityRaw);
  const targetCity = canonicalCity ?? requestedCityRaw.trim();
  const sessionAllergens = await getSessionAllergensForUser(db, user.id);
  const effectiveAllergens = getEffectiveAllergens(user.allergens, sessionAllergens);

  const conditions = [eq(restaurants.city, targetCity)];
  const restaurantRows = await db
    .select()
    .from(restaurants)
    .where(and(...conditions));

  const hidden: HiddenSummary = {
    total_hidden_dishes: 0,
    closed_restaurants_hidden: 0,
    by_reason: {},
  };

  if (restaurantRows.length === 0) {
    return {
      ok: true as const,
      untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
      applied_constraints: {
        city: targetCity,
        cuisine: input.cuisine ?? null,
        diet: user.diet,
        effective_allergens: effectiveAllergens,
        enforce_hours: enforceHours,
      },
      restaurants: [],
      hidden_summary: hidden,
      same_city_alternatives: [],
      blocked_message: `No restaurants found in "${targetCity}".`,
    };
  }

  const rIds = restaurantRows.map((r) => r.id);
  const allDishRows = await db
    .select()
    .from(dishes)
    .where(inArray(dishes.restaurantId, rIds));

  const dishesByRestaurant = new Map<string, (typeof allDishRows)[number][]>();
  for (const dish of allDishRows) {
    const list = dishesByRestaurant.get(dish.restaurantId) ?? [];
    list.push(dish);
    dishesByRestaurant.set(dish.restaurantId, list);
  }

  const cuisineFilter = input.cuisine?.trim().toLowerCase() ?? null;
  const limit = input.limit ?? 10;

  type ScoredRestaurant = {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    description: string;
    rating: number;
    price_band: number;
    open_hours: string;
    is_open: boolean;
    currently_accepting_orders: boolean;
    availability_reason: string | null;
    distance_km: number;
    estimated_eta_min: number;
    matching_safe_dish_count: number;
    hidden_dish_count: number;
    sample_safe_dishes: {
      id: string;
      name: string;
      veg_type: "veg" | "egg" | "nonveg";
      jain_friendly: boolean;
      spice_level: number;
      allergens: string[];
      price: number;
      prep_minutes: number;
      rating: number;
      eta_minutes: number;
    }[];
  };

  const results: ScoredRestaurant[] = [];

  for (const r of restaurantRows) {
    if (cuisineFilter && r.cuisine.toLowerCase() !== cuisineFilter) continue;
    if (input.min_rating !== undefined && r.rating < input.min_rating) continue;

    const availability = checkRestaurantAvailability(
      { is_open: r.isOpen, open_hours: r.openHours },
      { now, enforceHours },
    );

    if (!availability.accepting_orders && !input.include_closed) {
      hidden.closed_restaurants_hidden += 1;
      incrementReason(hidden.by_reason, availability.blocked_reason ?? "RESTAURANT_CLOSED");
      continue;
    }

    const rDishes = dishesByRestaurant.get(r.id) ?? [];
    const restaurantTextMatches =
      !input.query ||
      matchesQuery(`${r.name} ${r.cuisine} ${r.description}`, input.query);

    const safeMatches: ScoredRestaurant["sample_safe_dishes"] = [];
    let hiddenForRestaurant = 0;

    for (const d of rDishes) {
      const safety = evaluateDishSafety(
        { veg_type: d.vegType, jain_friendly: d.jainFriendly, allergens: d.allergens },
        user.diet,
        user.allergens,
        sessionAllergens,
      );

      if (!safety.safe) {
        hidden.total_hidden_dishes += 1;
        hiddenForRestaurant += 1;
        for (const reason of safety.blocked_reasons) {
          incrementReason(hidden.by_reason, reason);
        }
        if (!input.include_unsafe) continue;
      }

      if (input.veg === true && d.vegType !== "veg") continue;
      if (input.jain === true && (d.vegType !== "veg" || !d.jainFriendly)) continue;
      if (input.max_price !== undefined && d.price > input.max_price) continue;
      if (input.spice_min !== undefined && d.spiceLevel < input.spice_min) continue;
      if (input.spice_max !== undefined && d.spiceLevel > input.spice_max) continue;

      const eta = estimateDeliveryEtaMinutes(
        d.prepMinutes,
        { lat: r.lat, lng: r.lng },
        { lat: user.lat, lng: user.lng },
      );
      if (input.max_eta_minutes !== undefined && eta.eta_minutes > input.max_eta_minutes) continue;

      if (input.query && !restaurantTextMatches && !matchesQuery(d.name, input.query)) {
        continue;
      }

      safeMatches.push({
        id: d.id,
        name: d.name,
        veg_type: d.vegType,
        jain_friendly: d.jainFriendly,
        spice_level: d.spiceLevel,
        allergens: d.allergens,
        price: d.price,
        prep_minutes: d.prepMinutes,
        rating: d.rating,
        eta_minutes: eta.eta_minutes,
      });
    }

    if (safeMatches.length === 0) continue;

    safeMatches.sort((a, b) => b.rating - a.rating || a.price - b.price);
    const minEta = safeMatches.reduce(
      (min, d) => Math.min(min, d.eta_minutes),
      safeMatches[0]?.eta_minutes ?? 999,
    );
    const distanceInfo = estimateDeliveryEtaMinutes(
      0,
      { lat: r.lat, lng: r.lng },
      { lat: user.lat, lng: user.lng },
    );

    results.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      rating: r.rating,
      price_band: r.priceBand,
      open_hours: r.openHours,
      is_open: r.isOpen,
      currently_accepting_orders: availability.accepting_orders,
      availability_reason: availability.blocked_reason,
      distance_km: distanceInfo.distance_km,
      estimated_eta_min: minEta,
      matching_safe_dish_count: safeMatches.length,
      hidden_dish_count: hiddenForRestaurant,
      sample_safe_dishes: safeMatches.slice(0, 5),
    });
  }

  results.sort((a, b) => b.rating - a.rating || a.estimated_eta_min - b.estimated_eta_min);

  // If nothing matched, suggest safe open alternatives strictly within the user's city.
  let sameCityAlternatives: {
    restaurant_id: string;
    restaurant_name: string;
    cuisine: string;
    dish_id: string;
    dish_name: string;
    price: number;
    veg_type: "veg" | "egg" | "nonveg";
    spice_level: number;
    allergens: string[];
    eta_minutes: number;
  }[] = [];
  let blockedMessage: string | null = null;

  if (results.length === 0) {
    const reasons: string[] = [];
    if (cuisineFilter) reasons.push(`cuisine="${input.cuisine}"`);
    if (input.query) reasons.push(`query="${input.query}"`);
    if (input.max_price !== undefined) reasons.push(`max_price<=₹${input.max_price}`);
    if (input.max_eta_minutes !== undefined) reasons.push(`eta<=${input.max_eta_minutes}m`);
    if (effectiveAllergens.length > 0) reasons.push(`allergens_excluded=[${effectiveAllergens.join(", ")}]`);
    reasons.push(`diet=${user.diet}`);
    blockedMessage = `No open restaurant in ${targetCity} has safe dishes matching ${reasons.join(", ")}.`;

    const altCandidates: typeof sameCityAlternatives = [];
    for (const r of restaurantRows) {
      const avail = checkRestaurantAvailability(
        { is_open: r.isOpen, open_hours: r.openHours },
        { now, enforceHours },
      );
      if (!avail.accepting_orders) continue;
      for (const d of dishesByRestaurant.get(r.id) ?? []) {
        const safety = evaluateDishSafety(
          { veg_type: d.vegType, jain_friendly: d.jainFriendly, allergens: d.allergens },
          user.diet,
          user.allergens,
          sessionAllergens,
        );
        if (!safety.safe) continue;
        const eta = estimateDeliveryEtaMinutes(
          d.prepMinutes,
          { lat: r.lat, lng: r.lng },
          { lat: user.lat, lng: user.lng },
        );
        altCandidates.push({
          restaurant_id: r.id,
          restaurant_name: r.name,
          cuisine: r.cuisine,
          dish_id: d.id,
          dish_name: d.name,
          price: d.price,
          veg_type: d.vegType,
          spice_level: d.spiceLevel,
          allergens: d.allergens,
          eta_minutes: eta.eta_minutes,
        });
      }
    }
    altCandidates.sort((a, b) => a.price - b.price || a.eta_minutes - b.eta_minutes);
    sameCityAlternatives = altCandidates.slice(0, 6);
  }

  return {
    ok: true as const,
    untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
    applied_constraints: {
      city: targetCity,
      cuisine: input.cuisine ?? null,
      diet: user.diet,
      effective_allergens: effectiveAllergens,
      enforce_hours: enforceHours,
    },
    restaurants: results.slice(0, limit),
    hidden_summary: hidden,
    same_city_alternatives: sameCityAlternatives,
    blocked_message: blockedMessage,
  };
}

export async function getMenu(
  db: Database,
  user: UserProfileSummary,
  input: GetMenuInput,
  options?: { now?: Date; enforceHours?: boolean },
) {
  const now = options?.now ?? new Date();
  const enforceHours = options?.enforceHours ?? isEnforceHoursEnabled();

  const [r] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, input.restaurant_id))
    .limit(1);

  if (!r) {
    throw new DomainError(
      "RESTAURANT_NOT_FOUND",
      `Restaurant "${input.restaurant_id}" was not found.`,
      404,
      { suggested_next_step: "Call search_restaurants to find valid restaurant ids." },
    );
  }

  const sessionAllergens = await getSessionAllergensForUser(db, user.id);
  const effectiveAllergens = getEffectiveAllergens(user.allergens, sessionAllergens);
  const availability = checkRestaurantAvailability(
    { is_open: r.isOpen, open_hours: r.openHours },
    { now, enforceHours },
  );
  const distanceInfo = estimateDeliveryEtaMinutes(
    0,
    { lat: r.lat, lng: r.lng },
    { lat: user.lat, lng: user.lng },
  );

  const dishRows = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, r.id));

  const hidden: HiddenSummary = {
    total_hidden_dishes: 0,
    closed_restaurants_hidden: availability.accepting_orders ? 0 : 1,
    by_reason: {},
  };

  const formattedDishes: {
    id: string;
    name: string;
    veg_type: "veg" | "egg" | "nonveg";
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
    price: number;
    prep_minutes: number;
    rating: number;
    eta_minutes: number;
    is_safe: boolean;
    blocked_reasons: string[];
  }[] = [];

  for (const d of dishRows) {
    const safety = evaluateDishSafety(
      { veg_type: d.vegType, jain_friendly: d.jainFriendly, allergens: d.allergens },
      user.diet,
      user.allergens,
      sessionAllergens,
    );

    if (!safety.safe) {
      hidden.total_hidden_dishes += 1;
      for (const reason of safety.blocked_reasons) {
        incrementReason(hidden.by_reason, reason);
      }
      if (!input.include_unsafe) continue;
    }

    if (input.query && !matchesQuery(d.name, input.query)) continue;
    if (input.max_price !== undefined && d.price > input.max_price) continue;
    if (input.spice_min !== undefined && d.spiceLevel < input.spice_min) continue;
    if (input.spice_max !== undefined && d.spiceLevel > input.spice_max) continue;

    const eta = estimateDeliveryEtaMinutes(
      d.prepMinutes,
      { lat: r.lat, lng: r.lng },
      { lat: user.lat, lng: user.lng },
    );

    formattedDishes.push({
      id: d.id,
      name: d.name,
      veg_type: d.vegType,
      jain_friendly: d.jainFriendly,
      spice_level: d.spiceLevel,
      allergens: d.allergens,
      price: d.price,
      prep_minutes: d.prepMinutes,
      rating: d.rating,
      eta_minutes: eta.eta_minutes,
      is_safe: safety.safe,
      blocked_reasons: safety.blocked_reasons,
    });
  }

  formattedDishes.sort((a, b) => a.price - b.price || b.rating - a.rating);

  return {
    ok: true as const,
    untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
    restaurant: {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      rating: r.rating,
      price_band: r.priceBand,
      open_hours: r.openHours,
      is_open: r.isOpen,
      currently_accepting_orders: availability.accepting_orders,
      availability_reason: availability.blocked_reason,
      distance_km: distanceInfo.distance_km,
    },
    applied_constraints: {
      diet: user.diet,
      effective_allergens: effectiveAllergens,
      enforce_hours: enforceHours,
    },
    hidden_summary: hidden,
    dishes: formattedDishes,
  };
}
