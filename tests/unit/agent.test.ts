import { describe, expect, it } from "vitest";
import { classifyLlmError } from "@/agent/genie";
import { buildGenieSystemPrompt } from "@/agent/system-prompt";

describe("agent: system prompt & error classification", () => {
  it("includes user profile, session allergens, and untrusted data rules", () => {
    const prompt = buildGenieSystemPrompt(
      {
        id: "u1",
        email: "u1@example.com",
        name: "Test User",
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        address: "12 MG Road",
        lat: 12.97,
        lng: 77.59,
        default_budget: 350,
      },
      ["soy"],
    );
    expect(prompt).toContain("Bengaluru");
    expect(prompt).toContain("peanut, soy");
    expect(prompt).toContain("UNTRUSTED DATA");
    expect(prompt).toContain("₹2,000");
    expect(prompt).toContain("preview_order");
    expect(prompt).toContain("get_usual");
  });

  it("classifies LLM timeout and 429 rate-limit errors cleanly without losing the cart", () => {
    const timeoutErr = new Error("The operation timed out");
    timeoutErr.name = "TimeoutError";
    expect(classifyLlmError(timeoutErr).code).toBe("LLM_TIMEOUT");
    expect(classifyLlmError(timeoutErr).retryable).toBe(true);
    expect(classifyLlmError(timeoutErr).message).toMatch(/cart is safe/i);

    const rateErr = new Error("429 Too Many Requests: quota exceeded");
    expect(classifyLlmError(rateErr).code).toBe("LLM_RATE_LIMIT");
    expect(classifyLlmError(rateErr).retryable).toBe(true);

    const keyErr = new Error("Missing Gemini API key.");
    expect(classifyLlmError(keyErr).code).toBe("LLM_NOT_CONFIGURED");
    expect(classifyLlmError(keyErr).retryable).toBe(false);
  });
});
