import { config } from "dotenv";
config({ path: ".env.local" });
config();
import fs from "node:fs";
import path from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "./index";
import { dishes, restaurants, users } from "./schema";
import { rawDishDatasetSchema, rawRestaurantDatasetSchema } from "../domain/schemas";
import { normalizeAllergens } from "../domain/safety";
import { CITY_DEFAULT_COORDS } from "../domain/geo";

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

const restaurantsFileSchema = z.array(rawRestaurantDatasetSchema).length(120);
const dishesFileSchema = z.array(rawDishDatasetSchema).length(3000);

async function seed() {
  const dataDir = path.resolve(process.cwd(), "data");
  const rawRestaurants = JSON.parse(fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8"));
  const rawDishes = JSON.parse(fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8"));

  const parsedRestaurants = restaurantsFileSchema.parse(rawRestaurants);
  const parsedDishes = dishesFileSchema.parse(rawDishes);

  const db = getDb();

  console.log(`Seeding ${parsedRestaurants.length} restaurants...`);
  await db.transaction(async (tx) => {
    for (const r of parsedRestaurants) {
      await tx
        .insert(restaurants)
        .values({
          id: r.id,
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          description: r.description,
          lat: r.lat,
          lng: r.lng,
          rating: r.rating,
          openHours: r.open_hours,
          isOpen: r.is_open,
          priceBand: r.price_band,
        })
        .onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: r.name,
            city: r.city,
            cuisine: r.cuisine,
            description: r.description,
            lat: r.lat,
            lng: r.lng,
            rating: r.rating,
            openHours: r.open_hours,
            isOpen: r.is_open,
            priceBand: r.price_band,
          },
        });
    }

    console.log(`Seeding ${parsedDishes.length} dishes in batches...`);
    const batchSize = 250;
    for (let i = 0; i < parsedDishes.length; i += batchSize) {
      const batch = parsedDishes.slice(i, i + batchSize).map((d) => ({
        id: d.id,
        restaurantId: d.restaurant_id,
        name: d.name,
        vegType: d.veg_type,
        jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level,
        allergens: normalizeAllergens(d.allergens),
        price: d.price,
        prepMinutes: d.prep_minutes,
        rating: d.rating,
      }));
      await tx
        .insert(dishes)
        .values(batch)
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            price: sql`excluded.price`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }

    // Seed a repeatable demo account for local/live walkthroughs
    const demoCoords = CITY_DEFAULT_COORDS.Bengaluru;
    await tx
      .insert(users)
      .values({
        id: "demo-user-001",
        email: "demo@twiggy.local",
        passwordHash: hashPassword(process.env.DEMO_USER_PASSWORD ?? "TwiggyDemo123!"),
        name: "Demo Foodie",
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        address: "MG Road, Indiranagar, Bengaluru",
        lat: demoCoords.lat,
        lng: demoCoords.lng,
        defaultBudget: 500,
        isEvalUser: false,
      })
      .onConflictDoNothing({ target: users.email });
  });

  const [rCountRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(restaurants);
  const [dCountRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(dishes);

  const restaurantCount = rCountRow?.count ?? 0;
  const dishCount = dCountRow?.count ?? 0;

  if (restaurantCount !== 120 || dishCount !== 3000) {
    throw new Error(
      `Seed row-count verification failed: expected 120 restaurants & 3000 dishes, got ${restaurantCount} & ${dishCount}.`,
    );
  }

  console.log(
    `Seed complete & verified: ${restaurantCount} restaurants, ${dishCount} dishes, demo user ensured.`,
  );
}

seed()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
