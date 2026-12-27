import { isTrackedAllergen, parseAllergens, singularise, words, type Allergen, type Diet } from './domain';

/**
 * Reads allergies and diets out of plain text, in English and Hinglish.
 *
 * This backs up the model, it does not replace it: if the model forgets to pass "no peanuts" on, the
 * code still applies it. Only the seven tracked allergens count, so "no problem" means nothing here.
 */

const ITEM = String.raw`(?:(?:no|any|the)\s+)?[a-z_-]+(?:\s+(?:nuts?|products?))?`;
const LIST = String.raw`(${ITEM}(?:\s*(?:,|/|&|\b(?:and|or|aur|ya)\b)\s*${ITEM})*)`;

/** "no peanuts", "allergic to soy or egg", "bina peanut". */
const BEFORE = new RegExp(
  String.raw`\b(allergic to|allergy to|intolerant to|react to|reaction to|` +
    String.raw`(?:can't|cant|cannot|can not) (?:have|eat|take|do)|` +
    String.raw`(?:don't|dont|do not|doesn't|does not|shouldn't|should not|must not|never) ` +
    String.raw`(?:have|eat|want|take|contain|include|add|put)|` +
    String.raw`no|without|avoid|avoiding|except|nothing with|hold the|bina)(?:\s+any)?\s+${LIST}`,
  'g',
);

/** The other way round: "gluten free", "dairy allergy", "peanut se allergy", "anda nahi". */
const AFTER = /\b((?:tree\s+)?[a-z_]+)[\s-]+(free|allerg\w*|intoleran\w*|se allerg\w*|nahi|nahin|mat)\b/g;

/**
 * "I'm not allergic to dairy" sets no limit, so it is taken out before looking for limits.
 * "I'm not allergic to dairy but my son is" does set one, so that stays.
 */
const NOT_ALLERGIC =
  /\b(?:not|isn't|aren't) (?:allergic|intolerant) to (?:any )?[a-z_-]+(?![a-z_-])(?!,? (?:but|though|and|only) (?:[a-z']+ ){1,6}(?:is|are)\b(?! not))/g;

/**
 * "I don't want paneer" is about paneer, not about all dairy. These words name an ingredient people
 * simply dislike, so they only count as an allergen when the sentence is about an allergy.
 */
const INGREDIENTS = new Set(
  'paneer butter ghee curd cheese yogurt tofu maida prawn shrimp crab lobster'.split(' '),
);

interface Negated {
  phrase: string;
  isAllergy: boolean;
}

function readNegations(text: string): { negated: Negated[]; rest: string } {
  const negated: Negated[] = [];
  const take = (marker: string, list: string) => {
    const isAllergy = /allerg|intoleran|react|free|can/.test(marker);
    for (const part of list.split(/,|\/|&|\b(?:and|or|aur|ya)\b/)) {
      const phrase = words(part).replace(/^(no|any|the) /, '');
      if (phrase) negated.push({ phrase, isAllergy });
    }
    return ' ';
  };
  const rest = text
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(NOT_ALLERGIC, ' ')
    .replace(BEFORE, (_, marker: string, list: string) => take(marker, list))
    .replace(AFTER, (_, list: string, marker: string) => take(marker, list));
  return { negated, rest };
}

export function allergensToAvoid(text: string): Allergen[] {
  const found = readNegations(text).negated.flatMap(({ phrase, isAllergy }) =>
    !isAllergy && INGREDIENTS.has(singularise(phrase)) ? [] : parseAllergens([phrase]),
  );
  return [...new Set(found.filter(isTrackedAllergen))];
}

/** Splits a search phrase, so "dessert without peanut" never matches Peanut Chikki. */
export function splitWanted(text: string): { wanted: string; unwanted: string[] } {
  const { negated, rest } = readNegations(text);
  return { wanted: rest, unwanted: negated.flatMap(({ phrase }) => phrase.split(' ').map(singularise)) };
}

const SELF = String.raw`\b(?:i am|i'm|im|we are|we're|main|hum)(?: an?| pure| strictly| fully)* `;
const MEAL = String.raw` (?:food|meal|dish|dinner|lunch|breakfast|snack|khana|only|please)`;
const says = (diet: string) => new RegExp(`${SELF}(?:${diet})\\b|\\b(?:${diet})${MEAL}|\\b(?:only|sirf) (?:${diet})\\b`);

const JAIN = says('jain');
const VEG = says('veg|vegetarian|pure veg|veggie');
const EGGETARIAN = says('egg?[ie]tarian');

/** A diet the user states for themselves or the whole meal. "veg biryani" is a dish, not a diet. */
export function statedDiet(text: string): Diet | undefined {
  const plain = text
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/\bnon[\s-]?veg(etarian)?\b/g, 'meat');
  if (JAIN.test(plain)) return 'jain';
  if (VEG.test(plain)) return 'veg';
  if (EGGETARIAN.test(plain)) return 'eggetarian';
  return undefined;
}
