import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { previewOrder } from "@/domain/orders";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const result = await previewOrder(getDb(), user);
    return NextResponse.json(result);
  } catch (err) {
    return handleRouteError(err);
  }
}
