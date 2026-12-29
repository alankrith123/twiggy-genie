import { isKnownAllergen, parseAllergens, singularise, words, type Diet } from './domain';

/**
 * Reads allergies and diets out of plain text, in English and Hinglish.
 *
 * The model reads first: it understands "peanuts make me really sick" in any language, and passes the allergy
 * on with its tool calls. This word list is the safety net under it. It knows only set phrases such as "no
 * peanuts", but it cannot forget one: if the model leaves an allergy out, the code still applies it.
 *
 * What it finds holds for the whole chat (limitsOf in agent/limits.ts), and the user cannot take it back. So it
 * has to be sure. A phrase that may mean something else is left to the model: "no problem, egg is fine" and "I
 * have no nut allergy" find nothing here.
 */

const ITEM = String.raw`(?:(?:no|any|the)\s+)?[a-z_-]+(?:\s+(?:nuts?|products?))?`;
const AND = String.raw`(?:and|or|aur|ya)`;
/** After a comma something new may begin: "no peanuts, egg fried rice please". So there an item has to stand alone. */
const ALONE = String.raw`(?=\s*(?:$|[.,;!?&/)]|${AND}\b))`;
const LIST = String.raw`(${ITEM}(?:\s*(?:/|&|\b${AND}\b)\s*${ITEM}|\s*,\s*(?:${AND}\s+)?${ITEM}${ALONE})*)`;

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
 * "I have no nut allergy", "I don't have any allergies", "peanut se allergy nahi hai". But "no peanuts allergy" is
 * more likely a "no peanuts", so a plural stays in.
 */
const NO_ALLERGY = new RegExp(
  String.raw`\b(?:no|(?:don't|dont|do not|doesn't|does not) have)(?: (?:an?|any|known|food))*` +
    String.raw`(?: (?:tree )?[a-z_-]*[a-rt-z](?: ${AND} [a-z_-]*[a-rt-z])?)? (?:allergy|allergies|intolerances?)\b` +
    String.raw`(?: to (?:any )?[a-z_-]+)?|\b(?:[a-z_-]+ (?:se|ki) )?(?:koi )?allergy (?:nahi|nahin)\b`,
  'g',
);

/** Said all the time, and never about food. */
const SMALL_TALK = /\bno (?:problem|worries|thanks|rush|hurry|issue|idea|need)\b/g;

/**
 * "I don't want paneer" is about paneer, not about all dairy. These words name an ingredient people
 * simply dislike, so they only count as an allergen when the sentence is about an allergy.
 */
const INGREDIENTS = new Set(
  (
    'paneer butter ghee curd cheese yogurt tofu maida prawn shrimp crab lobster ' +
    'fish machli machhi sesame til mustard coconut oat'
  ).split(' '),
);

interface Negated {
  phrase: string;
  isAllergy: boolean;
}

function readNegations(text: string): { negated: Negated[]; rest: string } {
  const negated: Negated[] = [];
  const take = (marker: string, list: string) => {
    // "Dairy free" is about an allergy as well, but dairy counts anyway. "Extra cheese free?" is about the price.
    const isAllergy = /allerg|intoleran|react|can/.test(marker);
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
    .replace(NO_ALLERGY, ' ')
    .replace(SMALL_TALK, '.')
    .replace(BEFORE, (_, marker: string, list: string) => take(marker, list))
    .replace(AFTER, (_, list: string, marker: string) => take(marker, list));
  return { negated, rest };
}

export function allergensToAvoid(text: string): string[] {
  const found = readNegations(text).negated.flatMap(({ phrase, isAllergy }) =>
    !isAllergy && INGREDIENTS.has(singularise(phrase)) ? [] : parseAllergens([phrase]),
  );
  return [...new Set(found.filter(isKnownAllergen))];
}

/** Splits a search phrase, so "dessert without peanut" never matches Peanut Chikki. */
export function splitWanted(text: string): { wanted: string; unwanted: string[] } {
  const { negated, rest } = readNegations(text);
  return { wanted: rest, unwanted: negated.flatMap(({ phrase }) => phrase.split(' ').map(singularise)) };
}

/** What people call each diet. Strictest first, because the first one found counts. */
const DIETS_IN_WORDS: [Diet, string][] = [
  ['jain', 'jain'],
  ['veg', 'veg|vegetarian|veggie|shakahari'],
  ['eggetarian', 'egg?[ie]tarian'],
];
const patterns = (phrase: (diet: string) => string) =>
  DIETS_IN_WORDS.map(([diet, words]) => ({ diet, pattern: new RegExp(phrase(`(?:${words})`)) }));

/** "I am vegetarian", "we're pure veg", "hum jain hain". */
const OWN = patterns(
  (diet) =>
    String.raw`\b(?:i am|i'm|im|we are|we're)(?: an?| also| actually| pure| strict| strictly| fully)* ${diet}\b|` +
    String.raw`\b(?:main|hum)(?: pure| strictly)* ${diet} (?:hoon|hun|hu|hain|hai)\b`,
);
/** "Jain food", "veg please", "sirf veg". */
const MEAL = patterns(
  (diet) =>
    String.raw`\b${diet} (?:food|meal|dish|dinner|lunch|breakfast|snack|khana|only|please)\b|` +
    String.raw`\b(?:only|sirf) ${diet}\b`,
);
const MEAT = /\b(?:meat|chicken|mutton|fish|prawns?|crab)\b/;

const plainly = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/\bnon[\s-]?veg(etarian)?\b/g, 'meat');

/** A diet the user states for themselves. It holds for the whole chat. */
export function ownDiet(text: string): Diet | undefined {
  return OWN.find(({ pattern }) => pattern.test(plainly(text)))?.diet;
}

/**
 * A diet for the meal they ask for. It holds for this one message: someone who asks "do you have veg food?" may
 * order chicken next. If the message also names meat, it is for more than one person, and that is left to the
 * model. "Veg biryani" is a dish, not a diet.
 */
export function mealDiet(text: string): Diet | undefined {
  const plain = plainly(text);
  return MEAT.test(plain) ? undefined : MEAL.find(({ pattern }) => pattern.test(plain))?.diet;
}
