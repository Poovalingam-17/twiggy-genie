"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { CartSnapshot, OrderSnapshot } from "@/domain/schemas";
import { DIET_VALUES, KNOWN_CITIES, type UserProfileSummary } from "@/domain/types";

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

interface PreviewState {
  confirmation_id: string;
  expires_at: string;
  delivery_address: string;
  requires_high_value_confirmation: boolean;
  cart: CartSnapshot;
}

interface OrderEventEntry {
  status: string;
  note: string | null;
  created_at: string;
}

const KNOWN_ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"];
const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

const EXAMPLE_PROMPTS = [
  "Order something spicy under ₹300 that arrives in 30 minutes",
  "Chinese food, I am allergic to soy",
  "What's my usual?",
];

export default function GenieWorkspace() {
  const [profile, setProfile] = useState<UserProfileSummary | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [cart, setCart] = useState<CartSnapshot | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [activeOrder, setActiveOrder] = useState<OrderSnapshot | null>(null);
  const [orderEvents, setOrderEvents] = useState<OrderEventEntry[]>([]);
  const [sseState, setSseState] = useState<"idle" | "live" | "reconnecting">("idle");
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileDraft, setProfileDraft] = useState<{
    address: string;
    city: string;
    diet: string;
    allergens: string[];
    budget: string;
  } | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const msgSeqRef = useRef(0);
  const nextId = (prefix: string) => {
    msgSeqRef.current += 1;
    return `${prefix}-${msgSeqRef.current}`;
  };

  const refreshCart = useCallback(async () => {
    const res = await fetch("/api/cart", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      setCart(data.cart ?? null);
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
          events: OrderEventEntry[];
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

      await refreshCart();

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

      setAuthChecked(true);
    }
    bootstrap();
    return () => {
      active = false;
      eventSourceRef.current?.close();
    };
  }, [connectOrderSse, refreshCart]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streaming]);

  async function sendMessage(rawText: string) {
    const text = rawText.trim();
    if (!text || streaming) return;
    setErrorBanner(null);
    setInput("");
    setStreaming(true);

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
            preview?: PreviewState;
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
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, tool_calls: [...m.tool_calls, payload.trace!] }
                  : m,
              ),
            );
          } else if (payload.type === "cart" && payload.cart) {
            setCart(payload.cart);
            setPreview(null);
          } else if (payload.type === "preview" && payload.preview) {
            setPreview(payload.preview);
            setCart(payload.preview.cart);
          } else if (payload.type === "order" && payload.order) {
            setActiveOrder(payload.order);
            setPreview(null);
            connectOrderSse(payload.order.id);
            await refreshCart();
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
      setErrorBanner("Stream interrupted. Your cart is safe — try again.");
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
      await refreshCart();
      connectOrderSse(data.order.id);
      setMessages((prev) => [
        ...prev,
        {
          id: nextId("c"),
          role: "assistant",
          content: `Confirmed! Order ${data.order.id} placed at ${data.order.restaurant_name} for ₹${data.order.total}.`,
          tool_calls: [],
        },
      ]);
    } catch {
      setErrorBanner("Network error confirming order.");
    } finally {
      setConfirmBusy(false);
    }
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
      body: JSON.stringify({ reason: "Cancelled by user from Genie" }),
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
      await refreshCart();
    } else {
      setErrorBanner(data?.error?.message ?? "Could not update profile.");
    }
  }

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    setProfile(null);
    setMessages([]);
    setCart(null);
    setPreview(null);
    setActiveOrder(null);
    eventSourceRef.current?.close();
  }

  if (!authChecked) {
    return (
      <main className="flex min-h-screen items-center justify-center p-8 text-sm text-stone-600">
        Loading Twiggy Genie...
      </main>
    );
  }

  if (!profile) {
    return (
      <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center px-6 py-16">
        <h1 className="text-3xl font-bold text-stone-900">Twiggy Genie</h1>
        <p className="mt-3 text-base text-stone-700">
          Order food with diet, allergen, budget, and confirmation guardrails enforced in code.
        </p>
        <div className="mt-6 flex gap-3">
          <Link href="/login" className="bg-stone-900 px-4 py-2 text-sm font-medium text-white">
            Sign in
          </Link>
          <Link
            href="/signup"
            className="border border-stone-900 px-4 py-2 text-sm font-medium text-stone-900"
          >
            Create account
          </Link>
        </div>
      </main>
    );
  }

  return (
    <div className="mx-auto grid min-h-screen max-w-6xl grid-cols-1 gap-4 p-4 lg:grid-cols-[1fr_360px]">
      {/* Left: Chat & Trace */}
      <section className="flex min-h-[82vh] flex-col border border-stone-300 bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-3">
          <div>
            <h1 className="text-lg font-bold text-stone-900">Twiggy Genie</h1>
            <p className="text-xs text-stone-600">
              {profile.city} · {profile.diet}
              {profile.allergens.length > 0 ? ` · no ${profile.allergens.join(", ")}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setProfileOpen((v) => !v)}
              className="border border-stone-300 px-2.5 py-1 hover:bg-stone-100"
            >
              Profile
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="border border-stone-300 px-2.5 py-1 hover:bg-stone-100"
            >
              Sign out
            </button>
          </div>
        </header>

        {profileOpen && profileDraft && (
          <form onSubmit={handleSaveProfile} className="space-y-3 border-b border-stone-200 bg-stone-50 p-4 text-xs">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                value={profileDraft.address}
                onChange={(e) => setProfileDraft({ ...profileDraft, address: e.target.value })}
                placeholder="Delivery address"
                className="border border-stone-300 bg-white px-2 py-1.5 sm:col-span-2"
              />
              <select
                value={profileDraft.city}
                onChange={(e) => setProfileDraft({ ...profileDraft, city: e.target.value })}
                className="border border-stone-300 bg-white px-2 py-1.5"
              >
                {KNOWN_CITIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <select
                value={profileDraft.diet}
                onChange={(e) => setProfileDraft({ ...profileDraft, diet: e.target.value })}
                className="border border-stone-300 bg-white px-2 py-1.5"
              >
                {DIET_VALUES.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
              <input
                type="number"
                placeholder="Budget (₹)"
                value={profileDraft.budget}
                onChange={(e) => setProfileDraft({ ...profileDraft, budget: e.target.value })}
                className="w-28 border border-stone-300 bg-white px-2 py-1.5"
              />
              <div className="flex flex-wrap gap-2">
                {KNOWN_ALLERGENS.map((a) => (
                  <label key={a} className="flex items-center gap-1">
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
                    {a}
                  </label>
                ))}
              </div>
              <button type="submit" className="bg-stone-900 px-3 py-1.5 text-white">
                Save profile
              </button>
            </div>
          </form>
        )}

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {messages.length === 0 && (
            <div className="space-y-2 py-6">
              <p className="text-sm text-stone-600">Try an order:</p>
              <div className="flex flex-wrap gap-2">
                {EXAMPLE_PROMPTS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => sendMessage(p)}
                    className="border border-stone-300 px-3 py-1.5 text-left text-xs hover:bg-stone-100"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => (
            <div key={m.id} className={m.role === "user" ? "text-right" : "text-left"}>
              <div
                className={
                  m.role === "user"
                    ? "inline-block max-w-[85%] bg-stone-900 px-3 py-2 text-sm text-white"
                    : "inline-block max-w-[92%] border border-stone-200 bg-stone-50 px-3 py-2 text-sm whitespace-pre-wrap text-stone-900"
                }
              >
                {m.content || (streaming && m.role === "assistant" ? "Thinking..." : "")}
              </div>

              {m.tool_calls && m.tool_calls.length > 0 && (
                <div className="mt-2 space-y-1 text-left">
                  {m.tool_calls.map((t) => (
                    <details
                      key={t.call_id}
                      className="border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <summary className="cursor-pointer font-mono text-stone-700">
                        {t.ok ? "OK" : "ERR"} · {t.name} · {t.duration_ms}ms
                      </summary>
                      <div className="mt-1.5 space-y-1 font-mono text-[11px] text-stone-600">
                        <div>in: {JSON.stringify(t.input)}</div>
                        <div className="max-h-40 overflow-auto">
                          out: {JSON.stringify(t.output)}
                        </div>
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </div>
          ))}
          <div ref={messagesEndRef} />
        </div>

        {errorBanner && (
          <div className="border-t border-red-200 bg-red-50 px-4 py-2 text-xs text-red-800">
            {errorBanner}
          </div>
        )}

        <form onSubmit={onSubmit} className="flex gap-2 border-t border-stone-200 p-3">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask Genie to find, edit, preview, or track an order..."
            disabled={streaming}
            className="flex-1 border border-stone-300 px-3 py-2 text-sm disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={streaming || !input.trim()}
            className="bg-stone-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {streaming ? "Working..." : "Send"}
          </button>
        </form>
      </section>

      {/* Right: Cart, Preview & Live Order Tracker */}
      <aside className="space-y-4">
        <div className="border border-stone-300 bg-white p-4">
          <h2 className="text-base font-bold text-stone-900">Order Bill</h2>
          {!cart || cart.items.length === 0 ? (
            <p className="mt-2 text-xs text-stone-500">Your cart is empty.</p>
          ) : (
            <div className="mt-3 space-y-2 text-sm">
              <div className="font-medium text-stone-800">{cart.restaurant_name}</div>
              {cart.session_allergens.length > 0 && (
                <div className="text-xs text-amber-800">
                  Session restrictions: no {cart.session_allergens.join(", ")}
                </div>
              )}
              <ul className="divide-y divide-stone-200 border-y border-stone-200 py-1">
                {cart.items.map((item) => (
                  <li key={item.dish_id} className="flex justify-between py-1 text-xs">
                    <span>
                      {item.quantity} × {item.name}
                    </span>
                    <span className="tabular-nums">₹{item.line_total}</span>
                  </li>
                ))}
              </ul>
              <div className="flex justify-between text-sm font-bold">
                <span>Total (no hidden fees)</span>
                <span className="tabular-nums">₹{cart.total}</span>
              </div>
              {cart.eta_minutes !== null && (
                <div className="text-xs text-stone-600">ETA ~{cart.eta_minutes} min</div>
              )}
              {cart.budget_warning && (
                <div className="text-xs text-red-700">
                  Over your ₹{cart.budget_warning.budget} budget by ₹{cart.budget_warning.over_by}.
                </div>
              )}
            </div>
          )}

          {preview && (
            <div className="mt-4 space-y-2 border-t border-dashed border-stone-400 pt-3">
              <p className="text-xs text-stone-700">
                Deliver to: <span className="font-medium">{preview.delivery_address}</span>
              </p>
              {preview.requires_high_value_confirmation ? (
                <button
                  type="button"
                  disabled={confirmBusy}
                  onClick={() => handleConfirmOrder(true)}
                  className="w-full bg-red-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                >
                  Confirm high-value order: ₹{preview.cart.total}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={confirmBusy}
                  onClick={() => handleConfirmOrder(false)}
                  className="w-full bg-green-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                >
                  Confirm & place order (₹{preview.cart.total})
                </button>
              )}
            </div>
          )}
        </div>

        {activeOrder && (
          <div className="border border-stone-300 bg-white p-4 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-stone-900">Order {activeOrder.id}</h2>
              <span className="text-[11px] text-stone-500">
                {sseState === "live" ? "Live SSE" : sseState === "reconnecting" ? "Reconnecting..." : activeOrder.status}
              </span>
            </div>
            <p className="mt-1 text-stone-600">
              {activeOrder.restaurant_name} · ₹{activeOrder.total} · ETA ~{activeOrder.eta_minutes}m
            </p>
            <div className="mt-3 space-y-1">
              {LIFECYCLE.map((step) => {
                const currentIdx = LIFECYCLE.indexOf(activeOrder.status);
                const stepIdx = LIFECYCLE.indexOf(step);
                const done = activeOrder.status !== "CANCELLED" && stepIdx <= currentIdx;
                return (
                  <div
                    key={step}
                    className={done ? "font-semibold text-green-800" : "text-stone-400"}
                  >
                    {done ? "[x]" : "[ ]"} {step}
                  </div>
                );
              })}
              {activeOrder.status === "CANCELLED" && (
                <div className="font-semibold text-red-700">[x] CANCELLED</div>
              )}
            </div>
            {orderEvents.length > 0 && (
              <p className="mt-2 text-[11px] text-stone-500">
                Latest: {orderEvents[orderEvents.length - 1]?.note}
              </p>
            )}
            <div className="mt-3 flex gap-2">
              {activeOrder.status !== "DELIVERED" && activeOrder.status !== "CANCELLED" && (
                <button
                  type="button"
                  onClick={handleAdvanceOrder}
                  className="border border-stone-300 px-2.5 py-1 hover:bg-stone-100"
                >
                  Advance status
                </button>
              )}
              {(activeOrder.status === "PLACED" || activeOrder.status === "ACCEPTED") && (
                <button
                  type="button"
                  onClick={handleCancelOrder}
                  className="border border-red-300 px-2.5 py-1 text-red-700 hover:bg-red-50"
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
