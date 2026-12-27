import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { listOrders, placeOrder } from "@/domain/orders";
import { placeOrderInputSchema } from "@/domain/schemas";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const limitParam = req.nextUrl.searchParams.get("limit");
    const limit = limitParam ? Number(limitParam) : 10;
    const result = await listOrders(getDb(), user, Number.isFinite(limit) ? limit : 10);
    return NextResponse.json(result);
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const body = placeOrderInputSchema.parse(await req.json());
    const result = await placeOrder(getDb(), user, body, { channel: "rest" });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return handleRouteError(err);
  }
}
