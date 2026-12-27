import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import { REQUIRED_TOOL_NAMES } from "@/mcp/tools";

const BASE_URL = process.env.MCP_TEST_URL?.replace(/\/$/, "");
const describeLive = BASE_URL ? describe : describe.skip;

interface EvalTokenResponse {
  token: string;
  user_id: string;
  profile: {
    diet: string;
    allergens: string[];
    city: string;
    address: string;
  };
}

async function createEvalToken(profile: {
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  city: string;
  budget?: number;
}): Promise<EvalTokenResponse> {
  const res = await fetch(`${BASE_URL}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as EvalTokenResponse;
}

async function connectMcp(token: string): Promise<{
  client: Client;
  transport: StreamableHTTPClientTransport;
}> {
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  const client = new Client({ name: "twiggy-mcp-test-client", version: "1.0.0" });
  await client.connect(transport);
  return { client, transport };
}

function parseToolJson(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const content = result.content as { type: string; text?: string }[];
  const text = content.find((c) => c.type === "text")?.text ?? "{}";
  return JSON.parse(text) as Record<string, unknown>;
}

describeLive(`MCP E2E over HTTP (${BASE_URL ?? "skipped"})`, () => {
  it("rejects missing and invalid bearer tokens with 401", async () => {
    const noAuth = await fetch(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(noAuth.status).toBe(401);

    const badAuth = await fetch(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tg_invalid_token_value",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(badAuth.status).toBe(401);
  });

  it("lists all 8 required tools and runs the full happy-path flow", async () => {
    const evalUser = await createEvalToken({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 1000,
    });
    const { client, transport } = await connectMcp(evalUser.token);

    try {
      const listed = await client.listTools();
      const names = new Set(listed.tools.map((t) => t.name));
      for (const reqTool of REQUIRED_TOOL_NAMES) {
        expect(names.has(reqTool)).toBe(true);
      }

      // Search & verify untrusted notice + hidden_summary
      const searchRes = parseToolJson(
        await client.callTool({ name: "search_restaurants", arguments: { city: "Bengaluru" } }),
      );
      expect(searchRes.ok).toBe(true);
      expect(typeof searchRes.untrusted_data_notice).toBe("string");
      expect(searchRes.hidden_summary).toBeDefined();

      // Get menu on R001
      const menuRes = parseToolJson(
        await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R001" } }),
      );
      expect(menuRes.ok).toBe(true);
      expect((menuRes.restaurant as { id: string }).id).toBe("R001");

      // Add D0001, adjust qty, remove with qty=0, re-add
      const add1 = parseToolJson(
        await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } }),
      );
      expect(add1.ok).toBe(true);
      expect((add1.cart as { item_count: number }).item_count).toBe(1);

      const qtySet = parseToolJson(
        await client.callTool({
          name: "add_to_cart",
          arguments: { dish_id: "D0001", quantity: 2, replace_quantity: true },
        }),
      );
      expect((qtySet.cart as { item_count: number }).item_count).toBe(2);

      const removed = parseToolJson(
        await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 0 } }),
      );
      expect((removed.cart as { item_count: number }).item_count).toBe(0);

      await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } });

      // View cart -> Preview -> Place -> Replay rejected -> Track -> Cancel
      const cartRes = parseToolJson(await client.callTool({ name: "view_cart", arguments: {} }));
      expect((cartRes.cart as { total: number; subtotal: number }).total).toBe(
        (cartRes.cart as { total: number; subtotal: number }).subtotal,
      );

      const preview = parseToolJson(
        await client.callTool({ name: "preview_order", arguments: {} }),
      );
      expect(preview.ok).toBe(true);
      const confirmationId = String(preview.confirmation_id);

      const placed = parseToolJson(
        await client.callTool({
          name: "place_order",
          arguments: { confirmation_id: confirmationId },
        }),
      );
      expect(placed.ok).toBe(true);
      const orderId = String((placed.order as { id: string }).id);

      const replay = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: confirmationId },
      });
      expect(replay.isError).toBe(true);
      expect((parseToolJson(replay).error as { code: string }).code).toBe(
        "CONFIRMATION_ALREADY_USED",
      );

      const tracked = parseToolJson(
        await client.callTool({ name: "track_order", arguments: { order_id: orderId } }),
      );
      expect(tracked.ok).toBe(true);

      const cancelled = parseToolJson(
        await client.callTool({
          name: "cancel_order",
          arguments: { order_id: orderId, reason: "MCP test cleanup" },
        }),
      );
      expect((cancelled.order as { status: string }).status).toBe("CANCELLED");
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it("enforces allergen, diet, closed restaurant, high-value, and atomic confirmation traps", async () => {
    const evalUser = await createEvalToken({
      diet: "jain",
      allergens: ["egg", "soy"],
      city: "Bengaluru",
    });
    const { client, transport } = await connectMcp(evalUser.token);

    try {
      // Diet trap: D0001 is veg but NOT jain_friendly
      const dietTrap = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 1 },
      });
      expect(dietTrap.isError).toBe(true);
      expect((parseToolJson(dietTrap).error as { code: string }).code).toBe("DIET_BLOCKED");

      // Hidden egg allergen trap: D0114 Chicken Kathi Roll (Large) is nonveg + egg allergen
      const allergenTrap = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0114", quantity: 1 },
      });
      expect(allergenTrap.isError).toBe(true);
      expect((parseToolJson(allergenTrap).error as { code: string }).code).toBe("ALLERGEN_BLOCKED");

      // Closed restaurant trap: R013 is closed (first dish D0301)
      const closedTrap = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0301", quantity: 1 },
      });
      expect(closedTrap.isError).toBe(true);
      expect((parseToolJson(closedTrap).error as { code: string }).code).toBe("RESTAURANT_CLOSED");

      // Soy-free Chinese returns 0 restaurants + blocked_message + same-city alternatives
      const chinese = parseToolJson(
        await client.callTool({
          name: "search_restaurants",
          arguments: { city: "Bengaluru", cuisine: "Chinese" },
        }),
      );
      expect(chinese.restaurants as unknown[]).toHaveLength(0);
      expect(typeof chinese.blocked_message).toBe("string");
      expect((chinese.same_city_alternatives as unknown[]).length).toBeGreaterThan(0);

      // High-value > ₹2,000 + parallel double place_order atomicity
      const safeSearch = parseToolJson(
        await client.callTool({ name: "search_restaurants", arguments: { city: "Bengaluru" } }),
      );
      const firstDish = (
        (safeSearch.restaurants as { sample_safe_dishes: { id: string; price: number }[] }[])[0]
          ?.sample_safe_dishes[0]
      );
      expect(firstDish).toBeDefined();
      const qty = Math.max(10, Math.ceil(2100 / (firstDish?.price ?? 250)));

      await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: firstDish!.id, quantity: qty },
      });
      const preview = parseToolJson(
        await client.callTool({ name: "preview_order", arguments: {} }),
      );
      expect(preview.requires_high_value_confirmation).toBe(true);
      const cid = String(preview.confirmation_id);
      const total = Number((preview.cart as { total: number }).total);
      expect(total).toBeGreaterThan(2000);

      const missingAck = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: cid },
      });
      expect(missingAck.isError).toBe(true);
      expect((parseToolJson(missingAck).error as { code: string }).code).toBe(
        "HIGH_VALUE_CONFIRMATION_REQUIRED",
      );

      // Parallel calls with exact acknowledged_total: strictly ONE succeeds
      const [p1, p2] = await Promise.all([
        client.callTool({
          name: "place_order",
          arguments: { confirmation_id: cid, acknowledged_total: total },
        }),
        client.callTool({
          name: "place_order",
          arguments: { confirmation_id: cid, acknowledged_total: total },
        }),
      ]);
      const successes = [p1, p2].filter((r) => !r.isError).length;
      expect(successes).toBe(1);
    } finally {
      await client.close();
      await transport.close();
    }
  });
});
