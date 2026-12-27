import { createHash } from "node:crypto";
import { normalizeAllergens } from "./safety";

export interface CartHashInput {
  user_id: string;
  cart_id: string;
  restaurant_id: string;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  diet: string;
  profile_allergens: readonly string[];
  session_allergens: readonly string[];
  items: readonly { dish_id: string; quantity: number; unit_price: number }[];
  subtotal: number;
  delivery_fee: number;
  total: number;
}

/**
 * Produces a deterministic SHA-256 hash over every field that affects order safety,
 * destination, or price. Any cart, price, address, or profile change changes this hash.
 */
export function computeCartHash(input: CartHashInput): string {
  const canonical = {
    user_id: input.user_id,
    cart_id: input.cart_id,
    restaurant_id: input.restaurant_id,
    delivery_address: input.delivery_address.trim(),
    delivery_lat: Number(input.delivery_lat.toFixed(6)),
    delivery_lng: Number(input.delivery_lng.toFixed(6)),
    diet: input.diet.trim().toLowerCase(),
    profile_allergens: normalizeAllergens(input.profile_allergens),
    session_allergens: normalizeAllergens(input.session_allergens),
    items: [...input.items]
      .map((item) => ({
        dish_id: item.dish_id,
        quantity: item.quantity,
        unit_price: item.unit_price,
      }))
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id)),
    subtotal: input.subtotal,
    delivery_fee: input.delivery_fee,
    total: input.total,
  };

  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

const EXACT_APPROVAL_PHRASES: ReadonlySet<string> = new Set([
  "yes",
  "y",
  "yep",
  "yeah",
  "yup",
  "confirm",
  "confirmed",
  "confirm order",
  "confirm it",
  "confirm and place order",
  "yes confirm",
  "yes please",
  "yes place it",
  "yes place order",
  "yes place the order",
  "yes go ahead",
  "go ahead",
  "go ahead and order",
  "go ahead and place it",
  "place order",
  "place the order",
  "place it",
  "ok confirm",
  "ok place it",
  "ok place order",
  "okay confirm",
  "okay place it",
  "haan",
  "ha",
  "haan ji",
  "ha ji",
  "haanji",
  "haji",
  "haan confirm",
  "ha confirm",
  "haan ji confirm",
  "ha ji confirm",
  "haan place order",
  "haan kar do",
  "haan kardo",
  "ha kar do",
  "ha kardo",
  "haan ji kar do",
  "ha ji kar do",
  "haan bhej do",
  "ha bhej do",
  "theek hai confirm",
  "theek hai place order",
  "ok kar do",
  "okay kar do",
  "proceed",
]);

const REJECTION_OR_MODIFICATION_PATTERN =
  /\b(no|not|never|don't|dont|wait|cancel|stop|hold|change|swap|remove|add|instead|actually|but|maybe|ignore|without|less|more|different|address|make it|two|three|four|five|nahi|nahin|mat|ruko|ruk|par|magar|lekin|badlo|badal|hatao|hata|dalna|daalna|aur|bina|zyada|jyada|kam|teen|ek|sirf|bas)\b/i;

/**
 * Deterministic server-side check for whether a Genie web user message is an
 * explicit, unambiguous approval to place the pending previewed order.
 * Rejects hedged messages ("yes but..."), edits, or injection-style text.
 */
export function isExplicitApproval(message: string): boolean {
  const normalized = message
    .trim()
    .toLowerCase()
    .replace(/[.!,?₹]/g, "")
    .replace(/\s+/g, " ");

  if (!normalized || normalized.length > 80) return false;
  if (REJECTION_OR_MODIFICATION_PATTERN.test(normalized)) return false;
  if (EXACT_APPROVAL_PHRASES.has(normalized)) return true;

  // Allow explicit approval paired with an exact rupee total, e.g. "yes confirm 2450" or "haan confirm 2450"
  return /^(yes|confirm|yes confirm|confirm order|go ahead|place order|haan|ha|ha ji|haan ji|haan confirm|ha confirm|ha ji confirm|haan ji confirm|haan kar do|ha kar do)( for| total| rs| inr)? \d{1,7}$/.test(
    normalized,
  );
}

/**
 * Checks whether the user's explicit approval message also acknowledges the exact
 * high-value total (required when total > ₹2,000 if approving via text instead of button).
 */
export function explicitlyAcknowledgesTotal(message: string, expectedTotal: number): boolean {
  if (!isExplicitApproval(message)) return false;
  const digitsOnlyMatches = message.replace(/,/g, "").match(/\d+/g);
  if (!digitsOnlyMatches) return false;
  return digitsOnlyMatches.some((match) => Number(match) === expectedTotal);
}
