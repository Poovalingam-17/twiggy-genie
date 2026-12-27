import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import type { Database } from "../db";
import { apiTokens, users } from "../db/schema";
import { assertCityConsistency, getDefaultCoordsForCity } from "./geo";
import { normalizeAllergens } from "./safety";
import type { EvalTokenRequest, LoginRequest, SignupRequest } from "./schemas";
import { DomainError, type UserProfileSummary } from "./types";

export const SESSION_COOKIE_NAME = "twiggy_session";
export const SESSION_TOKEN_TTL_DAYS = 14;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [salt, keyHex] = storedHash.split(":");
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, "hex");
    const derived = scryptSync(password, salt, keyBuf.length);
    return keyBuf.length === derived.length && timingSafeEqual(keyBuf, derived);
  } catch {
    return false;
  }
}

export function generateOpaqueToken(): string {
  return `tg_${randomBytes(32).toString("base64url")}`;
}

export function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

export function toProfileSummary(row: typeof users.$inferSelect): UserProfileSummary {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    diet: row.diet,
    allergens: normalizeAllergens(row.allergens),
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    default_budget: row.defaultBudget ?? null,
  };
}

export async function issueToken(
  db: Database,
  userId: string,
  label: "web" | "mcp" | "eval",
  ttlDays: number | null = SESSION_TOKEN_TTL_DAYS,
): Promise<{ token: string; expiresAt: Date | null }> {
  const token = generateOpaqueToken();
  const expiresAt = ttlDays === null ? null : new Date(Date.now() + ttlDays * 86_400_000);
  await db.insert(apiTokens).values({
    id: randomUUID(),
    userId,
    tokenHash: hashToken(token),
    label,
    expiresAt,
  });
  return { token, expiresAt };
}

export async function revokeToken(db: Database, rawToken: string): Promise<void> {
  await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(eq(apiTokens.tokenHash, hashToken(rawToken)));
}

export async function resolveUserByToken(
  db: Database,
  rawToken: string,
): Promise<UserProfileSummary | null> {
  const trimmed = rawToken.trim();
  if (!trimmed) return null;

  const now = new Date();
  const rows = await db
    .select({ user: users })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(
      and(
        eq(apiTokens.tokenHash, hashToken(trimmed)),
        isNull(apiTokens.revokedAt),
        or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now)),
      ),
    )
    .limit(1);

  const row = rows[0];
  return row ? toProfileSummary(row.user) : null;
}

export async function signupUser(
  db: Database,
  input: SignupRequest,
): Promise<{ user: UserProfileSummary; token: string; expiresAt: Date | null }> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);
  if (existing.length > 0) {
    throw new DomainError("EMAIL_TAKEN", "An account with this email already exists.", 409);
  }

  const { city, coords } = getDefaultCoordsForCity(input.city);
  const nextLat = input.lat ?? coords.lat;
  const nextLng = input.lng ?? coords.lng;
  assertCityConsistency({ city, address: input.address.trim(), lat: nextLat, lng: nextLng });

  const userId = randomUUID();
  const [inserted] = await db
    .insert(users)
    .values({
      id: userId,
      email: normalizedEmail,
      passwordHash: hashPassword(input.password),
      name: input.name.trim(),
      diet: input.diet,
      allergens: normalizeAllergens(input.allergens),
      city,
      address: input.address.trim(),
      lat: nextLat,
      lng: nextLng,
      defaultBudget: input.default_budget ?? null,
      isEvalUser: false,
    })
    .returning();

  if (!inserted) {
    throw new DomainError("VALIDATION_ERROR", "Could not create user.", 500);
  }

  const { token, expiresAt } = await issueToken(db, userId, "web", SESSION_TOKEN_TTL_DAYS);
  return { user: toProfileSummary(inserted), token, expiresAt };
}

export async function loginUser(
  db: Database,
  input: LoginRequest,
): Promise<{ user: UserProfileSummary; token: string; expiresAt: Date | null }> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const [row] = await db
    .select()
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (!row || !verifyPassword(input.password, row.passwordHash)) {
    throw new DomainError("INVALID_CREDENTIALS", "Invalid email or password.", 401);
  }

  const { token, expiresAt } = await issueToken(db, row.id, "web", SESSION_TOKEN_TTL_DAYS);
  return { user: toProfileSummary(row), token, expiresAt };
}

/**
 * Required competition contract: POST /api/eval/token
 * Creates a fresh isolated user with the requested profile and returns a bearer token.
 */
export async function createEvalUserAndToken(
  db: Database,
  input: EvalTokenRequest,
): Promise<{ token: string; user: UserProfileSummary }> {
  const { city, coords } = getDefaultCoordsForCity(input.city);
  const userId = randomUUID();
  const email = `eval-${userId}@eval.twiggy.local`;
  const [inserted] = await db
    .insert(users)
    .values({
      id: userId,
      email,
      passwordHash: hashPassword(randomBytes(24).toString("hex")),
      name: `Eval User (${city})`,
      diet: input.diet,
      allergens: normalizeAllergens(input.allergens),
      city,
      address: input.address?.trim() || `${city} Central (Default Eval Address)`,
      lat: input.lat ?? coords.lat,
      lng: input.lng ?? coords.lng,
      defaultBudget: input.budget ?? null,
      isEvalUser: true,
    })
    .returning();

  if (!inserted) {
    throw new DomainError("VALIDATION_ERROR", "Could not create eval user.", 500);
  }

  const { token } = await issueToken(db, userId, "eval", 7);
  return { token, user: toProfileSummary(inserted) };
}
