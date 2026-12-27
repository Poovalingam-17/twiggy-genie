import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { advanceOrderStatus } from "@/domain/orders";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { user } = await requireAuth(req);
    const { id } = await context.params;
    const result = await advanceOrderStatus(getDb(), user, id);
    return NextResponse.json(result);
  } catch (err) {
    return handleRouteError(err);
  }
}
