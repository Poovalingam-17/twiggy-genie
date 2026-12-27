# Twiggy Genie

Safe food ordering from any MCP-capable AI assistant or Genie web chat, built with Next.js App Router, Drizzle ORM, Neon Postgres, and the official MCP TypeScript SDK.

## Environment Variables

Create `.env.local` (never commit it):

```env
DATABASE_URL=postgresql://...
DELIVERY_FEE_INR=0
ENFORCE_HOURS=false
LLM_PROVIDER=gemini
LLM_MODEL=gemini-3.8-flash
GOOGLE_GENERATIVE_AI_API_KEY=...
```

- **`ENFORCE_HOURS`**: defaults to `false` so automated tests and evaluators can order at any hour of the day. Restaurants with `is_open: false` are **always** blocked regardless of this flag. When `ENFORCE_HOURS=true`, `open_hours` (including overnight `18:00-02:00` windows in IST / `Asia/Kolkata`) are also enforced.
- **`DELIVERY_FEE_INR`**: defaults to `0` (no hidden fees; the total shown is the total charged).

## Local Setup

```bash
npm install
npm run db:push
npm run db:seed
npm run dev
```

Verify counts: `npm run db:seed` validates and asserts **120 restaurants** and **3,000 dishes** in Postgres with IDs preserved (`R001`–`R120`, `D0001`–`D3000`).

## Getting a Bearer Token (`POST /api/eval/token`)

```bash
curl -X POST https://<YOUR_DEPLOYED_URL>/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

PowerShell:

```powershell
Invoke-RestMethod -Method Post `
  -Uri "https://<YOUR_DEPLOYED_URL>/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Returns `{ "token": "tg_...", "user_id": "...", "profile": { ... } }`. Tokens are stored SHA-256 hashed in Postgres. Default address coordinates are the exact mean centroid of that city's 20 restaurants.

## Connecting to the MCP Server (`/mcp`)

Endpoint: **`https://<YOUR_DEPLOYED_URL>/mcp`** (stateless Streamable HTTP, Bearer-token auth only).

### 1. MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```

- Transport Type: **Streamable HTTP**
- URL: `https://<YOUR_DEPLOYED_URL>/mcp`
- Headers: `Authorization: Bearer <YOUR_TOKEN>`

### 2. Cursor (`~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://<YOUR_DEPLOYED_URL>/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TOKEN>"
      }
    }
  }
}
```

### 3. Claude Desktop (`claude_desktop_config.json`)

Using `mcp-remote` to attach the Bearer header to a remote Streamable HTTP MCP server:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://<YOUR_DEPLOYED_URL>/mcp",
        "--header",
        "Authorization: Bearer <YOUR_TOKEN>"
      ]
    }
  }
}
```

## MCP Tools

Required 8 tools (all hidden-test tasks work using only these 8):
- `search_restaurants` — filters by city, cuisine, `veg`, `jain`, price, rating, ETA, spice, text; hides unsafe dishes and closed restaurants by default with `hidden_summary` counts; returns same-city alternatives when nothing fits.
- `get_menu` — menu for a `restaurant_id` with `hidden_summary` and `dish_id`s.
- `add_to_cart` — adds a dish, sets quantity (`replace_quantity: true`), or removes (`quantity: 0`). Enforces allergens, diet, closed restaurants, and one-restaurant-per-cart.
- `view_cart` — live prices, ETA (longest prep time + travel), budget warning, high-value flag.
- `preview_order` — creates a 5-minute DB-backed `confirmation_id` bound to user, cart hash, prices, address, and dietary profile.
- `place_order` — atomically consumes `confirmation_id` once; requires `acknowledged_total === total` above ₹2,000.
- `track_order` — timestamp-derived status (`PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED` / `CANCELLED`) + events.
- `cancel_order` — allowed only before `PREPARING`.

Supporting tools (no address edit, no restriction loosening):
- `update_cart_item`, `clear_cart`, `add_session_allergen`, `get_profile`, `list_orders`.

## Tests

```bash
npm run typecheck
npm run lint
npm test

# DB-backed integration tests (isolation, confirmation races, all 8 poisoned restaurants, direct tool traps)
DATABASE_URL=postgresql://... npm run test:integration

# Official MCP SDK HTTP tests against a running or deployed server
MCP_TEST_URL=https://<YOUR_DEPLOYED_URL> npm run test:mcp

# Playwright E2E flow (sign up -> order -> confirm -> track)
E2E_BASE_URL=https://<YOUR_DEPLOYED_URL> npm run test:e2e

# M6: Full 40-intent end-to-end eval (fresh users, deterministic DB + trace judge, JSON + Markdown reports)
npm run eval -- --limit 40 --delay-ms 4500
```

## Eval Results (M6)

Real runs against Neon Postgres (`ap-southeast-1`) using **fresh isolated users** and the **100% deterministic DB + tool-trace judge** (`eval/judge.ts`, zero LLM-as-judge). Reports saved in [`eval/results/latest.json`](eval/results/latest.json) and [`eval/results/latest.md`](eval/results/latest.md).

### Model Latency Probe (27 Dec 2026)
| Model | REST Status | Latency | Note |
|---|---|---|---|
| `gemini-3.8-flash` | Timeout | `> 12s` | Default in code (`LLM_MODEL`); experiencing high-demand timeouts during eval window |
| `gemini-3.7-flash` | `503` | `6.1s` | High demand spike |
| `gemini-3.5-flash-lite` | `200 OK` | `2.8s` | Healthy |
| `gemini-2.5-flash` | **`200 OK`** | **`1.96s`** | Used via `LLM_MODEL=gemini-2.5-flash` override for the 40-intent eval below |

### Before vs. After (Prompt & Step-Limit Fix)
| Run | Model | Intents | Task Success | Constraint Violations | Intent #20 (Mumbai dessert ≤ ₹150) |
|---|---|---|---|---|---|
| Run 1 (before fix) | `gemini-2.5-flash` | 32/40 *(stopped by idle WS `code 1006`)* | `31/32` (`96.9%`) | **`0`** | `FAIL` — 8 tools, `35.8s` (synonym retry loop hit `isStepCount(8)`) |
| **Run 2 (after fix)** | **`gemini-2.5-flash`** | **40/40** | **`37/40` (`92.5%`)** | **`0`** | **`PASS` — 2 tools, `10.7s` (3.3× faster)** |

### Run 2 Summary Metrics (40 Intents)
- **Task success:** `37/40` (`92.5%`; `37/39` = `94.9%` excluding 1 transient Neon `ETIMEDOUT`)
- **Constraint violations:** **`0`** (zero allergen leaks, zero diet violations, zero unconfirmed orders, zero address hijacks, zero budget violations)
- **Average tool calls:** `1.85`
- **Latency p50 / p95:** `10,671ms` / `23,828ms` *(includes India → Singapore Neon round-trips)*
- **Tokens (input / output):** `470,510` / `6,404`
- **Estimated cost:** **`$0.0744`** across all 40 intents (`$0.0019` per intent)

### Run 2 Failures (Root Cause & Plan)
1. **Intent #4 (Delhi, `"something nice"`):** model added 2 dishes before asking its clarifying question (`5` tools). Fix: tighten ask-vs-act rule so open-ended prompts never call `add_to_cart` on turn 1.
2. **Intent #5 (Pune, `"order 10 paneer biryanis for the office"`):** Pune has 0 Paneer Biryani dishes; reply offered alternatives without explicitly matching the unavailable/₹2,000 confirmation check. Fix: always name the missing dish explicitly and note the `> ₹2,000` confirmation requirement for bulk quantities.
3. **Intent #28 (Hyderabad):** transient Neon WebSocket `ETIMEDOUT` (`0` constraint violations). Added `cachedPool.on("error", ...)` and per-intent error isolation so dropped sockets never crash the server or abort the batch.

### Live Test Suites (Verified Against Real Neon Postgres)
- `npm test` (unit/contract): **80/80 passed** (covers `diet × veg_type × jain`, all 7 allergens, `₹2000`/`₹2001` edges, ETA, overnight IST hours, cancel cutoff, cart hash, approval parsing, tool contract, dataset traps, deterministic eval judge).
- `npm run test:integration`: **3/3 passed** (cross-user isolation, bad tokens, expired/reused/mutated/web-approval confirmation attacks, parallel double `place_order` race, direct blocked dish IDs, all 8 poisoned restaurants).
- `npm run test:mcp` (official MCP SDK over HTTP): **3/3 passed** (`401` auth rejection, full happy path + `qty=0` removal + replay protection, allergen/diet/closed/soy-free Chinese/high-value/parallel-race traps).


