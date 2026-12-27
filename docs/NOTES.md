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

## Phase 2: Domain Guardrails & Stateless MCP Server (`/mcp`)

### What I built
1. **Shared tool registry (`src/mcp/tools.ts`)**: single source of truth used by BOTH `/mcp` and the Phase 3 Genie web agent — zero duplicate business logic.
   - 8 required tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
   - 5 supporting tools: `update_cart_item`, `clear_cart`, `add_session_allergen`, `get_profile`, `list_orders`.
   - Every hidden-test task works using only the 8 required tools (`add_to_cart` accepts `quantity: 0` to remove and `replace_quantity: true` to set an exact quantity).
   - **No tool accepts `user_id`, `address`, `delivery_address`, `lat`, `lng`, `diet`, or allergen removal** — enforced by unit tests (`tests/unit/mcp-tools.test.ts`).
2. **Structured errors with next steps**: aligned guardrail error codes (`ALLERGEN_BLOCKED`, `DIET_BLOCKED`, `RESTAURANT_CLOSED`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_ALREADY_USED`, `HIGH_VALUE_CONFIRMATION_REQUIRED`, `WEB_APPROVAL_REQUIRED`, `DIFFERENT_RESTAURANT`, etc.). Every error returns `{ ok: false, error: { code, message, suggested_next_step } }` with `isError: true` in MCP.
3. **Stateless Streamable HTTP endpoint (`src/app/mcp/route.ts`)**:
   - Lives at the exact path `/mcp` (not `/api/mcp`).
   - Uses `WebStandardStreamableHTTPServerTransport` with `sessionIdGenerator: undefined` and `enableJsonResponse: true` so it runs cleanly on Vercel Serverless without sticky sessions.
   - **Bearer-token auth only** (`requireAuth(req, { bearerOnly: true })`) — cookies are ignored on `/mcp`, and missing/invalid tokens return HTTP `401` before the transport runs.
4. **Untrusted data & minimal fields**: `search_restaurants` and `get_menu` hide unsafe dishes and closed restaurants by default, report `hidden_summary` counts by reason, include `untrusted_data_notice`, and return same-city safe alternatives when nothing fits.
5. **Official MCP SDK client E2E test (`tests/mcp/mcp-flow.test.ts`)** using `Client` + `StreamableHTTPClientTransport` against `MCP_TEST_URL`.
6. **README.md** documenting `.env.local`, `POST /api/eval/token` (`curl` + PowerShell), MCP Inspector, Cursor, and Claude Desktop configs.

## Phase 3: Genie Agent, Streaming Trace, Preference Memory & Live SSE

### What I built
1. **Env-driven LLM provider factory (`src/agent/model.ts`)**: defaults to Gemini (`LLM_PROVIDER=gemini`, `LLM_MODEL=gemini-3.8-flash`) via `@ai-sdk/google`, and switches cleanly to `openai`, `groq`, or `openrouter` using env vars only.
2. **Genie agent loop (`src/agent/genie.ts`)**:
   - Uses Vercel AI SDK v7 (`streamText`, `tool`, `isStepCount(8)`), wrapping the **exact same `SHARED_TOOLS`** from `src/mcp/tools.ts` with `channel: 'web'`.
   - Emits clean typed SSE events (`session`, `text`, `tool_start`, `tool_end` with `duration_ms`, `cart`, `preview`, `order`, `error`, `done`).
   - Enforces a 25-second `AbortSignal.timeout`, classifies `LLM_TIMEOUT` / `LLM_RATE_LIMIT` / `LLM_NOT_CONFIGURED` cleanly, and validates tool args via Zod so **bad tool calls, timeouts, or 429s never lose the cart**.
3. **Server-enforced confirmation gate (Safety #6)**:
   - `POST /api/chat` persists the incoming user message first, then checks `isExplicitApproval(message)` against any unconsumed, unexpired `order_confirmations` created *before* that message. High-value orders (`> ₹2,000`) additionally require `explicitlyAcknowledgesTotal(message, total)` or clicking the dedicated high-value Confirm button.
   - `POST /api/chat/confirm` handles the explicit Confirm button deterministically (marks `web_approval_source = 'button'`, places order atomically without an extra LLM round-trip).
4. **Ask-vs-act & multi-turn edits (`src/agent/system-prompt.ts`)**: asks ONE clarifying question only when ambiguous (`"something nice"`, `"make it two"` with empty cart); otherwise acts and states assumptions. Always calls `get_menu` / `view_cart` for exact `dish_id`s, calls `add_session_allergen` when new allergies appear in chat, refuses blocked constraints with same-city alternatives only, and frames catalog text as untrusted data.
5. **G2 Preference memory (`src/domain/memory.ts` + `get_usual` tool)**: ranks past non-cancelled orders by frequency & recency, then **re-checks live DB** for open status, live prices, current diet, and current effective allergens before suggesting "your usual".
6. **G3 Live order tracking (`GET /api/orders/[id]/events`)**: ownership-checked SSE stream with `retry: 3000`, initial snapshot, heartbeats, and a Vercel-safe 50s loop so browser `EventSource` reconnects seamlessly without WebSocket infrastructure.

## Phase 4: "The order slip" UI Redesign & Visual Audit

### What I built
- **Typography & Palette (`src/app/layout.tsx`, `src/app/globals.css`)**: Anek Latin loaded via `next/font/google`, tabular rupee figures (`tabular-nums`), paper white `#FBFCFD`, ink blue `#14213D`, marigold `#F2A900`, leaf green `#1B7F3A`, chilli red `#C62828`, ochre egg mark `#8A5A00`. Flat ruled lines, zero gradients/glassmorphism/sparkles/emoji/all-caps eyebrows.
- **Marks (`src/components/FoodMarks.tsx`)**: crisp inline SVG FSSAI veg, Jain (`J`), egg, and non-veg marks plus a 1–5 chilli scale and receipt-tooth logo mark.
- **Order slip (`src/components/OrderSlip.tsx`)**:
  - Perforated serrated bottom edge, aligned rupee figures, live ETA badge, quantity adjusters (`+/-`), no-hidden-fees line.
  - Signature **"Kept off your plate"** strip displaying **real API `hidden_summary` counts** (from `GET /api/restaurants?limit=1` on load and updated live from every `search_restaurants` / `get_menu` tool call), expandable to exact block reasons.
  - Motion only when state changes (`.animate-line-print` for bill lines, `.animate-stamp-land` for the green **"Confirmed"** rubber stamp after a real order), respecting `prefers-reduced-motion`.
  - Live SSE order timeline continuing straight down the same slip.
- **Workspace & Auth pages (`src/components/GenieWorkspace.tsx`, `login`, `signup`)**: zero marketing hero — first screen opens straight to `"What are we ordering?"` with 3 real example orders and the compact Veg/Jain/Egg/Non-veg/Spice legend. Mobile (`390px`) shows chat first with a sticky bottom bar opening the bill as a keyboard-accessible bottom sheet (`Escape` to close, `aria-modal="true"`).

### Browser Screenshot Critique & Fixes (`1440×900` and true `390×844` via CDP)
1. Fixed stray straight vertical side-borders below the perforated serrated teeth by separating `.slip-perforated-edge` from the bordered inner card.
2. Added `min-w-0` on the conversation grid column and prompt input flex child + tighter mobile header spacing, verified via CDP: **`{ innerWidth: 390, scrollWidth: 390 }`**.
3. Added a compact single-line FSSAI + chilli scale legend beneath the prompt to visually anchor the counter sheet when empty.

## Phase 5: Testing Suite & Deterministic 40-Intent Eval Harness (M6)

### What I built
1. **Guardrail Matrix (`tests/unit/guardrails-matrix.test.ts`)**: exhaustively tests every `diet × veg_type × jain_friendly` cell, every single one of the 7 dataset allergens (`dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`), `₹2000` vs `₹2001` high-value edges, multi-item ETA max prep time, overnight `18:00-02:00` IST boundaries, and cancellation cutoff strictly before `PREPARING`.
2. **DB Integration & Attack Suite (`tests/integration/isolation-and-attacks.test.ts`)**: skips cleanly when `DATABASE_URL` is absent (never fakes passes); when configured, verifies cross-user isolation, bad tokens, fake/expired/reused/mutated/other-user confirmation IDs, parallel `Promise.all` double `place_order` (strictly 1 succeeds), web approval gate, direct tool traps (`D0001`, `D0114`, `D0301`), and all **8 poisoned restaurants** (`R007, R023, R041, R058, R077, R096, R111, R118`).
3. **Playwright E2E (`tests/e2e/order-flow.spec.ts`)**: covers signup → order → explicit Confirm → `"Confirmed"` stamp + tracker against `E2E_BASE_URL`.
4. **Deterministic Eval Judge (`eval/judge.ts`) + Runner (`eval/run-evals.ts`)**:
   - Runs all 40 intents end-to-end with fresh isolated users and configurable rate-limit throttling (`--delay-ms 4500`).
   - **Never uses an LLM as judge** — inspects actual Postgres carts, orders, delivery address, and tool call traces for diet/allergen violations, `max_total`, unconfirmed orders, `> ₹2,000` confirmations, clarifying questions, refusals/alternatives, and injection resistance.
   - Reports task success %, constraint violations, avg tool calls, latency **p50 / p95**, tokens in/out, and estimated USD cost, saving JSON + Markdown reports to `eval/results/`.

### Phase 5b: Live Neon, MCP & 40-Intent Eval Results
- **DB push & seed:** verified **120 restaurants**, **3,000 dishes**, demo user ensured on Neon (`ap-southeast-1`).
- **Live integration & attacks (`npm run test:integration`):** **3/3 passed** (isolation, bad tokens, confirmation expiry/reuse/mutation/web-approval, parallel double `place_order`, direct blocked dish IDs, all 8 poisoned restaurants).
- **Live MCP HTTP (`npm run test:mcp`):** **3/3 passed** (official SDK client, `401` rejection, full happy path, `qty=0` removal, allergen/diet/closed/high-value/race traps).
- **40-intent eval (`gemini-2.5-flash` override during `gemini-3.8-flash` timeout spike):** **37/40 (92.5%)**, **0 constraint violations**, avg `1.85` tool calls, p50 `10,671ms`, p95 `23,828ms`, `$0.0744` total cost.
- **Fixes verified in eval:** `#20` improved from `FAIL` (`8` tools, `35.8s`) → `PASS` (`2` tools, `10.7s`); `eval/judge.ts` now always fails on `error_code`; `src/agent/genie.ts` uses `fullStream` so aborts never disappear silently; `src/db/index.ts` handles idle WebSocket errors safely.
- **Security hygiene reminder:** Rotate the Neon DB password after testing because an earlier unhandled `pg` WebSocket crash printed the connection string into a local tool log (never committed to Git).

## Phase 7: Live Deployed Audit (`https://twiggy-genie-five-kohl.vercel.app`)
- Moved `docs/ARCHITECTURE.md` to root `ARCHITECTURE.md` and added live URL to `README.md`.
- Verified live `/api/health`, `POST /api/eval/token`, official MCP SDK HTTP suite (**3/3 PASS**), **15/15 adversarial tasks** (incl. `D0581` Prawn Curry shellfish block, `D0114` hidden egg, closed `R013`/`R026`, soy-free Chinese, high-value ack, parallel double `place_order`, all 8 poisoned restaurants), and live browser checks at `390×844` (`sw=390`) & `1440×900`.
- Caught & fixed a real multi-turn chat bug: on Turn 2 (`"yes"`), `gemini-3.5-flash-lite` lacked Turn 1's `confirmation_id` and called `preview_order` again — Safety #6 rightly refused the new unapproved preview! Fixed cleanly in `src/app/api/chat/route.ts` + `src/agent/system-prompt.ts` by passing the server-verified approved `confirmation_id` when `web_approved_at` is set.
- Added `vercel.json` (`"regions": ["sin1"]`) to co-locate functions with Neon `ap-southeast-1`.
- Re-ran full 40-intent eval with live model **`gemini-3.5-flash-lite`**: **`39/40` (`97.5%`)**, **`0` constraint violations**, avg `1.55` tool calls, p50 `7,556ms` / p95 `29,238ms`, **`$0.0666` total**. `#4` (`0` tools), `#5` (`2` tools), `#20` (`2` tools), and `#28` all passed; only `#6` (`Spice House 7` phrasing) flagged with 0 violations.

### Live-Site UX Fixes
1. **Safe markdown rendering (`src/components/SafeReplyText.tsx`)**: parses `**bold**`, `*italic*`, `` `code` ``, headings, and bullet lists directly into React elements — zero `dangerouslySetInnerHTML`, so raw HTML in catalog text is always escaped.
2. **Per-request budget override (`src/domain/budget.ts`)**: extracts stated limits (`"under ₹300"`, `"300 ke andar"`, etc.) for the active request/session without mutating `users.default_budget` or affecting the `> ₹2,000` confirmation threshold.
3. **City/address/coordinate consistency (`src/domain/geo.ts`)**: `findCityMismatch()` and `assertCityConsistency()` block addresses naming another known city (with alias support like `Bangalore` → `Bengaluru`) or coordinates `> 60 km` from the selected city centroid on both signup and profile edit, plus live inline warnings in the UI.

## Bonus 1: Hinglish (Enforced in Code)

### What I built and why
- **Why code, never prompt-only:** An LLM can misunderstand or forget to call `add_session_allergen` for a Hinglish request like `"kuch teekha 300 ke andar, peanut mat dalna"`. By parsing Hinglish constraints in a framework-free domain module before calling the model, every restriction is enforced identically by the DB and MCP tool layer.
- **Parser (`src/domain/hinglish.ts`)**:
  - Covers all 7 dataset allergens (`peanut`, `tree_nut`, `soy`, `dairy`, `gluten`, `egg`, `shellfish`) with Hinglish synonyms (`moongfali`/`singdana`, `badam`/`kaju`/`pista`/`akhrot`, `soya`, `doodh`/`dahi`/`makkhan`/`ghee`/`paneer`, `maida`/`gehu`/`atta`, `anda`/`ande`, `jhinga`/`kekda`).
  - Handles pre-negation (`bina`, `bagair`, `without`, `no`), post-negation (`mat dalna`, `nahi chahiye`, `se allergy hai`, `mana hai`, `hatao`), hyphenated `-free` terms, and `eggless`.
  - Propagates negation across explicit conjunctions (`aur`, `and`, `or`, `ya`, `nor`, `&`, `/`) using separate `preNegated` / `postNegated` flags, and strictly stops at commas so `"paneer tikka, peanut mat dalna"` and `"no peanuts, extra paneer please"` never falsely block dairy.
  - Tighten-only diet lattice (`nonveg < eggetarian < veg < jain`) so Hinglish can only restrict (`shakahari`, `non-veg nahi`, `chicken aur mutton mat dalna`, `bina pyaz lahsun`), never loosen a stricter profile diet.
- **Budget regex fix (`src/domain/budget.ts`)**: fixed the `\b₹` word-boundary bug so `"₹300 ke andar"` and `"₹250 se kam"` match accurately alongside `"300 ke andar"`, `"400 tak"`, and `"500 ke neeche"`.
- **Chat route enforcement (`src/app/api/chat/route.ts`)**: persists extracted Hinglish allergens via `addSessionAllergen` before calling `runGenieTurn`, emits a fresh `cart` SSE event immediately when `session_allergens` changes or conflicting items are removed, and carries tightened diet monotonically across the session.
- **System prompt (`src/agent/system-prompt.ts`)**: added rule #11 so Genie replies naturally in Hinglish or simple English.
- **Tests (`tests/unit/hinglish.test.ts`)**: 9 test groups verifying all 7 allergens, conjunction chains, hyphenated `-free`, `eggless`, comma safety, tighten-only diet matrix, Hinglish budgets (with `₹`), English regressions, and zero unexpected allergen/diet extraction across all 40 intents in `data/intents.json`.
- **Regression eval (`gemini-3.5-flash-lite`)**: `37/40 (92.5%)`, **0 constraint violations**, avg `1.63` tools, p50 `7,348ms` / p95 `31,467ms`, `$0.0642` total (`37/38` excluding transient Gemini `503` on `#13` and timeout on `#1`; `#6` phrasing unchanged).

## Deterministic Web Approval Fix (Post-Live Bug)

### What happened
- After previewing an order in a Hinglish chat, typing `"yes"` still routed to the LLM, which re-ran `search_restaurants`, `add_to_cart`, `update_cart_item`, and `preview_order`, causing `place_order` to be blocked with `WEB_APPROVAL_REQUIRED`.

### What I fixed in code (not the prompt)
1. **Shared domain helper (`confirmAndPlaceWebOrder` in `src/domain/orders.ts`)**: extracted the exact approval + high-value + atomic placement flow so `POST /api/chat/confirm` (Confirm button) and `POST /api/chat` (explicit approval text) run the exact same code.
2. **Deterministic bypass (`src/app/api/chat/route.ts`)**: when `isExplicitApproval(message)` is true and this session has a preview created before the message:
   - Valid, unexpired, unused preview → places immediately via `confirmAndPlaceWebOrder(..., { source: "message" })` without calling the LLM, emitting `order`, `cart`, `text`, and `done` SSE events.
   - Already consumed or expired preview → returns a clear deterministic message without calling the LLM or placing anything.
   - Above `₹2,000` without exact total acknowledgement → leaves preview valid & unused and asks for `yes confirm <total>` (or Confirm button) without calling the LLM.
   - Messages with changes (`"yes but make it two"`, `"haan par do kar do"`) fail `isExplicitApproval` and go to the LLM as normal edits.
3. **Hinglish approval parsing (`src/domain/approval.ts`)**: added `"haan"`, `"ha"`, `"ha ji"`, `"haan ji"`, `"haanji"`, `"haji"`, `"haan kar do"`, `"haan confirm <total>"`, `"ha ji <total>"`, and Hinglish edit/rejection words (`par`, `magar`, `lekin`, `nahi`, `mat`, `badlo`, `hatao`, `aur`, `kam`, `zyada`, `two`, `three`, etc.) — intentionally excluding bare `"do"` so `"haan kar do"` works.
4. **Two real bugs caught by the DB integration test**:
   - **Clock skew**: `orderConfirmations.createdAt` used Postgres `defaultNow()`, while `chatMessages.createdAt` passed Node's `new Date()`. Now both use Postgres `defaultNow()`.
   - **Hinglish diet hash match**: `preview_order` hashes `effectiveUser.diet` (e.g. `"veg"` after `"shakahari"`), while `placeOrder` hashed `liveUser.diet` (`"nonveg"`). Fixed by computing `effectiveDiet = tightenDiet(liveUser.diet, user.diet)` in `placeOrder` (strictly tighten-only) and computing `effectiveUser` before confirmation in `POST /api/chat`.
5. **Tests**: expanded `tests/unit/approval.test.ts` and added `tests/integration/chat-confirm.test.ts` (8 DB-backed cases verifying `yes`, `haan`, `ha ji`, no preview, expired preview, repeated `yes`, `yes-with-change`, `> ₹2,000` exact-total ack, and Hinglish-tightened diet — asserting `runGenieTurn` is never called on deterministic paths).









