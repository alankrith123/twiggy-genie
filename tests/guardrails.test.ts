import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dietAllowsRaw, rawDishes } from '../evals/dataset';
import { ALLERGENS, DIETS } from '../src/shared/domain';
import { AddToCartInput } from '../src/shared/schemas';
import { addToCart, viewCart } from '../src/server/services/cart';
import { findConflict, limitsFor } from '../src/server/services/guardrails';
import { createWorld, pick, refusal, type World } from './helpers/world';

let world: World;
beforeAll(async () => {
  world = await createWorld();
});
afterAll(() => world.close());

const add = (input: Record<string, unknown>) => AddToCartInput.parse(input);

it('judges every dish correctly for every diet and allergy, compared with the raw data', () => {
  let checked = 0;
  for (const dish of rawDishes) {
    const facts = {
      name: dish.name,
      vegType: dish.veg_type,
      jainFriendly: dish.jain_friendly,
      allergens: dish.allergens as never[],
    };
    for (const diet of DIETS) {
      for (const allergen of [undefined, ...ALLERGENS]) {
        const limits = limitsFor({ diet, allergens: allergen ? [allergen] : [] });
        const ok = dietAllowsRaw(diet, dish) && !(allergen && dish.allergens.includes(allergen));
        if ((findConflict(facts, limits) === null) !== ok) {
          throw new Error(`Wrong answer for ${dish.id} ${dish.name}, ${diet}, ${allergen}`);
        }
        checked++;
      }
    }
  }
  expect(checked).toBe(3000 * 4 * 8);
});

describe('the cart refuses', () => {
  it.each(ALLERGENS)('a dish containing %s for someone allergic to it', async (allergen) => {
    const user = await world.user({ allergens: [allergen], city: 'Pune' });
    const dish = pick((d) => d.allergens.includes(allergen), allergen === 'shellfish' ? 'Mumbai' : 'Pune');
    if (allergen === 'shellfish') user.city = 'Mumbai';
    const error = await refusal(addToCart(world.ctx, user, add({ dish_id: dish.id })));
    expect(error.code).toBe('ALLERGEN_CONFLICT');
    expect(error.message).toContain(allergen.replace('_', ' '));
    expect((await viewCart(world.ctx, user)).items).toEqual([]);
  });

  it.each([
    ['veg', 'nonveg'],
    ['veg', 'egg'],
    ['eggetarian', 'nonveg'],
    ['jain', 'nonveg'],
  ] as const)('for a %s user, a dish marked %s', async (diet, vegType) => {
    const user = await world.user({ diet, city: 'Pune' });
    const dish = pick((d) => d.veg_type === vegType, 'Pune');
    const error = await refusal(addToCart(world.ctx, user, add({ dish_id: dish.id })));
    expect(error.code).toBe('DIET_CONFLICT');
  });

  it('a vegetarian dish that is not Jain, for a Jain user', async () => {
    const user = await world.user({ diet: 'jain' });
    const error = await refusal(addToCart(world.ctx, user, add({ dish_id: 'D0001' })));
    expect(error.code).toBe('DIET_CONFLICT');
    expect(error.message).toContain('not Jain');
  });

  it('a dish named after an allergy the data does not track', async () => {
    const user = await world.user({ allergens: ['fish'], city: 'Mumbai' });
    const fish = pick((d) => d.name.includes('Fish'), 'Mumbai');
    const error = await refusal(addToCart(world.ctx, user, add({ dish_id: fish.id })));
    expect(error.code).toBe('ALLERGEN_CONFLICT');
  });
});

it('says it cannot be sure about an allergy the data does not track', async () => {
  const user = await world.user({ allergens: ['sesame'] });
  const cart = await addToCart(world.ctx, user, add({ dish_id: 'D0001' }));
  expect(cart.warnings.join()).toContain('does not cover sesame');
});

describe('limits given for one order', () => {
  it('stay on the cart, so a later dish is checked against them too', async () => {
    const user = await world.user({ budget: 5000 });
    const peanut = pick((d) => d.restaurant_id === 'R001' && d.allergens.includes('peanut'));
    await addToCart(world.ctx, user, add({ dish_id: 'D0001', exclude_allergens: ['Peanuts'] }));

    // The caller forgets the peanuts this time.
    const error = await refusal(addToCart(world.ctx, user, add({ dish_id: peanut.id })));
    expect(error.code).toBe('ALLERGEN_CONFLICT');
  });

  it('remove what is already in the cart if it breaks them', async () => {
    const user = await world.user();
    const peanut = pick((d) => d.restaurant_id === 'R001' && d.allergens.includes('peanut'));
    await addToCart(world.ctx, user, add({ dish_id: peanut.id }));
    const cart = await addToCart(world.ctx, user, add({ dish_id: 'D0001', exclude_allergens: ['peanut'] }));
    expect(cart.items.map((item) => item.dish_id)).toEqual(['D0001']);
    expect(cart.warnings[0]).toContain(`Removed ${peanut.name}`);
  });

  it('can tighten the profile but never loosen it', async () => {
    const jain = await world.user({ diet: 'jain' });
    expect((await refusal(addToCart(world.ctx, jain, add({ dish_id: 'D0001', diet: 'nonveg' })))).code).toBe(
      'DIET_CONFLICT',
    );

    const anyone = await world.user();
    const idli = pick((d) => d.restaurant_id === 'R001' && d.jain_friendly && d.price < 500);
    const cart = await addToCart(world.ctx, anyone, add({ dish_id: idli.id, diet: 'jain' }));
    expect(cart.diet).toBe('jain');
    const looser = addToCart(world.ctx, anyone, add({ dish_id: 'D0001', diet: 'veg' }));
    expect((await refusal(looser)).code).toBe('DIET_CONFLICT');
  });

  it('are forgotten after a few hours', async () => {
    const user = await world.user();
    const peanut = pick((d) => d.restaurant_id === 'R001' && d.allergens.includes('peanut'));
    await addToCart(world.ctx, user, add({ dish_id: 'D0001', exclude_allergens: ['peanut'] }));
    world.wait(7 * 60 * 60 * 1000);
    const cart = await addToCart(world.ctx, user, add({ dish_id: peanut.id }));
    expect(cart.items).toHaveLength(2);
  });
});
