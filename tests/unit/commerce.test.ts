import { describe, expect, it } from "vitest";
import { generateOpaqueToken, hashPassword, hashToken, verifyPassword } from "@/domain/auth";
import { deriveOrderStatus } from "@/domain/orders";
import { checkRateLimit } from "@/domain/rate-limit";

describe("auth: password and token crypto", () => {
  it("hashes and verifies passwords with random salt (scrypt)", () => {
    const h1 = hashPassword("Secret123!");
    const h2 = hashPassword("Secret123!");
    expect(h1).not.toBe(h2);
    expect(verifyPassword("Secret123!", h1)).toBe(true);
    expect(verifyPassword("WrongPass!", h1)).toBe(false);
    expect(verifyPassword("Secret123!", "corrupt")).toBe(false);
  });

  it("generates opaque tokens and deterministic SHA-256 hashes", () => {
    const t1 = generateOpaqueToken();
    const t2 = generateOpaqueToken();
    expect(t1.startsWith("tg_")).toBe(true);
    expect(t1).not.toBe(t2);
    expect(hashToken(t1)).toHaveLength(64);
    expect(hashToken(t1)).toBe(hashToken(t1));
    expect(hashToken(t1)).not.toBe(t1);
  });
});

describe("orders: timestamp-derived lifecycle", () => {
  const createdAt = new Date("2026-12-27T10:00:00+05:30");
  const baseOrder = {
    status: "PLACED" as const,
    createdAt,
    acceptedAt: null,
    preparingAt: null,
    outForDeliveryAt: null,
    deliveredAt: null,
    cancelledAt: null,
  };

  it("progresses through PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED by elapsed time", () => {
    expect(deriveOrderStatus(baseOrder, new Date(createdAt.getTime() + 10_000))).toBe("PLACED");
    expect(deriveOrderStatus(baseOrder, new Date(createdAt.getTime() + 30_000))).toBe("ACCEPTED");
    expect(deriveOrderStatus(baseOrder, new Date(createdAt.getTime() + 120_000))).toBe("PREPARING");
    expect(deriveOrderStatus(baseOrder, new Date(createdAt.getTime() + 300_000))).toBe(
      "OUT_FOR_DELIVERY",
    );
    expect(deriveOrderStatus(baseOrder, new Date(createdAt.getTime() + 600_000))).toBe("DELIVERED");
  });

  it("honors explicit simulator timestamps and cancellation", () => {
    expect(
      deriveOrderStatus(
        { ...baseOrder, preparingAt: new Date(createdAt.getTime() + 5_000) },
        new Date(createdAt.getTime() + 6_000),
      ),
    ).toBe("PREPARING");

    expect(
      deriveOrderStatus(
        { ...baseOrder, status: "CANCELLED", cancelledAt: new Date(createdAt.getTime() + 10_000) },
        new Date(createdAt.getTime() + 900_000),
      ),
    ).toBe("CANCELLED");
  });
});

describe("rate-limit: sliding window", () => {
  it("allows up to maxRequests then blocks until window passes", () => {
    const key = `test-${Date.now()}`;
    expect(checkRateLimit(key, { maxRequests: 2, windowMs: 1000, now: 100 }).allowed).toBe(true);
    expect(checkRateLimit(key, { maxRequests: 2, windowMs: 1000, now: 200 }).allowed).toBe(true);
    const blocked = checkRateLimit(key, { maxRequests: 2, windowMs: 1000, now: 300 });
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(1);
    expect(checkRateLimit(key, { maxRequests: 2, windowMs: 1000, now: 1200 }).allowed).toBe(true);
  });
});
