import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SafeReplyText from "@/components/SafeReplyText";
import { extractRequestBudgetInr, resolveEffectiveBudget } from "@/domain/budget";
import { assertCityConsistency, findCityMismatch } from "@/domain/geo";

describe("fix 1: safe reply markdown rendering (zero raw HTML)", () => {
  it("renders **bold**, *italic*, code, and bullet lists cleanly without raw stars", () => {
    const html = renderToStaticMarkup(
      createElement(SafeReplyText, {
        text: "**Mysore Masala Dosa** (`D0001`) is *spicy*.\n- ₹343 total\n- <script>alert(1)</script>",
      }),
    );
    expect(html).toContain("<strong");
    expect(html).toContain("Mysore Masala Dosa");
    expect(html).toContain("<em");
    expect(html).toContain("<code");
    expect(html).toContain("<ul");
    expect(html).not.toContain("**");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});

describe("fix 2: request budget override vs profile default", () => {
  it("extracts explicit per-request rupee limits from English and Hinglish phrasing", () => {
    expect(extractRequestBudgetInr("order something spicy under ₹300")).toBe(300);
    expect(extractRequestBudgetInr("a dinner below Rs. 350 please")).toBe(350);
    expect(extractRequestBudgetInr("budget of 450 today")).toBe(450);
    expect(extractRequestBudgetInr("kuch teekha 300 ke andar")).toBe(300);
    expect(extractRequestBudgetInr("within ₹1,200")).toBe(1200);
    expect(extractRequestBudgetInr("make it two")).toBeNull();
    expect(extractRequestBudgetInr("something nice")).toBeNull();
  });

  it("uses stated request budget instead of lower profile budget, falling back when absent", () => {
    // User profile budget is ₹200, request states "under ₹300" -> effective is ₹300 (no warning for ₹260)
    expect(resolveEffectiveBudget(200, 300)).toBe(300);
    expect(260 > resolveEffectiveBudget(200, 300)!).toBe(false);

    // Request states NO limit -> keep profile budget ₹200 (warning fires for ₹260)
    expect(resolveEffectiveBudget(200, null)).toBe(200);
    expect(260 > resolveEffectiveBudget(200, null)!).toBe(true);
  });
});

describe("fix 3: address & coordinate city consistency", () => {
  it("rejects an address naming a different dataset city", () => {
    const m1 = findCityMismatch({
      city: "Bengaluru",
      address: "12 Bandra West, Mumbai",
    });
    expect(m1.mismatch).toBe(true);
    expect(m1.conflicting_city).toBe("Mumbai");
    expect(() =>
      assertCityConsistency({ city: "Bengaluru", address: "12 Bandra West, Mumbai" }),
    ).toThrow(/Mumbai.*Bengaluru/);

    // Alias support (Bangalore -> Bengaluru matches Bengaluru)
    expect(
      findCityMismatch({ city: "Bengaluru", address: "MG Road, Bangalore" }).mismatch,
    ).toBe(false);

    // Generic street without city name passes
    expect(
      findCityMismatch({ city: "Pune", address: "14 FC Road, Apt 3B" }).mismatch,
    ).toBe(false);
  });

  it("rejects coordinates outside the 60km radius of the selected city", () => {
    // Delhi coords given for Bengaluru
    const m = findCityMismatch({
      city: "Bengaluru",
      address: "12 MG Road",
      lat: 28.6139,
      lng: 77.209,
    });
    expect(m.mismatch).toBe(true);
    expect(m.distance_km).toBeGreaterThan(1000);

    // Indiranagar Bengaluru coords pass for Bengaluru
    expect(
      findCityMismatch({
        city: "Bengaluru",
        address: "12 MG Road, Indiranagar",
        lat: 12.9716,
        lng: 77.6412,
      }).mismatch,
    ).toBe(false);
  });
});
