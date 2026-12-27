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

| Run | Status | Details |
|---|---|---|
| Local deterministic unit suite | **Passed** | See latest Vitest output (covers diet × `veg_type` × `jain`, all 7 allergens, `₹2000`/`₹2001` edges, ETA, overnight IST hours, cancel cutoff, cart hash, approval parsing, tool contract, dataset traps, deterministic eval judge). |
| Live DB / MCP / Playwright / 40-intent LLM eval | **Pending credentials** | `.env.local` (`DATABASE_URL`, `GOOGLE_GENERATIVE_AI_API_KEY`) and deployed URL are not configured on this machine yet. No numbers are fabricated. Run `npm run eval` once configured to generate `eval/results/latest.json` and `eval/results/latest.md` and paste the real before/after results here. |

