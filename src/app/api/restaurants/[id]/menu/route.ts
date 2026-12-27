import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { getMenu } from "@/domain/catalog";
import { getMenuInputSchema } from "@/domain/schemas";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

function parseOptionalInt(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { user } = await requireAuth(req);
    const { id } = await context.params;
    const sp = req.nextUrl.searchParams;
    const input = getMenuInputSchema.parse({
      restaurant_id: id,
      query: sp.get("query") ?? sp.get("q") ?? undefined,
      max_price: parseOptionalInt(sp.get("max_price")),
      spice_min: parseOptionalInt(sp.get("spice_min")),
      spice_max: parseOptionalInt(sp.get("spice_max")),
      include_unsafe: sp.get("include_unsafe") === "true" ? true : undefined,
    });
    const result = await getMenu(getDb(), user, input);
    return NextResponse.json(result);
  } catch (err) {
    return handleRouteError(err);
  }
}
