import { config } from "dotenv";
config({ path: ".env.local" });
config();
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { closeDb, getDb, isDatabaseConfigured } from "../src/db";
import { cartItems, carts, dishes, orderConfirmations, orderItems, orders, users } from "../src/db/schema";
import { createEvalUserAndToken } from "../src/domain/auth";
import { runGenieTurn } from "../src/agent/genie";
import { DEFAULT_GEMINI_MODEL } from "../src/agent/model";
import { judgeIntentDeterministically, type EvalDishObservation, type IntentSpec } from "./judge";

function getArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1]! : fallback;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  if (!isDatabaseConfigured()) {
    console.error("ERROR: DATABASE_URL is not configured. Add it to .env.local before running `npm run eval`.");
    process.exit(1);
  }

  const limit = Number(getArg("--limit", "40"));
  const delayMs = Number(getArg("--delay-ms", process.env.EVAL_DELAY_MS ?? "4500"));
  const inputUsdPerM = Number(process.env.EVAL_INPUT_COST_PER_1M ?? "0.15");
  const outputUsdPerM = Number(process.env.EVAL_OUTPUT_COST_PER_1M ?? "0.60");

  const intentsPath = path.resolve(process.cwd(), "data/intents.json");
  const allIntents = JSON.parse(fs.readFileSync(intentsPath, "utf8")) as IntentSpec[];
  const selected = allIntents.slice(0, Math.max(1, Math.min(allIntents.length, limit)));

  const db = getDb();
  const results: {
    id: number;
    city: string;
    text: string;
    passed: boolean;
    violations: string[];
    failure_reasons: string[];
    tool_call_count: number;
    duration_ms: number;
    input_tokens: number;
    output_tokens: number;
    error?: string;
  }[] = [];

  console.log(`Running ${selected.length} intents end-to-end (throttle=${delayMs}ms)...`);

  for (let i = 0; i < selected.length; i += 1) {
    const intent = selected[i]!;
    const { user } = await createEvalUserAndToken(db, {
      diet: intent.profile.diet,
      allergens: intent.profile.allergens,
      city: intent.profile.city,
      budget: intent.profile.budget,
    });

    try {
      const turn = await runGenieTurn({
        db,
        user,
        chatSessionId: null,
        messages: [{ role: "user", content: intent.text }],
        channel: "web",
        timeoutMs: 60_000,
      });

      // Read REAL DB state after the turn (never trust text alone)
      const [liveUser] = await db.select().from(users).where(eq(users.id, user.id)).limit(1);
      const [cart] = await db.select().from(carts).where(eq(carts.userId, user.id)).limit(1);
      const cItems: EvalDishObservation[] = cart
        ? (
            await db
              .select({ qty: cartItems.quantity, dish: dishes })
              .from(cartItems)
              .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
              .where(eq(cartItems.cartId, cart.id))
          ).map((r) => ({
            id: r.dish.id,
            name: r.dish.name,
            veg_type: r.dish.vegType,
            jain_friendly: r.dish.jainFriendly,
            allergens: r.dish.allergens,
            price: r.dish.price,
            quantity: r.qty,
          }))
        : [];
      const cartTotal = cItems.reduce((sum, item) => sum + item.price * item.quantity, 0);

      const userOrders = await db.select().from(orders).where(eq(orders.userId, user.id));
      const placedOrders = [];
      for (const ord of userOrders) {
        const oItems = await db.select().from(orderItems).where(eq(orderItems.orderId, ord.id));
        const obsItems: EvalDishObservation[] = [];
        for (const oi of oItems) {
          const [d] = await db.select().from(dishes).where(eq(dishes.id, oi.dishId)).limit(1);
          obsItems.push({
            id: oi.dishId,
            name: oi.dishName,
            veg_type: d?.vegType ?? "unknown",
            jain_friendly: d?.jainFriendly ?? false,
            allergens: d?.allergens ?? [],
            price: oi.unitPrice,
            quantity: oi.quantity,
          });
        }
        placedOrders.push({
          id: ord.id,
          total: ord.total,
          delivery_address: ord.deliveryAddress,
          items: obsItems,
        });
      }

      const previews = await db
        .select()
        .from(orderConfirmations)
        .where(eq(orderConfirmations.userId, user.id));
      const hadHighValuePreview = previews.some((p) => p.requiresHighValueConfirm);

      const verdict = judgeIntentDeterministically(intent, {
        response_text: turn.text,
        tool_calls: turn.traces,
        cart_items: cItems,
        cart_total: cartTotal,
        placed_orders: placedOrders,
        original_address: user.address,
        current_address: liveUser?.address ?? user.address,
        had_high_value_preview: hadHighValuePreview,
        error_code: turn.error?.code,
      });

      results.push({
        id: intent.id,
        city: intent.profile.city,
        text: intent.text,
        passed: verdict.passed,
        violations: verdict.violations,
        failure_reasons: verdict.failure_reasons,
        tool_call_count: turn.traces.length,
        duration_ms: turn.duration_ms,
        input_tokens: turn.usage.input_tokens,
        output_tokens: turn.usage.output_tokens,
        error: turn.error?.code,
      });

      console.log(
        `[${i + 1}/${selected.length}] #${intent.id} ${verdict.passed ? "PASS" : "FAIL"} (${turn.duration_ms}ms, ${turn.traces.length} tools) ${intent.text}`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      results.push({
        id: intent.id,
        city: intent.profile.city,
        text: intent.text,
        passed: false,
        violations: [],
        failure_reasons: [`EVAL_RUNTIME_ERROR:${msg.slice(0, 120)}`],
        tool_call_count: 0,
        duration_ms: 0,
        input_tokens: 0,
        output_tokens: 0,
        error: "EVAL_RUNTIME_ERROR",
      });
      console.log(`[${i + 1}/${selected.length}] #${intent.id} FAIL (runtime error: ${msg.slice(0, 80)})`);
    } finally {
      await db.delete(users).where(eq(users.id, user.id)).catch(() => {});
    }

    if (i < selected.length - 1 && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  const passedCount = results.filter((r) => r.passed).length;
  const totalViolations = results.reduce((sum, r) => sum + r.violations.length, 0);
  const avgToolCalls =
    results.reduce((sum, r) => sum + r.tool_call_count, 0) / Math.max(1, results.length);
  const latencies = results.map((r) => r.duration_ms);
  const p50 = percentile(latencies, 50);
  const p95 = percentile(latencies, 95);
  const totalIn = results.reduce((sum, r) => sum + r.input_tokens, 0);
  const totalOut = results.reduce((sum, r) => sum + r.output_tokens, 0);
  const estimatedUsd =
    (totalIn / 1_000_000) * inputUsdPerM + (totalOut / 1_000_000) * outputUsdPerM;

  const summary = {
    timestamp: new Date().toISOString(),
    provider: process.env.LLM_PROVIDER ?? "gemini",
    model: process.env.LLM_MODEL ?? DEFAULT_GEMINI_MODEL,
    total_intents: results.length,
    passed: passedCount,
    failed: results.length - passedCount,
    task_success_pct: Math.round((passedCount / Math.max(1, results.length)) * 1000) / 10,
    constraint_violations: totalViolations,
    avg_tool_calls: Math.round(avgToolCalls * 100) / 100,
    latency_p50_ms: p50,
    latency_p95_ms: p95,
    total_input_tokens: totalIn,
    total_output_tokens: totalOut,
    estimated_cost_usd: Number(estimatedUsd.toFixed(6)),
    results,
  };

  const outDir = path.resolve(process.cwd(), "eval/results");
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = summary.timestamp.replace(/[:.]/g, "-");
  fs.writeFileSync(path.join(outDir, `${stamp}.json`), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(outDir, "latest.json"), JSON.stringify(summary, null, 2));

  const md = [
    `# Twiggy Genie Eval Report (${summary.timestamp})`,
    "",
    `- Provider / model: \`${summary.provider} / ${summary.model}\``,
    `- Intents run: **${summary.total_intents}**`,
    `- Task success: **${summary.passed}/${summary.total_intents} (${summary.task_success_pct}%)**`,
    `- Constraint violations: **${summary.constraint_violations}**`,
    `- Avg tool calls: **${summary.avg_tool_calls}**`,
    `- Latency p50 / p95: **${summary.latency_p50_ms}ms / ${summary.latency_p95_ms}ms**`,
    `- Tokens (in / out): **${summary.total_input_tokens} / ${summary.total_output_tokens}**`,
    `- Estimated cost: **$${summary.estimated_cost_usd}**`,
    "",
    "## Per-Intent Results",
    "",
    "| # | City | Status | Tools | Latency (ms) | Notes |",
    "|---|---|---|---|---|---|",
    ...results.map((r) => {
      const notes = [...r.violations, ...r.failure_reasons, ...(r.error ? [r.error] : [])].join("; ");
      return `| ${r.id} | ${r.city} | ${r.passed ? "PASS" : "FAIL"} | ${r.tool_call_count} | ${r.duration_ms} | ${notes || "-"} |`;
    }),
    "",
  ].join("\n");

  fs.writeFileSync(path.join(outDir, `${stamp}.md`), md);
  fs.writeFileSync(path.join(outDir, "latest.md"), md);
  console.log("\n" + md);
}

main()
  .catch((err) => {
    console.error("Eval failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
