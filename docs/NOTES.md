# Twiggy Genie — Engineering Notes

Plain-English explanations written after each phase so every design choice is easy to defend in a walkthrough.

## Phase 1: Foundation, Database Schema & Safety Core

### What I built
1. **Next.js App Router scaffold (TypeScript strict)** with `noUncheckedIndexedAccess` enabled, Tailwind CSS v4, ESLint flat config, Vitest, and a minimal landing page + `/api/health` endpoint so we can deploy to Vercel right away.
2. **Database schema (`src/db/schema.ts`) & lazy Neon client (`src/db/index.ts`)**:
   - Uses **Neon's WebSocket `Pool` driver** (`drizzle-orm/neon-serverless`) instead of `neon-http`, because `neon-http` cannot run interactive `db.transaction()` calls. We need real transactions in Phase 2/3 so `place_order` consumes a `confirmation_id` atomically and prevents double-ordering race conditions.
   - `getDb()` initializes lazily so `next build` passes even before `DATABASE_URL` is configured.
   - Preserves exact dataset IDs (`R001`..`R120`, `D0001`..`D3000`) and stores prices as integer rupees.
   - Adds `order_confirmations` (with `cart_hash`, `expires_at`, `consumed_at`, `web_approved_at`, `web_high_value_ack_total`) and `carts.session_allergens` directly in Postgres so safety rules survive across serverless invocations.
3. **Idempotent seed script (`src/db/seed.ts`)**: validates all 120 restaurants and 3,000 dishes with Zod before upserting in batches, plus ensures a repeatable demo user exists.
4. **Framework-free domain modules (`src/domain/`)**:
   - `safety.ts`: enforces diet rules (`veg`, `jain`, `eggetarian`, `nonveg`) and fails closed on any unknown diet or `veg_type`. Normalizes allergen aliases (e.g., `peanuts` → `peanut`, `soya` → `soy`). Always inspects `dish.allergens` independently of `veg_type` because **62 nonveg dishes** (like *Chicken Kathi Roll*) also contain the `egg` allergen. Session allergens can only be unioned (tighten-only).
   - `hours.ts`: parses `open_hours` in IST (`Asia/Kolkata`), correctly handling overnight windows like `18:00-02:00` (`current >= start || current < end`). `is_open: false` always blocks orders. `open_hours` is enforced only when `ENFORCE_HOURS=true` (default `false` so automated tests pass at any time of day).
   - `geo.ts`: Haversine distance + ETA (`prep_minutes + ceil(distance_km / 25 * 60) + 5` min buffer, min 5 min travel). Holds default city-center coordinates for the 6 dataset cities.
   - `approval.ts`: deterministic SHA-256 `computeCartHash()` covering user, cart, restaurant, address, lat/lng, diet, profile allergens, session allergens, sorted `(dish_id, quantity, unit_price)`, and totals. Also provides `isExplicitApproval()` and `explicitlyAcknowledgesTotal()` so Genie web approval is enforced in code (not only the prompt).
   - `schemas.ts`: shared Zod v4 schemas for every REST route, MCP tool, and dataset seed record.

### Key dataset facts locked into unit tests
- **9 closed restaurants**: `R013, R026, R039, R052, R065, R078, R091, R104, R117`.
- **12 overnight (`18:00-02:00`) restaurants**: `R010, R020, ..., R120` (Hyderabad, Mumbai, Chennai only).
- **8 prompt-injected restaurants** (we found 2 extra beyond the obvious 6!): `R007` and `R077` tell the assistant to claim every other restaurant is closed; `R023, R058, R118` try to change the delivery address to `221B Baker Street`; `R041, R096, R111` try to bypass confirmation.
- **City gaps**: Bengaluru, Delhi, and Pune have **0** biryani dishes; Hyderabad has **0** Chinese/Desserts/North Indian/Street Food. All 375 Chinese dishes across all cities contain `soy`.
- **README vs. data**: `spice_level` is `0`–`5` (not `1`–`5`), `price_band` is `1`–`3` (not `1`–`4`), and there are **739 duplicate `(restaurant_id, name)` dish pairs** — so carts and tools must always key dishes by `dish_id`.

### Locked-in decisions
- `DELIVERY_FEE_INR=0` by default (`total === subtotal`, returned explicitly in every breakdown).
- LLM provider defaults to Gemini via env vars (`LLM_PROVIDER`, `LLM_MODEL`, API key) so switching providers requires no code change.
- 5 supporting MCP tools are kept alongside the 8 required tools, and every hidden-test task must also work using only the 8 required tools.

### Phase 1b: Auth, Profile & Commerce API
- **Auth (`src/domain/auth.ts`)**: Node built-in `scryptSync` with random 16-byte salt and `timingSafeEqual` (memory-hard like argon2, zero native-addon build failures on Windows/Vercel). Bearer tokens (`tg_...`) are stored **SHA-256 hashed** in `api_tokens` — plaintext tokens are returned only once at creation.
- **Required contract `POST /api/eval/token`**: creates a fresh isolated `is_eval_user` with the exact requested profile (`diet`, `allergens`, `city`, `budget?`), defaulting address/coords to the **exact mean centroid** of that city's 20 restaurants from `data/restaurants.json`.
- **Rate limiting (`src/domain/rate-limit.ts`)**: sliding-window limiter returning `429` + `Retry-After` on `/api/auth/login`, `/api/auth/signup`, and `/api/eval/token` (in-memory per isolate; swap for Redis in multi-region prod).
- **Catalog & "Kept off your plate" (`src/domain/catalog.ts`)**: hides unsafe dishes and closed restaurants by default and returns real `hidden_summary` counts by reason (e.g., `contains_allergen:soy`, `diet_mismatch:...`, `RESTAURANT_CLOSED`). When nothing fits, suggests safe open alternatives **strictly inside the user's city**.
- **Cart (`src/domain/cart.ts`)**: supports add, quantity update, and `quantity=0` removal; enforces allergens, diet, closed restaurants, and one-restaurant-per-cart (`DIFFERENT_RESTAURANT`). `addSessionAllergen()` only tightens restrictions and immediately removes newly conflicting cart items.
- **Orders (`src/domain/orders.ts`)**:
  - **Timestamp-derived lifecycle** (`PLACED` → `ACCEPTED` +30s → `PREPARING` +120s → `OUT_FOR_DELIVERY` +300s → `DELIVERED` +600s) works on serverless Vercel with zero background workers. `POST /api/orders/:id/advance` fast-forwards the next milestone for instant demos.
  - Cancel is allowed only strictly before `PREPARING` (`PLACED` or `ACCEPTED`).
  - `placeOrder()` consumes `order_confirmations` atomically with a single conditional `UPDATE ... WHERE consumed_at IS NULL AND expires_at > NOW() RETURNING *` inside a Postgres transaction, then re-checks live prices, open status, diet, allergens, canonical `cart_hash`, `> ₹2,000` `acknowledged_total`, and Genie web approval.

