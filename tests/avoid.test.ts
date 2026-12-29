import { describe, expect, it } from 'vitest';
import { allergensToAvoid, mealDiet, ownDiet, splitWanted } from '../src/shared/avoid';
import { readFile } from 'node:fs/promises';

describe('allergensToAvoid', () => {
  it.each([
    ['order something spicy under 300, no peanuts, I am vegetarian', ['peanut']],
    ['a vegetarian dinner without dairy under 350', ['dairy']],
    ['jain food, gluten free', ['gluten']],
    ['chinese food, I am allergic to soy', ['soy']],
    ['I’m allergic to peanuts, tree nuts and eggs', ['peanut', 'tree_nut', 'egg']],
    ["I can't eat eggs or milk products", ['egg', 'dairy']],
    ['no problem, no soy please', ['soy']],
    ['nothing with nuts', ['peanut', 'tree_nut']],
    ['no cashew nuts please', ['tree_nut']],
    ['it should not contain any shellfish', ['shellfish']],
    ['I have a dairy allergy', ['dairy']],
    ['allergic to paneer', ['dairy']],
    ['mujhe peanut se allergy hai', ['peanut']],
    ['bina mungfali ke kuch spicy', ['peanut']],
    ['anda nahi chahiye', ['egg']],
    ["I'm not allergic to dairy, but no peanuts please", ['peanut']],
    ['not allergic to dairy and no soy please', ['soy']],
    ["I'm not allergic to peanuts but my son is", ['peanut']],
    ['not allergic to dairy, but my wife and kids are', ['dairy']],
    ['allergic to seafood', ['shellfish', 'fish']],
    ['no onion, garlic, egg', ['egg']],
    ['no dairy, gluten, or nuts', ['dairy', 'gluten', 'peanut', 'tree_nut']],
    ['no allergies except peanuts', ['peanut']],
    ['no nut allergy, but I have a dairy allergy', ['dairy']],
    // Written in a hurry. More likely two things than one.
    ['something spicy no peanuts allergy', ['peanut']],
    ['no peanuts, i have allergy', ['peanut']],
    // After the comma comes what they do want.
    ['no peanuts, egg fried rice please', ['peanut']],
    ['allergic to peanuts, paneer tikka please', ['peanut']],
    ['no dairy, soy milk is fine', ['dairy']],
  ])('%s', (text, expected) => {
    expect(allergensToAvoid(text).sort()).toEqual([...expected].sort());
  });

  it.each([
    'egg fried rice please',
    'peanut chikki',
    "I don't want paneer, something else",
    'no prawns today, crab is fine',
    'no idea, surprise me',
    'yes, no changes',
    'not allergic to anything',
    'I’m not allergic to dairy or nuts',
    'feel free to pick',
    'I have no nut allergy',
    'no shellfish or egg allergy',
    "I don't have any food allergies",
    'no allergy to nuts',
    'mujhe peanut se allergy nahi hai',
    'no problem, egg one is fine',
    'no worries, eggs and toast please',
    'is extra cheese free?',
    'is delivery free?',
    'yes no issue go ahead',
    'no onion no garlic',
    'no more than 300',
    "can't decide between dosa and idli",
    'without extra cheese',
    'no fish today, prawns are fine',
    '',
  ])('nothing in: %s', (text) => {
    expect(allergensToAvoid(text)).toEqual([]);
  });

  it('stays fast on hostile input', () => {
    const started = performance.now();
    for (const text of ['no '.repeat(2000), 'no a,'.repeat(1500), 'a'.repeat(8000), 'no a and '.repeat(1000)]) {
      allergensToAvoid(text);
      ownDiet(text);
      mealDiet(text);
    }
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('finds every allergy written in the dataset intents', async () => {
    const intents = JSON.parse(await readFile('data/intents.json', 'utf8')) as any[];
    const spokenAllergies = /no peanuts|without dairy|gluten free|allergic to soy/;
    const spoken = intents.filter((intent) => spokenAllergies.test(intent.text));
    expect(spoken.length).toBeGreaterThan(15);
    for (const intent of spoken) {
      expect(allergensToAvoid(intent.text), intent.text).toEqual(intent.profile.allergens);
    }
  });
});

it('splits what is wanted from what is not', () => {
  expect(splitWanted('dessert without peanut').unwanted).toEqual(['peanut']);
  expect(splitWanted('dessert without peanut').wanted.trim()).toBe('dessert');
  expect(splitWanted('curry with no paneer or onions').unwanted).toEqual(['paneer', 'onion']);
});

describe('a diet is about themselves, about this meal, or neither', () => {
  it.each([
    ['I am vegetarian', 'veg', undefined],
    ["i'm veg", 'veg', undefined],
    ["oh, I'm actually vegetarian", 'veg', undefined],
    ['we are strictly Jain', 'jain', undefined],
    ['we are eggetarian', 'eggetarian', undefined],
    ['main pure veg hoon', 'veg', undefined],
    ['hum jain hain', 'jain', undefined],
    ['I am Jain. some jain food please', 'jain', 'jain'],
    ['a vegetarian dinner without dairy', undefined, 'veg'],
    ['get me a light jain lunch', undefined, 'jain'],
    ['jain food, gluten free', undefined, 'jain'],
    ['sirf veg khana', undefined, 'veg'],
    ['main veg khana chahta hoon', undefined, 'veg'],
    ['do you have veg food?', undefined, 'veg'],
    ['veg biryani', undefined, undefined],
    ['my friend is vegetarian, I want chicken', undefined, undefined],
    ['veg food for my mom, chicken for me', undefined, undefined],
    ['is this veg only? I would like chicken', undefined, undefined],
    ['non-vegetarian dinner', undefined, undefined],
    ['I am non veg', undefined, undefined],
    ['I am not vegetarian', undefined, undefined],
    ['main veg nahi hoon', undefined, undefined],
  ])('%s → %s, %s', (text, own, meal) => {
    expect([ownDiet(text), mealDiet(text)]).toEqual([own, meal]);
  });
});
