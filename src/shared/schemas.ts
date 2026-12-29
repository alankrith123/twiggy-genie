import { z } from 'zod';
import { findArea } from './areas';
import {
  CITIES,
  CUISINES,
  DEFAULT_BUDGET,
  DIETS,
  MAX_QUANTITY,
  ORDER_STATUSES,
  VEG_TYPES,
  parseAllergens,
  parseCity,
  parseDiet,
  singularise,
  words,
} from './domain';

/**
 * One set of schemas for the REST API, the MCP tools and the web app.
 * Descriptions are written for models: they are the only manual an outside assistant gets.
 */

// ---------------------------------------------------------------- what comes back

export const DishView = z.object({
  dish_id: z.string(),
  name: z.string(),
  price: z.number().int().describe('Rupees for one'),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().describe('0 none, 1 mild, 3 spicy, 5 very hot'),
  allergens: z.array(z.string()),
  rating: z.number(),
  eta_minutes: z.number().int().describe('Preparation plus travel to this user'),
});
export type DishView = z.infer<typeof DishView>;

export const RestaurantView = z.object({
  restaurant_id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  is_open: z.boolean().describe('false: cannot take orders now'),
  open_hours: z.string(),
  distance_km: z.number(),
});
export type RestaurantView = z.infer<typeof RestaurantView>;

export const SearchResult = z.object({
  summary: z.string().describe('What was found, or why nothing was'),
  note: z.string().optional(),
  filters: z.record(z.string(), z.unknown()).describe('Everything applied, including the profile'),
  match_count: z.number().int(),
  restaurants: z.array(
    RestaurantView.extend({ match_count: z.number().int(), dishes: z.array(DishView) }),
  ),
  blocked: z
    .array(z.object({ reason: z.string(), dish_count: z.number().int(), examples: z.array(z.string()) }))
    .describe('Dishes that fit the words but are not safe or not allowed for this user'),
  alternatives: z
    .array(
      DishView.extend({
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        differs: z.array(z.string()).describe('How it misses the request. Tell the user.'),
      }),
    )
    .describe('Only when nothing matched: safe dishes that come closest'),
  did_you_mean: z.array(RestaurantView).describe('Restaurants with a similar name. Ask the user which.'),
});
export type SearchResult = z.infer<typeof SearchResult>;

export const MenuView = z.object({
  restaurant: RestaurantView,
  note: z.string().optional(),
  dishes: z.array(DishView).describe('Dishes this user can order'),
  blocked_dishes: z
    .array(z.object({ dish_id: z.string(), name: z.string(), reason: z.string() }))
    .describe('On the menu, but against this user\'s diet or allergies. Cannot be added.'),
});
export type MenuView = z.infer<typeof MenuView>;

export const CartLine = z.object({
  dish_id: z.string(),
  name: z.string(),
  quantity: z.number().int(),
  unit_price: z.number().int(),
  line_total: z.number().int(),
  veg_type: z.enum(VEG_TYPES),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
});
export type CartLine = z.infer<typeof CartLine>;

export const CartView = z.object({
  restaurant: z.object({ restaurant_id: z.string(), name: z.string() }).nullable(),
  items: z.array(CartLine),
  total: z.number().int().describe('Rupees'),
  eta_minutes: z.number().int().nullable(),
  avoiding: z.array(z.string()).describe('Allergens avoided: the profile plus any given for this order'),
  diet: z.enum(DIETS).describe('Diet applied to this order'),
  note: z.string().optional().describe('Only when this order has limits that the profile does not have'),
  warnings: z.array(z.string()).describe('Tell the user about each of these'),
});
export type CartView = z.infer<typeof CartView>;

export const PreviewView = CartView.extend({
  confirmation_id: z.string(),
  expires_at: z.string().describe('The confirmation id stops working then'),
  address: z.string(),
  needs_second_confirmation: z
    .boolean()
    .describe('true above ₹2,000: place_order will ask for a second yes'),
  next_step: z.string(),
});
export type PreviewView = z.infer<typeof PreviewView>;

export const OrderView = z.object({
  order_id: z.string(),
  status: z.enum(ORDER_STATUSES),
  restaurant: z.object({ restaurant_id: z.string(), name: z.string() }),
  items: z.array(CartLine.pick({ dish_id: true, name: true, quantity: true, unit_price: true })),
  total: z.number().int(),
  address: z.string(),
  eta_minutes: z.number().int().describe('Estimate given when the order was placed'),
  placed_at: z.string(),
  timeline: z.array(z.object({ status: z.enum(ORDER_STATUSES), at: z.string() })),
  can_cancel: z.boolean(),
});
export type OrderView = z.infer<typeof OrderView>;

/** Something the user has ordered before, and can have again right now. */
export const UsualOrder = z.object({
  times: z.number().int(),
  /** Their newest order was this one. "The same as last time" is not always the usual. */
  last: z.boolean(),
  restaurant: OrderView.shape.restaurant,
  items: z.array(CartLine.pick({ dish_id: true, name: true, quantity: true })),
});
export type UsualOrder = z.infer<typeof UsualOrder>;

// ---------------------------------------------------------------- group orders

const Asked = z.object({ name: z.string(), quantity: z.number().int() });

/** The owner's side: until when the link works, and which friends asked for which dish. */
export const OwnGroup = z.object({
  until: z.string().nullable(),
  asked: z.record(z.string(), z.array(Asked)),
});
export type OwnGroup = z.infer<typeof OwnGroup>;

export const GroupLink = z.object({ link: z.string(), until: z.string() });
export type GroupLink = z.infer<typeof GroupLink>;

/** The friends' side. It says nothing about the owner's address, allergies or budget. */
export const GroupView = z.object({
  owner: z.string(),
  restaurant: OrderView.shape.restaurant.nullable(),
  /** Null until the owner has ordered. After that, nobody can change anything. */
  status: z.enum(ORDER_STATUSES).nullable(),
  items: z.array(
    CartLine.pick({ dish_id: true, name: true, quantity: true, unit_price: true }).extend({
      asked: z.array(Asked),
      mine: z.number().int(),
    }),
  ),
  total: z.number().int(),
  eta_minutes: z.number().int().nullable(),
});
export type GroupView = z.infer<typeof GroupView>;

export const GroupMenu = z.array(
  DishView.pick({ dish_id: true, name: true, price: true, veg_type: true, spice_level: true, allergens: true }),
);
export type GroupMenu = z.infer<typeof GroupMenu>;

/** How many of one dish a friend wants in total. Sending it twice changes nothing. */
export const GroupDishInput = z.object({
  guest: z.uuid(),
  /** The owner and the other friends see it, so it has to look like a name, without a tower of accents. */
  name: z
    .string()
    .trim()
    .regex(/^(?!.*\p{M}{5})\p{L}[\p{L}\p{M}\p{N} .'’-]{0,23}$/u, 'Please use a short name, up to 24 letters.'),
  quantity: z.number().int().min(0).max(10),
});
export type GroupDishInput = z.infer<typeof GroupDishInput>;

/** Sent over /api/events when something of the user's changes. */
export const UserEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cart') }),
  z.object({ type: z.literal('order'), order_id: z.string(), status: z.enum(ORDER_STATUSES) }),
]);
export type UserEvent = z.infer<typeof UserEvent>;

// ---------------------------------------------------------------- what goes in

/**
 * Models and other people's clients are loose with input: null for "not given", "300" for 300,
 * restaurantId for restaurant_id. Tidy that here, so a harmless slip does not fail an order. A field we
 * still do not know is left out, and `ignored` says so: otherwise it looks as if it had worked.
 * The published JSON Schema stays strict.
 */
function lenient<T extends z.ZodRawShape>(
  shape: T,
  tidy: (input: Record<string, unknown>) => void = () => {},
) {
  const isKnown = ([name]: [string, unknown]) => Object.hasOwn(shape, name);
  const tidied = z.preprocess((raw) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw ?? {};
    const input: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (value === null || value === undefined || value === '') continue;
      input[snakeCase(key)] = value === 'true' ? true : value === 'false' ? false : value;
    }
    tidy(input);
    return input;
  }, z.looseObject(shape).meta({ additionalProperties: false }));

  return tidied.transform((input) => {
    const given = Object.entries(input);
    const fields = Object.fromEntries(given.filter(isKnown)) as z.output<z.ZodObject<T>>;
    const unknown = given.filter((field) => !isKnown(field)).map(([name]) => name);
    if (unknown.length === 0) return fields as typeof fields & { ignored?: string };
    const ignored = `Not known here, so ignored: ${unknown.join(', ')}. The fields are ${Object.keys(shape).join(', ')}.`;
    return { ...fields, ignored };
  });
}

/** restaurantId → restaurant_id */
function snakeCase(name: string): string {
  return name.replace(/([a-z0-9])([A-Z]+)/g, '$1_$2').toLowerCase();
}

function rename(input: Record<string, unknown>, from: string | string[], to: string) {
  for (const name of [from].flat()) {
    if (input[to] === undefined && input[name] !== undefined) input[to] = input[name];
    delete input[name];
  }
}

/** Other names for our limits, as people's own clients send them. */
const PRICE_NAMES = ['budget', 'max_budget', 'price_max'];
const TIME_NAMES = ['max_eta', 'max_eta_min', 'max_delivery_minutes', 'max_delivery_time', 'max_minutes'];
const ALLERGEN_NAMES = ['allergens', 'allergies', 'allergy', 'avoid_allergens', 'avoid', 'exclude'];
const VEG_NAMES = ['veg', 'veg_only', 'is_veg', 'vegetarian'];
const JAIN_NAMES = ['jain', 'jain_only', 'is_jain', 'jain_friendly'];

/** The allergies in a call, under whatever names they came. With two names at once both count: none may get lost. */
export function allergensGiven(input: Record<string, unknown>): unknown[] {
  const given = Object.entries(input)
    .filter(([name, value]) => value && ['exclude_allergens', ...ALLERGEN_NAMES].includes(snakeCase(name)))
    .flatMap(([, value]) => value);
  return [...new Set(given)];
}

function tidyLimits(input: Record<string, unknown>) {
  const allergens = allergensGiven(input);
  for (const name of ALLERGEN_NAMES) delete input[name];
  if (allergens.length > 0) input.exclude_allergens = allergens;
  for (const [names, diet] of [[JAIN_NAMES, 'jain'], [VEG_NAMES, 'veg']] as const) {
    // A real model wrote `veg: "veg"`.
    if (names.some((name) => input[name] === true || parseDiet(String(input[name] ?? '')) === diet)) input.diet ??= diet;
    for (const name of names) delete input[name];
  }
  if (typeof input.diet === 'string') input.diet = parseDiet(input.diet) ?? input.diet;
}

/** A result line starts with "D2106 Medu Vada", and models copy that as it stands, into the id as well. */
function tidyId(input: Record<string, unknown>, name: string, pattern: RegExp) {
  const ids = new Set(String(input[name] ?? '').toUpperCase().match(pattern));
  // With two of them nobody knows which one is meant, so that stays as it is and is refused.
  if (ids.size === 1) input[name] = [...ids][0];
}
const DISH_ID = /\bD\d{4}\b/g;
const RESTAURANT_ID = /\bR\d{3}\b/g;

const spice = () => z.coerce.number().int().min(0).max(5).optional();

const limits = {
  exclude_allergens: z
    .array(z.string().max(40))
    .max(20)
    .optional()
    .describe('Allergies the user mentioned in this chat, e.g. ["peanut"]. Profile allergies always apply. Not for dislikes.'),
  diet: z
    .enum(DIETS)
    .optional()
    .describe('Only if the user asks for something stricter than their profile. The profile always applies.'),
};

const dishFilters = {
  query: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe(
      'Dish, cuisine or restaurant words only, e.g. "paneer biryani" or "Dosa Junction 7". ' +
        'Leave out moods, spice, price and time: those have their own fields.',
    ),
  max_price: z.coerce
    .number()
    .positive()
    .optional()
    .describe("Most to pay for one dish, in rupees. Search uses the user's budget when this is left out."),
  min_spice: spice().describe('3 for "spicy", 4 for "very spicy"'),
  max_spice: spice().describe('1 for "mild". For "less spicy", one below the current dish'),
};

/** Models write "ORD-7K2M" with a special hyphen, and pass it on like that. */
function tidyOrderId(input: Record<string, unknown>) {
  rename(input, 'id', 'order_id');
  if (typeof input.order_id === 'string') input.order_id = input.order_id.replace(/[\u2010-\u2015]/g, '-');
}

export const SearchInput = lenient(
  {
    ...dishFilters,
    cuisine: z.enum(CUISINES).optional().describe('Only when the user names a cuisine'),
    ...limits,
    max_eta_minutes: z.coerce.number().positive().optional().describe('Latest arrival, in minutes from now'),
    min_rating: z.coerce.number().min(0).max(5).optional().describe('Lowest restaurant rating'),
    sort: z
      .enum(['rating', 'price', 'fastest', 'nearest'])
      .optional()
      .describe('Default: rating, after what the restaurant of the cart has, because one order comes from one restaurant'),
    limit: z.coerce.number().int().min(1).max(10).optional().describe('Restaurants to return, default 5'),
  },
  (input) => {
    tidyLimits(input);
    rename(input, ['q', 'search'], 'query');
    rename(input, [...PRICE_NAMES, 'max_total'], 'max_price');
    rename(input, TIME_NAMES, 'max_eta_minutes');
    if (typeof input.cuisine === 'string') {
      const asked = words(input.cuisine);
      const known = CUISINES.find((name) => singularise(words(name)) === singularise(asked));
      // "Italian" is not on the list, but "no Italian here" beats a validation error.
      if (!known) input.query = [input.query, asked].filter(Boolean).join(' ');
      input.cuisine = known;
    }
  },
);
export type SearchInput = z.infer<typeof SearchInput>;

export const MenuInput = lenient(
  { restaurant_id: z.string().trim().describe('From search_restaurants, e.g. R001'), ...dishFilters, ...limits },
  (input) => {
    tidyLimits(input);
    rename(input, 'id', 'restaurant_id');
    tidyId(input, 'restaurant_id', RESTAURANT_ID);
    rename(input, PRICE_NAMES, 'max_price');
  },
);
export type MenuInput = z.infer<typeof MenuInput>;

export const AddToCartInput = lenient(
  {
    // Before the id on purpose. An assistant that has just written the name looks for the id next to that name.
    dish: z
      .string()
      .trim()
      .max(100)
      .optional()
      .describe(
        'The name of the dish, as the result writes it, e.g. Masala Dosa (Regular). Optional. If it names ' +
          'another dish than dish_id does, nothing changes: this catches an id taken from the wrong entry.',
      ),
    dish_id: z.string().trim().describe('From search_restaurants or get_menu, e.g. D0001'),
    quantity: z.coerce
      .number()
      .int()
      .min(0)
      .max(MAX_QUANTITY)
      .default(1)
      .describe('How many. "For two" means 2. 0 removes the dish.'),
    mode: z
      .enum(['add', 'set'])
      .default('add')
      .describe(
        '"add" adds to what is already there. "set" makes the quantity exactly this: use it for "make it two".',
      ),
    replaces: z
      .string()
      .trim()
      .optional()
      .describe('For a swap: the dish_id in the cart that this dish takes the place of.'),
    start_new_cart: z
      .boolean()
      .default(false)
      .describe('Empties the cart first. Only after the user agrees to give up what is in it.'),
    ...limits,
  },
  (input) => {
    tidyLimits(input);
    rename(input, ['id', 'item_id'], 'dish_id');
    rename(input, ['qty', 'count'], 'quantity');
    // A name that came along with the id is as good as one in its own field.
    if (/\p{L}{3}/u.test(String(input.dish_id ?? ''))) input.dish ??= input.dish_id;
    // A whole line of a result is longer than any name, and starts with it.
    if (typeof input.dish === 'string') input.dish = input.dish.trim().slice(0, 100);
    tidyId(input, 'dish_id', DISH_ID);
    tidyId(input, 'replaces', DISH_ID);
    // Some assistants fill in every field. An ordinary order must not fail over one that it could have left out.
    for (const name of ['dish', 'replaces']) {
      if (/^(null|none|n\/a|)$/i.test(String(input[name] ?? '').trim())) delete input[name];
    }
  },
);
export type AddToCartInput = z.infer<typeof AddToCartInput>;

export const PreviewInput = lenient(
  {
    max_total: z.coerce
      .number()
      .positive()
      .optional()
      .describe(
        'The most the user said they would pay for this order, e.g. 300 for "under 300". Leave it out if they named ' +
          'no price: the usual budget is not a limit, going above it only gives a warning.',
      ),
    ...limits,
  },
  (input) => {
    tidyLimits(input);
    rename(input, [...PRICE_NAMES, 'max_price'], 'max_total');
  },
);
export type PreviewInput = z.infer<typeof PreviewInput>;

export const PlaceOrderInput = lenient(
  {
    confirmation_id: z
      .string()
      .trim()
      .describe('From preview_order, after the user said yes to that preview'),
  },
  (input) => rename(input, 'id', 'confirmation_id'),
);
export type PlaceOrderInput = z.infer<typeof PlaceOrderInput>;

export const TrackOrderInput = lenient(
  { order_id: z.string().trim().optional().describe("Leave out for the user's latest order") },
  tidyOrderId,
);
export type TrackOrderInput = z.infer<typeof TrackOrderInput>;

export const CancelOrderInput = lenient(
  { order_id: z.string().trim().describe('From place_order or track_order') },
  tidyOrderId,
);
export type CancelOrderInput = z.infer<typeof CancelOrderInput>;

// ---------------------------------------------------------------- people

const profileFields = {
  diet: z.enum(DIETS),
  allergens: z.array(z.string().max(40)).max(20).transform(parseAllergens),
  budget: z.coerce.number().int().min(50).max(100_000),
  city: z.enum(CITIES),
  area: z.string(),
  address: z.string().trim().max(200),
};

const areaIsInCity = (profile: { city: (typeof CITIES)[number]; area: string }) =>
  findArea(profile.city, profile.area) !== undefined;
const AREA_ERROR = { path: ['area'], message: 'Pick an area in that city.' };

export const ProfileInput = z.object(profileFields).refine(areaIsInCity, AREA_ERROR);
export type ProfileInput = z.infer<typeof ProfileInput>;

const Email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Enter a valid email address.' }).max(254));

export const SignUpInput = z
  .object({
    name: z.string().trim().min(1, 'Enter your name.').max(60),
    email: Email,
    password: z.string().min(8, 'Use at least 8 characters.').max(200),
    ...profileFields,
  })
  .refine(areaIsInCity, AREA_ERROR);
export type SignUpInput = z.infer<typeof SignUpInput>;

export const LogInInput = z.object({ email: Email, password: z.string().min(1).max(200) });
export type LogInInput = z.infer<typeof LogInInput>;

export const ProfileView = z.object({
  name: z.string(),
  email: z.string().nullable(),
  diet: z.enum(DIETS),
  allergens: z.array(z.string()),
  budget: z.number().int(),
  city: z.enum(CITIES),
  area: z.string(),
  address: z.string(),
});
export type ProfileView = z.infer<typeof ProfileView>;

export const TokenView = z.object({
  id: z.string(),
  label: z.string(),
  created_at: z.string(),
  expires_at: z.string(),
});
export type TokenView = z.infer<typeof TokenView>;

export const NewTokenInput = z.object({ label: z.string().trim().min(1).max(60) });

/** What an assistant asks for when it sends its user to our page. The names are OAuth's. */
export const ConnectInput = z.object({
  response_type: z.literal('code'),
  client_id: z.string().max(8_000),
  redirect_uri: z.string().max(500),
  code_challenge: z.string().regex(/^[\w-]{43}$/),
  code_challenge_method: z.literal('S256'),
  state: z.string().max(4_000).optional(),
  resource: z.string().max(500).optional(),
});
export type ConnectInput = z.infer<typeof ConnectInput>;

/** Who is asking. The assistant chose the name itself, but not the site. */
export const ConnectAsk = z.object({
  name: z.string(),
  /** Where the user goes back to. Null for an app on their computer. */
  site: z.string().nullable(),
  known: z.boolean(),
});
export type ConnectAsk = z.infer<typeof ConnectAsk>;

/** POST /api/eval/token. The contract's words, plus the ones people are likely to send instead. */
export const EvalTokenInput = lenient(
  {
    diet: z.string().transform((raw, check) => {
      const diet = parseDiet(raw);
      if (diet) return diet;
      check.addIssue({ code: 'custom', message: `Use one of: ${DIETS.join(', ')}.` });
      return z.NEVER;
    }),
    allergens: z.array(z.string().max(40)).max(20).default([]).transform(parseAllergens),
    city: z
      .string()
      .default('Bengaluru')
      .transform((raw, check) => {
        const city = parseCity(raw);
        if (city) return city;
        check.addIssue({ code: 'custom', message: `Use one of: ${CITIES.join(', ')}.` });
        return z.NEVER;
      }),
    budget: z.coerce.number().min(1).max(1_000_000).default(DEFAULT_BUDGET).transform(Math.round),
  },
  (input) => {
    if (typeof input.allergens === 'string') input.allergens = [input.allergens];
  },
);
export type EvalTokenInput = z.infer<typeof EvalTokenInput>;

// ---------------------------------------------------------------- chat

export const ChatInput = z.object({
  /** Chosen by the client when it starts a conversation. */
  chat_id: z.uuid(),
  text: z.string().trim().min(1).max(1000),
});
export type ChatInput = z.infer<typeof ChatInput>;
