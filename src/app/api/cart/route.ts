import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { clearCart, viewCart } from "@/domain/cart";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const cart = await viewCart(getDb(), user);
    return NextResponse.json({ ok: true, cart });
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const cart = await clearCart(getDb(), user);
    return NextResponse.json({ ok: true, cart });
  } catch (err) {
    return handleRouteError(err);
  }
}
