"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { extractRequestBudgetInr } from "@/domain/budget";
import { findCityMismatch } from "@/domain/geo";
import type { CartSnapshot, OrderSnapshot } from "@/domain/schemas";
import {
  DIET_VALUES,
  KNOWN_CITIES,
  type KnownCity,
  type UserProfileSummary,
} from "@/domain/types";
import { ChilliScale, CounterLogoMark, VegMark } from "./FoodMarks";
import OrderSlip, {
  type HiddenPlateSummary,
  type OrderSlipEvent,
  type PreviewSlipState,
} from "./OrderSlip";
import SafeReplyText from "./SafeReplyText";

interface ToolTrace {
  call_id: string;
  name: string;
  input: unknown;
  ok: boolean;
  output: unknown;
  duration_ms: number;
}

interface ChatItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  tool_calls: ToolTrace[];
}

const KNOWN_ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"];

const EXAMPLE_ORDERS = [
  "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts",
  "Chinese food, I am allergic to soy",
  "Get me a light Jain lunch under ₹350",
];

function formatToolSummary(name: string, input: unknown): string {
  if (!input || typeof input !== "object") return name;
  const entries = Object.entries(input as Record<string, unknown>).filter(
    ([, v]) => v !== undefined && v !== null && v !== "",
  );
  if (entries.length === 0) return name;
  return `${name}(${entries
    .slice(0, 3)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(", ")})`;
}

export default function GenieWorkspace() {
  const [profile, setProfile] = useState<UserProfileSummary | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [cart, setCart] = useState<CartSnapshot | null>(null);
  const [preview, setPreview] = useState<PreviewSlipState | null>(null);
  const [activeOrder, setActiveOrder] = useState<OrderSnapshot | null>(null);
  const [orderEvents, setOrderEvents] = useState<OrderSlipEvent[]>([]);
  const [sseState, setSseState] = useState<"idle" | "live" | "reconnecting">("idle");
  const [hiddenSummary, setHiddenSummary] = useState<HiddenPlateSummary | null>(null);
  const [requestBudget, setRequestBudget] = useState<number | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [mobileSlipOpen, setMobileSlipOpen] = useState(false);
  const [profileDraft, setProfileDraft] = useState<{
    address: string;
    city: string;
    diet: string;
    allergens: string[];
    budget: string;
  } | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const msgSeqRef = useRef(0);
  const nextId = (prefix: string) => {
    msgSeqRef.current += 1;
    return `${prefix}-${msgSeqRef.current}`;
  };

  const refreshCart = useCallback(async (budgetOverride?: number | null) => {
    const query =
      budgetOverride && budgetOverride > 0 ? `?budget=${encodeURIComponent(budgetOverride)}` : "";
    const res = await fetch(`/api/cart${query}`, { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      setCart(data.cart ?? null);
    }
  }, []);

  const refreshHiddenSummary = useCallback(async () => {
    const res = await fetch("/api/restaurants?limit=1", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      if (data.hidden_summary) {
        setHiddenSummary({
          ...data.hidden_summary,
          source: `${data.applied_constraints?.city ?? "Your city"} catalog check`,
        });
      }
    }
  }, []);

  const connectOrderSse = useCallback((orderId: string) => {
    eventSourceRef.current?.close();
    setSseState("live");
    const es = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/events`);
    eventSourceRef.current = es;

    es.addEventListener("order_status", (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as {
          order: OrderSnapshot;
          events: OrderSlipEvent[];
        };
        setActiveOrder(data.order);
        setOrderEvents(data.events ?? []);
        setSseState("live");
        if (data.order.status === "DELIVERED" || data.order.status === "CANCELLED") {
          es.close();
          setSseState("idle");
        }
      } catch {
        // Ignore malformed SSE event
      }
    });

    es.onerror = () => {
      setSseState("reconnecting");
    };
  }, []);

  useEffect(() => {
    let active = true;
    async function bootstrap() {
      try {
        const profRes = await fetch("/api/profile", { cache: "no-store" });
        if (!active) return;
        if (!profRes.ok) {
          setAuthChecked(true);
          return;
        }
        const profData = await profRes.json();
        setProfile(profData.profile);
        setProfileDraft({
          address: profData.profile.address,
          city: profData.profile.city,
          diet: profData.profile.diet,
          allergens: profData.profile.allergens,
          budget: profData.profile.default_budget ? String(profData.profile.default_budget) : "",
        });

        await Promise.all([refreshCart(), refreshHiddenSummary()]);

        const sessRes = await fetch("/api/chat/sessions", { cache: "no-store" });
        if (sessRes.ok) {
          const sessData = await sessRes.json();
          if (sessData.session?.id) {
            setSessionId(sessData.session.id);
            setMessages(sessData.messages ?? []);
          }
        }

        const ordersRes = await fetch("/api/orders?limit=1", { cache: "no-store" });
        if (ordersRes.ok) {
          const ordData = await ordersRes.json();
          const latest: OrderSnapshot | undefined = ordData.orders?.[0];
          if (latest) {
            setActiveOrder(latest);
            if (latest.status !== "DELIVERED" && latest.status !== "CANCELLED") {
              connectOrderSse(latest.id);
            }
          }
        }
      } finally {
        if (active) setAuthChecked(true);
      }
    }
    bootstrap();
    return () => {
      active = false;
      eventSourceRef.current?.close();
    };
  }, [connectOrderSse, refreshCart, refreshHiddenSummary]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [messages.length, streaming]);

  useEffect(() => {
    if (!mobileSlipOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setMobileSlipOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileSlipOpen]);

  async function sendMessage(rawText: string) {
    const text = rawText.trim();
    if (!text || streaming) return;

    if (!profile) {
      setInput(text);
      setErrorBanner("Sign in or create an account to run orders with your diet and allergy rules.");
      return;
    }

    setErrorBanner(null);
    setInput("");
    setStreaming(true);

    const parsedLimit = extractRequestBudgetInr(text);
    if (parsedLimit !== null) {
      setRequestBudget(parsedLimit);
    }

    const userMsg: ChatItem = {
      id: nextId("u"),
      role: "user",
      content: text,
      tool_calls: [],
    };
    const assistantId = nextId("a");
    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: assistantId, role: "assistant", content: "", tool_calls: [] },
    ]);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text, session_id: sessionId ?? undefined }),
      });

      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => null);
        const msg = errData?.error?.message ?? "Could not reach Genie. Your cart is safe.";
        setErrorBanner(msg);
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: msg } : m)),
        );
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const dataLine = frame.split("\n").find((l) => l.startsWith("data: "));
          if (!dataLine) continue;
          const payload = JSON.parse(dataLine.slice(6)) as {
            type: string;
            session_id?: string;
            delta?: string;
            trace?: ToolTrace;
            cart?: CartSnapshot;
            preview?: PreviewSlipState;
            order?: OrderSnapshot;
            message?: string;
          };

          if (payload.type === "session" && payload.session_id) {
            setSessionId(payload.session_id);
          } else if (payload.type === "text" && payload.delta) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, content: m.content + payload.delta } : m,
              ),
            );
          } else if (payload.type === "tool_end" && payload.trace) {
            const trace = payload.trace;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, tool_calls: [...m.tool_calls, trace] }
                  : m,
              ),
            );
            // Update "Kept off your plate" directly from real API/tool responses
            if (
              trace.ok &&
              (trace.name === "search_restaurants" || trace.name === "get_menu") &&
              trace.output &&
              typeof trace.output === "object"
            ) {
              const out = trace.output as { hidden_summary?: Omit<HiddenPlateSummary, "source"> };
              if (out.hidden_summary) {
                setHiddenSummary({
                  ...out.hidden_summary,
                  source:
                    trace.name === "get_menu"
                      ? "Latest menu check"
                      : "Latest restaurant search",
                });
              }
            }
            if (trace.ok && trace.name === "add_session_allergen") {
              await refreshHiddenSummary();
            }
          } else if (payload.type === "cart" && payload.cart) {
            setCart(payload.cart);
            setPreview(null);
          } else if (payload.type === "preview" && payload.preview) {
            setPreview(payload.preview);
            setCart(payload.preview.cart);
          } else if (payload.type === "order" && payload.order) {
            setActiveOrder(payload.order);
            setPreview(null);
            setRequestBudget(null);
            connectOrderSse(payload.order.id);
            await refreshCart(null);
          } else if (payload.type === "error" && payload.message) {
            setErrorBanner(payload.message);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId && !m.content ? { ...m, content: payload.message! } : m,
              ),
            );
          }
        }
      }
    } catch {
      setErrorBanner("Connection dropped mid-stream. Your cart is safe — try again.");
    } finally {
      setStreaming(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    await sendMessage(input);
  }

  async function handleConfirmOrder(highValueAck: boolean) {
    if (!preview || confirmBusy) return;
    setConfirmBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/chat/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmation_id: preview.confirmation_id,
          ...(highValueAck ? { acknowledged_total: preview.cart.total } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorBanner(data?.error?.message ?? "Could not confirm order.");
        return;
      }
      setActiveOrder(data.order);
      setPreview(null);
      setRequestBudget(null);
      await refreshCart(null);
      connectOrderSse(data.order.id);
      setMessages((prev) => [
        ...prev,
        {
          id: nextId("c"),
          role: "assistant",
          content: `Confirmed. Order ${data.order.id} placed at ${data.order.restaurant_name} for ₹${data.order.total}. ETA ${data.order.eta_minutes} min.`,
          tool_calls: [],
        },
      ]);
    } catch {
      setErrorBanner("Network error confirming order. Your preview is still valid.");
    } finally {
      setConfirmBusy(false);
    }
  }

  async function handleAdjustQuantity(dishId: string, nextQty: number) {
    setErrorBanner(null);
    const res = await fetch("/api/cart/items", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dish_id: dishId, quantity: Math.max(0, nextQty) }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner(data?.error?.message ?? "Could not update quantity.");
      return;
    }
    setCart(data.cart);
    setPreview(null);
  }

  async function handleAdvanceOrder() {
    if (!activeOrder) return;
    const res = await fetch(`/api/orders/${encodeURIComponent(activeOrder.id)}/advance`, {
      method: "POST",
    });
    if (res.ok) {
      const data = await res.json();
      setActiveOrder(data.order);
    }
  }

  async function handleCancelOrder() {
    if (!activeOrder) return;
    const res = await fetch(`/api/orders/${encodeURIComponent(activeOrder.id)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Cancelled by user from order slip" }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorBanner(data?.error?.message ?? "Could not cancel order.");
      return;
    }
    setActiveOrder(data.order);
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    if (!profileDraft) return;
    const mismatch = findCityMismatch({
      city: profileDraft.city as KnownCity,
      address: profileDraft.address,
    });
    if (mismatch.mismatch) {
      setErrorBanner(mismatch.message);
      return;
    }
    const res = await fetch("/api/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        address: profileDraft.address,
        city: profileDraft.city,
        diet: profileDraft.diet,
        allergens: profileDraft.allergens,
        default_budget: profileDraft.budget.trim() ? Number(profileDraft.budget) : null,
      }),
    });
    const data = await res.json();
    if (res.ok) {
      setProfile(data.profile);
      setPreview(null);
      setProfileOpen(false);
      await Promise.all([refreshCart(requestBudget), refreshHiddenSummary()]);
    } else {
      setErrorBanner(data?.error?.message ?? "Could not update profile.");
    }
  }

  async function handleNewOrder() {
    const res = await fetch("/api/chat/sessions", { method: "POST" });
    if (res.ok) {
      const data = await res.json();
      setSessionId(data.session.id);
      setMessages([]);
      setPreview(null);
      setRequestBudget(null);
      await refreshCart(null);
      inputRef.current?.focus();
    }
  }

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    setProfile(null);
    setMessages([]);
    setCart(null);
    setPreview(null);
    setActiveOrder(null);
    setHiddenSummary(null);
    eventSourceRef.current?.close();
  }

  const slipProps = {
    city: profile?.city ?? null,
    diet: profile?.diet ?? null,
    allergens: profile?.allergens ?? [],
    address: profile?.address ?? null,
    cart,
    preview,
    activeOrder,
    orderEvents,
    sseState,
    hiddenSummary,
    confirmBusy,
    onConfirm: handleConfirmOrder,
    onAdvanceOrder: handleAdvanceOrder,
    onCancelOrder: handleCancelOrder,
    onAdjustQuantity: profile ? handleAdjustQuantity : undefined,
  };

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-[#FBFCFD] text-[#14213D]">
      {/* Flat ruled top bar */}
      <header className="border-b border-[#14213D]/20 bg-[#FBFCFD]">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <CounterLogoMark />
            <span className="truncate text-base font-bold tracking-tight text-[#14213D] sm:text-lg">
              Twiggy Genie
            </span>
            {profile && (
              <span className="hidden border-l border-[#D5DCE6] pl-2.5 text-xs text-[#14213D]/70 sm:inline">
                {profile.city} · {profile.diet === "nonveg" ? "Non-veg" : profile.diet}
                {profile.allergens.length > 0 ? ` · no ${profile.allergens.join(", ")}` : ""}
              </span>
            )}
          </div>

          <nav className="flex shrink-0 items-center gap-1.5 text-xs font-medium sm:gap-2" aria-label="Account actions">
            {profile ? (
              <>
                <button
                  type="button"
                  onClick={handleNewOrder}
                  className="border border-[#D5DCE6] px-2 py-1.5 hover:border-[#14213D] sm:px-2.5"
                >
                  New
                </button>
                <button
                  type="button"
                  onClick={() => setProfileOpen((v) => !v)}
                  aria-expanded={profileOpen}
                  className="border border-[#D5DCE6] px-2 py-1.5 hover:border-[#14213D] sm:px-2.5"
                >
                  Profile
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="border border-[#D5DCE6] px-2 py-1.5 hover:border-[#14213D] sm:px-2.5"
                >
                  Sign out
                </button>
              </>
            ) : (
              <>
                <Link
                  href="/login"
                  className="whitespace-nowrap border border-[#14213D]/30 px-2.5 py-1.5 hover:border-[#14213D] sm:px-3"
                >
                  Sign in
                </Link>
                <Link
                  href="/signup"
                  className="whitespace-nowrap bg-[#14213D] px-2.5 py-1.5 text-white hover:bg-[#1e3159] sm:px-3"
                >
                  Sign up
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      {/* Main counter layout: Conversation left, Order Slip right */}
      <main className="mx-auto grid max-w-6xl grid-cols-1 gap-8 px-4 pb-24 pt-5 sm:px-6 lg:grid-cols-[minmax(0,1fr)_370px] lg:pb-10">
        {/* Conversation column */}
        <section className="flex min-h-[72vh] min-w-0 flex-col" aria-label="Order conversation">
          {/* Expandable profile editor (REST-only address edits) */}
          {profile && profileOpen && profileDraft && (
            <form
              onSubmit={handleSaveProfile}
              className="mb-5 space-y-3 border-y border-[#14213D]/25 bg-white px-4 py-4 text-xs"
            >
              <div className="flex items-baseline justify-between">
                <h2 className="text-sm font-bold text-[#14213D]">Account & delivery rules</h2>
                <span className="text-[11px] text-[#14213D]/60">
                  Address edits happen here, never via chat tools.
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="sm:col-span-2">
                  <span className="mb-1 block font-medium">Delivery address</span>
                  <input
                    value={profileDraft.address}
                    onChange={(e) => setProfileDraft({ ...profileDraft, address: e.target.value })}
                    className="w-full border border-[#14213D]/30 bg-[#FBFCFD] px-2.5 py-1.5"
                    required
                  />
                </label>
                <label>
                  <span className="mb-1 block font-medium">City</span>
                  <select
                    value={profileDraft.city}
                    onChange={(e) => setProfileDraft({ ...profileDraft, city: e.target.value })}
                    className="w-full border border-[#14213D]/30 bg-[#FBFCFD] px-2.5 py-1.5"
                  >
                    {KNOWN_CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {(() => {
                const check = findCityMismatch({
                  city: profileDraft.city as KnownCity,
                  address: profileDraft.address,
                });
                if (!check.mismatch) return null;
                return (
                  <p role="alert" className="border-l-2 border-[#C62828] bg-[#C62828]/8 px-2.5 py-1.5 text-xs text-[#C62828]">
                    {check.message}
                  </p>
                );
              })()}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <label>
                  <span className="mb-1 block font-medium">Diet</span>
                  <select
                    value={profileDraft.diet}
                    onChange={(e) => setProfileDraft({ ...profileDraft, diet: e.target.value })}
                    className="w-full border border-[#14213D]/30 bg-[#FBFCFD] px-2.5 py-1.5"
                  >
                    {DIET_VALUES.map((d) => (
                      <option key={d} value={d}>
                        {d === "nonveg" ? "Non-veg" : d.charAt(0).toUpperCase() + d.slice(1)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className="mb-1 block font-medium">Budget (₹)</span>
                  <input
                    type="number"
                    min={1}
                    value={profileDraft.budget}
                    onChange={(e) => setProfileDraft({ ...profileDraft, budget: e.target.value })}
                    className="w-full border border-[#14213D]/30 bg-[#FBFCFD] px-2.5 py-1.5 tabular-nums"
                  />
                </label>
              </div>
              <div>
                <span className="mb-1.5 block font-medium">Allergens</span>
                <div className="flex flex-wrap gap-2">
                  {KNOWN_ALLERGENS.map((a) => (
                    <label
                      key={a}
                      className="flex cursor-pointer items-center gap-1.5 border border-[#D5DCE6] px-2 py-1"
                    >
                      <input
                        type="checkbox"
                        checked={profileDraft.allergens.includes(a)}
                        onChange={() =>
                          setProfileDraft({
                            ...profileDraft,
                            allergens: profileDraft.allergens.includes(a)
                              ? profileDraft.allergens.filter((x) => x !== a)
                              : [...profileDraft.allergens, a],
                          })
                        }
                      />
                      {a.replace("_", " ")}
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  type="submit"
                  className="bg-[#14213D] px-3.5 py-1.5 font-semibold text-white hover:bg-[#1e3159]"
                >
                  Save changes
                </button>
                <button
                  type="button"
                  onClick={() => setProfileOpen(false)}
                  className="border border-[#D5DCE6] px-3 py-1.5"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* First screen: straight to chat input + three real example orders, zero hero */}
          {!authChecked ? (
            <div className="py-6 text-sm text-[#14213D]/60" role="status">
              Loading counter...
            </div>
          ) : (
            <div className="flex-1 space-y-5">
              {/* Primary prompt box right at top of first screen when empty */}
              <form onSubmit={onSubmit} className="border-b border-[#14213D] pb-4">
                <label
                  htmlFor="genie-input"
                  className="mb-2 block text-base font-bold text-[#14213D]"
                >
                  {messages.length === 0 ? "What are we ordering?" : "Reply to Genie"}
                </label>
                <div className="flex w-full min-w-0 gap-2">
                  <input
                    ref={inputRef}
                    id="genie-input"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder="e.g. spicy veg dinner under ₹300, no peanuts"
                    disabled={streaming}
                    className="min-w-0 flex-1 border border-[#14213D] bg-white px-3 py-2.5 text-sm text-[#14213D] placeholder:text-[#14213D]/45 disabled:opacity-60 sm:px-3.5"
                  />
                  <button
                    type="submit"
                    disabled={streaming || !input.trim()}
                    className="shrink-0 bg-[#14213D] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#1e3159] disabled:opacity-45 sm:px-5"
                  >
                    {streaming ? "Working..." : "Send"}
                  </button>
                </div>

                {messages.length === 0 && (
                  <div className="mt-3 flex flex-col items-start gap-2">
                    {EXAMPLE_ORDERS.map((example) => (
                      <button
                        key={example}
                        type="button"
                        onClick={() => sendMessage(example)}
                        className="max-w-full border-l-2 border-[#F2A900] pl-2.5 text-left text-xs leading-snug text-[#14213D]/85 hover:border-[#14213D] hover:text-[#14213D]"
                      >
                        {example}
                      </button>
                    ))}
                  </div>
                )}

                {!profile && (
                  <p className="mt-3 text-xs leading-relaxed text-[#14213D]/70">
                    <Link href="/login" className="font-semibold underline underline-offset-2">
                      Sign in
                    </Link>{" "}
                    or{" "}
                    <Link href="/signup" className="font-semibold underline underline-offset-2">
                      create an account
                    </Link>{" "}
                    so Genie enforces your city, diet, allergens, and delivery address.
                  </p>
                )}
              </form>

              {messages.length === 0 && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[#D5DCE6] pb-4 text-xs text-[#14213D]/70">
                  <span className="inline-flex items-center gap-1.5">
                    <VegMark vegType="veg" /> Veg
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <VegMark vegType="veg" jainFriendly /> Jain
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <VegMark vegType="egg" /> Egg
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <VegMark vegType="nonveg" /> Non-veg
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <ChilliScale level={3} /> Spice 1–5
                  </span>
                </div>
              )}

              {errorBanner && (
                <div
                  role="alert"
                  className="border-l-2 border-[#C62828] bg-[#C62828]/8 px-3 py-2 text-xs text-[#C62828]"
                >
                  {errorBanner}
                </div>
              )}

              {/* Conversation log (left-aligned, flat, ruled lines like a counter ticket) */}
              {messages.length > 0 && (
                <div className="divide-y divide-[#D5DCE6]">
                  {messages.map((m) => (
                    <article key={m.id} className="py-4">
                      <div className="mb-1 text-xs font-semibold text-[#14213D]/65">
                        {m.role === "user" ? "You" : "Genie"}
                      </div>
                      {m.role === "user" ? (
                        <div className="text-base font-medium text-[#14213D]">{m.content}</div>
                      ) : m.content ? (
                        <SafeReplyText text={m.content} />
                      ) : (
                        <div className="text-sm text-[#14213D]/60">
                          {streaming ? "Checking the catalog..." : ""}
                        </div>
                      )}

                      {/* Readable tool-call trace */}
                      {m.tool_calls && m.tool_calls.length > 0 && (
                        <div className="mt-3 space-y-1">
                          {m.tool_calls.map((t) => (
                            <details
                              key={t.call_id}
                              className="border-l-2 border-[#D5DCE6] bg-white pl-3 pr-2 py-1.5 text-xs"
                            >
                              <summary className="cursor-pointer font-mono text-[#14213D]/80">
                                <span
                                  className={
                                    t.ok
                                      ? "mr-2 font-semibold text-[#1B7F3A]"
                                      : "mr-2 font-semibold text-[#C62828]"
                                  }
                                >
                                  {t.ok ? "ok" : "blocked"}
                                </span>
                                <span>{formatToolSummary(t.name, t.input)}</span>
                                <span className="ml-2 text-[#14213D]/55 tabular-nums">
                                  {t.duration_ms}ms
                                </span>
                              </summary>
                              <div className="mt-2 space-y-1.5 border-t border-[#D5DCE6]/70 pt-2 font-mono text-[11px] text-[#14213D]/75">
                                <div>
                                  <span className="font-semibold">Asked: </span>
                                  <span className="break-all">{JSON.stringify(t.input)}</span>
                                </div>
                                <div className="max-h-44 overflow-auto">
                                  <span className="font-semibold">Returned: </span>
                                  <span className="break-all">{JSON.stringify(t.output)}</span>
                                </div>
                              </div>
                            </details>
                          ))}
                        </div>
                      )}
                    </article>
                  ))}
                  <div ref={messagesEndRef} />
                </div>
              )}

              {profile && messages.length === 0 && (
                <div className="pt-2 text-xs text-[#14213D]/65">
                  Try{" "}
                  <button
                    type="button"
                    onClick={() => sendMessage("What's my usual?")}
                    className="font-medium text-[#14213D] underline underline-offset-2"
                  >
                    &ldquo;What&apos;s my usual?&rdquo;
                  </button>{" "}
                  to reorder a past meal with live allergen and open-kitchen checks.
                </div>
              )}
            </div>
          )}
        </section>

        {/* Desktop live kitchen bill */}
        <aside className="hidden lg:block" aria-label="Order slip">
          <div className="sticky top-5">
            <OrderSlip {...slipProps} />
          </div>
        </aside>
      </main>

      {/* Mobile sticky bar opening the bill as a bottom sheet */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[#14213D] bg-white px-4 py-3 lg:hidden">
        <button
          type="button"
          onClick={() => setMobileSlipOpen(true)}
          className="flex w-full items-center justify-between text-sm font-semibold text-[#14213D]"
        >
          <span>
            Order slip
            {cart && cart.item_count > 0 ? ` · ${cart.item_count} items` : activeOrder ? ` · ${activeOrder.id}` : ""}
          </span>
          <span className="flex items-center gap-2 tabular-nums">
            {hiddenSummary && hiddenSummary.total_hidden_dishes > 0 && (
              <span className="bg-[#F2A900]/25 px-1.5 py-0.5 text-[11px] font-semibold">
                {hiddenSummary.total_hidden_dishes} filtered
              </span>
            )}
            <span>
              ₹{cart && cart.items.length > 0 ? cart.total : activeOrder ? activeOrder.total : 0}
            </span>
          </span>
        </button>
      </div>

      {/* Mobile bill bottom sheet */}
      {mobileSlipOpen && (
        <div
          className="fixed inset-0 z-40 flex items-end bg-[#14213D]/50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Order slip bill"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileSlipOpen(false);
          }}
        >
          <div className="max-h-[86vh] w-full overflow-y-auto bg-[#FBFCFD] px-3 pb-4 pt-3">
            <OrderSlip {...slipProps} onCloseMobile={() => setMobileSlipOpen(false)} />
          </div>
        </div>
      )}
    </div>
  );
}
