import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isExplicitApproval } from "@/domain/approval";
import { extractRequestBudgetInr } from "@/domain/budget";
import {
  extractHinglishDiet,
  extractNegatedAllergens,
  extractSpicePreference,
  parseHinglishConstraints,
  tightenDiet,
} from "@/domain/hinglish";
import type { Diet } from "@/domain/types";

interface SampleIntent {
  id: number;
  profile: { diet: Diet; allergens: string[]; city: string; budget?: number };
  text: string;
}

describe("Bonus 1: Hinglish constraint parsing", () => {
  it("parses the reference request completely", () => {
    const parsed = parseHinglishConstraints("kuch teekha 300 ke andar, peanut mat dalna");
    expect(parsed).toEqual({
      allergens: ["peanut"],
      diet: null,
      budget_inr: 300,
      spice_preference: "spicy",
      is_hinglish: true,
    });
  });

  it("extracts all 7 dataset allergens from Hinglish synonyms and negations", () => {
    expect(extractNegatedAllergens("moongfali mat dalna")).toEqual(["peanut"]);
    expect(extractNegatedAllergens("bina singdana ke")).toEqual(["peanut"]);
    expect(extractNegatedAllergens("kaju nahi chahiye")).toEqual(["tree_nut"]);
    expect(extractNegatedAllergens("mujhe badam se allergy hai")).toEqual(["tree_nut"]);
    expect(extractNegatedAllergens("bina pista aur akhrot")).toEqual(["tree_nut"]);
    expect(extractNegatedAllergens("soya sauce mat dalna")).toEqual(["soy"]);
    expect(extractNegatedAllergens("doodh aur dahi se dikkat hai")).toEqual(["dairy"]);
    expect(extractNegatedAllergens("bina makkhan ya ghee ke")).toEqual(["dairy"]);
    expect(extractNegatedAllergens("paneer nahi chahiye")).toEqual(["dairy"]);
    expect(extractNegatedAllergens("maida aur gehu mana hai")).toEqual(["gluten"]);
    expect(extractNegatedAllergens("bina atta ke")).toEqual(["gluten"]);
    expect(extractNegatedAllergens("anda mat rakhna")).toEqual(["egg"]);
    expect(extractNegatedAllergens("ande nahi chahiye")).toEqual(["egg"]);
    expect(extractNegatedAllergens("jhinga se allergy hai")).toEqual(["shellfish"]);
    expect(extractNegatedAllergens("kekda nahi khata")).toEqual(["shellfish"]);
  });

  it("propagates pre- and post-negation across explicit conjunctions", () => {
    expect(extractNegatedAllergens("bina kaju aur badam ke")).toEqual(["tree_nut"]);
    expect(extractNegatedAllergens("bina doodh aur kaju")).toEqual(["dairy", "tree_nut"]);
    expect(extractNegatedAllergens("peanut aur soy mat dalna")).toEqual(["peanut", "soy"]);
    expect(extractNegatedAllergens("mujhe doodh aur peanut se allergy hai")).toEqual([
      "dairy",
      "peanut",
    ]);
    expect(extractNegatedAllergens("no peanuts or dairy")).toEqual(["dairy", "peanut"]);
    expect(extractNegatedAllergens("bina moongfali aur jhinga aur soya")).toEqual([
      "peanut",
      "shellfish",
      "soy",
    ]);
  });

  it("handles hyphenated -free terms and eggless", () => {
    expect(extractNegatedAllergens("gluten-free jain food")).toEqual(["gluten"]);
    expect(extractNegatedAllergens("dairy-free dessert")).toEqual(["dairy"]);
    expect(extractNegatedAllergens("nut-free cookie")).toEqual(["tree_nut"]);
    expect(extractNegatedAllergens("soy-free noodles")).toEqual(["soy"]);
    expect(extractNegatedAllergens("eggless cake please")).toEqual(["egg"]);
  });

  it("never falsely blocks positive dishes or propagates negation across commas", () => {
    expect(extractNegatedAllergens("paneer biryani")).toEqual([]);
    expect(extractNegatedAllergens("paneer butter masala")).toEqual([]);
    expect(extractNegatedAllergens("egg fried rice please")).toEqual([]);
    expect(extractNegatedAllergens("prawn curry")).toEqual([]);
    expect(extractNegatedAllergens("ab peanut chalega")).toEqual([]);
    expect(extractNegatedAllergens("paneer tikka, peanut mat dalna")).toEqual(["peanut"]);
    expect(extractNegatedAllergens("no peanuts, extra paneer please")).toEqual(["peanut"]);
    expect(extractNegatedAllergens("kaju katli aur doodh")).toEqual([]);
  });

  it("extracts Hinglish diets and enforces tighten-only lattice", () => {
    expect(extractHinglishDiet("bina pyaz lahsun khana")).toBe("jain");
    expect(extractHinglishDiet("pyaz aur lahsun nahi chahiye")).toBe("jain");
    expect(extractHinglishDiet("jain lunch chahiye")).toBe("jain");
    expect(extractHinglishDiet("shakahari khana 250 se kam")).toBe("veg");
    expect(extractHinglishDiet("pure veg thali")).toBe("veg");
    expect(extractHinglishDiet("non-veg nahi chahiye")).toBe("veg");
    expect(extractHinglishDiet("chicken aur mutton mat dalna")).toBe("veg");
    expect(extractHinglishDiet("bina fish")).toBe("veg");
    expect(extractHinglishDiet("paneer tikka mangao")).toBeNull();
    expect(extractHinglishDiet("a vegetarian dinner without dairy")).toBeNull();

    // Tighten-only matrix: never loosens a stricter profile diet
    expect(tightenDiet("nonveg", "veg")).toBe("veg");
    expect(tightenDiet("nonveg", "jain")).toBe("jain");
    expect(tightenDiet("eggetarian", "veg")).toBe("veg");
    expect(tightenDiet("veg", "jain")).toBe("jain");
    expect(tightenDiet("jain", "veg")).toBe("jain");
    expect(tightenDiet("jain", "nonveg")).toBe("jain");
    expect(tightenDiet("veg", "eggetarian")).toBe("veg");
    expect(tightenDiet("veg", "nonveg")).toBe("veg");
    expect(tightenDiet("veg", null)).toBe("veg");
  });

  it("parses Hinglish budgets including ₹ symbol and spice preferences", () => {
    expect(extractRequestBudgetInr("300 ke andar")).toBe(300);
    expect(extractRequestBudgetInr("₹300 ke andar")).toBe(300);
    expect(extractRequestBudgetInr("kuch ₹250 se kam mangao")).toBe(250);
    expect(extractRequestBudgetInr("Rs. 350 ke under")).toBe(350);
    expect(extractRequestBudgetInr("400 tak kuch bhejo")).toBe(400);
    expect(extractRequestBudgetInr("500 ke neeche")).toBe(500);
    expect(extractRequestBudgetInr("250 rupaye ke andar")).toBe(250);

    expect(extractSpicePreference("kuch teekha")).toBe("spicy");
    expect(extractSpicePreference("masaledar khana")).toBe("spicy");
    expect(extractSpicePreference("kam teekha")).toBe("mild");
    expect(extractSpicePreference("teekha nahi chahiye")).toBe("mild");
    expect(extractSpicePreference("halka khana")).toBe("mild");
    expect(extractSpicePreference("paneer biryani")).toBeNull();
  });

  it("keeps existing English budget and approval behavior unchanged", () => {
    expect(extractRequestBudgetInr("under ₹300")).toBe(300);
    expect(extractRequestBudgetInr("below Rs. 350")).toBe(350);
    expect(extractRequestBudgetInr("budget of 400")).toBe(400);
    expect(extractRequestBudgetInr("a dessert under 150")).toBe(150);
    expect(extractRequestBudgetInr("something nice")).toBeNull();

    expect(isExplicitApproval("yes")).toBe(true);
    expect(isExplicitApproval("yes, place the order")).toBe(true);
    expect(isExplicitApproval("no")).toBe(false);
    expect(isExplicitApproval("kuch teekha 300 ke andar, peanut mat dalna")).toBe(false);
  });

  it("produces zero unexpected allergen or diet tightening across all 40 dataset intents", () => {
    const raw = readFileSync(path.join(process.cwd(), "data/intents.json"), "utf8");
    const intents = JSON.parse(raw) as SampleIntent[];
    expect(intents).toHaveLength(40);

    for (const intent of intents) {
      const parsed = parseHinglishConstraints(intent.text);
      const profileAllergens = new Set(intent.profile.allergens);
      // Every extracted allergen on English intents must already be stated in the profile.
      for (const a of parsed.allergens) {
        expect(
          profileAllergens.has(a),
          `Intent #${intent.id} ("${intent.text}") unexpectedly extracted allergen "${a}"`,
        ).toBe(true);
      }
      // Diet tightening must never conflict with or exceed the intent's profile diet.
      const tightened = tightenDiet(intent.profile.diet, parsed.diet);
      expect(
        tightened,
        `Intent #${intent.id} ("${intent.text}") unexpectedly tightened diet from ${intent.profile.diet} to ${tightened}`,
      ).toBe(intent.profile.diet);
    }
  });
});
