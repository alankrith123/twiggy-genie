import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  json,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  ALLERGENS,
  CITIES,
  CUISINES,
  DIETS,
  MAX_QUANTITY,
  ORDER_STATUSES,
  VEG_TYPES,
  type Allergen,
} from '../../shared/domain';

export const dietEnum = pgEnum('diet', DIETS);
export const vegTypeEnum = pgEnum('veg_type', VEG_TYPES);
export const orderStatusEnum = pgEnum('order_status', ORDER_STATUSES);
export const tokenKindEnum = pgEnum('token_kind', ['session', 'mcp']);

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => timestamptz('created_at').notNull().defaultNow();
const userId = () =>
  uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });
const allergenArray = sql.raw(`ARRAY[${ALLERGENS.map((name) => `'${name}'`).join(', ')}]::text[]`);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Null for eval users and guests: nobody can log in as them, they only have their token. */
    email: text('email').unique(),
    passwordHash: text('password_hash'),
    name: text('name').notNull(),
    isEval: boolean('is_eval').notNull().default(false),
    diet: dietEnum('diet').notNull(),
    /** Dataset names, plus any allergy we do not track ("sesame"), which is matched on dish names. */
    allergens: text('allergens').array().notNull(),
    budget: integer('budget').notNull(),
    city: text('city', { enum: CITIES }).notNull(),
    /** One of AREAS, which is where lat and lng come from. */
    area: text('area').notNull(),
    /** Flat, building and street. May be empty. */
    address: text('address').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    createdAt: createdAt(),
  },
  (t) => [check('users_budget_positive', sql`${t.budget} > 0`)],
);

/** Web sessions and MCP tokens. Only a hash is stored, so a database leak does not leak access. */
export const tokens = pgTable(
  'tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: userId(),
    tokenHash: text('token_hash').notNull().unique(),
    kind: tokenKindEnum('kind').notNull(),
    label: text('label').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('tokens_user').on(t.userId)],
);

/** An assistant swaps one of these for a token, once and within two minutes, after its user said yes. */
export const connectCodes = pgTable('connect_codes', {
  codeHash: text('code_hash').primaryKey(),
  userId: userId(),
  clientId: text('client_id').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  /** A hash of a text that only the assistant knows. */
  challenge: text('challenge').notNull(),
  expiresAt: timestamptz('expires_at').notNull(),
});

export const restaurants = pgTable(
  'restaurants',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    city: text('city', { enum: CITIES }).notNull(),
    cuisine: text('cuisine', { enum: CUISINES }).notNull(),
    /** Written by merchants. Some contain prompt injections, so this never reaches a model. */
    description: text('description').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    rating: doublePrecision('rating').notNull(),
    openHours: text('open_hours').notNull(),
    isOpen: boolean('is_open').notNull(),
    priceBand: integer('price_band').notNull(),
  },
  (t) => [index('restaurants_city').on(t.city)],
);

export const dishes = pgTable(
  'dishes',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    name: text('name').notNull(),
    vegType: vegTypeEnum('veg_type').notNull(),
    jainFriendly: boolean('jain_friendly').notNull(),
    spiceLevel: integer('spice_level').notNull(),
    allergens: text('allergens').array().notNull().$type<Allergen[]>(),
    price: integer('price').notNull(),
    prepMinutes: integer('prep_minutes').notNull(),
    rating: doublePrecision('rating').notNull(),
  },
  (t) => [
    index('dishes_restaurant').on(t.restaurantId),
    check('dishes_price_positive', sql`${t.price} > 0`),
    check('dishes_spice_range', sql`${t.spiceLevel} between 0 and 5`),
    check('dishes_allergens_known', sql`${t.allergens} <@ ${allergenArray}`),
  ],
);

/** What friends asked for in a group order, by the secret id of each friend's browser. */
export type Guests = Record<string, { name: string; quantity: number }>;

/** One cart per user, from one restaurant at a time. */
export const carts = pgTable('carts', {
  userId: userId().primaryKey(),
  restaurantId: text('restaurant_id').references(() => restaurants.id),
  /** Limits given for this order only ("no peanuts today"). They can only add to the profile. */
  extraAllergens: text('extra_allergens').array().notNull().default([]),
  extraDiet: dietEnum('extra_diet'),
  /** Set while friends can add dishes with a link. Like every secret, the link is only stored as a hash. */
  groupHash: text('group_hash').unique(),
  groupUntil: timestamptz('group_until'),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
});

export const cartItems = pgTable(
  'cart_items',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => carts.userId, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    /** Of everyone together. `guests` says how many of them friends asked for. */
    quantity: integer('quantity').notNull(),
    guests: jsonb('guests').notNull().default({}).$type<Guests>(),
    addedAt: timestamptz('added_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.dishId] }),
    check('cart_items_quantity', sql`${t.quantity} between 1 and ${sql.raw(String(MAX_QUANTITY))}`),
  ],
);

/** What preview_order hands out. Binds a "yes" to one user, one exact cart and a short time. */
export const confirmations = pgTable(
  'confirmations',
  {
    id: text('id').primaryKey(),
    userId: userId(),
    cartHash: text('cart_hash').notNull(),
    total: integer('total').notNull(),
    /** 1 from preview_order. 2 is issued by place_order when the total needs a second "yes". */
    step: integer('step').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    usedAt: timestamptz('used_at'),
    createdAt: createdAt(),
  },
  (t) => [index('confirmations_user').on(t.userId)],
);

export const orders = pgTable(
  'orders',
  {
    id: text('id').primaryKey(),
    userId: userId(),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    /** Not null and unique: no order without a confirmation, and no confirmation used twice. */
    confirmationId: text('confirmation_id')
      .notNull()
      .unique()
      .references(() => confirmations.id),
    status: orderStatusEnum('status').notNull(),
    total: integer('total').notNull(),
    address: text('address').notNull(),
    prepMinutes: integer('prep_minutes').notNull(),
    travelMinutes: integer('travel_minutes').notNull(),
    placedAt: timestamptz('placed_at').notNull(),
    /** When the simulator moves the order on. Null once it is delivered or cancelled. */
    nextStatusAt: timestamptz('next_status_at'),
    /** Moves here from the cart, so friends with the link can follow this order, but not see the next cart. */
    groupHash: text('group_hash'),
  },
  (t) => [
    index('orders_group').on(t.groupHash).where(sql`${t.groupHash} is not null`),
    index('orders_user_placed').on(t.userId, t.placedAt),
    index('orders_active').on(t.nextStatusAt).where(sql`${t.nextStatusAt} is not null`),
  ],
);

/** Names and prices are copied, so an old order still shows what was actually bought. */
export const orderItems = pgTable(
  'order_items',
  {
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    name: text('name').notNull(),
    price: integer('price').notNull(),
    quantity: integer('quantity').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.dishId] })],
);

export const orderEvents = pgTable(
  'order_events',
  {
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    status: orderStatusEnum('status').notNull(),
    at: timestamptz('at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.orderId, t.status] })],
);

export const chats = pgTable(
  'chats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: userId(),
    /** json, not jsonb: jsonb reorders keys, which would break the model provider's prompt cache. */
    messages: json('messages').notNull().$type<unknown[]>(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [index('chats_user_updated').on(t.userId, t.updatedAt)],
);

export type User = typeof users.$inferSelect;
export type Restaurant = typeof restaurants.$inferSelect;
export type Dish = typeof dishes.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;
