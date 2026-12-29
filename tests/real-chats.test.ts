import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rawDishes, rawRestaurants } from '../evals/dataset';
import { AREAS } from '../src/shared/areas';
import { textOf } from '../src/shared/chat';
import { baseName, CITIES } from '../src/shared/domain';
import { AddToCartInput, MenuInput, SearchInput } from '../src/shared/schemas';
import { inWords } from '../src/server/agent/results';
import type { User } from '../src/server/db/schema';
import { addToCart, viewCart } from '../src/server/services/cart';
import { getMenu, search } from '../src/server/services/catalog';
import { distanceKm } from '../src/server/services/geo';
import { placeOrder, previewOrder } from '../src/server/services/orders';
import { usualOrders } from '../src/server/services/usual';
import { startTalking, type Talking } from './helpers/talk';
import { createWorld, refusal, type World } from './helpers/world';

/**
 * What people really typed, and the calls that the real models really made. Every other test uses messages and
 * calls that we thought of ourselves, and on 29 December all of them passed while the live site gave wrong
 * answers. So each test here starts from a moment in a stored chat or in the replies of an eval run.
 */

let world: World;
beforeAll(async () => {
  world = await createWorld();
});
afterAll(() => world.close());

/** The user of those chats: Bengaluru, MG Road, avoids shellfish. */
const someone = (more: Partial<Pick<User, 'diet' | 'allergens' | 'city' | 'budget'>> = {}) =>
  world.user({ diet: 'nonveg', allergens: ['shellfish'], budget: 1000, ...more });
const find = (user: User, input: object) => search(world.ctx, user, SearchInput.parse(input));
const add = (user: User, input: object) => addToCart(world.ctx, user, AddToCartInput.parse(input));

describe('"whats the nearest to me"', () => {
  it('has a true answer: the model can sort by distance, and reads how far each place is', async () => {
    // The call of that day, without a sort. The nearest place was only second in the result, no line said how far
    // it was, and Genie named the first one, 3.3 km away.
    const call = { exclude_allergens: ['shellfish'], max_eta_minutes: 30, max_price: 1000, query: null };
    const user = await someone();
    const read = inWords('search_restaurants', await find(user, call))!;
    expect(read).toContain('R109 Urban Junction 109 (Street Food, rated 4.4, 3.3 km):');
    expect(read).toContain('R085 Sweet Corner 85 (South Indian, rated 4.6, 2.4 km):');

    const nearest = await find(user, { ...call, sort: 'nearest' });
    expect(nearest.restaurants[0]).toMatchObject({ name: 'Sweet Corner 85', distance_km: 2.4 });
  });

  it('puts the nearest open place first in every city', async () => {
    for (const city of CITIES) {
      const user = await someone({ city, allergens: [] });
      const { restaurants } = await find(user, { sort: 'nearest', limit: 10 });
      const open = rawRestaurants.filter((place) => place.city === city && place.is_open);
      const byDistance = open.sort((a, b) => distanceKm(a, AREAS[city][0]) - distanceKm(b, AREAS[city][0]));
      expect(restaurants.map((place) => place.restaurant_id)).toEqual(byDistance.slice(0, 10).map(({ id }) => id));
    }
  });
});

describe('"ok order medu vada as well"', () => {
  it('finds a second dish at the restaurant of the cart first, wherever that restaurant has it', async () => {
    const user = await someone({ allergens: [], budget: 5000 });
    let count = 0;
    for (const place of rawRestaurants.filter((one) => one.city === 'Bengaluru' && one.is_open)) {
      const menu = rawDishes.filter((dish) => dish.restaurant_id === place.id);
      await add(user, { dish_id: menu[0]!.id, start_new_cart: true });
      for (const query of new Set(menu.map((dish) => baseName(dish.name)))) {
        expect((await find(user, { query, sort: 'rating' })).restaurants[0]?.name, query).toBe(place.name);
        count += 1;
      }
    }
    // Before, it came first in only 32 of these, and any other choice ended in "shall I clear your cart?".
    expect(count).toBe(115);
  });

  it('still lists the cheapest, fastest or nearest first when that is what they asked for', async () => {
    const user = await someone({ allergens: [] });
    await add(user, { dish_id: 'D0001' });
    const byRating = await find(user, { query: 'masala dosa' });
    const byDistance = await find(user, { query: 'masala dosa', sort: 'nearest' });
    expect(byRating.restaurants[0]?.name).toBe('Chaat Hub 1');
    expect(byDistance.restaurants[0]?.name).toBe('Sweet Corner 85');
  });

  it('is told that the restaurant of the cart has that dish too', async () => {
    const user = await someone();
    await add(user, { dish_id: 'D0001' });
    // From an older result: the idli sambar of Sweet Corner 85.
    const error = await refusal(add(user, { dish: 'Idli Sambar', dish_id: 'D2102' }));
    expect(error.code).toBe('DIFFERENT_RESTAURANT');
    expect(error.message).toContain('Chaat Hub 1 has Idli Sambar too: D0005, ₹');
    expect(error.message).toContain('Add that one instead.');
    expect((await add(user, { dish: 'Idli Sambar', dish_id: 'D0005' })).items).toHaveLength(2);
    // They can still insist.
    expect(error.message).toContain('insists on Sweet Corner 85, ask whether to empty the cart');
    expect((await add(user, { dish_id: 'D2102', start_new_cart: true })).items).toMatchObject([{ dish_id: 'D2102' }]);
  });

  it('is asked to choose if the restaurant of the cart has no such dish, or none for this user', async () => {
    const roll = await someone();
    await add(roll, { dish_id: 'D2705' });
    const other = await refusal(add(roll, { dish: 'D2106 Medu Vada', dish_id: 'D2106', mode: 'add', quantity: 1 }));
    expect(other.message).toContain('Ask the user whether to give those up for Medu Vada from Sweet Corner 85.');

    // Dosa Junction 7 has rasmalai as well, but no rasmalai is without dairy.
    const custard = await someone({ allergens: [] });
    await add(custard, { dish_id: rawDishes.find((d) => d.restaurant_id === 'R007' && d.name.startsWith('Rasmalai'))!.id });
    const both = await refusal(add(custard, { dish_id: 'D2556' }));
    expect(both.message).toContain('Dosa Junction 7 has Rasmalai');
  });
});

describe('"i cant stand peanuts", and a new chat two hours later', () => {
  it('offers nothing that the cart would then refuse, and says where the limit comes from', async () => {
    const user = await someone();
    await add(user, { dish_id: 'D2556', quantity: 1, exclude_allergens: ['peanut'] });
    await add(user, { dish_id: 'D2556', quantity: 0 });

    // The call of the new chat. Its first offer was a Dabeli, with peanut, and the cart would have refused it.
    const call = { max_eta_minutes: 30, max_price: 300, query: 'mac and cheese', exclude_allergens: ['shellfish'] };
    const found = await find(user, call);
    expect(found.alternatives.length).toBeGreaterThan(0);
    expect(found.alternatives.flatMap((dish) => dish.allergens)).not.toContain('peanut');
    for (const { dish_id } of found.alternatives) await add(user, { dish_id, start_new_cart: true });

    const note = 'For this order only, as said in a chat: no peanut. The user can lift that in the cart. The profile is unchanged.';
    expect(inWords('search_restaurants', found)).toContain(note);
    // A menu keeps to it as well, and Genie knows it from the first message on, with an empty cart too.
    const menu = await getMenu(world.ctx, user, MenuInput.parse({ restaurant_id: 'R109' }));
    expect(menu.dishes.flatMap((dish) => dish.allergens)).not.toContain('peanut');
    expect(menu.note).toContain(note);
    await add(user, { dish_id: found.alternatives.at(-1)!.dish_id, quantity: 0 });
    expect(inWords('view_cart', await viewCart(world.ctx, user))).toBe(`The cart is empty.\n${note}`);
  });

  it('does not say so for what the call itself asked for, or for what the profile has', async () => {
    const user = await someone();
    const found = await find(user, { query: 'dosa', exclude_allergens: ['peanut', 'shellfish'], diet: 'veg' });
    expect(found.filters.note).toBeUndefined();
    expect((await add(user, { dish_id: 'D0001' })).note).toBeUndefined();
    // A diet for one order is such a limit too. "Something veg", and then "ok, chicken": they have to hear why
    // there is none, and that they can change it. Their profile says that they eat meat.
    expect((await add(user, { dish_id: 'D0005', diet: 'veg' })).note).toContain('as said in a chat: only vegetarian.');
    const chicken = await find(user, { query: 'chicken', diet: 'nonveg' });
    expect(chicken.summary).toContain('this user cannot have any of it: is non-vegetarian (diet: vegetarian)');
    expect(inWords('search_restaurants', chicken)).toContain('only vegetarian. The user can lift that in the cart.');
  });
});

describe('"i want to chnge that shellfish alergy to tomato allergy"', () => {
  it('tells the model what happened: tomato is out of this order, and the profile is as it was', async () => {
    const user = await someone();
    await add(user, { dish: 'Chicken Kathi Roll', dish_id: 'D2705', quantity: 1 });
    // The call of that day, which was refused because of the id in the name.
    const call = { dish: 'D2705 Chicken Kathi Roll', dish_id: 'D2705', exclude_allergens: ['shellfish', 'tomato'], mode: 'set' };
    const cart = await add(user, call);
    expect(cart.items).toMatchObject([{ dish_id: 'D2705', quantity: 1 }]);
    const read = inWords('add_to_cart', cart);
    expect(read).toContain('For this order only, as said in a chat: no tomato. The user can lift that in the cart. The profile is unchanged.');
    expect(cart.avoiding).toEqual(['shellfish', 'tomato']);
  });
});

describe('"same as last time please"', () => {
  it('is what they had last, and "where is my order" has a time that stays true', async () => {
    const user = await someone();
    const buy = async (dish_id: string) => {
      await add(user, { dish_id });
      const { confirmation_id } = await previewOrder(world.ctx, user, {});
      const order = await placeOrder(world.ctx, user, confirmation_id);
      world.wait(60 * 60_000);
      return order;
    };
    await buy('D2118');
    await buy('D2118');
    const roll = await buy('D2705');
    const [usual, last] = await usualOrders(world.ctx, user);
    expect(usual).toMatchObject({ times: 2, last: false, items: [{ dish_id: 'D2118' }] });
    expect(last).toMatchObject({ times: 1, last: true, items: [{ dish_id: 'D2705' }] });

    // Placed at 5:52 pm with 25 minutes to go is 6:17 pm, whenever they ask.
    const order = { ...roll, status: 'PREPARING', placed_at: '2026-12-29T17:52:00+05:30', eta_minutes: 25 };
    expect(inWords('track_order', order)).toContain('Placed at Tuesday, 5:52 pm, estimated 25 min, so at Tuesday, 6:17 pm.');
    expect(inWords('track_order', { ...order, status: 'DELIVERED' })).toMatch(/\nPlaced at Tuesday, 5:52 pm\./);
  });
});

describe('a line of a result, copied as it stands', () => {
  it('is understood in the id as well', async () => {
    const user = await someone();
    expect((await add(user, { dish_id: 'D0001 Mysore Masala Dosa' })).items).toMatchObject([{ dish_id: 'D0001' }]);
    expect((await add(user, { dish_id: 'Idli Sambar (d0005)', replaces: 'D0001 Mysore Masala Dosa' })).items).toMatchObject([
      { dish_id: 'D0005' },
    ]);
    const menu = await getMenu(world.ctx, user, MenuInput.parse({ restaurant_id: 'R001 Chaat Hub 1' }));
    expect(menu.restaurant.name).toBe('Chaat Hub 1');
  });

  it('may be the whole line, however long it is', async () => {
    const user = await someone({ allergens: [] });
    const { restaurants } = await find(user, { query: 'schezwan fried rice' });
    const { name, dishes: [dish] } = restaurants[0]!;
    const line = `${dish!.dish_id} ${dish!.name}: ₹${dish!.price}, ${dish!.veg_type}, spice ${dish!.spice_level}, ${dish!.eta_minutes} min, has soy and gluten and egg, from ${name}`;
    expect(line.length).toBeGreaterThan(100);
    expect((await add(user, { dish: line, dish_id: dish!.dish_id })).items[0]?.quantity).toBe(1);
    expect((await add(user, { dish_id: line })).items[0]?.quantity).toBe(2);
  });

  it('counts as a name there too, and two ids at once are none', async () => {
    const user = await someone();
    expect((await refusal(add(user, { dish_id: 'D2556 Chole Bhature (Combo)' }))).code).toBe('DISH_MISMATCH');
    expect((await refusal(add(user, { dish_id: 'D0001, D0005' }))).code).toBe('DISH_NOT_FOUND');
    expect((await viewCart(world.ctx, user)).items).toEqual([]);
  });

  it('sets the diet when a model writes veg: "veg"', () => {
    expect(SearchInput.parse({ query: 'curry', veg: 'veg' })).toMatchObject({ diet: 'veg' });
    expect(SearchInput.parse({ query: 'curry', veg: 'no' }).diet).toBeUndefined();
  });
});

describe('typing mistakes', () => {
  it('find the dish that was meant, instead of "no chiken in Bengaluru"', async () => {
    const user = await someone({ allergens: [] });
    const typed: [string, string][] = [
      ['chole bature comvo', 'Chole Bhature (Combo)'],
      ['chiken roll', 'Chicken Kathi Roll'],
      ['veg noodels', 'Veg Hakka Noodles'],
      ['manchurain', 'Veg Manchurian'],
      ['masala dossa', 'Masala Dosa'],
      ['panner butter masala', 'Paneer Butter Masala'],
      ['pav baji', 'Pav Bhaji'],
      ['panipuri', 'Pani Puri'],
      ['vadapav', 'Vada Pav'],
    ];
    for (const [query, dish] of typed) {
      const found = await find(user, { query, max_price: 1000 });
      expect(found.restaurants[0]?.dishes[0]?.name, query).toContain(dish);
    }
    const menu = await getMenu(world.ctx, user, MenuInput.parse({ restaurant_id: 'R109', query: 'panipuri' }));
    expect(menu.dishes.length).toBeGreaterThan(0);
  });

  it('do not turn one food into another, or a food into one of another city', async () => {
    const user = await someone({ allergens: [] });
    for (const query of ['burger', 'pizza', 'cheese', 'pasta', 'thai', 'cake', 'naan', 'samosa', 'momo', 'tandoori']) {
      expect((await find(user, { query })).summary).toBe(`Nothing matches. No "${query}" in Bengaluru.`);
    }
    // Biryani is sold in other cities only, so it is known, and the answer names it as it is written.
    expect((await find(user, { query: 'biriayni' })).summary).toBe('Nothing matches. No "biryani" in Bengaluru.');
  });
});

describe('the whole chat of 13:33, on the app as it is now', () => {
  let app: Talking;
  beforeAll(async () => {
    app = await startTalking();
  });
  afterAll(() => app.api.close());

  it('goes through, with the calls that the real models made', async () => {
    const profile = { diet: 'nonveg', allergens: ['shellfish'], budget: 1000, city: 'Bengaluru' };
    const chat = await app.talk(
      [
        // 11:30, another chat.
        { tool: 'add_to_cart', input: { dish: 'Rasmalai (Large)', dish_id: 'D2556', exclude_allergens: ['peanut'] } },
        { tool: 'preview_order' },
        { text: 'One Rasmalai (Large), ₹148. Shall I place this order?' },
      ],
      profile,
    );
    await chat.say('i cant stand peanuts. a rasmalai please');
    await app.api.call('POST', '/api/cart/items', { token: chat.token, body: { dish_id: 'D2556', quantity: 0, mode: 'set' } });

    // 13:33, a new chat of the same user.
    const id = randomUUID();
    const say = async (text: string) => {
      await (await app.post(chat.token, { chat_id: id, text })).text();
      const { messages } = (await app.api.call('GET', '/api/chat', { token: chat.token })).body;
      const calls = messages.at(-1).parts.filter((part: any) => part.type === 'dynamic-tool');
      return { words: textOf(messages.at(-1)), codes: calls.map((c: any) => JSON.parse(c.output.content[0].text).error ?? 'ok') };
    };
    chat.model.then(
      { tool: 'add_to_cart', input: { dish: 'Chicken Kathi Roll', dish_id: 'D2705', quantity: 1, exclude_allergens: ['shellfish'] } },
      { tool: 'preview_order', input: { exclude_allergens: ['shellfish'], max_total: 300 } },
      { text: 'A Chicken Kathi Roll for ₹115. Shall I place this order?' },
      { tool: 'search_restaurants', input: { max_eta_minutes: 30, max_price: 300, query: 'mac and cheese' } },
      { text: 'No mac and cheese. A close one: D2556 Rasmalai (Large) – ₹148.' },
      { tool: 'add_to_cart', input: { dish: 'D2705 Chicken Kathi Roll', dish_id: 'D2705', exclude_allergens: ['shellfish', 'tomato'], mode: 'set', quantity: 1 } },
      { tool: 'preview_order' },
      { text: 'Tomato is out of this order too. Shall I place this order?' },
      { tool: 'add_to_cart', input: { dish: 'D2106 Medu Vada', dish_id: 'D2106', mode: 'add', quantity: 1, exclude_allergens: ['shellfish', 'tomato'] } },
      { text: 'Medu Vada is from another restaurant. Shall I start a new cart with it?' },
    );

    expect((await say('Something spicy under ₹300 in 30 minutes')).codes).toEqual(['ok', 'ok']);
    // The model of the new chat knows about the peanuts from its first request on.
    expect(chat.model.seen[3]!.prompt).toContain('The cart is empty.\\nFor this order only, as said in a chat: no peanut.');
    expect((await say('i want mac and cheese')).words).toBe('No mac and cheese. A close one: Rasmalai (Large) – ₹148.');
    expect((await say('i want to chnge that shellfish alergy to tomato allergy')).codes).toEqual(['ok', 'ok']);
    expect((await say('ok order medu vada as well')).codes).toEqual(['DIFFERENT_RESTAURANT']);
    expect((await chat.cart()).items).toMatchObject([{ dish_id: 'D2705', quantity: 1 }]);
  });
});
