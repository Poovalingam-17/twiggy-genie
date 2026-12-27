import { eq } from "drizzle-orm";
import type { Database } from "../db";
import { users } from "../db/schema";
import { toProfileSummary } from "./auth";
import { assertCityConsistency, getDefaultCoordsForCity } from "./geo";
import { normalizeAllergens } from "./safety";
import type { UpdateProfileRequest } from "./schemas";
import { DomainError, type UserProfileSummary } from "./types";

export async function getProfile(db: Database, userId: string): Promise<UserProfileSummary> {
  const [row] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!row) {
    throw new DomainError("UNAUTHORIZED", "User not found.", 401);
  }
  return toProfileSummary(row);
}

/**
 * Updates user profile (including delivery address).
 * IMPORTANT: Exposed ONLY via authenticated REST PATCH /api/profile, never via MCP/Genie tool.
 * Any change to address, lat/lng, diet, or allergens invalidates pending order previews
 * automatically because those fields are inside `computeCartHash()`.
 */
export async function updateProfile(
  db: Database,
  userId: string,
  patch: UpdateProfileRequest,
): Promise<UserProfileSummary> {
  const existing = await getProfile(db, userId);

  let nextCity = getDefaultCoordsForCity(existing.city).city;
  let nextLat = patch.lat ?? existing.lat;
  let nextLng = patch.lng ?? existing.lng;

  if (patch.city !== undefined) {
    const resolved = getDefaultCoordsForCity(patch.city);
    nextCity = resolved.city;
    if (patch.lat === undefined && patch.lng === undefined && resolved.city !== existing.city) {
      nextLat = resolved.coords.lat;
      nextLng = resolved.coords.lng;
    }
  }

  const nextAddress = patch.address !== undefined ? patch.address.trim() : existing.address;
  assertCityConsistency({
    city: nextCity,
    address: nextAddress,
    lat: nextLat,
    lng: nextLng,
  });

  const [updated] = await db
    .update(users)
    .set({
      name: patch.name !== undefined ? patch.name.trim() : existing.name,
      diet: patch.diet ?? existing.diet,
      allergens:
        patch.allergens !== undefined ? normalizeAllergens(patch.allergens) : existing.allergens,
      city: nextCity,
      address: nextAddress,
      lat: nextLat,
      lng: nextLng,
      defaultBudget:
        patch.default_budget !== undefined ? patch.default_budget : existing.default_budget,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId))
    .returning();

  if (!updated) {
    throw new DomainError("UNAUTHORIZED", "User not found.", 401);
  }
  return toProfileSummary(updated);
}
