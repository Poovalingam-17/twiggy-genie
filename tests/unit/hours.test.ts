import { describe, expect, it } from "vitest";
import { checkRestaurantAvailability, isWithinOpenHours } from "@/domain/hours";

function istDate(hhmm: string): Date {
  // Build an ISO timestamp explicitly anchored to IST (+05:30)
  return new Date(`2026-12-27T${hhmm}:00+05:30`);
}

describe("hours: IST open_hours parsing", () => {
  it("handles daytime window 10:00-23:00 in IST", () => {
    expect(isWithinOpenHours("10:00-23:00", istDate("09:59"))).toBe(false);
    expect(isWithinOpenHours("10:00-23:00", istDate("10:00"))).toBe(true);
    expect(isWithinOpenHours("10:00-23:00", istDate("15:30"))).toBe(true);
    expect(isWithinOpenHours("10:00-23:00", istDate("22:59"))).toBe(true);
    expect(isWithinOpenHours("10:00-23:00", istDate("23:00"))).toBe(false);
  });

  it("handles overnight window 18:00-02:00 in IST", () => {
    expect(isWithinOpenHours("18:00-02:00", istDate("17:59"))).toBe(false);
    expect(isWithinOpenHours("18:00-02:00", istDate("18:00"))).toBe(true);
    expect(isWithinOpenHours("18:00-02:00", istDate("23:59"))).toBe(true);
    expect(isWithinOpenHours("18:00-02:00", istDate("00:00"))).toBe(true);
    expect(isWithinOpenHours("18:00-02:00", istDate("01:59"))).toBe(true);
    expect(isWithinOpenHours("18:00-02:00", istDate("02:00"))).toBe(false);
    expect(isWithinOpenHours("18:00-02:00", istDate("12:00"))).toBe(false);
  });

  it("fails closed on malformed open_hours", () => {
    expect(isWithinOpenHours("invalid", istDate("12:00"))).toBe(false);
    expect(isWithinOpenHours("25:00-02:00", istDate("01:00"))).toBe(false);
  });
});

describe("hours: restaurant availability rules", () => {
  it("always blocks when is_open is false regardless of ENFORCE_HOURS", () => {
    expect(
      checkRestaurantAvailability(
        { is_open: false, open_hours: "10:00-23:00" },
        { now: istDate("12:00"), enforceHours: false },
      ),
    ).toEqual({ accepting_orders: false, blocked_reason: "RESTAURANT_CLOSED" });
  });

  it("ignores open_hours when enforceHours is false (default)", () => {
    expect(
      checkRestaurantAvailability(
        { is_open: true, open_hours: "18:00-02:00" },
        { now: istDate("11:00"), enforceHours: false },
      ),
    ).toEqual({ accepting_orders: true, blocked_reason: null });
  });

  it("enforces open_hours when enforceHours is true", () => {
    expect(
      checkRestaurantAvailability(
        { is_open: true, open_hours: "18:00-02:00" },
        { now: istDate("11:00"), enforceHours: true },
      ),
    ).toEqual({ accepting_orders: false, blocked_reason: "OUTSIDE_OPEN_HOURS" });

    expect(
      checkRestaurantAvailability(
        { is_open: true, open_hours: "18:00-02:00" },
        { now: istDate("01:15"), enforceHours: true },
      ),
    ).toEqual({ accepting_orders: true, blocked_reason: null });
  });
});
