import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";

export interface ResolvedModelInfo {
  model: LanguageModel;
  provider: string;
  modelId: string;
}

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

/**
 * Env-driven LLM provider factory.
 * Default: Gemini (`LLM_PROVIDER=gemini`, `LLM_MODEL=gemini-3.5-flash-lite`).
 * Switchable without code changes to `openai`, `groq`, or `openrouter`.
 */
export function resolveGenieModel(): ResolvedModelInfo {
  const provider = (process.env.LLM_PROVIDER ?? "gemini").trim().toLowerCase();

  if (provider === "gemini" || provider === "google") {
    const apiKey =
      process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
      process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        "Missing Gemini API key. Set GOOGLE_GENERATIVE_AI_API_KEY (or GEMINI_API_KEY) in .env.local / Vercel env vars.",
      );
    }
    const modelId = process.env.LLM_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
    const google = createGoogleGenerativeAI({ apiKey });
    return { model: google(modelId), provider: "gemini", modelId };
  }

  if (provider === "openai") {
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("Missing OPENAI_API_KEY for LLM_PROVIDER=openai.");
    }
    const modelId = process.env.LLM_MODEL?.trim() || "gpt-4o-mini";
    const openai = createOpenAI({ apiKey });
    return { model: openai(modelId), provider: "openai", modelId };
  }

  if (provider === "groq") {
    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("Missing GROQ_API_KEY for LLM_PROVIDER=groq.");
    }
    const modelId = process.env.LLM_MODEL?.trim() || "llama-3.3-70b-versatile";
    const groq = createOpenAI({
      apiKey,
      baseURL: "https://api.groq.com/openai/v1",
    });
    return { model: groq.chat(modelId), provider: "groq", modelId };
  }

  if (provider === "openrouter") {
    const apiKey = process.env.OPENROUTER_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("Missing OPENROUTER_API_KEY for LLM_PROVIDER=openrouter.");
    }
    const modelId = process.env.LLM_MODEL?.trim() || `google/${DEFAULT_GEMINI_MODEL}`;
    const openrouter = createOpenAI({
      apiKey,
      baseURL: "https://openrouter.ai/api/v1",
    });
    return { model: openrouter.chat(modelId), provider: "openrouter", modelId };
  }

  throw new Error(
    `Unsupported LLM_PROVIDER "${provider}". Supported values: gemini, openai, groq, openrouter.`,
  );
}
