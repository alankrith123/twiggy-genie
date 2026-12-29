import { eq, inArray } from 'drizzle-orm';
import { allergensToAvoid, splitWanted } from '../../shared/avoid';
import {
  CUISINES,
  DIET_LABELS,
  allergenLabel,
  baseName,
  parseAllergens,
  rupees,
  singularise,
  words,
  type Diet,
} from '../../shared/domain';
import type {
  DishView,
  MenuInput,
  MenuView,
  RestaurantView,
  SearchInput,
  SearchResult,
} from '../../shared/schemas';
import { dishes, restaurants, type Dish, type Restaurant, type User } from '../db/schema';
import { cartLimits, describeExtras, dishNames, readCart, tighten, type CartState } from './cart';
import { RuleError, type Ctx } from './context';
import { distanceKm, travelMinutes } from './geo';
import { findConflict, limitsFor, untrackedWarnings, type Limits } from './guardrails';
import { meant } from './spelling';

interface Candidate {
  dish: Dish;
  restaurant: Restaurant;
  eta: number;
  km: number;
}

/** One filter, with the sentence to say if it is the one that leaves nothing. */
interface Check {
  keep(c: Candidate): boolean;
  whenNoneLeft(removed: Candidate[]): string;
}

const DISHES_PER_RESTAURANT = 3;
const MAX_ALTERNATIVES = 5;

// ---------------------------------------------------------------- search

export async function search(ctx: Ctx, user: User, input: SearchInput): Promise<SearchResult> {
  const all = await ctx.db.select().from(restaurants);
  const local = all.filter((r) => r.city === user.city);
  const menu = await ctx.db
    .select()
    .from(dishes)
    .where(inArray(dishes.restaurantId, local.map((r) => r.id)));

  const query = await putRight(ctx, readQuery(input.query ?? '', all), menu, all);
  const named = query.restaurant;
  const cart = await readCart(ctx.db, user.id, ctx.now());
  const { limits, note } = limitsOfCall(user, cart, input, query);
  const maxPrice = input.max_price ?? user.budget;
  const minSpice = input.min_spice ?? query.minSpice;
  const maxSpice = input.max_spice ?? query.maxSpice;
  const byId = new Map(local.map((r) => [r.id, r]));
  const candidates = menu.map((dish) => toCandidate(dish, byId.get(dish.restaurantId)!, user));

  const wanted = describeWanted(query.terms, input.cuisine, named);
  const fitsWords = (c: Candidate) =>
    (!named || c.restaurant.id === named.id) &&
    (!input.cuisine || c.restaurant.cuisine === input.cuisine) &&
    fitsQuery(c, query);
  const isSafe = (c: Candidate) => findConflict(c.dish, limits) === null;

  const checks: Check[] = [
    {
      keep: fitsWords,
      whenNoneLeft: () =>
        named && named.city !== user.city
          ? `${named.name} is in ${named.city}, too far to deliver to ${user.city}.`
          : `No ${wanted} in ${user.city}.`,
    },
    {
      keep: isSafe,
      whenNoneLeft: (removed) =>
        `${user.city} has ${wanted}, but this user cannot have any of it: ` +
        `${groupConflicts(removed, limits)
          .map((group) => group.reason)
          .join('; ')}.`,
    },
    {
      keep: (c) => c.restaurant.isOpen,
      whenNoneLeft: (removed) =>
        `Closed now: ${[...new Set(removed.map((c) => c.restaurant.name))].join(', ')}.`,
    },
    {
      keep: (c) => c.restaurant.rating >= (input.min_rating ?? 0),
      whenNoneLeft: (removed) =>
        `The best rated option has ${Math.max(...removed.map((c) => c.restaurant.rating))}, ` +
        `below ${input.min_rating}.`,
    },
    {
      keep: (c) => c.dish.spiceLevel >= (minSpice ?? 0) && c.dish.spiceLevel <= (maxSpice ?? 5),
      whenNoneLeft: () => 'Nothing left has that spice level.',
    },
    {
      keep: (c) => c.dish.price <= maxPrice,
      whenNoneLeft: (removed) =>
        `The cheapest left is ${rupees(Math.min(...removed.map((c) => c.dish.price)))}, ` +
        `above ${rupees(maxPrice)}${input.max_price ? '' : ' (the budget in the profile)'}.`,
    },
    {
      keep: (c) => c.eta <= (input.max_eta_minutes ?? Infinity),
      whenNoneLeft: (removed) =>
        `The fastest left takes ${Math.min(...removed.map((c) => c.eta))} minutes, ` +
        `longer than ${input.max_eta_minutes}.`,
    },
  ];

  let left = candidates;
  let whyNone: string | undefined;
  for (const check of checks) {
    const kept = left.filter((c) => check.keep(c));
    if (kept.length === 0) {
      whyNone = check.whenNoneLeft(left);
      left = [];
      break;
    }
    left = kept;
  }

  const groups = groupByRestaurant(left.sort(ordering(input.sort)));
  // For "and an idli sambar". One order comes from one restaurant, so a dish from anywhere else would be refused.
  const own = groups.findIndex(({ restaurant }) => restaurant.id === cart.restaurant?.id);
  if (own > 0 && (input.sort ?? 'rating') === 'rating') groups.unshift(...groups.splice(own, 1));
  const listed = groups.slice(0, input.limit ?? 5).map(({ restaurant, found }) => ({
    ...toRestaurantView(restaurant, user),
    match_count: found.length,
    dishes: varied(found).slice(0, DISHES_PER_RESTAURANT).map(toDishView),
  }));
  const isCut = listed.reduce((sum, place) => sum + place.dishes.length, 0) < left.length;
  const soldHere = candidates.filter(fitsWords);
  const lookalikes = soldHere.length === 0 && !named ? similarNames(query.terms, local) : [];
  const aboutSomething = query.terms.length > 0 || input.cuisine !== undefined || named !== undefined;

  return {
    summary: whyNone
      ? `Nothing matches. ${whyNone}`
      : `${left.length} ${left.length === 1 ? 'dish matches' : 'dishes match'} at ` +
        `${groups.length} ${groups.length === 1 ? 'restaurant' : 'restaurants'}.`,
    ...(isCut && { note: 'Only the first few are listed. get_menu shows everything one restaurant has.' }),
    filters: dropEmpty({
      city: user.city,
      diet: DIET_LABELS[limits.diet],
      avoiding: limits.allergens.map(allergenLabel),
      words: query.terms.join(' '),
      restaurant: named?.name,
      cuisine: input.cuisine,
      max_price: maxPrice,
      min_spice: minSpice,
      max_spice: maxSpice,
      max_eta_minutes: input.max_eta_minutes,
      min_rating: input.min_rating,
      note,
    }),
    match_count: left.length,
    restaurants: listed,
    blocked: aboutSomething ? groupConflicts(soldHere, limits).slice(0, 4) : [],
    // When a restaurant name was nearly right, the useful answer is "which one?", not other dishes.
    alternatives: whyNone && lookalikes.length === 0 ? closest() : [],
    did_you_mean: lookalikes.map((r) => toRestaurantView(r, user)),
  };

  /** Safe, open dishes that come closest. Taste and price may give way. Diet and allergies never do. */
  function closest(): SearchResult['alternatives'] {
    const cuisines = new Set(soldHere.map((c) => c.restaurant.cuisine));
    if (input.cuisine) cuisines.add(input.cuisine);
    // Fish comes closer to a prawn curry than a vegetable dish does.
    const kinds = new Set(soldHere.map((c) => c.dish.vegType));
    const otherKind = (c: Candidate) => (kinds.has(c.dish.vegType) ? 0 : 1);

    const scored = candidates
      .filter((c) => isSafe(c) && c.restaurant.isOpen && !hasUnwanted(c, query))
      .map((c) => {
        const differs: string[] = [];
        let distance = 0;
        if (!fitsWords(c)) {
          const share = shareOfTerms(c, query.terms);
          const similar = query.terms.length > 0 ? share : 0;
          distance += 1 - Math.max(similar, cuisines.has(c.restaurant.cuisine) ? 0.5 : 0);
          differs.push(`not ${wanted}`);
        }
        // Always below 1, so the dish that was asked for beats a different one, even at a higher price.
        const over = (value: number, limit: number, text: string) => {
          const miss = Math.abs(value - limit) / Math.max(limit, 1);
          distance += miss / (1 + miss);
          differs.push(text);
        };
        if (c.dish.price > maxPrice) {
          over(c.dish.price, maxPrice, `${rupees(c.dish.price - maxPrice)} above ${rupees(maxPrice)}`);
        }
        if (input.max_eta_minutes && c.eta > input.max_eta_minutes) {
          over(c.eta, input.max_eta_minutes, `takes ${c.eta} minutes, not ${input.max_eta_minutes}`);
        }
        if (minSpice && c.dish.spiceLevel < minSpice) {
          over(c.dish.spiceLevel, minSpice, `spice level ${c.dish.spiceLevel}, below ${minSpice}`);
        }
        if (maxSpice !== undefined && c.dish.spiceLevel > maxSpice) {
          over(c.dish.spiceLevel, maxSpice, `spice level ${c.dish.spiceLevel}, above ${maxSpice}`);
        }
        if (input.min_rating && c.restaurant.rating < input.min_rating) {
          over(c.restaurant.rating, input.min_rating, `restaurant rated ${c.restaurant.rating}`);
        }
        return { ...c, differs, distance };
      })
      .sort((a, b) => a.distance - b.distance || otherKind(a) - otherKind(b) || ordering()(a, b));

    const names = new Set<string>();
    const picked = [];
    for (const c of scored) {
      if (names.has(baseName(c.dish.name))) continue;
      names.add(baseName(c.dish.name));
      picked.push({
        ...toDishView(c),
        restaurant_id: c.restaurant.id,
        restaurant_name: c.restaurant.name,
        differs: c.differs,
      });
      if (picked.length === MAX_ALTERNATIVES) break;
    }
    return picked;
  }
}

// ---------------------------------------------------------------- one menu

export async function getMenu(ctx: Ctx, user: User, input: MenuInput): Promise<MenuView> {
  const id = input.restaurant_id.toUpperCase();
  const [restaurant] = await ctx.db.select().from(restaurants).where(eq(restaurants.id, id));
  if (!restaurant) {
    throw new RuleError(
      'RESTAURANT_NOT_FOUND',
      'There is no restaurant with that id. Use search_restaurants to find one.',
    );
  }
  const menu = await ctx.db.select().from(dishes).where(eq(dishes.restaurantId, id)).orderBy(dishes.id);
  const query = await putRight(ctx, readQuery(input.query ?? '', []), menu, [restaurant]);
  const cart = await readCart(ctx.db, user.id, ctx.now());
  const { limits, note } = limitsOfCall(user, cart, input, query);

  const shown = menu
    .map((dish) => toCandidate(dish, restaurant, user))
    .filter(
      (c) =>
        fitsQuery(c, query) &&
        c.dish.price <= (input.max_price ?? Infinity) &&
        c.dish.spiceLevel >= (input.min_spice ?? query.minSpice ?? 0) &&
        c.dish.spiceLevel <= (input.max_spice ?? query.maxSpice ?? 5),
    )
    .map((c) => ({ c, conflict: findConflict(c.dish, limits) }));

  const notes = [
    restaurant.isOpen ? '' : `${restaurant.name} is closed now and cannot take orders.`,
    restaurant.city === user.city
      ? ''
      : `${restaurant.name} is in ${restaurant.city} and does not deliver to ${user.city}.`,
    shown.length === 0
      ? `Nothing on this menu fits. Leave out query, price and spice to see all ${menu.length} dishes.`
      : shown.length < menu.length
        ? `Showing ${shown.length} of ${menu.length} dishes.`
        : '',
    note,
  ].filter(Boolean);

  return {
    restaurant: toRestaurantView(restaurant, user),
    ...(notes.length > 0 && { note: notes.join(' ') }),
    dishes: shown.filter(({ conflict }) => !conflict).map(({ c }) => toDishView(c)),
    blocked_dishes: shown.flatMap(({ c, conflict }) =>
      conflict ? [{ dish_id: c.dish.id, name: c.dish.name, reason: conflict.reason }] : [],
    ),
  };
}

// ---------------------------------------------------------------- reading the words

interface Query {
  /** What must appear in the dish name or cuisine. */
  terms: string[];
  /** What must not appear in the dish name: the "paneer" of "curry without paneer". */
  unwanted: string[];
  /** Set when the query contains a restaurant's full name. */
  restaurant?: Restaurant;
  diet?: Diet;
  avoid: string[];
  minSpice?: number;
  maxSpice?: number;
}

const SPELLINGS = new Map([
  ['biriyani', 'biryani'],
  ['biriani', 'biryani'],
  ['briyani', 'biryani'],
  ['idly', 'idli'],
  ['dosai', 'dosa'],
  ['wada', 'vada'],
  ['jamoon', 'jamun'],
  ['panneer', 'paneer'],
  ['veggie', 'veg'],
  ['vegetarian', 'veg'],
  ['sweet', 'dessert'],
  ['mithai', 'dessert'],
  // Hinglish. Genie should translate it, but smaller models and other assistants pass it on as it is.
  ['meetha', 'dessert'],
  ['mitha', 'dessert'],
  ['teekha', 'spicy'],
  ['teekhi', 'spicy'],
  ['tikha', 'spicy'],
  ['tikhi', 'spicy'],
  ['chatpata', 'spicy'],
  ['murgh', 'chicken'],
  ['murga', 'chicken'],
  ['machli', 'fish'],
  ['machhli', 'fish'],
  ['jhinga', 'prawn'],
  ['anda', 'egg'],
  ['chawal', 'rice'],
]);

/** "Not too spicy", "less spicy", "kam teekha", "teekha nahi". Without this, they would search for spicy food. */
const NOT_SPICY =
  /\b(?:not|less|no|kam|bina)(?: (?:too|very|so|zyada))? (?:spicy|spice|t(?:ee|i)kh[aie]|mirchi?)\b|\b(?:t(?:ee|i)kh[aie]|mirchi?) (?:kam|nahin?|mat)\b/g;

/** Words that say nothing about which dish is meant. */
const FILLER = new Set(
  (
    'a an the some something anything any food foods dish item meal lunch dinner breakfast brunch snack please ' +
    'order get want need give me i my us we for with without no and or of in from to at on eat nice good great ' +
    'tasty best light fresh delicious yummy recommend recommended popular top cheap quick fast show find all ' +
    'restaurant place near nearby am is are have x two three four five six person people couple family office ' +
    'kuch khana khane chahiye chaiye halka halki halke accha acha achha badhiya aur ya ka ki ke ko se mein hai ho ' +
    'mujhe hume bhai do de dedo mangwa mangao kar karo wala wali andar'
  ).split(' '),
);

/** Clients are told to send only dish and restaurant words. This copes when they send more. */
function readQuery(raw: string, known: Restaurant[]): Query {
  const plain = raw.toLowerCase().replace(NOT_SPICY, ' mild ');
  const { wanted, unwanted } = splitWanted(plain);
  let text = ` ${words(wanted)} `.replace(/ non ?veg(etarian)? /g, ' ');

  const restaurant = known.find((r) => text.includes(` ${words(r.name)} `));
  if (restaurant) text = text.replace(` ${words(restaurant.name)} `, ' ');

  const query: Query = {
    terms: [],
    unwanted,
    avoid: allergensToAvoid(plain),
    ...(restaurant && { restaurant }),
  };
  for (const word of text.split(' ').filter(Boolean)) {
    const singular = singularise(word);
    const term = SPELLINGS.get(word) ?? SPELLINGS.get(singular) ?? singular;
    if (term === 'veg') query.diet ??= 'veg';
    else if (term === 'jain') query.diet = 'jain';
    else if (term === 'spicy') query.minSpice = 3;
    else if (term === 'mild') query.maxSpice = 1;
    // "order 10 paneer biryani" is about paneer biryani. In "Spice House 7" the number is part of the name.
    else if (query.terms.length === 0 && /^\d+x?$/.test(term)) continue;
    else if (!FILLER.has(term) && !query.terms.includes(term)) query.terms.push(term);
  }
  return query;
}

/** Typing mistakes, put right with the words of all menus. "Biriyni" is biryani also where nobody sells it. */
async function putRight(ctx: Ctx, query: Query, menu: Dish[], places: Restaurant[]): Promise<Query> {
  const here = new Set([...[...menu, ...places].map(({ name }) => name), ...CUISINES].flatMap(singularWords));
  if ([...query.terms, ...query.unwanted].every((term) => here.has(term))) return query;
  const menus = new Set([...(await dishNames(ctx.db)), ...CUISINES].flatMap(singularWords));
  const fix = (term: string) => (here.has(term) ? [term] : meant(term, menus));
  return { ...query, terms: [...new Set(query.terms.flatMap(fix))], unwanted: query.unwanted.flatMap(fix) };
}

/** What one search has to keep to. With the limits of the cart, or it would offer what the cart then refuses. */
function limitsOfCall(
  user: User,
  cart: CartState,
  { diet, exclude_allergens: given = [] }: Pick<SearchInput, 'diet' | 'exclude_allergens'>,
  query: Query,
) {
  const said = { diet: diet ?? query.diet, exclude_allergens: [...given, ...query.avoid] };
  const limits = cartLimits(user, { ...cart, ...tighten(cart, said) });
  const known = limitsFor(user, { diet: said.diet, allergens: parseAllergens(said.exclude_allergens) });
  return { limits, note: [describeExtras(limits, known), ...untrackedWarnings(limits)].filter(Boolean).join(' ') };
}

function fitsQuery(c: Candidate, query: Query): boolean {
  return shareOfTerms(c, query.terms) === 1 && !hasUnwanted(c, query);
}

function hasUnwanted({ dish }: Candidate, { unwanted }: Query): boolean {
  if (unwanted.length === 0) return false;
  const name = singularWords(dish.name);
  return unwanted.some((word) => name.includes(word));
}

/** How much of the query a dish covers, 0 to 1. Restaurant names do not count: "Biryani House" may sell none. */
function shareOfTerms({ dish, restaurant }: Candidate, terms: string[]): number {
  if (terms.length === 0) return 1;
  const have = new Set(singularWords(`${dish.name} ${restaurant.cuisine}`));
  return terms.filter((term) => have.has(term)).length / terms.length;
}

/** For "Spice House 7" when only "Dosa Junction 7" exists: same number, or at least two shared words. */
function similarNames(terms: string[], local: Restaurant[]): Restaurant[] {
  const score = (r: Restaurant) =>
    words(r.name)
      .split(' ')
      .filter((word) => terms.includes(singularise(word)))
      .reduce((sum, word) => sum + (/^\d+$/.test(word) ? 2 : 1), 0);
  return local
    .map((r) => ({ r, score: score(r) }))
    .filter((entry) => entry.score >= 2)
    .sort((a, b) => b.score - a.score || b.r.rating - a.r.rating)
    .slice(0, 3)
    .map((entry) => entry.r);
}

function singularWords(text: string): string[] {
  return words(text).split(' ').map(singularise);
}

function describeWanted(terms: string[], cuisine = '', named?: Restaurant): string {
  // Just Desserts, not: Desserts "dessert".
  const more = terms.filter((term) => !singularWords(cuisine).includes(term));
  const what = [cuisine, more.length > 0 ? `"${more.join(' ')}"` : ''].filter(Boolean).join(' ');
  return `${what || 'food'}${named ? ` at ${named.name}` : ''}`;
}

// ---------------------------------------------------------------- shaping results

function toCandidate(dish: Dish, restaurant: Restaurant, user: User): Candidate {
  return {
    dish,
    restaurant,
    eta: dish.prepMinutes + travelMinutes(restaurant, user),
    km: distanceKm(restaurant, user),
  };
}

function ordering(sort: SearchInput['sort'] = 'rating') {
  return (a: Candidate, b: Candidate) => {
    const by = {
      rating: b.dish.rating - a.dish.rating,
      fastest: a.eta - b.eta,
      price: a.dish.price - b.dish.price,
      nearest: a.km - b.km,
    };
    // What was asked for decides, and then the others.
    return by[sort] || by.rating || by.fastest || by.price || a.dish.id.localeCompare(b.dish.id);
  };
}

/** Keeps the order of the dishes: the restaurant with the best dish comes first. */
function groupByRestaurant(sorted: Candidate[]) {
  const groups = new Map<string, { restaurant: Restaurant; found: Candidate[] }>();
  for (const c of sorted) {
    const group = groups.get(c.restaurant.id) ?? { restaurant: c.restaurant, found: [] };
    group.found.push(c);
    groups.set(c.restaurant.id, group);
  }
  return [...groups.values()];
}

/** Different dishes first, then other sizes of the same ones. */
function varied(found: Candidate[]): Candidate[] {
  const seen = new Set<string>();
  const [first, repeats]: [Candidate[], Candidate[]] = [[], []];
  for (const c of found) {
    const name = baseName(c.dish.name);
    (seen.has(name) ? repeats : first).push(c);
    seen.add(name);
  }
  return [...first, ...repeats];
}

function groupConflicts(found: Candidate[], limits: Limits): SearchResult['blocked'] {
  const groups = new Map<string, { count: number; names: Set<string> }>();
  for (const { dish } of found) {
    const conflict = findConflict(dish, limits);
    if (!conflict) continue;
    const group = groups.get(conflict.reason) ?? { count: 0, names: new Set<string>() };
    group.count += 1;
    group.names.add(baseName(dish.name));
    groups.set(conflict.reason, group);
  }
  return [...groups]
    .map(([reason, { count, names }]) => ({ reason, dish_count: count, examples: [...names].slice(0, 3) }))
    .sort((a, b) => b.dish_count - a.dish_count);
}

export function toDishView({ dish, eta }: Candidate): DishView {
  return {
    dish_id: dish.id,
    name: dish.name,
    price: dish.price,
    veg_type: dish.vegType,
    jain_friendly: dish.jainFriendly,
    spice_level: dish.spiceLevel,
    allergens: dish.allergens,
    rating: dish.rating,
    eta_minutes: eta,
  };
}

export function toRestaurantView(restaurant: Restaurant, user: User): RestaurantView {
  return {
    restaurant_id: restaurant.id,
    name: restaurant.name,
    city: restaurant.city,
    cuisine: restaurant.cuisine,
    rating: restaurant.rating,
    is_open: restaurant.isOpen,
    open_hours: restaurant.openHours,
    distance_km: Math.round(distanceKm(restaurant, user) * 10) / 10,
  };
}

function dropEmpty(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0)),
  );
}
