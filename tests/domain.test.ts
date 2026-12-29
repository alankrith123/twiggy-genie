import { describe, expect, it } from 'vitest';
import { AREAS } from '../src/shared/areas';
import { CITIES, parseAllergens, parseCity, parseDiet, rupees, singularise } from '../src/shared/domain';
import { readDataset } from '../src/server/db/seed';

describe('parseAllergens', () => {
  it.each([
    [['peanut'], ['peanut']],
    [['Peanuts'], ['peanut']],
    [['tree_nut'], ['tree_nut']],
    [['Tree Nuts'], ['tree_nut']],
    [['nuts'], ['peanut', 'tree_nut']],
    [['lactose intolerant'], ['dairy']],
    [['milk products'], ['dairy']],
    [['gluten-free'], ['gluten']],
    [['eggs, soya and prawns'], ['egg', 'soy', 'shellfish']],
    [['seafood'], ['shellfish', 'fish']],
    [['none'], []],
    [[''], []],
    [['dairy', 'milk'], ['dairy']],
    [['constructor'], ['constructor']],
  ])('%j → %j', (raw, expected) => {
    expect(parseAllergens(raw)).toEqual(expected);
  });

  // An assistant may pass the user's own words where a name was asked for. Then the name inside counts.
  it.each([
    [['severe peanut allergy'], ['peanut']],
    [['peanuts make me really sick'], ['peanut']],
    [["I'm allergic to peanuts"], ['peanut']],
    [['shellfish puts me in hospital'], ['shellfish']],
    [['mujhe doodh se dikkat hoti hai'], ['dairy']],
    [['severe tree nut allergy'], ['tree_nut']],
    [['cashew nuts'], ['tree_nut']],
    [['mixed nuts'], ['peanut', 'tree_nut']],
    [['ground nuts'], ['peanut']],
    [['peanut butter'], ['peanut']],
    [['soy milk'], ['soy']],
    [['coconut milk'], ['coconut']],
    [['almond milk', 'oat milk'], ['tree_nut', 'oat']],
    [['fish (including prawns)'], ['fish', 'shellfish']],
    [['moongfali'], ['peanut']],
    // Only whole words count.
    [['eggplant'], ['eggplant']],
    [['nutmeg'], ['nutmeg']],
  ])('in a phrase: %j → %j', (raw, expected) => {
    expect(parseAllergens(raw)).toEqual(expected);
  });

  it('keeps an allergy it does not know instead of dropping it', () => {
    expect(parseAllergens(['Kiwi', 'poppy seeds'])).toEqual(['kiwi', 'poppy seed']);
  });
});

describe('parseDiet and parseCity', () => {
  it.each([
    ['veg', 'veg'],
    ['Vegetarian', 'veg'],
    ['Non-Veg', 'nonveg'],
    ['non_veg', 'nonveg'],
    ['JAIN', 'jain'],
    ['eggetarian', 'eggetarian'],
    ['carnivore', undefined],
    ['constructor', undefined],
  ])('diet %s → %s', (raw, expected) => {
    expect(parseDiet(raw)).toBe(expected);
  });

  it.each([
    ['bengaluru', 'Bengaluru'],
    ['Bangalore', 'Bengaluru'],
    ['New Delhi', 'Delhi'],
    ['Kolkata', undefined],
  ])('city %s → %s', (raw, expected) => {
    expect(parseCity(raw)).toBe(expected);
  });
});

it('formats rupees and singular words', () => {
  expect(rupees(123456)).toBe('₹1,23,456');
  expect(['biryanis', 'dishes', 'idli', 'glass', 'dosas'].map(singularise)).toEqual([
    'biryani',
    'dish',
    'idli',
    'glass',
    'dosa',
  ]);
});

it('every delivery area is close to its city: no typing mistakes in the coordinates', async () => {
  const { restaurants } = await readDataset();
  for (const city of CITIES) {
    const local = restaurants.filter((r) => r.city === city);
    for (const area of AREAS[city]) {
      const nearest = Math.min(
        ...local.map((r) => Math.hypot((r.lat - area.lat) * 111, (r.lng - area.lng) * 111 * 0.9)),
      );
      expect(nearest, `${area.name}, ${city}`).toBeLessThan(15);
    }
  }
});
