import { getToolName, isToolUIPart, type UIMessage } from 'ai';
import { allergensToAvoid, mealDiet, ownDiet } from '../../shared/avoid';
import { readToolOutput } from '../../shared/chat';
import {
  isKnownAllergen,
  parseAllergens,
  parseDiet,
  singularise,
  strictest,
  words,
  type Diet,
} from '../../shared/domain';
import { allergensGiven } from '../../shared/schemas';

/** What the user said in this chat that holds for all of it, on top of the profile. */
export interface ChatLimits {
  allergens: string[];
  diet: Diet | undefined;
}

export interface Profile {
  diet: Diet;
  allergens: readonly string[];
  /** The usual budget. */
  budget: number;
}

/** What the shop takes in one call: this many names, and this many letters in each. */
const MOST_NAMES = 20;
const MOST_LETTERS = 40;
/** "Red bell pepper" is a name. "Kiwi makes my mouth itch" is not. */
const MOST_WORDS = 3;

/**
 * Finds the allergies and the diet that came up in this chat, and puts them into every call from here on.
 *
 * Two readers find them. The model reads first: it understands "peanuts make me really sick" in any language, and
 * passes the allergy on with its tool calls. Every allergy that a call of this chat carried is kept. The word
 * list in shared/avoid.ts is the net under it: it finds "no peanuts" and "I am vegetarian" in what the user
 * typed, even if the model never passed them on.
 *
 * So the model has to understand an allergy only once. Code remembers it, and the shop checks every dish. A chat
 * can only add limits: nothing here takes one away. They end with the chat.
 *
 * A diet is different. "Something veg today" is a wish for one order, and only the user knows if they mean more.
 * So a diet that the model passes holds for that call, and the shop keeps it on the cart until the order is placed.
 * For the whole chat a diet holds only if they say it of themselves: "I am vegetarian".
 */
export function limitsOf(said: string[], history: UIMessage[], profile: Profile) {
  const calls = history.flatMap((message) => message.parts).filter(isToolUIPart);
  const isWorthKeeping = keeper(said);

  const found = [...said.flatMap(allergensToAvoid), ...calls.flatMap((call) => allergensIn(call.input))];
  // Grows during the reply: what the model passes with one call also goes into the calls that follow.
  let allergens = asManyAsFit(found.filter(isWorthKeeping));
  // The strictest one: after "I am Jain", an "I'm veg" takes nothing away.
  const stated = said.map(ownDiet).filter((one) => one !== undefined);
  const diet = stated.length > 0 ? stated.reduce((one, other) => strictest(one, other)) : undefined;
  // "Some veg food please", if the model passes no diet by itself.
  const wish = mealDiet(said.at(-1) ?? '');

  const dietFor = (passed: unknown): unknown => {
    const known = typeof passed === 'string' ? parseDiet(passed) : undefined;
    // What nobody knows as a diet stays as it is, so that the shop refuses the call.
    if (passed && !known) return passed;
    const asked = known ?? wish;
    return asked && diet ? strictest(asked, diet) : (asked ?? diet);
  };

  const apply = (raw: unknown) => {
    const input = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const given = allergensIn(input);
    allergens = asManyAsFit([...allergens, ...given.filter(isWorthKeeping)]);
    // What is no text at all stays in, so that the shop refuses the call instead of missing an allergy.
    const odd = allergensGiven(input).filter((name) => typeof name !== 'string');
    const all = [...asManyAsFit([...allergens, ...given]), ...odd];
    const dietNow = dietFor(input.diet);
    return {
      ...input,
      ...(all.length > 0 && { exclude_allergens: all }),
      ...(dietNow !== undefined && { diet: dietNow }),
    };
  };

  /**
   * A price limit is the model's to pass, and to leave out once the user agrees to pay more: no code reads the
   * message for that. Only the usual budget is taken out here, unless the user named that very number. Models
   * pass it on as if it were a limit, and then ask about a price that the shop would just warn about.
   */
  const { budget } = profile;
  const namedBudget = said.some((text) => new RegExp(`(?<!\\d)${budget}(?!\\d)`).test(text.replaceAll(',', '')));
  const applyToTotal = (raw: unknown) => {
    const { max_total: limit, ...input } = apply(raw) as Record<string, unknown>;
    const isLimit = limit != null && (Number(limit) !== budget || namedBudget);
    return isLimit ? { ...input, max_total: limit } : input;
  };

  return {
    /** As known at the start of the reply. */
    known: { allergens, diet } satisfies ChatLimits,
    refine: { search_restaurants: apply, get_menu: apply, add_to_cart: apply, preview_order: applyToTotal },
    /**
     * Does the chat know a limit that the last preview was not checked for? The preview was checked for the
     * profile, and for what its own call carried.
     */
    hasNewerLimit(): boolean {
      const preview = calls.findLast(
        (call) =>
          getToolName(call) === 'preview_order' &&
          call.state === 'output-available' &&
          !readToolOutput(call.output).isError,
      );
      const { diet: carried } = (preview?.input ?? {}) as { diet?: unknown };
      const checkedDiet = strictest(profile.diet, typeof carried === 'string' ? parseDiet(carried) : undefined);
      const checked = new Set([...profile.allergens, ...allergensIn(preview?.input)]);
      return allergens.some((name) => !checked.has(name)) || strictest(checkedDiet, diet) !== checkedDiet;
    },
  };
}

/** The allergies that one tool call carried, under the names that the shop uses. */
function allergensIn(input: unknown): string[] {
  const given = allergensGiven((input ?? {}) as Record<string, unknown>);
  return parseAllergens(given.filter((name) => typeof name === 'string'));
}

/**
 * Which allergies hold for the whole chat. The names that the shop knows always do, so the model may translate
 * them: "machli" is kept as fish. Any other has to be a name, and in the user's own words. Models also fill in
 * "idli" there, or half a sentence, and a word that came from the shop must not end up in <context> as something
 * the user said.
 */
function keeper(said: string[]): (name: string) => boolean {
  const typed = new Set(said.flatMap((text) => words(text).split(' ')).map(singularise));
  return (name) => {
    if (isKnownAllergen(name)) return true;
    const parts = name.split(' ');
    const isName = name.length <= MOST_LETTERS && parts.length <= MOST_WORDS;
    return isName && parts.every((word) => typed.has(singularise(word)));
  };
}

/**
 * No more than fit into one call, or the shop would refuse every call from here on. The names that the shop
 * knows come first, so it is never one of those that is left out.
 */
function asManyAsFit(names: string[]): string[] {
  const all = [...new Set(names)];
  return [...all.filter(isKnownAllergen), ...all.filter((name) => !isKnownAllergen(name))].slice(0, MOST_NAMES);
}
