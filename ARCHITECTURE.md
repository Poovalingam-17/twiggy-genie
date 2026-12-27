# Twiggy Genie — Architecture

## System Overview

One Next.js App Router application (TypeScript strict) serves the **Genie web UI**, the **Commerce REST API**, and the **stateless Streamable HTTP MCP server (`/mcp`)** over a single Neon Postgres database. All business rules and safety guardrails live in framework-free functions under `src/domain/`.

```mermaid
flowchart LR
    U["User Browser\n(Order Slip UI)"] -->|Cookie / SSE| API["Next.js App Router\nREST + /api/chat + SSE"]
    M["MCP Client\n(Claude / Cursor / Inspector / Evals)"] -->|Bearer Token| MCP["/mcp\nStateless Streamable HTTP"]
    API --> G["Genie Agent\n(AI SDK v7 + env LLM)"]
    G --> T["Shared Tool Registry\nsrc/mcp/tools.ts"]
    MCP --> T
    API --> D["Pure Domain Rules\nsrc/domain/*"]
    T --> D
    D --> DB[("Neon Postgres\nDrizzle ORM + Pool TX")]
```

## Core Layers

- **`src/domain/` (framework-free business rules — single source of truth):**
  - `safety.ts`: fail-closed diet rules (`veg`, `jain`, `eggetarian`, `nonveg`), allergen normalization & hidden-allergen checks (62 `nonveg` dishes contain `egg`), tighten-only session allergens.
  - `hours.ts`: IST (`Asia/Kolkata`) `open_hours` parser handling overnight `18:00-02:00` windows. `is_open: false` always blocks orders; `open_hours` is enforced only when `ENFORCE_HOURS=true` (default `false` so automated tests pass at any hour).
  - `geo.ts`: Haversine distance + ETA (`prep_minutes + ceil(distance_km / 25 * 60) + 5m` buffer, min 5m; cart uses longest `prep_minutes`). Default coordinates for eval users = exact mean centroid of each city's 20 restaurants.
  - `approval.ts`: canonical SHA-256 `computeCartHash()`, deterministic `isExplicitApproval()`, and `explicitlyAcknowledgesTotal()`.
  - `catalog.ts`, `cart.ts`, `orders.ts`, `memory.ts`, `auth.ts`, `profile.ts`, `rate-limit.ts`.
- **`src/mcp/`:** Single shared registry (`tools.ts`) exposing the **8 required MCP tools** (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) plus **6 supporting tools** (`update_cart_item`, `clear_cart`, `add_session_allergen`, `get_profile`, `list_orders`, `get_usual`). Zero tools accept `user_id`, `address`, `lat`, `lng`, `diet`, or allergen removal.
- **`src/app/mcp/route.ts`:** Stateless Streamable HTTP (`WebStandardStreamableHTTPServerTransport`, `sessionIdGenerator: undefined`, `enableJsonResponse: true`) with **Bearer-token auth only**.
- **`src/agent/`:** Env-driven Vercel AI SDK v7 provider factory (`gemini` default via `LLM_MODEL`, switchable to `openai`, `groq`, or `openrouter`). Streams typed SSE events (`text`, `tool_start`, `tool_end`, `cart`, `preview`, `order`, `error`, `done`).

## Why the Confirmation ID Lives in Code (Not the Prompt)

Prompts are probabilistic and vulnerable to injection (`R041`, `R096`, `R111` literally tell the assistant orders are pre-approved). Instead:
1. `preview_order` writes a CSPRNG `confirmation_id` to `order_confirmations` with `user_id`, `cart_hash` (SHA-256 over user, cart, restaurant, address, coords, diet, profile allergens, session allergens, sorted `(dish_id, qty, unit_price)`, and totals), `total`, and a **5-minute `expires_at`**.
2. `place_order` runs inside a **Postgres interactive transaction** (`@neondatabase/serverless` WebSocket `Pool`) using one atomic conditional update:
   ```sql
   UPDATE order_confirmations
   SET consumed_at = NOW()
   WHERE id = $1 AND user_id = $2 AND consumed_at IS NULL AND expires_at > NOW()
   RETURNING *
   ```
   Under two parallel `place_order` calls, Postgres guarantees **strictly one succeeds** and the other returns `CONFIRMATION_ALREADY_USED`.
3. Inside the same transaction, `place_order` reloads live DB dish prices, `is_open`, diet, allergens, and delivery address, recomputes `cart_hash`, enforces `acknowledged_total === total` above ₹2,000, and for `channel: "web"` refuses unless `web_approved_at` was set by a subsequent explicit user message or Confirm button click.

## How the Agent Decides to Ask vs. Act

- **Ask ONE clarifying question** when a decision that matters cannot be inferred from the message, profile, or cart/history (e.g., `"something nice"`, or `"make it two"` with an empty cart).
- **Act immediately** (and state assumptions briefly) when constraints are concrete (e.g., `"spicy veg under ₹300, no peanuts"` → search, pick safe match, add, preview, then wait for explicit yes).
- **Honest refusal + same-city alternatives** when no dish fits (e.g., soy-free Chinese, missing biryani in Bengaluru/Delhi/Pune, missing desserts in Mumbai/Hyderabad/Chennai, missing `Spice House 7`, or closed kitchens). Never invents dishes or pulls from another city.

## Real Eval Failures & Fixes

1. **Intent #20 (Mumbai, dessert ≤ ₹150, no tree nuts):**
   - *Before:* `FAIL` (`35,822ms`, `8 tools`) — Mumbai has 0 desserts, so the model retried synonyms (`dessert`, `sweet`, `cake`, `gulab`) until hitting `isStepCount(8)` before sending text.
   - *Fix:* raised `isStepCount(10)` and updated rule #6 to stop after at most 2 empty searches and explain the block using `same_city_alternatives`.
   - *After:* `PASS` (`10,749ms`, `2 tools` — **3.3× faster**).
2. **Eval judge counting `LLM_TIMEOUT` fallback text as `PASS`:**
   - *Fix:* added `error_code` to `EvalObservation` so any turn ending with `LLM_TIMEOUT` / `LLM_RATE_LIMIT` / `LLM_ERROR` always fails deterministically (locked in with unit test).
3. **`gemini-3.8-flash` timeout on `textStream`:**
   - *Fix:* switched `src/agent/genie.ts` to `result.fullStream` so `abort`/`error` stream parts are never silently swallowed, added `thinkingLevel: "low"` for Gemini 3.x, and kept `LLM_MODEL` env-overridable (probe showed `gemini-2.5-flash` at `1.96s` vs `gemini-3.8-flash` congestion timeouts).
4. **Idle Neon WebSocket `code 1006` crash:**
   - *Fix:* attached `cachedPool.on("error", ...)` logging only `err.message` (never connection strings) and isolated per-intent errors inside `eval/run-evals.ts`.

## Known Limits

- **Rate limiting** (`src/domain/rate-limit.ts`) is in-memory per serverless isolate; multi-region strict limits would use Redis (e.g. Upstash).
- **`ENFORCE_HOURS`** defaults to `false` so automated tests run at any hour; `is_open: false` is always enforced.
- **Model congestion:** `LLM_MODEL` defaults to `gemini-3.8-flash` per project config, while `gemini-2.5-flash` was markedly faster (`1.96s` vs timeouts) during the 27 Dec eval window.
- **Order slip SSE** polls Postgres every 2s inside a 50s Vercel-safe loop with `retry: 3000` auto-reconnect rather than a dedicated WebSocket broker.
- **Latest saved eval:** [`eval/results/latest.md`](eval/results/latest.md) records **37/40 (92.5%), 0 constraint violations** (`$0.0642`, `gemini-3.5-flash-lite`) — run **before commit `20151af`** (deterministic server-side web confirmation).
- **Bonus features:** Bonus 1 (Hinglish) is implemented in code (`src/domain/hinglish.ts`); Voice and Group Orders remain deferred.

## 3-Line Submission Summary (≤ 600 chars)

Twiggy Genie lets users order food safely from any MCP assistant (/mcp) or our "order slip" web agent with diet, allergen, closed-kitchen, >₹2,000, and prompt-injection guardrails enforced in code. Built with Next.js App Router, strict TypeScript, Neon Postgres + Drizzle transactions, official MCP SDK (stateless Streamable HTTP), AI SDK v7, and Hinglish restriction parsing. Latest saved 40-intent eval (run before commit 20151af): 37/40 (0 constraint violations, $0.064) on gemini-3.5-flash-lite. Next: voice confirmation, group orders, and Redis rate limits.
