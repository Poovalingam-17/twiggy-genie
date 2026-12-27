import { NextResponse } from "next/server";
import { isDatabaseConfigured } from "@/db";
import { isEnforceHoursEnabled } from "@/domain/hours";
import { getDeliveryFeeInr } from "@/domain/types";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: "twiggy-genie",
    phase: 1,
    database_configured: isDatabaseConfigured(),
    config: {
      enforce_hours: isEnforceHoursEnabled(),
      delivery_fee_inr: getDeliveryFeeInr(),
      llm_provider: process.env.LLM_PROVIDER ?? "gemini",
      llm_model: process.env.LLM_MODEL ?? null,
    },
    timestamp: new Date().toISOString(),
  });
}
