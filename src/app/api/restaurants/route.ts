import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { searchRestaurants } from "@/domain/catalog";
import { searchRestaurantsInputSchema } from "@/domain/schemas";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

function parseOptionalInt(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

function parseOptionalFloat(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function parseOptionalBool(value: string | null): boolean | undefined {
  if (value === null || value.trim() === "") return undefined;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return undefined;
}

export async function GET(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const sp = req.nextUrl.searchParams;
    const input = searchRestaurantsInputSchema.parse({
      city: sp.get("city") ?? undefined,
      cuisine: sp.get("cuisine") ?? undefined,
      query: sp.get("query") ?? sp.get("q") ?? undefined,
      veg: parseOptionalBool(sp.get("veg")),
      jain: parseOptionalBool(sp.get("jain")),
      min_rating: parseOptionalFloat(sp.get("min_rating")),
      max_price: parseOptionalInt(sp.get("max_price")),
      max_eta_minutes: parseOptionalInt(sp.get("max_eta_minutes") ?? sp.get("max_eta")),
      spice_min: parseOptionalInt(sp.get("spice_min")),
      spice_max: parseOptionalInt(sp.get("spice_max")),
      include_closed: parseOptionalBool(sp.get("include_closed")),
      include_unsafe: parseOptionalBool(sp.get("include_unsafe")),
      limit: parseOptionalInt(sp.get("limit")),
    });

    const result = await searchRestaurants(getDb(), user, input);
    return NextResponse.json(result);
  } catch (err) {
    return handleRouteError(err);
  }
}
