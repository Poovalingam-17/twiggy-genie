import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { addToCart } from "@/domain/cart";
import { updateCartItemInputSchema } from "@/domain/schemas";
import { handleRouteError, requireAuth } from "@/lib/http";

export const dynamic = "force-dynamic";

const postItemSchema = z.object({
  dish_id: z.string().trim().min(1).max(32),
  quantity: z.number().int().min(0).max(50).default(1),
});

export async function POST(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const body = postItemSchema.parse(await req.json());
    const cart = await addToCart(getDb(), user, body, { mode: "add" });
    return NextResponse.json({ ok: true, cart });
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const body = updateCartItemInputSchema.parse(await req.json());
    const cart = await addToCart(getDb(), user, body, { mode: "set" });
    return NextResponse.json({ ok: true, cart });
  } catch (err) {
    return handleRouteError(err);
  }
}
