import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import {
  APPROVAL_SOURCE_VALUES,
  DIET_VALUES,
  ORDER_STATUS_VALUES,
  VEG_TYPE_VALUES,
} from "../domain/types";

export const dietEnum = pgEnum("diet_enum", DIET_VALUES);
export const vegTypeEnum = pgEnum("veg_type_enum", VEG_TYPE_VALUES);
export const orderStatusEnum = pgEnum("order_status_enum", ORDER_STATUS_VALUES);
export const approvalSourceEnum = pgEnum("approval_source_enum", APPROVAL_SOURCE_VALUES);

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  name: text("name").notNull(),
  diet: dietEnum("diet").notNull().default("veg"),
  allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
  city: text("city").notNull(),
  address: text("address").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  defaultBudget: integer("default_budget"),
  isEvalUser: boolean("is_eval_user").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    label: text("label").notNull(), // 'web' | 'mcp' | 'eval'
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("api_tokens_user_idx").on(table.userId)],
);

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(), // R001..R120
    name: text("name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    description: text("description").notNull(), // UNTRUSTED DATA
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: doublePrecision("rating").notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull(),
    priceBand: integer("price_band").notNull(),
  },
  (table) => [index("restaurants_city_cuisine_open_idx").on(table.city, table.cuisine, table.isOpen)],
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(), // D0001..D3000
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(), // UNTRUSTED DATA
    vegType: vegTypeEnum("veg_type").notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: integer("spice_level").notNull(), // 0..5 in actual dataset
    allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
    price: integer("price").notNull(), // integer INR
    prepMinutes: integer("prep_minutes").notNull(),
    rating: doublePrecision("rating").notNull(),
  },
  (table) => [
    index("dishes_restaurant_idx").on(table.restaurantId),
    index("dishes_veg_jain_price_idx").on(table.vegType, table.jainFriendly, table.price),
  ],
);

export const carts = pgTable("carts", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  sessionAllergens: text("session_allergens").array().notNull().default(sql`'{}'::text[]`),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const cartItems = pgTable(
  "cart_items",
  {
    id: text("id").primaryKey(),
    cartId: text("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("cart_items_cart_dish_uidx").on(table.cartId, table.dishId),
    check("cart_items_quantity_positive", sql`${table.quantity} > 0`),
  ],
);

export const chatSessions = pgTable(
  "chat_sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("chat_sessions_user_idx").on(table.userId)],
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => chatSessions.id, { onDelete: "cascade" }),
    role: text("role").notNull(), // 'user' | 'assistant' | 'tool'
    content: text("content").notNull(),
    toolCalls: jsonb("tool_calls"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("chat_messages_session_created_idx").on(table.sessionId, table.createdAt)],
);

export const orderConfirmations = pgTable(
  "order_confirmations",
  {
    id: text("id").primaryKey(), // CSPRNG base64url token
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cartId: text("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    cartHash: text("cart_hash").notNull(),
    deliveryAddress: text("delivery_address").notNull(),
    deliveryLat: doublePrecision("delivery_lat").notNull(),
    deliveryLng: doublePrecision("delivery_lng").notNull(),
    subtotal: integer("subtotal").notNull(),
    deliveryFee: integer("delivery_fee").notNull(),
    total: integer("total").notNull(),
    requiresHighValueConfirm: boolean("requires_high_value_confirm").notNull().default(false),
    chatSessionId: text("chat_session_id").references(() => chatSessions.id, {
      onDelete: "set null",
    }),
    webApprovedAt: timestamp("web_approved_at", { withTimezone: true }),
    webApprovalSource: approvalSourceEnum("web_approval_source"),
    webHighValueAckTotal: integer("web_high_value_ack_total"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("order_confirmations_user_expires_idx").on(table.userId, table.expiresAt)],
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    confirmationId: text("confirmation_id")
      .notNull()
      .unique()
      .references(() => orderConfirmations.id),
    status: orderStatusEnum("status").notNull().default("PLACED"),
    subtotal: integer("subtotal").notNull(),
    deliveryFee: integer("delivery_fee").notNull(),
    total: integer("total").notNull(),
    deliveryAddress: text("delivery_address").notNull(),
    deliveryLat: doublePrecision("delivery_lat").notNull(),
    deliveryLng: doublePrecision("delivery_lng").notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    sessionAllergens: text("session_allergens").array().notNull().default(sql`'{}'::text[]`),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    preparingAt: timestamp("preparing_at", { withTimezone: true }),
    outForDeliveryAt: timestamp("out_for_delivery_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("orders_user_created_idx").on(table.userId, table.createdAt)],
);

export const orderItems = pgTable(
  "order_items",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    dishName: text("dish_name").notNull(),
    unitPrice: integer("unit_price").notNull(),
    quantity: integer("quantity").notNull(),
    lineTotal: integer("line_total").notNull(),
  },
  (table) => [index("order_items_order_idx").on(table.orderId)],
);

export const orderEvents = pgTable(
  "order_events",
  {
    id: serial("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    status: orderStatusEnum("status").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("order_events_order_idx").on(table.orderId)],
);
