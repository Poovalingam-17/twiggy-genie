import { describe, expect, it } from "vitest";
import { DomainError } from "@/domain/types";
import { REQUIRED_TOOL_NAMES, SHARED_TOOLS, toToolErrorPayload } from "@/mcp/tools";

describe("mcp tools contract & safety invariants", () => {
  it("registers all 8 required tools", () => {
    const names = new Set(SHARED_TOOLS.map((t) => t.name));
    for (const required of REQUIRED_TOOL_NAMES) {
      expect(names.has(required)).toBe(true);
    }
  });

  it("exposes ZERO tools that let the model change address, coords, user_id, or diet/allergens", () => {
    const forbiddenKeys = new Set([
      "user_id",
      "address",
      "delivery_address",
      "lat",
      "lng",
      "diet",
      "remove_allergen",
      "remove_allergens",
      "clear_allergens",
    ]);

    for (const tool of SHARED_TOOLS) {
      const shapeKeys = Object.keys(tool.inputSchema.shape);
      for (const key of shapeKeys) {
        expect(forbiddenKeys.has(key), `Tool "${tool.name}" must not accept "${key}"`).toBe(false);
      }
    }
  });

  it("maps DomainError codes to structured errors with code and suggested_next_step", () => {
    const codes = [
      "ALLERGEN_BLOCKED",
      "DIET_BLOCKED",
      "RESTAURANT_CLOSED",
      "CONFIRMATION_EXPIRED",
      "CONFIRMATION_ALREADY_USED",
      "HIGH_VALUE_CONFIRMATION_REQUIRED",
      "WEB_APPROVAL_REQUIRED",
      "DIFFERENT_RESTAURANT",
    ] as const;

    for (const code of codes) {
      const payload = toToolErrorPayload(new DomainError(code, `Test ${code}`, 400));
      expect(payload.ok).toBe(false);
      expect(payload.error.code).toBe(code);
      expect(payload.error.suggested_next_step.length).toBeGreaterThan(10);
    }
  });
});
