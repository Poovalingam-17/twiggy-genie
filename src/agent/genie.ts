import { randomUUID } from "node:crypto";
import { isStepCount, streamText, tool, type ModelMessage, type ToolSet } from "ai";
import { eq } from "drizzle-orm";
import type { Database } from "@/db";
import { carts } from "@/db/schema";
import { viewCart } from "@/domain/cart";
import type { UserProfileSummary } from "@/domain/types";
import { executeSharedTool, SHARED_TOOLS } from "@/mcp/tools";
import { DEFAULT_GEMINI_MODEL, resolveGenieModel } from "./model";
import { buildGenieSystemPrompt, type ApprovedPreviewContext } from "./system-prompt";

export interface ToolTraceEntry {
  call_id: string;
  name: string;
  input: unknown;
  ok: boolean;
  output: unknown;
  duration_ms: number;
}

export type GenieStreamEvent =
  | { type: "session"; session_id: string }
  | { type: "text"; delta: string }
  | { type: "tool_start"; call_id: string; name: string; input: unknown }
  | { type: "tool_end"; trace: ToolTraceEntry }
  | { type: "cart"; cart: unknown }
  | { type: "preview"; preview: unknown }
  | { type: "order"; order: unknown }
  | { type: "error"; code: string; message: string; retryable: boolean }
  | {
      type: "done";
      duration_ms: number;
      tool_call_count: number;
      usage: { input_tokens: number; output_tokens: number; total_tokens: number };
      provider: string;
      model: string;
    };

export interface GenieTurnResult {
  text: string;
  traces: ToolTraceEntry[];
  duration_ms: number;
  usage: { input_tokens: number; output_tokens: number; total_tokens: number };
  provider: string;
  model: string;
  error?: { code: string; message: string; retryable: boolean };
}

const CART_MUTATING_TOOLS = new Set([
  "add_to_cart",
  "update_cart_item",
  "clear_cart",
  "add_session_allergen",
  "place_order",
]);

export function classifyLlmError(err: unknown): {
  code: string;
  message: string;
  retryable: boolean;
} {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();

  if (
    err instanceof Error &&
    (err.name === "TimeoutError" || err.name === "AbortError" || lower.includes("timed out"))
  ) {
    return {
      code: "LLM_TIMEOUT",
      message: "Genie timed out waiting for the AI model. Your cart is safe — please try again.",
      retryable: true,
    };
  }
  if (lower.includes("429") || lower.includes("rate limit") || lower.includes("quota")) {
    return {
      code: "LLM_RATE_LIMIT",
      message: "The AI provider is temporarily rate-limiting requests. Your cart is safe — please retry in a few seconds.",
      retryable: true,
    };
  }
  if (lower.includes("api key") || lower.includes("missing gemini") || lower.includes("missing openai")) {
    return {
      code: "LLM_NOT_CONFIGURED",
      message: rawMessage,
      retryable: false,
    };
  }
  return {
    code: "LLM_ERROR",
    message: "Genie hit a temporary error. Your cart is safe — please try again.",
    retryable: true,
  };
}

function buildAiSdkTools(
  db: Database,
  user: UserProfileSummary,
  chatSessionId: string | null,
  traces: ToolTraceEntry[],
  onEvent?: (event: GenieStreamEvent) => void,
  channel: "web" | "mcp" = "web",
  budgetOverride?: number | null,
): ToolSet {
  const toolMap: ToolSet = {};

  for (const def of SHARED_TOOLS) {
    toolMap[def.name] = tool({
      description: def.description,
      inputSchema: def.inputSchema,
      execute: async (rawArgs: unknown) => {
        const callId = randomUUID();
        const started = Date.now();
        onEvent?.({ type: "tool_start", call_id: callId, name: def.name, input: rawArgs });

        const outcome = await executeSharedTool(
          def as never,
          { db, user, channel, chatSessionId, budgetOverride },
          rawArgs,
        );
        const durationMs = Date.now() - started;

        const trace: ToolTraceEntry = {
          call_id: callId,
          name: def.name,
          input: rawArgs,
          ok: outcome.ok,
          output: outcome.data,
          duration_ms: durationMs,
        };
        traces.push(trace);
        onEvent?.({ type: "tool_end", trace });

        if (outcome.ok) {
          if (def.name === "preview_order") {
            onEvent?.({ type: "preview", preview: outcome.data });
          } else if (def.name === "place_order") {
            const payload = outcome.data as { order?: unknown };
            if (payload.order) onEvent?.({ type: "order", order: payload.order });
          }
          if (CART_MUTATING_TOOLS.has(def.name)) {
            const latestCart = await viewCart(db, user, { budgetOverride }).catch(() => null);
            if (latestCart) onEvent?.({ type: "cart", cart: latestCart });
          }
        }

        return outcome.data;
      },
    });
  }

  return toolMap;
}

export async function runGenieTurn(params: {
  db: Database;
  user: UserProfileSummary;
  chatSessionId: string | null;
  messages: ModelMessage[];
  timeoutMs?: number;
  channel?: "web" | "mcp";
  approvedPreview?: ApprovedPreviewContext | null;
  budgetOverride?: number | null;
  onEvent?: (event: GenieStreamEvent) => void;
}): Promise<GenieTurnResult> {
  const startedAt = Date.now();
  const traces: ToolTraceEntry[] = [];
  let text = "";
  let provider = process.env.LLM_PROVIDER ?? "gemini";
  let modelId = process.env.LLM_MODEL ?? DEFAULT_GEMINI_MODEL;
  const usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };

  try {
    const resolved = resolveGenieModel();
    provider = resolved.provider;
    modelId = resolved.modelId;

    const [cart] = await params.db
      .select({ sessionAllergens: carts.sessionAllergens })
      .from(carts)
      .where(eq(carts.userId, params.user.id))
      .limit(1);

    const system = buildGenieSystemPrompt(
      params.user,
      cart?.sessionAllergens ?? [],
      params.approvedPreview ?? null,
      params.budgetOverride ?? null,
    );
    const tools = buildAiSdkTools(
      params.db,
      params.user,
      params.chatSessionId,
      traces,
      params.onEvent,
      params.channel ?? "web",
      params.budgetOverride ?? null,
    );

    const providerOptions =
      resolved.provider === "gemini" && /^gemini-3/i.test(resolved.modelId)
        ? { google: { thinkingConfig: { thinkingLevel: "low" as const } } }
        : undefined;

    const result = streamText({
      model: resolved.model,
      system,
      messages: params.messages,
      tools,
      stopWhen: isStepCount(10),
      abortSignal: AbortSignal.timeout(params.timeoutMs ?? 45_000),
      ...(providerOptions ? { providerOptions } : {}),
    });

    let streamError: unknown = null;
    for await (const part of result.fullStream) {
      if (part.type === "text-delta") {
        if (part.text) {
          text += part.text;
          params.onEvent?.({ type: "text", delta: part.text });
        }
      } else if (part.type === "error") {
        streamError = part.error;
      } else if (part.type === "abort") {
        const abortErr = new Error("The operation timed out");
        abortErr.name = "TimeoutError";
        streamError = abortErr;
      }
    }

    if (streamError && !text) {
      throw streamError;
    }

    try {
      const totalUsage = await result.totalUsage;
      if (totalUsage) {
        usage.input_tokens = totalUsage.inputTokens ?? 0;
        usage.output_tokens = totalUsage.outputTokens ?? 0;
        usage.total_tokens = totalUsage.totalTokens ?? usage.input_tokens + usage.output_tokens;
      }
    } catch {
      // Usage metadata may be unavailable on partial/aborted streams.
    }

    const durationMs = Date.now() - startedAt;
    if (streamError) {
      const classified = classifyLlmError(streamError);
      params.onEvent?.({ type: "error", ...classified });
      return { text, traces, duration_ms: durationMs, usage, provider, model: modelId, error: classified };
    }

    params.onEvent?.({
      type: "done",
      duration_ms: durationMs,
      tool_call_count: traces.length,
      usage,
      provider,
      model: modelId,
    });

    return { text, traces, duration_ms: durationMs, usage, provider, model: modelId };
  } catch (err) {
    const classified = classifyLlmError(err);
    params.onEvent?.({ type: "error", ...classified });
    const durationMs = Date.now() - startedAt;
    return {
      text: text || classified.message,
      traces,
      duration_ms: durationMs,
      usage,
      provider,
      model: modelId,
      error: classified,
    };
  }
}
