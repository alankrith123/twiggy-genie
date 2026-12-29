/** The words the whole app agrees on. Used by the server, the web app and the evals. */

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
export type City = (typeof CITIES)[number];

export const CUISINES = [
  'South Indian',
  'North Indian',
  'Chinese',
  'Street Food',
  'Healthy',
  'Seafood',
  'Biryani',
  'Desserts',
] as const;
export type Cuisine = (typeof CUISINES)[number];

export const VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export const DIET_LABELS: Record<Diet, string> = {
  veg: 'vegetarian',
  jain: 'Jain',
  eggetarian: 'eggetarian',
  nonveg: 'non-vegetarian',
};

/** The allergens the dataset records for every dish. */
export const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Why the server said no. The same codes reach every client: the web app, Genie and outside assistants. */
export type RuleCode =
  | 'DISH_NOT_FOUND'
  | 'DISH_MISMATCH'
  | 'RESTAURANT_NOT_FOUND'
  | 'ALLERGEN_CONFLICT'
  | 'DIET_CONFLICT'
  | 'RESTAURANT_CLOSED'
  | 'OUT_OF_DELIVERY_AREA'
  | 'DIFFERENT_RESTAURANT'
  | 'NOT_IN_CART'
  | 'QUANTITY_LIMIT'
  | 'CART_EMPTY'
  | 'OVER_LIMIT'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'CONFIRMATION_USED'
  | 'CART_CHANGED'
  | 'SECOND_CONFIRMATION_REQUIRED'
  | 'ORDER_NOT_FOUND'
  | 'GROUP_NOT_FOUND'
  | 'TOO_LATE_TO_CANCEL';

/** Above this total, one "yes" is not enough. */
export const SECOND_CONFIRMATION_ABOVE = 2000;

export const DEFAULT_BUDGET = 500;
export const MAX_QUANTITY = 50;

export function isTrackedAllergen(name: string): name is Allergen {
  return (ALLERGENS as readonly string[]).includes(name);
}

export function allergenLabel(name: string): string {
  return name.replaceAll('_', ' ');
}

export function rupees(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

/** Loosest first. Each diet allows part of what the one before it allows. */
const BY_STRICTNESS: readonly Diet[] = ['nonveg', 'eggetarian', 'veg', 'jain'];

export function strictest(a: Diet, b?: Diet | null): Diet {
  return b && BY_STRICTNESS.indexOf(b) > BY_STRICTNESS.indexOf(a) ? b : a;
}

// Maps, not plain objects: user text such as "constructor" must not find an inherited property.
const DIET_ALIASES = new Map<string, Diet>(Object.entries({
  veg: 'veg',
  vegetarian: 'veg',
  'pure veg': 'veg',
  jain: 'jain',
  egg: 'eggetarian',
  eggetarian: 'eggetarian',
  eggitarian: 'eggetarian',
  nonveg: 'nonveg',
  'non veg': 'nonveg',
  'non vegetarian': 'nonveg',
  nonvegetarian: 'nonveg',
}));

export function parseDiet(raw: string): Diet | undefined {
  return DIET_ALIASES.get(words(raw));
}

const CITY_ALIASES = new Map<string, City>(Object.entries({
  bangalore: 'Bengaluru',
  bombay: 'Mumbai',
  'new delhi': 'Delhi',
  madras: 'Chennai',
  poona: 'Pune',
}));

export function parseCity(raw: string): City | undefined {
  const name = words(raw);
  return CITIES.find((city) => city.toLowerCase() === name) ?? CITY_ALIASES.get(name);
}

const ALLERGEN_ALIASES = new Map<string, readonly string[]>(Object.entries({
  dairy: ['dairy'],
  milk: ['dairy'],
  lactose: ['dairy'],
  cheese: ['dairy'],
  paneer: ['dairy'],
  butter: ['dairy'],
  ghee: ['dairy'],
  curd: ['dairy'],
  yogurt: ['dairy'],
  doodh: ['dairy'],
  gluten: ['gluten'],
  wheat: ['gluten'],
  maida: ['gluten'],
  soy: ['soy'],
  soya: ['soy'],
  soybean: ['soy'],
  tofu: ['soy'],
  // Milk in name only. Without these, the second word would bring dairy along.
  'soy milk': ['soy'],
  'soya milk': ['soy'],
  'almond milk': ['tree_nut'],
  'cashew milk': ['tree_nut'],
  'coconut milk': ['coconut'],
  'oat milk': ['oat'],
  peanut: ['peanut'],
  groundnut: ['peanut'],
  'ground nut': ['peanut'],
  'peanut butter': ['peanut'],
  mungfali: ['peanut'],
  mungphali: ['peanut'],
  moongfali: ['peanut'],
  moongphali: ['peanut'],
  'tree nut': ['tree_nut'],
  cashew: ['tree_nut'],
  kaju: ['tree_nut'],
  almond: ['tree_nut'],
  badam: ['tree_nut'],
  walnut: ['tree_nut'],
  pistachio: ['tree_nut'],
  pista: ['tree_nut'],
  hazelnut: ['tree_nut'],
  // People who say "nuts" rarely mean only one kind, so take the safe reading.
  nut: ['peanut', 'tree_nut'],
  egg: ['egg'],
  anda: ['egg'],
  shellfish: ['shellfish'],
  shrimp: ['shellfish'],
  prawn: ['shellfish'],
  crab: ['shellfish'],
  lobster: ['shellfish'],
  crustacean: ['shellfish'],
  seafood: ['shellfish', 'fish'],
  // Not in the dish data, so these can only be looked for in the name of a dish. But they are names of allergies.
  fish: ['fish'],
  machli: ['fish'],
  machhi: ['fish'],
  sesame: ['sesame'],
  til: ['sesame'],
  mustard: ['mustard'],
  coconut: ['coconut'],
  oat: ['oat'],
}));

const KNOWN_NAMES = new Set([...ALLERGEN_ALIASES.values()].flat());

/** A name that the list above leads to: one of the seven that dish data covers, or one of the few others. */
export function isKnownAllergen(name: string): boolean {
  return KNOWN_NAMES.has(name);
}

/**
 * Turns what people write ("Peanuts", "tree nuts", "lactose") into the dataset's names.
 * Words we do not track, such as "sesame", are kept: silently dropping an allergy would be unsafe.
 *
 * An assistant may pass a whole phrase where a name was asked for: "severe peanut allergy", "peanuts make
 * me sick". If the phrase as a whole is no name we know, every known name inside it counts. In a list of
 * things to avoid, "peanuts" can only mean one thing.
 */
export function parseAllergens(raw: readonly string[]): string[] {
  const found = new Set<string>();
  for (const part of raw.flatMap((item) => item.split(/[,;/&+]|\band\b|\bor\b/i))) {
    const phrase = words(part)
      .replace(/\b(no|none|nothing|null|any|allergy|allergies|allergic|intolerant|intolerance|free|to|products?)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    // One letter is what is left of "N/A".
    if (phrase.length < 2) continue;
    const names = knownAllergens(phrase) ?? namedInside(phrase) ?? [singularise(phrase)];
    for (const name of names) found.add(name);
  }
  return [...found];
}

function knownAllergens(phrase: string): readonly string[] | undefined {
  return ALLERGEN_ALIASES.get(phrase) ?? ALLERGEN_ALIASES.get(singularise(phrase));
}

/** The names we know among the words of a longer phrase. Two words at a time first, for "tree nuts". */
function namedInside(phrase: string): string[] | undefined {
  const all = phrase.split(' ');
  const names: string[] = [];
  for (let at = 0; at < all.length; at++) {
    const next = all[at + 1];
    const pair = next === undefined ? undefined : knownAllergens(`${all[at]} ${next}`);
    const known = pair ?? knownAllergens(all[at]!);
    names.push(...(known ?? []));
    // In "cashew nuts" the second word adds nothing to the first, so it must not bring peanuts along.
    if (pair || (known && next !== undefined && singularise(next) === 'nut')) at++;
  }
  return names.length > 0 ? names : undefined;
}

/** Lower case, letters and digits only, single spaces. */
export function words(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

/** "Masala Dosa (Large)" and "Masala Dosa" are the same dish to someone choosing what to eat. */
export function baseName(dish: string): string {
  return dish.replace(/\s*\(?\b(Regular|Special|Combo|Large)\b\)?$/i, '');
}

/** "biryanis" → "biryani", "dishes" → "dish". Enough for menu words, not a real stemmer. */
export function singularise(word: string): string {
  if (/(ch|sh|ss|x)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && /[^s]s$/.test(word)) return word.slice(0, -1);
  return word;
}
