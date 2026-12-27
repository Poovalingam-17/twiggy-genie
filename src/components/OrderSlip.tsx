"use client";

import { useState } from "react";
import type { CartSnapshot, OrderSnapshot } from "@/domain/schemas";
import { ChilliScale, VegMark } from "./FoodMarks";

export interface HiddenPlateSummary {
  total_hidden_dishes: number;
  closed_restaurants_hidden: number;
  by_reason: Record<string, number>;
  source: string;
}

export interface PreviewSlipState {
  confirmation_id: string;
  expires_at: string;
  delivery_address: string;
  requires_high_value_confirmation: boolean;
  cart: CartSnapshot;
}

export interface OrderSlipEvent {
  status: string;
  note: string | null;
  created_at: string;
}

const LIFECYCLE_STEPS = [
  { key: "PLACED", label: "Placed" },
  { key: "ACCEPTED", label: "Accepted" },
  { key: "PREPARING", label: "Preparing" },
  { key: "OUT_FOR_DELIVERY", label: "Out for delivery" },
  { key: "DELIVERED", label: "Delivered" },
] as const;

function formatReasonLabel(key: string): string {
  if (key === "RESTAURANT_CLOSED") return "Closed kitchens";
  if (key === "OUTSIDE_OPEN_HOURS") return "Outside open hours";
  if (key === "not_jain_friendly") return "Not Jain-friendly";
  if (key.startsWith("contains_allergen:")) {
    return `Allergen: ${key.replace("contains_allergen:", "").replaceAll("_", " ")}`;
  }
  if (key.startsWith("diet_mismatch:")) {
    const detail = key.replace("diet_mismatch:", "").replaceAll("_", " ");
    return `Diet rule (${detail})`;
  }
  return key.replaceAll("_", " ");
}

export default function OrderSlip({
  city,
  diet,
  allergens,
  address,
  cart,
  preview,
  activeOrder,
  orderEvents,
  sseState,
  hiddenSummary,
  confirmBusy,
  onConfirm,
  onAdvanceOrder,
  onCancelOrder,
  onAdjustQuantity,
  onCloseMobile,
}: {
  city: string | null;
  diet: string | null;
  allergens: string[];
  address: string | null;
  cart: CartSnapshot | null;
  preview: PreviewSlipState | null;
  activeOrder: OrderSnapshot | null;
  orderEvents: OrderSlipEvent[];
  sseState: "idle" | "live" | "reconnecting";
  hiddenSummary: HiddenPlateSummary | null;
  confirmBusy: boolean;
  onConfirm: (highValueAck: boolean) => void;
  onAdvanceOrder: () => void;
  onCancelOrder: () => void;
  onAdjustQuantity?: (dishId: string, nextQty: number) => void;
  onCloseMobile?: () => void;
}) {
  const [reasonsOpen, setReasonsOpen] = useState(false);

  const hasItems = Boolean(cart && cart.items.length > 0);
  const showBillItems = hasItems ? cart : null;
  const totalHiddenCount =
    (hiddenSummary?.total_hidden_dishes ?? 0) +
    (hiddenSummary?.closed_restaurants_hidden ?? 0);
  const reasonEntries = Object.entries(hiddenSummary?.by_reason ?? {}).sort(
    (a, b) => b[1] - a[1],
  );

  const currentStepIndex = activeOrder
    ? LIFECYCLE_STEPS.findIndex((s) => s.key === activeOrder.status)
    : -1;

  return (
    <div className="flex flex-col text-[#14213D]">
      <div className="border-x border-t border-[#14213D]/22 bg-white">
        {/* Counter bill header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#14213D] px-5 py-4">
          <div>
            <h2 className="text-lg font-bold leading-tight tracking-tight text-[#14213D]">
              Order slip
            </h2>
            <p className="mt-0.5 text-xs text-[#14213D]/70">
              {showBillItems?.restaurant_name ??
                activeOrder?.restaurant_name ??
                (city ? `${city} counter` : "Waiting for your first dish")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {showBillItems?.eta_minutes !== null && showBillItems?.eta_minutes !== undefined && (
              <span className="border border-[#14213D] px-2 py-0.5 text-xs font-semibold tabular-nums">
                {showBillItems.eta_minutes} min
              </span>
            )}
            {onCloseMobile && (
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Close order slip"
                className="border border-[#14213D]/30 px-2 py-0.5 text-xs font-medium text-[#14213D] hover:bg-[#14213D]/5"
              >
                Close
              </button>
            )}
          </div>
        </div>

        {/* Signature strip: Kept off your plate (real API numbers) */}
        <div className="border-b border-[#D5DCE6] bg-[#F2A900]/14 px-5 py-2.5">
          <button
            type="button"
            onClick={() => setReasonsOpen((v) => !v)}
            aria-expanded={reasonsOpen}
            className="flex w-full items-center justify-between gap-2 text-left text-xs font-semibold text-[#14213D]"
          >
            <span className="flex items-center gap-2">
              <span className="inline-block h-2 w-2 bg-[#F2A900]" aria-hidden="true" />
              <span>
                Kept off your plate
                {hiddenSummary ? (
                  <span className="ml-1.5 font-bold tabular-nums">
                    ({hiddenSummary.total_hidden_dishes} dishes
                    {hiddenSummary.closed_restaurants_hidden > 0
                      ? `, ${hiddenSummary.closed_restaurants_hidden} closed`
                      : ""}
                    )
                  </span>
                ) : (
                  <span className="ml-1.5 font-normal text-[#14213D]/70">(sign in to count)</span>
                )}
              </span>
            </span>
            <span className="text-[11px] font-medium underline underline-offset-2">
              {reasonsOpen ? "Hide" : "Why"}
            </span>
          </button>

          {reasonsOpen && (
            <div className="mt-2 border-t border-[#14213D]/15 pt-2 text-xs text-[#14213D]/85">
              {!hiddenSummary ? (
                <p>Sign in with your diet and allergens to see live filtered counts from the catalog.</p>
              ) : totalHiddenCount === 0 ? (
                <p>No dishes or kitchens were blocked in the latest check.</p>
              ) : (
                <>
                  <p className="mb-1.5 text-[11px] text-[#14213D]/65">
                    Source: {hiddenSummary.source}
                  </p>
                  <ul className="space-y-1">
                    {reasonEntries.map(([reason, count]) => (
                      <li key={reason} className="flex items-baseline justify-between gap-2">
                        <span>{formatReasonLabel(reason)}</span>
                        <span className="font-semibold tabular-nums">{count}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
        </div>

        {/* Active restrictions */}
        {(diet || allergens.length > 0 || (cart && cart.session_allergens.length > 0)) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[#D5DCE6] px-5 py-2 text-xs text-[#14213D]/80">
            {diet && <span>Diet: {diet === "nonveg" ? "Non-veg" : diet}</span>}
            {(() => {
              const all = Array.from(
                new Set([...allergens, ...(cart?.session_allergens ?? [])]),
              );
              if (all.length === 0) return null;
              return (
                <span className="font-medium text-[#C62828]">
                  Excluding: {all.join(", ")}
                </span>
              );
            })()}
          </div>
        )}

        {/* Bill items section */}
        <div className="px-5 py-4">
          {!showBillItems ? (
            <div className="py-5 text-sm text-[#14213D]/60">
              <p className="font-medium text-[#14213D]/80">Blank slip</p>
              <p className="mt-1 text-xs leading-relaxed">
                Ask Genie for a meal on the left. Items print here with aligned rupee figures as
                soon as they pass your diet and allergy checks.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex justify-between border-b border-[#D5DCE6] pb-1 text-[11px] font-medium text-[#14213D]/60">
                <span>Item</span>
                <span>Amount</span>
              </div>

              <ul className="divide-y divide-[#D5DCE6]/70">
                {showBillItems.items.map((item) => (
                  <li
                    key={`${item.dish_id}-${item.quantity}`}
                    className="animate-line-print py-2.5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <VegMark vegType={item.veg_type} jainFriendly={item.jain_friendly} />
                          <span className="truncate text-sm font-medium text-[#14213D]">
                            {item.name}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#14213D]/65">
                          <span className="font-mono">{item.dish_id}</span>
                          <ChilliScale level={item.spice_level} />
                          <span className="tabular-nums">₹{item.unit_price} each</span>
                        </div>
                        {onAdjustQuantity && (
                          <div className="mt-1.5 inline-flex items-center border border-[#D5DCE6] text-xs">
                            <button
                              type="button"
                              aria-label={`Decrease quantity of ${item.name}`}
                              onClick={() => onAdjustQuantity(item.dish_id, item.quantity - 1)}
                              className="px-2 py-0.5 hover:bg-[#14213D]/5"
                            >
                              -
                            </button>
                            <span className="border-x border-[#D5DCE6] px-2 py-0.5 font-semibold tabular-nums">
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              aria-label={`Increase quantity of ${item.name}`}
                              onClick={() => onAdjustQuantity(item.dish_id, item.quantity + 1)}
                              className="px-2 py-0.5 hover:bg-[#14213D]/5"
                            >
                              +
                            </button>
                          </div>
                        )}
                      </div>
                      <span className="shrink-0 text-sm font-semibold tabular-nums text-[#14213D]">
                        ₹{item.line_total}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>

              {/* Totals */}
              <div className="slip-tear-line space-y-1.5 pt-3 text-sm">
                <div className="flex justify-between text-xs text-[#14213D]/70">
                  <span>Subtotal ({showBillItems.item_count} items)</span>
                  <span className="tabular-nums">₹{showBillItems.subtotal}</span>
                </div>
                <div className="flex justify-between text-xs text-[#14213D]/70">
                  <span>Delivery fee</span>
                  <span className="tabular-nums">
                    {showBillItems.delivery_fee === 0 ? "₹0" : `₹${showBillItems.delivery_fee}`}
                  </span>
                </div>
                <div className="flex justify-between border-t border-[#14213D] pt-2 text-base font-bold text-[#14213D]">
                  <span>Total</span>
                  <span className="tabular-nums">₹{showBillItems.total}</span>
                </div>
                <p className="text-[11px] text-[#14213D]/60">
                  No hidden fees. The total shown is the total charged.
                </p>
              </div>

              {showBillItems.budget_warning && (
                <div className="border-l-2 border-[#C62828] bg-[#C62828]/8 px-3 py-2 text-xs text-[#C62828]">
                  Over your ₹{showBillItems.budget_warning.budget} budget by ₹
                  {showBillItems.budget_warning.over_by}.
                </div>
              )}

              {(preview?.delivery_address || address) && (
                <div className="border-t border-[#D5DCE6] pt-2 text-xs text-[#14213D]/75">
                  <span className="font-semibold text-[#14213D]">Deliver to: </span>
                  {preview?.delivery_address ?? address}
                </div>
              )}
            </div>
          )}

          {/* Confirmation actions (server-enforced preview required) */}
          {preview && (
            <div className="mt-4 space-y-2 border-t-2 border-[#14213D] pt-3">
              <div className="flex justify-between text-xs text-[#14213D]/75">
                <span>Preview valid until</span>
                <span className="font-mono tabular-nums">
                  {new Date(preview.expires_at).toLocaleTimeString("en-IN", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </span>
              </div>
              {preview.requires_high_value_confirmation ? (
                <button
                  type="button"
                  disabled={confirmBusy}
                  onClick={() => onConfirm(true)}
                  className="w-full bg-[#C62828] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#a92020] disabled:opacity-50"
                >
                  {confirmBusy
                    ? "Placing order..."
                    : `Confirm high-value total ₹${preview.cart.total}`}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={confirmBusy}
                  onClick={() => onConfirm(false)}
                  className="w-full bg-[#1B7F3A] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#156930] disabled:opacity-50"
                >
                  {confirmBusy
                    ? "Placing order..."
                    : `Confirm & place order · ₹${preview.cart.total}`}
                </button>
              )}
            </div>
          )}

          {/* Confirmed rubber stamp + live tracking continuing down the same slip */}
          {activeOrder && (
            <div
              className={
                showBillItems
                  ? "slip-tear-line mt-5 pt-4"
                  : "pt-1"
              }
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-mono text-xs font-semibold text-[#14213D]">
                    {activeOrder.id}
                  </p>
                  <p className="text-xs text-[#14213D]/70 tabular-nums">
                    ₹{activeOrder.total} · ETA {activeOrder.eta_minutes} min
                  </p>
                </div>

                {activeOrder.status !== "CANCELLED" ? (
                  <span
                    key={activeOrder.id}
                    className="animate-stamp-land inline-block border-2 border-[#1B7F3A] px-2.5 py-0.5 text-sm font-bold tracking-tight text-[#1B7F3A]"
                  >
                    Confirmed
                  </span>
                ) : (
                  <span className="inline-block border-2 border-[#C62828] px-2.5 py-0.5 text-sm font-bold tracking-tight text-[#C62828]">
                    Cancelled
                  </span>
                )}
              </div>

              {/* Order items snapshot when bill cart is empty after placement */}
              {!showBillItems && activeOrder.items.length > 0 && (
                <ul className="mt-3 divide-y divide-[#D5DCE6]/70 border-y border-[#D5DCE6] py-1 text-xs">
                  {activeOrder.items.map((item) => (
                    <li key={item.dish_id} className="flex justify-between py-1">
                      <span>
                        {item.quantity} × {item.dish_name}
                      </span>
                      <span className="font-medium tabular-nums">₹{item.line_total}</span>
                    </li>
                  ))}
                </ul>
              )}

              {/* Live status timeline */}
              <div className="mt-4">
                <div className="mb-2 flex items-center justify-between text-[11px] text-[#14213D]/65">
                  <span>Order status</span>
                  <span>
                    {sseState === "live"
                      ? "Live updates"
                      : sseState === "reconnecting"
                        ? "Reconnecting..."
                        : activeOrder.status === "DELIVERED"
                          ? "Complete"
                          : activeOrder.status === "CANCELLED"
                            ? "Stopped"
                            : "Synced"}
                  </span>
                </div>

                <ol className="space-y-2 border-l border-[#D5DCE6] pl-3">
                  {LIFECYCLE_STEPS.map((step, idx) => {
                    const reached = activeOrder.status !== "CANCELLED" && idx <= currentStepIndex;
                    const current = activeOrder.status === step.key;
                    return (
                      <li key={step.key} className="relative text-xs">
                        <span
                          aria-hidden="true"
                          className={`absolute -left-[16.5px] top-1 h-2 w-2 border ${
                            reached
                              ? "border-[#1B7F3A] bg-[#1B7F3A]"
                              : "border-[#8D9AB0] bg-white"
                          }`}
                        />
                        <span
                          className={
                            current
                              ? "font-bold text-[#14213D]"
                              : reached
                                ? "font-medium text-[#1B7F3A]"
                                : "text-[#14213D]/45"
                          }
                        >
                          {step.label}
                        </span>
                      </li>
                    );
                  })}
                  {activeOrder.status === "CANCELLED" && (
                    <li className="relative text-xs font-bold text-[#C62828]">
                      <span
                        aria-hidden="true"
                        className="absolute -left-[16.5px] top-1 h-2 w-2 border border-[#C62828] bg-[#C62828]"
                      />
                      Cancelled
                    </li>
                  )}
                </ol>

                {orderEvents.length > 0 && (
                  <p className="mt-2.5 text-[11px] text-[#14213D]/65">
                    {orderEvents[orderEvents.length - 1]?.note}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  {activeOrder.status !== "DELIVERED" && activeOrder.status !== "CANCELLED" && (
                    <button
                      type="button"
                      onClick={onAdvanceOrder}
                      className="border border-[#14213D]/40 px-2.5 py-1 text-xs font-medium text-[#14213D] hover:bg-[#14213D]/5"
                    >
                      Advance status
                    </button>
                  )}
                  {(activeOrder.status === "PLACED" || activeOrder.status === "ACCEPTED") && (
                    <button
                      type="button"
                      onClick={onCancelOrder}
                      className="border border-[#C62828] px-2.5 py-1 text-xs font-medium text-[#C62828] hover:bg-[#C62828]/5"
                    >
                      Cancel order
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="slip-perforated-edge" aria-hidden="true" />
    </div>
  );
}
