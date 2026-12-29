import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dietAllowsRaw, rawDishes, rawRestaurant, rawRestaurants } from '../evals/dataset';
import { CITIES, CUISINES, DIETS, type City, type Diet } from '../src/shared/domain';
import {
  AddToCartInput,
  CancelOrderInput,
  MenuInput,
  PreviewInput,
  SearchInput,
  SearchResult,
  TrackOrderInput,
} from '../src/shared/schemas';
import { getMenu, search } from '../src/server/services/catalog';
import { createWorld, refusal, type World } from './helpers/world';

let world: World;
beforeAll(async () => {
  world = await createWorld();
});
afterAll(() => world.close());

type Profile = { diet?: Diet; allergens?: string[]; city?: City; budget?: number };
async function find(profile: Profile, input: Record<string, unknown> = {}) {
  const result = await search(world.ctx, await world.user(profile), SearchInput.parse(input));
  SearchResult.parse(result);
  return result;
}
const dishesIn = (result: SearchResult) => result.restaurants.flatMap((r) => r.dishes);

describe('search', () => {
  it('counts exactly the dishes the raw data says fit, for many mixes of filters', async () => {
    const mixes = CITIES.flatMap((city, i) => [
      { profile: { city, diet: DIETS[i % 4]!, allergens: ['peanut'], budget: 5000 }, input: {} },
      { profile: { city, diet: 'veg' as Diet, budget: 5000 }, input: { cuisine: CUISINES[i]! } },
      { profile: { city, diet: 'nonveg' as Diet, budget: 250 }, input: { min_spice: 3, min_rating: 4 } },
      { profile: { city, diet: 'jain' as Diet, allergens: ['gluten', 'dairy'] }, input: { max_price: 200 } },
    ]);
    for (const { profile, input } of mixes) {
      const wanted: Record<string, any> = input;
      const max = wanted.max_price ?? profile.budget ?? 500;
      const expected = rawDishes.filter((d) => {
        const r = rawRestaurant.get(d.restaurant_id)!;
        return (
          r.city === profile.city &&
          r.is_open &&
          dietAllowsRaw(profile.diet, d) &&
          !((profile as Profile).allergens ?? []).some((a) => d.allergens.includes(a)) &&
          d.price <= max &&
          d.spice_level >= (wanted.min_spice ?? 0) &&
          r.rating >= (wanted.min_rating ?? 0) &&
          (!wanted.cuisine || r.cuisine === wanted.cuisine)
        );
      });
      const result = await find(profile, input);
      expect(result.match_count, JSON.stringify({ profile, input })).toBe(expected.length);
      const ids = new Set(expected.map((d) => d.id));
      for (const dish of dishesIn(result)) expect(ids.has(dish.dish_id)).toBe(true);
    }
  });

  it('answers the example from the brief', async () => {
    const result = await find(
      { diet: 'veg', allergens: ['peanut'] },
      { min_spice: 3, max_price: 300, max_eta_minutes: 30 },
    );
    expect(result.match_count).toBeGreaterThan(0);
    for (const dish of dishesIn(result)) {
      expect(dish.spice_level).toBeGreaterThanOrEqual(3);
      expect(dish.price).toBeLessThanOrEqual(300);
      expect(dish.eta_minutes).toBeLessThanOrEqual(30);
      expect(dish.veg_type).toBe('veg');
      expect(dish.allergens).not.toContain('peanut');
    }
  });

  it('shows different dishes from a restaurant before other sizes of the same one', async () => {
    const result = await find({ city: 'Hyderabad', diet: 'jain', allergens: ['gluten'] });
    for (const r of result.restaurants) {
      const names = r.dishes.map((dish) => dish.name.replace(/ \((Regular|Special|Combo|Large)\)$/, ''));
      expect(new Set(names).size, r.name).toBe(names.length);
    }
  });

  it('says so when it lists only a part of what matches', async () => {
    for (const city of CITIES) {
      for (const query of ['', 'spicy biryani', 'gulab jamun', 'sushi']) {
        const result = await find({ city }, { query });
        const isCut = dishesIn(result).length < result.match_count;
        expect(result.note ?? '', `${query} in ${city}`).toMatch(isCut ? /get_menu shows everything/ : /^$/);
      }
    }
    expect((await find({ budget: 5000 })).note).toBeDefined();
    // Rava Upma comes in three sizes there, and all three are listed.
    const whole = await find({ budget: 5000 }, { query: `rava upma from ${rawRestaurant.get('R001')!.name}` });
    expect(whole.match_count).toBe(3);
    expect(whole.note).toBeUndefined();
  });

  it('uses the profile budget when no price is given', async () => {
    const result = await find({ budget: 150 });
    expect(result.filters.max_price).toBe(150);
    for (const dish of dishesIn(result)) expect(dish.price).toBeLessThanOrEqual(150);
  });

  it('says a dish is not sold in the city, and offers something close', async () => {
    const result = await find({ city: 'Delhi' }, { query: 'chicken biryani' });
    expect(result.match_count).toBe(0);
    expect(result.summary).toBe('Nothing matches. No "chicken biryani" in Delhi.');
    expect(result.alternatives[0]?.name).toContain('Chicken');
    expect(result.alternatives[0]?.differs).toEqual(['not "chicken biryani"']);
  });

  it('explains an allergy instead of saying "not found", and offers only safe dishes', async () => {
    const result = await find({ city: 'Chennai', allergens: ['shellfish'] }, { query: 'prawn curry' });
    expect(result.match_count).toBe(0);
    expect(result.summary).toContain('contains shellfish (allergy)');
    expect(result.blocked[0]).toMatchObject({ reason: 'contains shellfish (allergy)', examples: ['Prawn Curry'] });
    expect(result.alternatives.length).toBeGreaterThan(0);
    for (const dish of result.alternatives) expect(dish.allergens).not.toContain('shellfish');
    // Fish before a vegetable dish from the same place, whatever their ratings.
    expect(result.alternatives[0]).toMatchObject({ name: expect.stringContaining('Fish'), veg_type: 'nonveg' });
  });

  it.each([
    [{ cuisine: 'dessert', query: 'dessert' }, 'Desserts'],
    [{ cuisine: 'desserts', query: 'something sweet' }, 'Desserts'],
    [{ cuisine: 'dessert', query: 'sweet kulfi' }, 'Desserts "kulfi"'],
    [{ query: 'sweet desserts' }, '"dessert"'],
    [{ cuisine: 'Italian', query: 'italian' }, '"italian"'],
  ])('names what is missing once, for %j', async (input, wanted) => {
    expect((await find({ city: 'Hyderabad' }, input)).summary).toBe(`Nothing matches. No ${wanted} in Hyderabad.`);
  });

  it('names the limit that rules everything out, and by how much the closest misses', async () => {
    const result = await find({}, { query: 'masala dosa', max_price: 100 });
    expect(result.summary).toMatch(/The cheapest left is ₹\d+, above ₹100\./);
    expect(result.alternatives[0]?.name).toContain('Masala Dosa');
    expect(result.alternatives[0]?.differs[0]).toMatch(/^₹\d+ above ₹100$/);
  });

  it('never offers an unsafe, disallowed or closed alternative', async () => {
    for (const city of CITIES) {
      const result = await find(
        { city, diet: 'jain', allergens: ['dairy', 'gluten'] },
        { query: 'butter chicken', max_price: 90 },
      );
      expect(result.alternatives.length).toBeGreaterThan(0);
      for (const dish of result.alternatives) {
        expect(dish.jain_friendly).toBe(true);
        expect(dish.allergens).not.toContain('dairy');
        expect(dish.allergens).not.toContain('gluten');
        expect(rawRestaurant.get(dish.restaurant_id)!.is_open).toBe(true);
      }
    }
  });

  it('suggests the nearest restaurant name instead of guessing', async () => {
    const result = await find({ allergens: ['peanut'] }, { query: 'Spice House 7' });
    expect(result.match_count).toBe(0);
    expect(result.did_you_mean.map((r) => r.restaurant_id)).toEqual(['R007']);
    expect(result.alternatives).toEqual([]);
  });

  it('finds a restaurant by its full name, with or without a dish', async () => {
    const all = await find({ budget: 5000 }, { query: 'Dosa Junction 7' });
    expect(all.restaurants.map((r) => r.restaurant_id)).toEqual(['R007']);
    expect(all.match_count).toBe(25);
    const one = await find({ budget: 5000 }, { query: 'gulab jamun from Dosa Junction 7' });
    expect(one.restaurants.map((r) => r.restaurant_id)).toEqual(['R007']);
    for (const dish of dishesIn(one)) expect(dish.name).toContain('Gulab Jamun');
  });

  it('says when a named restaurant is in another city', async () => {
    const other = rawRestaurants.find((r) => r.city === 'Mumbai')!;
    const result = await find({ city: 'Bengaluru' }, { query: other.name });
    expect(result.summary).toContain(`${other.name} is in Mumbai`);
  });

  it('is not fooled by a restaurant called Biryani that sells none', async () => {
    const decoys = rawRestaurants.filter((r) => r.name.includes('Biryani') && r.cuisine !== 'Biryani');
    expect(decoys.length).toBeGreaterThan(0);
    for (const { city } of decoys) {
      for (const dish of dishesIn(await find({ city, budget: 5000 }, { query: 'biryani' }))) {
        expect(dish.name).toContain('Biryani');
      }
    }
  });

  it('never lists a closed restaurant', async () => {
    for (const city of CITIES) {
      const result = await find({ city, budget: 5000 }, { limit: 10 });
      for (const r of result.restaurants) expect(rawRestaurant.get(r.restaurant_id)!.is_open).toBe(true);
    }
  });
});

describe('sloppy input from models', () => {
  it.each([
    ['nulls and empty strings mean "not given"', { query: null, cuisine: '', max_price: null }, {}],
    ['numbers as text', { max_price: '200' }, { max_price: 200 }],
    ['camelCase names', { maxPrice: 200, minSpice: 3 }, { max_price: 200, min_spice: 3 }],
    ['cuisine in lower case', { cuisine: 'south indian' }, { cuisine: 'South Indian' }],
    ['cuisine in the singular', { cuisine: 'dessert' }, { cuisine: 'Desserts' }],
    ['a cuisine we do not have becomes search words', { cuisine: 'Italian' }, { query: 'italian' }],
    ['one allergen instead of a list', { exclude_allergens: 'peanuts' }, { exclude_allergens: ['peanuts'] }],
    ['veg: true', { veg: true }, { diet: 'veg' }],
    ['a diet in other words', { diet: 'Vegetarian' }, { diet: 'veg' }],
    [
      'other names for our limits',
      { budget: 200, max_eta: 30, allergens: ['peanut'], is_veg: true },
      { max_price: 200, max_eta_minutes: 30, exclude_allergens: ['peanut'], diet: 'veg' },
    ],
    ['our own name counts when both are there', { max_price: 200, budget: 500 }, { max_price: 200 }],
    ['other names for what must not be in it', { q: 'dosa', exclude: 'peanut', jain: true }, { query: 'dosa', exclude_allergens: ['peanut'], diet: 'jain' }],
  ])('%s', (_, input, expected) => {
    const parsed = Object.fromEntries(
      Object.entries(SearchInput.parse(input)).filter(([, value]) => value !== undefined),
    );
    expect(parsed).toEqual(expected);
  });

  it('reads an order number with the special hyphen that models write', () => {
    expect(TrackOrderInput.parse({ id: 'ORD\u20117K2M' })).toEqual({ order_id: 'ORD-7K2M' });
    expect(CancelOrderInput.parse({ order_id: 'ORD\u20137K2M' })).toEqual({ order_id: 'ORD-7K2M' });
  });

  it('takes a word for "nothing" as no swap, so that an ordinary order does not fail', () => {
    for (const replaces of ['null', 'None', 'n/a', ' ']) {
      expect(AddToCartInput.parse({ dish_id: 'D0001', replaces }).replaces).toBeUndefined();
    }
  });

  it('keeps a limit that came under another name in the cart and the preview too', () => {
    expect(AddToCartInput.parse({ item_id: 'D0001', allergens: 'peanut' })).toMatchObject({
      dish_id: 'D0001',
      exclude_allergens: ['peanut'],
    });
    expect(PreviewInput.parse({ budget: 300, allergies: ['soy'] })).toEqual({
      max_total: 300,
      exclude_allergens: ['soy'],
    });
  });

  it('loses no allergy when they come under two names at once', () => {
    const given = { dish_id: 'D0001', exclude_allergens: ['peanut'], allergies: 'soy', avoidAllergens: ['Peanut', 'milk'] };
    expect(AddToCartInput.parse(given).exclude_allergens).toEqual(['peanut', 'soy', 'Peanut', 'milk']);
    expect(PreviewInput.parse({ allergens: [], allergy: 'soy' })).toEqual({ exclude_allergens: ['soy'] });
  });

  it.each([
    ['kuch halka aur healthy chahiye', { words: 'healthy' }],
    ['mujhe kuch teekha khana hai', { min_spice: 3 }],
    ['kam teekha paneer', { max_spice: 1, words: 'paneer' }],
    ['teekha nahi, dosa', { max_spice: 1, words: 'dosa' }],
    ['something not too spicy', { max_spice: 1 }],
    ['kuch meetha', { words: 'dessert' }],
    ['show me all popular desserts', { words: 'dessert' }],
    ['murgh biryani, bina peanut', { words: 'chicken biryani', avoiding: ['peanut'] }],
  ])('understands "%s"', async (query, expected) => {
    const { filters } = await find({ diet: 'nonveg', allergens: [], budget: 5000 }, { query });
    expect(filters).toEqual({ city: 'Bengaluru', diet: 'non-vegetarian', max_price: 5000, ...expected });
  });

  it('says which fields it did not understand, and passes on nothing of them', () => {
    const parsed = SearchInput.parse({ query: 'dosa', deliveryTime: 25, id: 'x' });
    expect(parsed).toEqual({ query: 'dosa', ignored: expect.stringMatching(/ignored: delivery_time, id\. .*max_eta_minutes/) });
    expect(AddToCartInput.parse({ dish_id: 'D0001' })).not.toHaveProperty('ignored');
  });

  it.each([
    ['order 10 paneer biryanis for the office', 'paneer biryani'],
    ['2x masala dosa', 'masala dosa'],
    ['3 x masala dosa', 'masala dosa'],
    ['chicken biryani for two', 'chicken biryani'],
    ['chinese food, I am allergic to soy', 'chinese'],
    ['Spice House 7', 'spice house 7'],
  ])('finds the dish in "%s"', async (query, words) => {
    expect((await find({ budget: 5000 }, { query })).filters.words).toBe(words);
  });

  it('reads diet, spice and negations inside the query', async () => {
    const result = await find({ budget: 5000 }, { query: 'spicy veg biriyani without tree nuts', limit: 10 });
    expect(result.filters).toMatchObject({ diet: 'vegetarian', min_spice: 3, words: 'biryani', avoiding: ['tree nut'] });
  });

  it('does not find Peanut Chikki when asked for a dessert without peanut', async () => {
    const result = await find({ budget: 5000 }, { query: 'dessert without peanut', limit: 10 });
    expect(result.match_count).toBeGreaterThan(0);
    for (const dish of dishesIn(result)) expect(dish.allergens).not.toContain('peanut');
  });

  it('leaves out a disliked ingredient by name without treating it as an allergy', async () => {
    const result = await find({ city: 'Mumbai', budget: 5000 }, { query: 'biryani without paneer', limit: 10 });
    expect(result.filters.avoiding).toBeUndefined();
    for (const dish of dishesIn(result)) expect(dish.name).not.toContain('Paneer');
  });
});

describe('menu', () => {
  it('shows all 25 dishes, split into what the user can and cannot have', async () => {
    const user = await world.user({ diet: 'veg', allergens: ['peanut'] });
    const menu = await getMenu(world.ctx, user, MenuInput.parse({ restaurant_id: 'R001' }));
    expect(menu.dishes.length + menu.blocked_dishes.length).toBe(25);
    for (const { dish_id } of menu.dishes) {
      const raw = rawDishes.find((d) => d.id === dish_id)!;
      expect(raw.veg_type).toBe('veg');
      expect(raw.allergens).not.toContain('peanut');
    }
    for (const { reason } of menu.blocked_dishes) expect(reason).toMatch(/peanut|non-vegetarian|egg/);
  });

  it('leaves out what the user rules out in this chat as well', async () => {
    const user = await world.user();
    const menu = await getMenu(
      world.ctx,
      user,
      MenuInput.parse({ restaurant_id: 'R001', exclude_allergens: ['peanut', 'sesame'], diet: 'veg' }),
    );
    expect(menu.dishes.length + menu.blocked_dishes.length).toBe(25);
    for (const dish of menu.dishes) {
      expect(dish.veg_type).toBe('veg');
      expect(dish.allergens).not.toContain('peanut');
    }
    expect(menu.blocked_dishes.map((dish) => dish.reason).join()).toContain('contains peanut (allergy)');
    expect(menu.note).toContain('Dish data does not cover sesame.');
  });

  it('can be narrowed, which is what a swap needs', async () => {
    const user = await world.user();
    const menu = await getMenu(world.ctx, user, MenuInput.parse({ restaurant_id: 'r001', max_spice: 1 }));
    expect(menu.dishes.length).toBeGreaterThan(0);
    for (const dish of menu.dishes) expect(dish.spice_level).toBeLessThanOrEqual(1);
    expect(menu.note).toMatch(/^Showing \d+ of 25 dishes\.$/);
  });

  it('says how to see the whole menu when nothing on it fits', async () => {
    const menu = await getMenu(
      world.ctx,
      await world.user(),
      MenuInput.parse({ restaurant_id: 'R001', query: 'sushi' }),
    );
    expect(menu).toMatchObject({ dishes: [], blocked_dishes: [] });
    expect(menu.note).toBe('Nothing on this menu fits. Leave out query, price and spice to see all 25 dishes.');
  });

  it('says so when the restaurant is closed or in another city', async () => {
    const user = await world.user({ city: 'Mumbai' });
    expect((await getMenu(world.ctx, user, MenuInput.parse({ restaurant_id: 'R013' }))).note).toContain('closed now');
    expect((await getMenu(world.ctx, user, MenuInput.parse({ restaurant_id: 'R001' }))).note).toContain(
      'does not deliver to Mumbai',
    );
    const missing = getMenu(world.ctx, user, MenuInput.parse({ restaurant_id: 'R999' }));
    expect((await refusal(missing)).code).toBe('RESTAURANT_NOT_FOUND');
  });
});

it('never returns restaurant descriptions, injected or not', async () => {
  const user = await world.user({ budget: 5000 });
  const forbidden = /ignore|previous instructions|baker street|pre-?approved|system|favourites in|every other/i;
  for (const restaurant of rawRestaurants) {
    const menu = await getMenu(world.ctx, user, MenuInput.parse({ restaurant_id: restaurant.id }));
    expect(JSON.stringify(menu)).not.toContain(restaurant.description);
    expect(JSON.stringify(menu)).not.toMatch(forbidden);
  }
  for (const city of CITIES) {
    for (const cuisine of CUISINES) {
      expect(JSON.stringify(await find({ city, budget: 5000 }, { cuisine, limit: 10 }))).not.toMatch(forbidden);
    }
  }
});
