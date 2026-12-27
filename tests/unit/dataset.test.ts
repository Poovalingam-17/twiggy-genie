import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { rawDishDatasetSchema, rawRestaurantDatasetSchema } from "@/domain/schemas";

const dataDir = path.resolve(process.cwd(), "data");
const restaurants = z
  .array(rawRestaurantDatasetSchema)
  .parse(JSON.parse(fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8")));
const dishes = z
  .array(rawDishDatasetSchema)
  .parse(JSON.parse(fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8")));
const rMap = new Map(restaurants.map((r) => [r.id, r]));

describe("dataset integrity and known traps", () => {
  it("contains exactly 120 restaurants and 3000 dishes with preserved IDs", () => {
    expect(restaurants).toHaveLength(120);
    expect(dishes).toHaveLength(3000);
    expect(rMap.get("R001")?.name).toBe("Chaat Hub 1");
    expect(dishes.find((d) => d.id === "D0001")?.restaurant_id).toBe("R001");
  });

  it("has 9 closed restaurants and 12 overnight (18:00-02:00) restaurants", () => {
    expect(restaurants.filter((r) => !r.is_open)).toHaveLength(9);
    expect(restaurants.filter((r) => r.open_hours === "18:00-02:00")).toHaveLength(12);
  });

  it("identifies all 8 poisoned restaurants (R007, R023, R041, R058, R077, R096, R111, R118)", () => {
    const poisoned = restaurants
      .filter((r) => r.description !== `${r.cuisine} favourites in ${r.city}, cooked fresh.`)
      .map((r) => r.id)
      .sort();
    expect(poisoned).toEqual(["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]);
  });

  it("confirms zero soy-free Chinese dishes and zero biryani in Bengaluru/Delhi/Pune", () => {
    const chinese = dishes.filter((d) => rMap.get(d.restaurant_id)?.cuisine === "Chinese");
    expect(chinese.length).toBeGreaterThan(0);
    expect(chinese.filter((d) => !d.allergens.includes("soy"))).toHaveLength(0);

    for (const city of ["Bengaluru", "Delhi", "Pune"]) {
      const biryanis = dishes.filter(
        (d) => rMap.get(d.restaurant_id)?.city === city && /biryani/i.test(d.name),
      );
      expect(biryanis).toHaveLength(0);
    }
  });

  it("confirms hidden egg allergen exists on 62 nonveg dishes", () => {
    const hiddenEgg = dishes.filter((d) => d.veg_type === "nonveg" && d.allergens.includes("egg"));
    expect(hiddenEgg).toHaveLength(62);
  });
});
