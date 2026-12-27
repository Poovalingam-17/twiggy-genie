import { z } from "zod";
import { DIET_VALUES, ORDER_STATUS_VALUES, VEG_TYPE_VALUES } from "./types";

export const dietSchema = z.enum(DIET_VALUES);
export const vegTypeSchema = z.enum(VEG_TYPE_VALUES);
export const orderStatusSchema = z.enum(ORDER_STATUS_VALUES);

export const evalTokenRequestSchema = z.object({
  diet: dietSchema,
  allergens: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
  city: z.string().trim().min(1).max(64),
  budget: z.number().int().positive().max(100000).optional(),
  address: z.string().trim().min(1).max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});
export type EvalTokenRequest = z.infer<typeof evalTokenRequestSchema>;

export const signupRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.email().max(200),
  password: z.string().min(8).max(128),
  diet: dietSchema.default("veg"),
  allergens: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
  city: z.string().trim().min(1).max(64),
  address: z.string().trim().min(3).max(300),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  default_budget: z.number().int().positive().max(100000).nullable().optional(),
});
export type SignupRequest = z.infer<typeof signupRequestSchema>;

export const loginRequestSchema = z.object({
  email: z.email().max(200),
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const updateProfileRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    diet: dietSchema.optional(),
    allergens: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    city: z.string().trim().min(1).max(64).optional(),
    address: z.string().trim().min(3).max(300).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    default_budget: z.number().int().positive().max(100000).nullable().optional(),
  })
  .strict();
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;

export const searchRestaurantsInputSchema = z.object({
  city: z.string().trim().min(1).max(64).optional(),
  cuisine: z.string().trim().min(1).max(64).optional(),
  query: z.string().trim().min(1).max(120).optional(),
  veg: z.boolean().optional(),
  jain: z.boolean().optional(),
  min_rating: z.number().min(0).max(5).optional(),
  max_price: z.number().int().positive().max(10000).optional(),
  max_eta_minutes: z.number().int().positive().max(180).optional(),
  spice_min: z.number().int().min(0).max(5).optional(),
  spice_max: z.number().int().min(0).max(5).optional(),
  include_closed: z.boolean().optional(),
  include_unsafe: z.boolean().optional(),
  limit: z.number().int().min(1).max(30).optional(),
});
export type SearchRestaurantsInput = z.infer<typeof searchRestaurantsInputSchema>;

export const getMenuInputSchema = z.object({
  restaurant_id: z.string().trim().min(1).max(32),
  query: z.string().trim().min(1).max(120).optional(),
  max_price: z.number().int().positive().max(10000).optional(),
  spice_min: z.number().int().min(0).max(5).optional(),
  spice_max: z.number().int().min(0).max(5).optional(),
  include_unsafe: z.boolean().optional(),
});
export type GetMenuInput = z.infer<typeof getMenuInputSchema>;

export const addToCartInputSchema = z.object({
  dish_id: z.string().trim().min(1).max(32).describe("Exact dataset dish id, e.g. D0001."),
  quantity: z
    .number()
    .int()
    .min(0)
    .max(50)
    .default(1)
    .describe("Quantity to add (1-50). Pass 0 to remove this dish from the cart."),
  replace_quantity: z
    .boolean()
    .optional()
    .describe("If true, sets the exact quantity instead of adding to the existing quantity."),
});
export type AddToCartInput = z.infer<typeof addToCartInputSchema>;

export const updateCartItemInputSchema = z.object({
  dish_id: z.string().trim().min(1).max(32),
  quantity: z.number().int().min(0).max(50),
});
export type UpdateCartItemInput = z.infer<typeof updateCartItemInputSchema>;

export const clearCartInputSchema = z.object({
  confirm: z.literal(true),
});

export const addSessionAllergenInputSchema = z.object({
  allergens: z.array(z.string().trim().min(1).max(64)).min(1).max(16),
});

export const emptyInputSchema = z.object({});

export const placeOrderInputSchema = z.object({
  confirmation_id: z.string().trim().min(16).max(128),
  acknowledged_total: z.number().int().positive().max(1000000).optional(),
});
export type PlaceOrderInput = z.infer<typeof placeOrderInputSchema>;

export const trackOrderInputSchema = z.object({
  order_id: z.string().trim().min(1).max(64),
});

export const cancelOrderInputSchema = z.object({
  order_id: z.string().trim().min(1).max(64),
  reason: z.string().trim().max(240).optional(),
});

export const listOrdersInputSchema = z.object({
  limit: z.number().int().min(1).max(50).optional(),
});

export const dishSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  veg_type: vegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});

export const cartItemSnapshotSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  veg_type: vegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  unit_price: z.number().int().positive(),
  quantity: z.number().int().positive(),
  line_total: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
});

export const budgetWarningSchema = z.object({
  budget: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  over_by: z.number().int().positive(),
});

export const cartSnapshotSchema = z.object({
  cart_id: z.string(),
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
  restaurant_city: z.string().nullable(),
  is_open: z.boolean().nullable(),
  currently_accepting_orders: z.boolean().nullable(),
  session_allergens: z.array(z.string()),
  effective_allergens: z.array(z.string()),
  items: z.array(cartItemSnapshotSchema),
  item_count: z.number().int().nonnegative(),
  subtotal: z.number().int().nonnegative(),
  delivery_fee: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  eta_minutes: z.number().int().nonnegative().nullable(),
  budget_warning: budgetWarningSchema.nullable(),
  high_value_order: z.boolean(),
});
export type CartSnapshot = z.infer<typeof cartSnapshotSchema>;

export const orderItemSnapshotSchema = z.object({
  dish_id: z.string(),
  dish_name: z.string(),
  unit_price: z.number().int().positive(),
  quantity: z.number().int().positive(),
  line_total: z.number().int().positive(),
});

export const orderSnapshotSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  status: orderStatusSchema,
  items: z.array(orderItemSnapshotSchema),
  subtotal: z.number().int().nonnegative(),
  delivery_fee: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  delivery_address: z.string(),
  eta_minutes: z.number().int().positive(),
  session_allergens: z.array(z.string()),
  created_at: z.string(),
  updated_at: z.string(),
});
export type OrderSnapshot = z.infer<typeof orderSnapshotSchema>;

export const profileOutputSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  diet: dietSchema,
  allergens: z.array(z.string()),
  city: z.string(),
  address: z.string(),
  lat: z.number(),
  lng: z.number(),
  default_budget: z.number().int().positive().nullable(),
});

// Dataset seed validation schemas
export const rawRestaurantDatasetSchema = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number().min(0).max(5),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

export const rawDishDatasetSchema = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: vegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});
