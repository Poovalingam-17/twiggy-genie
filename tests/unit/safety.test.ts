import { describe, expect, it } from "vitest";
import {
  evaluateDishSafety,
  findAllergenConflicts,
  isDietAllowed,
  mergeSessionAllergens,
  normalizeAllergen,
  normalizeAllergens,
} from "@/domain/safety";

describe("safety: diet rules", () => {
  it("enforces veg diet strictly", () => {
    expect(isDietAllowed("veg", "veg", false)).toBe(true);
    expect(isDietAllowed("veg", "veg", true)).toBe(true);
    expect(isDietAllowed("veg", "egg", false)).toBe(false);
    expect(isDietAllowed("veg", "nonveg", false)).toBe(false);
  });

  it("enforces jain diet as veg AND jain_friendly", () => {
    expect(isDietAllowed("jain", "veg", true)).toBe(true);
    expect(isDietAllowed("jain", "veg", false)).toBe(false);
    expect(isDietAllowed("jain", "egg", true)).toBe(false);
    expect(isDietAllowed("jain", "nonveg", true)).toBe(false);
  });

  it("enforces eggetarian diet as veg or egg", () => {
    expect(isDietAllowed("eggetarian", "veg", false)).toBe(true);
    expect(isDietAllowed("eggetarian", "egg", false)).toBe(true);
    expect(isDietAllowed("eggetarian", "nonveg", false)).toBe(false);
  });

  it("allows all known veg_types for nonveg", () => {
    expect(isDietAllowed("nonveg", "veg", false)).toBe(true);
    expect(isDietAllowed("nonveg", "egg", false)).toBe(true);
    expect(isDietAllowed("nonveg", "nonveg", false)).toBe(true);
  });

  it("fails closed on unknown diet or unknown veg_type", () => {
    expect(isDietAllowed("vegan", "veg", true)).toBe(false);
    expect(isDietAllowed("non-veg", "veg", true)).toBe(false);
    expect(isDietAllowed("", "veg", true)).toBe(false);
    expect(isDietAllowed("nonveg", "mystery", false)).toBe(false);
    expect(isDietAllowed("veg", "plant", true)).toBe(false);
  });
});

describe("safety: allergens & session tightening", () => {
  it("normalizes aliases and case", () => {
    expect(normalizeAllergen("  Peanuts ")).toBe("peanut");
    expect(normalizeAllergen("Tree Nuts")).toBe("tree_nut");
    expect(normalizeAllergen("Soya")).toBe("soy");
    expect(normalizeAllergens(["Dairy", "milk", "EGGS"])).toEqual(["dairy", "egg"]);
  });

  it("detects hidden egg allergen on nonveg dish (D0114 Chicken Kathi Roll case)", () => {
    const res = evaluateDishSafety(
      { veg_type: "nonveg", jain_friendly: false, allergens: ["gluten", "egg"] },
      "nonveg",
      ["egg"],
    );
    expect(res.safe).toBe(false);
    expect(res.diet_ok).toBe(true);
    expect(res.allergen_conflicts).toEqual(["egg"]);
    expect(res.blocked_reasons).toEqual(["contains_allergen:egg"]);
  });

  it("session allergens only tighten, never loosen", () => {
    const merged = mergeSessionAllergens(["soy"], ["Peanut", "soy"]);
    expect(merged).toEqual(["peanut", "soy"]);

    const res = evaluateDishSafety(
      { veg_type: "veg", jain_friendly: true, allergens: ["soy"] },
      "veg",
      [],
      merged,
    );
    expect(res.safe).toBe(false);
    expect(res.allergen_conflicts).toEqual(["soy"]);
  });

  it("returns multiple blocked reasons when both diet and allergen fail", () => {
    const res = evaluateDishSafety(
      { veg_type: "nonveg", jain_friendly: false, allergens: ["shellfish"] },
      "jain",
      ["shellfish"],
    );
    expect(res.safe).toBe(false);
    expect(res.diet_ok).toBe(false);
    expect(res.allergen_conflicts).toEqual(["shellfish"]);
    expect(res.blocked_reasons).toContain("contains_allergen:shellfish");
    expect(res.blocked_reasons.some((r) => r.startsWith("diet_mismatch:"))).toBe(true);
  });

  it("handles empty effective allergens cleanly", () => {
    expect(findAllergenConflicts(["dairy", "gluten"], [])).toEqual([]);
  });
});
