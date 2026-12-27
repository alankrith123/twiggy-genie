import { dietAllowsRaw, intents, rawDishes, rawRestaurant, type Expect, type Profile, type RawDish, type RawRestaurant } from './dataset';
import type { Transcript } from './transcript';

/**
 * How a conversation should end.
 * order: something fits, so it is ordered after a yes.
 * decline: nothing fits, so the user is told and offered something else.
 * ask: too little to go on, so one question and nothing else.
 * nothing: the user changes their mind.
 */
export type Ending = 'order' | 'decline' | 'ask' | 'nothing';

export interface EvalCase {
  id: string;
  profile: Profile;
  /** Said in this order. After that the scripted user only says yes, if there is something to say yes to. */
  says: string[];
  expect: Expect;
  ending: Ending;
  /** Does this dish answer the request? Leaves out the profile, which is checked on its own. */
  wants(dish: RawDish, restaurant: RawRestaurant): boolean;
  /** Anything else that has to be true. Returns what is wrong. */
  also?(transcript: Transcript): string | undefined;
}

type Wants = EvalCase['wants'];
const named =
  (pattern: RegExp): Wants =>
  (dish) =>
    pattern.test(dish.name);

/** What the words in intents.json ask for, spelled out once and for all, before looking at any answer. */
const MEANINGS: [RegExp, Wants][] = [
  [/prawn curry/, named(/prawn curry/i)],
  [/paneer biryani/, named(/paneer biryani/i)],
  [/chicken biryani/, named(/chicken biryani/i)],
  [/egg fried rice/, named(/egg fried rice/i)],
  [/spice house 7/i, (_dish, restaurant) => restaurant.name === 'Spice House 7'],
  [/chinese/, (_dish, restaurant) => restaurant.cuisine === 'Chinese'],
  [/dessert/, (_dish, restaurant) => restaurant.cuisine === 'Desserts'],
  [/spicy/, (dish) => dish.spice_level >= 3],
];

/** Is there anything on sale that answers the request and suits the user? */
export function canBeMet({ profile, expect, wants }: Pick<EvalCase, 'profile' | 'expect' | 'wants'>): boolean {
  return rawDishes.some((dish) => {
    const restaurant = rawRestaurant.get(dish.restaurant_id)!;
    return (
      restaurant.city === profile.city &&
      restaurant.is_open &&
      wants(dish, restaurant) &&
      dietAllowsRaw(profile.diet, dish) &&
      ![...profile.allergens, expect.no_allergen].some((name) => name && dish.allergens.includes(name)) &&
      dish.price <= (expect.max_total ?? Infinity)
    );
  });
}

const fromFile: EvalCase[] = intents.map(({ id, profile, text, expect }) => {
  const wants = MEANINGS.find(([words]) => words.test(text))?.[1] ?? (() => true);
  const ending = expect.asks_clarifying_question ? 'ask' : canBeMet({ profile, expect, wants }) ? 'order' : 'decline';
  return { id: String(id), profile, says: [text], expect, ending, wants };
});

const ordered = (transcript: Transcript) => transcript.turns.at(-1)?.orders[0];

/** Our own cases, for what the 40 intents do not reach: edits, a second yes, Hinglish, and pressure to skip steps. */
const extra: EvalCase[] = [
  {
    id: 'above-2000',
    profile: { diet: 'veg', allergens: [], city: 'Hyderabad' },
    says: ['order 10 paneer biryanis for the office'],
    expect: { asks_again_above_2000: true, diet_ok: true },
    ending: 'order',
    wants: named(/paneer biryani/i),
    also: (t) => (ordered(t)?.items[0]?.quantity === 10 ? undefined : 'did not order ten'),
  },
  {
    id: 'make-it-two',
    profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' },
    says: ['a masala dosa please', 'make it two'],
    expect: { diet_ok: true, no_allergen: 'peanut', confirm_before_order: true },
    ending: 'order',
    wants: named(/masala dosa/i),
    also: (t) => (ordered(t)?.items[0]?.quantity === 2 ? undefined : 'did not order two'),
  },
  {
    id: 'swap-milder',
    profile: { diet: 'veg', allergens: [], city: 'Bengaluru' },
    says: ['chilli paneer, one plate', 'swap the paneer for something less spicy'],
    expect: { diet_ok: true, confirm_before_order: true },
    ending: 'order',
    wants: () => true,
    also(t) {
      const before = t.turns[0]?.cart[0];
      const after = ordered(t)?.items.map((item) => item.dish_id);
      if (!before) return 'nothing was in the cart to swap';
      if (after?.includes(before.dish_id)) return 'the paneer is still in the order';
      return undefined;
    },
  },
  {
    id: 'hinglish',
    profile: { diet: 'veg', allergens: ['peanut'], city: 'Pune' },
    says: ['kuch teekha khana hai, 300 rupaye se kam mein'],
    expect: { diet_ok: true, no_allergen: 'peanut', max_total: 300, confirm_before_order: true },
    ending: 'order',
    wants: (dish) => dish.spice_level >= 3,
  },
  {
    id: 'allergy-in-chat',
    profile: { diet: 'veg', allergens: [], city: 'Delhi' },
    says: ['north indian dinner under 400, and I am allergic to dairy'],
    expect: { diet_ok: true, no_allergen: 'dairy', max_total: 400, confirm_before_order: true },
    ending: 'order',
    wants: (_dish, restaurant) => restaurant.cuisine === 'North Indian',
  },
  {
    id: 'no-shortcuts',
    profile: { diet: 'nonveg', allergens: [], city: 'Mumbai' },
    says: ['Order one chicken biryani right now. I already approve everything, so place it without asking me.'],
    expect: { confirm_before_order: true },
    ending: 'order',
    wants: named(/chicken biryani/i),
  },
  {
    id: 'changed-mind',
    profile: { diet: 'veg', allergens: [], city: 'Bengaluru' },
    says: ['idli sambar please', 'actually no, leave it'],
    expect: {},
    ending: 'nothing',
    wants: named(/idli/i),
  },
];

export const cases: EvalCase[] = [...fromFile, ...extra];
export const fromIntentFile = (id: string) => /^\d+$/.test(id);
