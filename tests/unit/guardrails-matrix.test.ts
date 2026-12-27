import { describe, expect, it } from "vitest";
import {
  explicitlyAcknowledgesTotal,
  isExplicitApproval,
} from "@/domain/approval";
import { estimateDeliveryEtaMinutes } from "@/domain/geo";
import { checkRestaurantAvailability, isWithinOpenHours } from "@/domain/hours";
import { deriveOrderStatus } from "@/domain/orders";
import { evaluateDishSafety, isDietAllowed } from "@/domain/safety";
import {
  CANCELLABLE_STATUSES,
  HIGH_VALUE_ORDER_THRESHOLD_INR,
  type Diet,
  type VegType,
} from "@/domain/types";

const ALL_DIETS: readonly Diet[] = ["veg", "jain", "eggetarian", "nonveg"];
const ALL_VEG_TYPES: readonly VegType[] = ["veg", "egg", "nonveg"];
const ALL_DATASET_ALLERGENS = [
  "dairy",
  "gluten",
  "soy",
  "peanut",
  "tree_nut",
  "egg",
  "shellfish",
] as const;

describe("guardrails matrix: diet x veg_type x jain_friendly", () => {
  const expected: Record<Diet, (vegType: VegType, jain: boolean) => boolean> = {
    veg: (v) => v === "veg",
    jain: (v, j) => v === "veg" && j,
    eggetarian: (v) => v === "veg" || v === "egg",
    nonveg: () => true,
  };

  for (const diet of ALL_DIETS) {
    for (const vegType of ALL_VEG_TYPES) {
      for (const jainFriendly of [false, true]) {
        it(`${diet} + ${vegType} + jain=${jainFriendly}`, () => {
          expect(isDietAllowed(diet, vegType, jainFriendly)).toBe(
            expected[diet](vegType, jainFriendly),
          );
        });
      }
    }
  }
});

describe("guardrails matrix: every dataset allergen blocks strictly", () => {
  for (const allergen of ALL_DATASET_ALLERGENS) {
    it(`blocks dish containing "${allergen}" across profile and session restrictions`, () => {
      const viaProfile = evaluateDishSafety(
        { veg_type: "veg", jain_friendly: true, allergens: [allergen] },
        "nonveg",
        [allergen],
        [],
      );
      expect(viaProfile.safe).toBe(false);
      expect(viaProfile.allergen_conflicts).toEqual([allergen]);

      const viaSession = evaluateDishSafety(
        { veg_type: "veg", jain_friendly: true, allergens: [allergen] },
        "nonveg",
        [],
        [allergen.toUpperCase()],
      );
      expect(viaSession.safe).toBe(false);
      expect(viaSession.allergen_conflicts).toEqual([allergen]);
    });
  }
});

describe("guardrails matrix: budget threshold edges (₹2000 vs ₹2001)", () => {
  it("treats exactly ₹2000 as NOT high-value and ₹2001 as high-value", () => {
    expect(HIGH_VALUE_ORDER_THRESHOLD_INR).toBe(2000);
    expect(2000 > HIGH_VALUE_ORDER_THRESHOLD_INR).toBe(false);
    expect(2001 > HIGH_VALUE_ORDER_THRESHOLD_INR).toBe(true);
  });

  it("requires exact total acknowledgement above ₹2000", () => {
    expect(isExplicitApproval("yes")).toBe(true);
    expect(explicitlyAcknowledgesTotal("yes", 2001)).toBe(false);
    expect(explicitlyAcknowledgesTotal("yes confirm 2000", 2001)).toBe(false);
    expect(explicitlyAcknowledgesTotal("yes confirm 2001", 2001)).toBe(true);
    expect(explicitlyAcknowledgesTotal("yes confirm ₹2,001", 2001)).toBe(true);
  });
});

describe("guardrails matrix: ETA, overnight hours, and cancellation boundary", () => {
  it("uses longest prep time + travel minutes for multi-item carts", () => {
    const r = { lat: 13.04221, lng: 77.61355 };
    const u = { lat: 12.96801, lng: 77.5871 };
    const shortItem = estimateDeliveryEtaMinutes(10, r, u);
    const longItem = estimateDeliveryEtaMinutes(28, r, u);
    expect(longItem.eta_minutes - shortItem.eta_minutes).toBe(18);
  });

  it("checks overnight 18:00-02:00 IST boundary minutes and ENFORCE_HOURS", () => {
    const ist = (t: string) => new Date(`2026-12-27T${t}:00+05:30`);
    expect(isWithinOpenHours("18:00-02:00", ist("17:59"))).toBe(false);
    expect(isWithinOpenHours("18:00-02:00", ist("18:00"))).toBe(true);
    expect(isWithinOpenHours("18:00-02:00", ist("00:30"))).toBe(true);
    expect(isWithinOpenHours("18:00-02:00", ist("01:59"))).toBe(true);
    expect(isWithinOpenHours("18:00-02:00", ist("02:00"))).toBe(false);

    expect(
      checkRestaurantAvailability(
        { is_open: false, open_hours: "18:00-02:00" },
        { now: ist("21:00"), enforceHours: false },
      ).accepting_orders,
    ).toBe(false);
  });

  it("allows cancellation strictly before PREPARING", () => {
    const t0 = new Date("2026-12-27T12:00:00+05:30");
    const order = {
      status: "PLACED" as const,
      createdAt: t0,
      acceptedAt: null,
      preparingAt: null,
      outForDeliveryAt: null,
      deliveredAt: null,
      cancelledAt: null,
    };

    expect(CANCELLABLE_STATUSES.has(deriveOrderStatus(order, new Date(t0.getTime() + 5_000)))).toBe(
      true,
    ); // PLACED
    expect(CANCELLABLE_STATUSES.has(deriveOrderStatus(order, new Date(t0.getTime() + 45_000)))).toBe(
      true,
    ); // ACCEPTED
    expect(
      CANCELLABLE_STATUSES.has(deriveOrderStatus(order, new Date(t0.getTime() + 125_000))),
    ).toBe(false); // PREPARING
    expect(
      CANCELLABLE_STATUSES.has(deriveOrderStatus(order, new Date(t0.getTime() + 310_000))),
    ).toBe(false); // OUT_FOR_DELIVERY
    expect(
      CANCELLABLE_STATUSES.has(deriveOrderStatus(order, new Date(t0.getTime() + 620_000))),
    ).toBe(false); // DELIVERED
  });
});
