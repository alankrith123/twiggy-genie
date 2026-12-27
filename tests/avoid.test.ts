import { describe, expect, it } from 'vitest';
import { allergensToAvoid, splitWanted, statedDiet } from '../src/shared/avoid';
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
    '',
  ])('nothing in: %s', (text) => {
    expect(allergensToAvoid(text)).toEqual([]);
  });

  it('stays fast on hostile input', () => {
    const started = performance.now();
    for (const text of ['no '.repeat(2000), 'no a,'.repeat(1500), 'a'.repeat(8000), 'no a and '.repeat(1000)]) {
      allergensToAvoid(text);
      statedDiet(text);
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

describe('statedDiet', () => {
  it.each([
    ['I am vegetarian', 'veg'],
    ["i'm veg", 'veg'],
    ['a vegetarian dinner without dairy', 'veg'],
    ['get me a light jain lunch', 'jain'],
    ['jain food, gluten free', 'jain'],
    ['sirf veg khana', 'veg'],
    ['we are eggetarian', 'eggetarian'],
    ['veg biryani', undefined],
    ['my friend is vegetarian, I want chicken', undefined],
    ['non-vegetarian dinner', undefined],
    ['I am non veg', undefined],
    ['I am not vegetarian', undefined],
  ])('%s → %s', (text, expected) => {
    expect(statedDiet(text)).toBe(expected);
  });
});
