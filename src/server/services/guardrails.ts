import { DIET_LABELS, allergenLabel, isTrackedAllergen, singularise, words, type Diet } from '../../shared/domain';
import type { Dish, User } from '../db/schema';
import { RuleError } from './context';

/**
 * The safety rules, in one place. Search, menus, the cart, the preview and the final order all call
 * this file, so an outside MCP client meets exactly the same rules as our own agent.
 */

export interface Limits {
  diet: Diet;
  /** A dish may contain none of these. */
  allergens: string[];
}

export type DishFacts = Pick<Dish, 'name' | 'vegType' | 'jainFriendly' | 'allergens'>;

/** Loosest first. Each diet allows part of what the one before it allows. */
const BY_STRICTNESS: readonly Diet[] = ['nonveg', 'eggetarian', 'veg', 'jain'];

export function strictest(a: Diet, b?: Diet | null): Diet {
  return b && BY_STRICTNESS.indexOf(b) > BY_STRICTNESS.indexOf(a) ? b : a;
}

/** Limits for one order. Extras can only tighten the profile: there is no way to loosen it here. */
export function limitsFor(
  user: Pick<User, 'diet' | 'allergens'>,
  extra: { diet?: Diet | null; allergens?: readonly string[] } = {},
): Limits {
  return {
    diet: strictest(user.diet, extra.diet),
    allergens: [...new Set([...user.allergens, ...(extra.allergens ?? [])])],
  };
}

export function dietAllows(diet: Diet, dish: DishFacts): boolean {
  switch (diet) {
    case 'nonveg':
      return true;
    case 'eggetarian':
      return dish.vegType !== 'nonveg';
    case 'veg':
      return dish.vegType === 'veg';
    case 'jain':
      return dish.vegType === 'veg' && dish.jainFriendly;
  }
}

export interface Conflict {
  code: 'ALLERGEN_CONFLICT' | 'DIET_CONFLICT';
  /** Reads on after a dish name: "contains peanut (allergy)". */
  reason: string;
}

/** Why this user may not have this dish, or null if they may. Allergies are checked first. */
export function findConflict(dish: DishFacts, limits: Limits): Conflict | null {
  const hits = limits.allergens.filter((name) => containsAllergen(dish, name));
  if (hits.length > 0) {
    return {
      code: 'ALLERGEN_CONFLICT',
      reason: `contains ${hits.map(allergenLabel).join(' and ')} (allergy)`,
    };
  }
  if (!dietAllows(limits.diet, dish)) {
    const what =
      dish.vegType === 'nonveg' ? 'is non-vegetarian' : dish.vegType === 'egg' ? 'contains egg' : 'is not Jain';
    return { code: 'DIET_CONFLICT', reason: `${what} (diet: ${DIET_LABELS[limits.diet]})` };
  }
  return null;
}

/** Pass the profile's own limits too, to say when it is only this order's extra limit that is in the way. */
export function assertAllowed(dish: DishFacts, limits: Limits, profile?: Limits): void {
  const conflict = findConflict(dish, limits);
  if (!conflict) return;
  const onlyThisOrder = profile !== undefined && findConflict(dish, profile) === null;
  throw new RuleError(
    conflict.code,
    `${dish.name} ${conflict.reason}, so it cannot be ordered. Offer a different dish.` +
      (onlyThisOrder
        ? ' The user set that limit for this order. It ends when the order is placed or they clear the cart.'
        : ''),
  );
}

/** Dish data lists seven allergens. Anything else can only be looked for in the name. */
function containsAllergen(dish: DishFacts, allergen: string): boolean {
  if (isTrackedAllergen(allergen)) return dish.allergens.includes(allergen);
  const name = new Set(words(dish.name).split(' ').map(singularise));
  return words(allergen)
    .split(' ')
    .some((word) => name.has(singularise(word)));
}

/** Say so when we cannot be sure, rather than imply a dish is safe. */
export function untrackedWarnings(limits: Limits): string[] {
  const unknown = limits.allergens.filter((name) => !isTrackedAllergen(name));
  if (unknown.length === 0) return [];
  return [
    `Dish data does not cover ${unknown.map(allergenLabel).join(' or ')}. ` +
      'We only avoid dishes with it in the name, so check with the restaurant.',
  ];
}
