export const DIET_VALUES = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIET_VALUES)[number];

export const VEG_TYPE_VALUES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPE_VALUES)[number];

export const ORDER_STATUS_VALUES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUS_VALUES)[number];

export const ORDER_LIFECYCLE: readonly OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

export const CANCELLABLE_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "PLACED",
  "ACCEPTED",
]);

export const APPROVAL_SOURCE_VALUES = ["button", "message"] as const;
export type ApprovalSource = (typeof APPROVAL_SOURCE_VALUES)[number];

export const KNOWN_CITIES = [
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
] as const;
export type KnownCity = (typeof KNOWN_CITIES)[number];

export const HIGH_VALUE_ORDER_THRESHOLD_INR = 2000;
export const CONFIRMATION_TTL_MINUTES = 5;

export type DomainErrorCode =
  | "UNAUTHORIZED"
  | "VALIDATION_ERROR"
  | "RESTAURANT_NOT_FOUND"
  | "DISH_NOT_FOUND"
  | "ORDER_NOT_FOUND"
  | "RESTAURANT_CLOSED"
  | "OUTSIDE_OPEN_HOURS"
  | "DIET_VIOLATION"
  | "ALLERGEN_CONFLICT"
  | "DIFFERENT_RESTAURANT"
  | "CART_EMPTY"
  | "CONFIRMATION_NOT_FOUND"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_ALREADY_USED"
  | "CONFIRMATION_INVALIDATED"
  | "HIGH_VALUE_CONFIRMATION_REQUIRED"
  | "WEB_APPROVAL_REQUIRED"
  | "CANNOT_CANCEL"
  | "INVALID_ORDER_TRANSITION"
  | "EMAIL_TAKEN"
  | "INVALID_CREDENTIALS"
  | "UNKNOWN_CITY";

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: DomainErrorCode,
    message: string,
    status = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface SafetyDishInput {
  veg_type: string;
  jain_friendly: boolean;
  allergens: readonly string[];
}

export interface SafetyCheckResult {
  safe: boolean;
  diet_ok: boolean;
  allergen_conflicts: string[];
  blocked_reasons: string[];
}

export interface UserProfileSummary {
  id: string;
  email: string;
  name: string;
  diet: Diet;
  allergens: string[];
  city: string;
  address: string;
  lat: number;
  lng: number;
  default_budget: number | null;
}

export function getDeliveryFeeInr(): number {
  const raw = process.env.DELIVERY_FEE_INR;
  if (raw === undefined || raw.trim() === "") return 0;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return 0;
  return parsed;
}
