/**
 * Playwright E2E flow: sign up -> order -> preview -> confirm -> track.
 * Run against a live or local running server:
 *   E2E_BASE_URL=http://localhost:3000 npx playwright test tests/e2e/order-flow.spec.ts
 *
 * Kept dependency-light using dynamic import or @playwright/test when installed.
 */
import { describe, expect, it } from "vitest";

const E2E_URL = process.env.E2E_BASE_URL?.replace(/\/$/, "");
const describeE2E = E2E_URL ? describe : describe.skip;

describeE2E("E2E browser flow: sign up -> order -> confirm -> track", () => {
  it("completes signup, places an order with explicit confirmation, and shows Confirmed + tracker", async () => {
    const pwModuleName = "playwright";
    const { chromium } = (await import(/* @vite-ignore */ pwModuleName)) as {
      chromium: {
        launch: (opts: { headless: boolean }) => Promise<{
          newPage: (opts: { viewport: { width: number; height: number } }) => Promise<{
            goto: (url: string) => Promise<unknown>;
            fill: (sel: string, val: string) => Promise<void>;
            selectOption: (sel: string, val: string) => Promise<void>;
            click: (sel: string) => Promise<void>;
            waitForURL: (url: string) => Promise<void>;
            locator: (sel: string) => {
              first: () => {
                waitFor: (opts: { timeout: number }) => Promise<void>;
                click: () => Promise<void>;
                isVisible: () => Promise<boolean>;
              };
            };
          }>;
          close: () => Promise<void>;
        }>;
      };
    };
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const email = `e2e-${Date.now()}@twiggy.local`;

    try {
      await page.goto(`${E2E_URL}/signup`);
      await page.fill("#name", "E2E Tester");
      await page.selectOption("#city", "Bengaluru");
      await page.fill("#email", email);
      await page.fill("#password", "TwiggyE2E123!");
      await page.fill("#address", "42 Indiranagar 100ft Road, Bengaluru");
      await page.selectOption("#diet", "veg");
      await page.click('button[type="submit"]');
      await page.waitForURL(`${E2E_URL}/`);

      // Order via real chat input
      await page.fill("#genie-input", "Order Mysore Masala Dosa from R001 and show me the preview");
      await page.click('button:has-text("Send")');

      // Wait for explicit Confirm button rendered strictly after preview_order
      const confirmBtn = page.locator('button:has-text("Confirm")').first();
      await confirmBtn.waitFor({ timeout: 30_000 });
      await confirmBtn.click();

      // Verify rubber stamp "Confirmed" and tracking timeline appear on the order slip
      await page.locator('text="Confirmed"').first().waitFor({ timeout: 15_000 });
      await expect(page.locator('text="Order status"').first().isVisible()).resolves.toBe(true);
    } finally {
      await browser.close();
    }
  });
});
