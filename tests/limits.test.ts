import type { UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import { limitsOf, type Profile } from '../src/server/agent/limits';

/**
 * What a chat remembers, and what it puts into every call. The chats in gate.test.ts and genie.test.ts show the
 * same from the outside. Here it is cheap enough to try many sentences.
 */

const PROFILE: Profile = { diet: 'nonveg', allergens: [], budget: 500 };

/** A call from earlier in the chat, as the database has it. */
const past = (toolName: string, input: object, isError = false) => ({
  type: 'dynamic-tool',
  toolName,
  toolCallId: `call_${toolName}`,
  state: 'output-available',
  input,
  output: isError ? { isError, content: [{ type: 'text', text: '{"error":"ALLERGEN_CONFLICT"}' }] } : { structuredContent: {} },
});
/** The user said these, the newest one last, and Genie made these calls before that one. */
const chat = (said: string | string[], calls: ReturnType<typeof past>[] = [], profile: Partial<Profile> = {}) => {
  const history = [{ id: 'msg_1', role: 'assistant', parts: calls }] as unknown as UIMessage[];
  return limitsOf([said].flat(), history, { ...PROFILE, ...profile });
};
type Input = Record<string, unknown>;
const search = (limits: ReturnType<typeof chat>, input: Input = {}) => limits.refine.search_restaurants(input) as Input;

describe('an allergy', () => {
  it.each([
    // Nothing in the dish data says fish, so the shop looks for it in the names. But it has to know.
    ["I'm allergic to seafood. something fried for dinner?", ['shellfish', 'fish']],
    ['I am allergic to fish', ['fish']],
    ['haan kar do, waise mujhe moongfali se allergy hai', ['peanut']],
  ])('is found by the word list, if the model misses it: %s', (said, expected) => {
    expect(search(chat(said))).toEqual({ exclude_allergens: expected });
    expect(search(chat([said, 'anything else?']))).toEqual({ exclude_allergens: expected });
  });

  it.each([
    ['mujhe machli se dikkat hoti hai', ['fish'], ['fish']],
    ['til khane se rashes aate hain', ['Sesame'], ['sesame']],
    ['doodh nahi pachta mujhe', ['milk (any kind)'], ['dairy']],
    // In the user's own words, though the shop does not know the name.
    ['kiwi makes my mouth itch', ['Kiwis'], ['kiwi']],
    // Made up by the model.
    ['some rice please', ['idli', 'N/A', 'none'], undefined],
    // Longer than 40 letters. The shop would refuse every call from here on.
    [`I react badly to ${'e'.repeat(41)}`, ['e'.repeat(41)], undefined],
  ])('that the model passed on once is kept, if it is a name: %s', (said, passed, kept) => {
    const later = chat([said, 'what else is there?'], [past('search_restaurants', { exclude_allergens: passed })]);
    expect(later.known.allergens).toEqual(kept ?? []);
    expect(search(later)).toEqual(kept ? { exclude_allergens: kept } : {});
  });

  it('is not lost when it is no text: the shop gets it, and refuses the call', () => {
    const limits = chat('no peanuts');
    expect(search(limits, { exclude_allergens: [{ name: 'soy' }, 5] }).exclude_allergens).toEqual(['peanut', { name: 'soy' }, 5]);
  });
});

describe('a diet', () => {
  it.each<[string, string | string[], Input, unknown]>([
    ['they say it of themselves', ['I am vegetarian', 'some rice please'], {}, 'veg'],
    ['the model says otherwise', ['I am vegetarian', 'chicken please'], { diet: 'nonveg' }, 'veg'],
    ['the model says something stricter', ['I am vegetarian', 'jain food today'], { diet: 'Jain' }, 'jain'],
    ['a looser word comes later', ['I am Jain. what is there?', 'ok some north indian veg food please'], {}, 'jain'],
    ['a looser word about themselves comes later', ['hum jain hain', "I'm veg, so no eggs"], {}, 'jain'],
    // A wish, for the message that it is in.
    ['they ask for a veg meal', 'some veg food please', {}, 'veg'],
    ['they asked for one before', ['do you have veg food?', 'one butter chicken please'], {}, undefined],
    ['they asked for one before, and now for anything', ['do you have veg food?', 'surprise me'], {}, undefined],
    ['the same, and the model passes it on', ['do you have veg food?', 'one butter chicken please'], { diet: 'nonveg' }, 'nonveg'],
    ['the model has read the wish differently', 'veg food for my mom, and something else for me', { diet: 'nonveg' }, 'nonveg'],
    ['the meal is for two', 'one veg meal and one chicken meal please', {}, undefined],
    ['they are not vegetarian', 'main veg nahi hoon, chicken chahiye', {}, undefined],
    // For the shop to refuse, not for us to guess.
    ['nobody knows the diet', ['I am vegetarian', 'rice'], { diet: 'keto' }, 'keto'],
  ])('when %s', (_, said, passed, expected) => {
    expect(search(chat(said), passed).diet).toBe(expected);
  });
});

describe('a limit is newer than the last preview', () => {
  const preview = (input: object, isError?: boolean) => past('preview_order', input, isError);
  const peanut = { exclude_allergens: ['peanut'] };

  it.each<[string, string, ReturnType<typeof past>[], Partial<Profile>, boolean]>([
    ['an allergy came up', 'ok, but no peanuts', [preview({})], {}, true],
    ['a diet came up', 'ok, I am vegetarian', [preview({})], {}, true],
    ['the preview was checked for it', 'ok, but no peanuts', [preview(peanut)], {}, false],
    // With the first preview in its place, no yes in this chat could ever order again.
    ['an older preview was not, but the last one was', 'ok, no peanuts as I said', [preview({}), preview(peanut)], {}, false],
    ['the check found a dish, so there was no preview', 'ok, no peanuts', [preview({}), preview(peanut, true)], {}, true],
    ['it is in the profile', 'ok, no peanuts as always', [preview({})], { allergens: ['peanut'] }, false],
    ['the profile is stricter', 'ok, I am vegetarian', [preview({})], { diet: 'jain' }, false],
    ['the preview had the diet in other words', 'ok, I am vegetarian', [preview({ diet: 'Vegetarian' })], {}, false],
    ['a wish for this meal is no new diet', 'yes, veg food is perfect', [preview({})], {}, false],
  ])('%s', (_, said, calls, profile, expected) => {
    expect(chat(said, calls, profile).hasNewerLimit()).toBe(expected);
  });

  // Said along with a yes, each of these would cost the user one more question, and dishes for the rest of the chat.
  it.each([
    'yes, no rush',
    'yes, I have no nut allergy',
    'yes, no dairy allergy here',
    "yes. I don't have any allergies",
    'haan, mujhe peanut se allergy nahi hai',
    'no problem, egg one is fine',
    'yes. is extra cheese free?',
    'yes please, no changes',
  ])('not after: %s', (said) => {
    const limits = chat(said, [preview({})]);
    expect(limits.hasNewerLimit()).toBe(false);
    expect(search(limits)).toEqual({});
  });
});

describe('a price limit for the whole order', () => {
  const total = (said: string, limit: unknown, budget = 500) =>
    (chat(said, [], { budget }).refine.preview_order({ max_total: limit }) as Input).max_total;

  it.each([
    ['is dropped if it is only the usual budget', 'a dosa please', 500, 500, undefined],
    ['also if a longer number holds the same digits', 'my office is at 1500 MG Road', 500, 500, undefined],
    ['stays if the user named that number', 'keep it under 500 please', '500', 500, '500'],
    ['and with a comma in it', 'up to ₹1,000 is fine', 1000, 1000, 1000],
    ['stays if it is any other number', 'under 300', 300, 500, 300],
  ])('%s', (_, said, limit, budget, expected) => {
    expect(total(said, limit, budget)).toBe(expected);
  });
});
