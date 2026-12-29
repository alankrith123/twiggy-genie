import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rawDishes, rawRestaurant, rawRestaurants, type RawDish, type RawRestaurant } from '../evals/dataset';
import { AddToCartInput, PreviewView } from '../src/shared/schemas';
import { inWords } from '../src/server/agent/results';
import { dishes, orders, restaurants, users, type User } from '../src/server/db/schema';
import { addToCart, clearCart, lockCart, otherDishNamed, viewCart } from '../src/server/services/cart';
import { startSimulator } from '../src/server/services/lifecycle';
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder } from '../src/server/services/orders';
import { createWorld, pick, refusal, type World } from './helpers/world';

let world: World;
beforeAll(async () => {
  world = await createWorld();
});
afterAll(() => world.close());

const add = (user: User, dishId: string, more: Record<string, unknown> = {}) =>
  addToCart(world.ctx, user, AddToCartInput.parse({ dish_id: dishId, ...more }));
const preview = (user: User, input = {}) => previewOrder(world.ctx, user, input);
const place = (user: User, id: string) => placeOrder(world.ctx, user, id);
const orderCount = async (user: User) => (await listOrders(world.ctx, user)).length;

/** Something to wait for until someone opens it. */
function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

/** A user with one Mysore Masala Dosa (₹343) in the cart. */
async function userWithCart(quantity = 1) {
  const user = await world.user();
  await add(user, 'D0001', { quantity });
  return user;
}

describe('cart', () => {
  it('adds, sets, removes and totals', async () => {
    const user = await world.user();
    expect((await add(user, 'd0001')).total).toBe(343);
    expect((await add(user, 'D0001')).items[0]?.quantity).toBe(2);
    expect((await add(user, 'D0001', { quantity: 2, mode: 'set' })).total).toBe(686);
    const empty = await add(user, 'D0001', { quantity: 0 });
    expect(empty).toMatchObject({ items: [], total: 0, restaurant: null, eta_minutes: null });
    expect((await refusal(add(user, 'D0001', { quantity: 0 }))).code).toBe('NOT_IN_CART');
    expect((await refusal(add(user, 'D9999'))).code).toBe('DISH_NOT_FOUND');
  });

  it('warns about the budget without blocking', async () => {
    const user = await userWithCart(2);
    expect((await viewCart(world.ctx, user)).warnings).toEqual([
      'The total of ₹686 is above the usual budget of ₹500.',
    ]);
  });

  it('keeps to one restaurant unless the user agrees to start again', async () => {
    const user = await userWithCart();
    const other = pick((d) => d.restaurant_id !== 'R001');
    const error = await refusal(add(user, other.id));
    expect(error.code).toBe('DIFFERENT_RESTAURANT');
    expect((await viewCart(world.ctx, user)).items[0]?.dish_id).toBe('D0001');
    const cart = await add(user, other.id, { start_new_cart: true });
    expect(cart.items.map((item) => item.dish_id)).toEqual([other.id]);
    expect(cart.restaurant?.restaurant_id).toBe(other.restaurant_id);
  });

  it('changes nothing when the name is that of another dish', async () => {
    const user = await userWithCart();
    // What the live model did: it meant one dish, and wrote the id of the line above it.
    const error = await refusal(add(user, 'D0005', { dish: 'Mysore Masala Dosa' }));
    expect(error.code).toBe('DISH_MISMATCH');
    expect(error.message).toContain(
      'The name says Mysore Masala Dosa, but the id is that of Idli Sambar. Nothing was changed.',
    );
    // The large one is another dish than the plain one, also when its whole line was copied.
    const larger = await refusal(add(user, 'D0001', { dish: 'D0025 Mysore Masala Dosa (Large): veg, spice 4' }));
    expect(larger.message).toContain(
      'The name says Mysore Masala Dosa (Large), but the id is that of Mysore Masala Dosa.',
    );
    // Taking a dish out is checked in the same way.
    expect((await refusal(add(user, 'D0001', { dish: 'Idli Sambar', quantity: 0 }))).code).toBe('DISH_MISMATCH');
    expect((await viewCart(world.ctx, user)).items).toMatchObject([{ dish_id: 'D0001', quantity: 1 }]);
  });

  it('takes the right dish however its name is written', async () => {
    const user = await userWithCart();
    const ways = [
      // The live site, an hour after the first form of this check: refused, and the model gave up on the right dish.
      'D0001 Mysore Masala Dosa',
      '  mysore MASALA dosa ',
      'D0001 Mysore Masala Dosa: ₹343, veg, spice 4, rated 4.1',
      'Mysore Masala Dosa from Chaat Hub 1',
      'Mysore Masala Dosa instead of the Idli Sambar',
      'Mysore Dosa',
      'Mysor Masla Dosa',
      'D0001',
    ];
    for (const [done, dish] of ways.entries()) {
      expect((await add(user, 'D0001', { dish })).items[0]?.quantity, dish).toBe(done + 2);
    }
    // Fewer words can be a shorter way to say it, so they are no proof of another dish.
    expect((await add(user, 'd0025', { dish: 'Mysore Masala Dosa' })).items).toHaveLength(2);
    // A name that says nothing counts as none.
    const left = await add(user, 'D0025', { dish: 'none', quantity: 0 });
    expect(left.items.map((item) => item.dish_id)).toEqual(['D0001']);
  });

  it('refuses no dish of the shop for the way its name was copied, and finds another dish', async () => {
    const names = [...new Set(rawDishes.map((dish) => dish.name))].sort();
    const other = (said: string, dish: RawDish) => otherDishNamed(said, dish, async () => names);
    /** A menu with this one dish, as our own model reads it: the line of the restaurant, then the line of the dish. */
    const read = (dish: RawDish, place: RawRestaurant) =>
      inWords('get_menu', {
        restaurant: {
          restaurant_id: place.id,
          name: place.name,
          city: place.city,
          cuisine: place.cuisine,
          rating: place.rating,
          is_open: place.is_open,
          open_hours: '10:00-23:00',
          distance_km: 2.4,
        },
        dishes: [
          {
            dish_id: dish.id,
            name: dish.name,
            price: dish.price,
            veg_type: dish.veg_type,
            jain_friendly: dish.jain_friendly,
            spice_level: dish.spice_level,
            allergens: dish.allergens,
            rating: dish.rating,
            eta_minutes: dish.prep_minutes + 15,
          },
        ],
        blocked_dishes: [],
      })!;
    const line = (dish: RawDish) => read(dish, rawRestaurant.get(dish.restaurant_id)!).split('\n').at(-1)!;
    /** "Pav Bhaji (Large)" as "Pav Bhaji". */
    const short = (dish: RawDish) => dish.name.replace(/ \(.*/, '');
    expect(line(rawDishes[0]!)).toMatch(/^D0001 Mysore Masala Dosa: ₹343, veg, spice 4, /);

    // Every dish under its own id, with what stands around it in a result. The second way is the one that the
    // live site refused.
    const copied: ((dish: RawDish, place: RawRestaurant) => string)[] = [
      (dish) => dish.name,
      (dish) => `${dish.id} ${dish.name}`,
      read,
      (dish, place) => `${place.cuisine} ${short(dish)}, ${place.name}`,
    ];
    for (const dish of rawDishes) {
      const place = rawRestaurant.get(dish.restaurant_id)!;
      for (const way of copied) {
        const said = way(dish, place);
        if (await other(said, dish)) throw new Error(`${dish.id} ${dish.name} was refused, sent as: ${said}`);
      }
    }

    // Every name written in another way: no signs, no size, a letter missing, a second dish in the sentence.
    // In the order of the names, a dish stands next to its other sizes.
    const one = names.map((name) => rawDishes.find((dish) => dish.name === name)!);
    for (const [at, dish] of one.entries()) {
      const second = one[(at + 1) % one.length]!.name;
      const written = [
        dish.name.toLowerCase().replace(/[()]/g, ''),
        short(dish),
        dish.name.slice(1),
        `${dish.name} instead of ${second}`,
        `${short(dish)} and ${second}`,
      ];
      for (const said of written) {
        if (await other(said, dish)) throw new Error(`${dish.id} ${dish.name} was refused, sent as: ${said}`);
      }
    }

    // The other way round: the name of another dish, alone and in its whole line, under this dish's id. Each
    // name meets the five after it, which are its other sizes, and four from all over the list.
    const words = (name: string) => name.toLowerCase().match(/[a-z]+/g)!;
    const count = { found: 0, shorter: 0 };
    for (const [at, wrong] of one.entries()) {
      const texts = [wrong.name, line(wrong)];
      for (const step of [1, 2, 3, 4, 5, 37, 85, 133, 181]) {
        const dish = one[(at + step) % one.length]!;
        // Only a name made of this dish's own words gets through: it can be a shorter way to say it.
        const shorter = words(wrong.name).every((word) => words(dish.name).includes(word));
        for (const said of texts) {
          const named = await other(said, dish);
          if (named !== (shorter ? undefined : wrong.name)) {
            throw new Error(`${dish.id} ${dish.name}, sent as: ${said}. Found: ${named}`);
          }
        }
        count[shorter ? 'shorter' : 'found'] += 1;
      }
    }
    expect(count).toEqual({ found: 1886, shorter: 184 });
  });

  it('refuses closed restaurants, other cities and silly quantities', async () => {
    for (const closed of rawRestaurants.filter((r) => !r.is_open)) {
      const user = await world.user({ city: closed.city });
      const [dish] = await world.ctx.db.select().from(dishes).where(eq(dishes.restaurantId, closed.id)).limit(1);
      expect((await refusal(add(user, dish!.id))).code).toBe('RESTAURANT_CLOSED');
    }
    const far = await world.user({ city: 'Mumbai' });
    expect((await refusal(add(far, 'D0001'))).code).toBe('OUT_OF_DELIVERY_AREA');
    const greedy = await userWithCart(50);
    expect((await refusal(add(greedy, 'D0001'))).code).toBe('QUANTITY_LIMIT');
  });

  describe('a swap', () => {
    const neighbour = pick((d) => d.restaurant_id === 'R001' && d.id !== 'D0001').id;
    const elsewhere = pick((d) => d.restaurant_id !== 'R001');
    const inCart = async (user: User) => (await viewCart(world.ctx, user)).items.map((item) => item.dish_id);

    it('puts the new dish in and takes the old one out, in one step', async () => {
      const cart = await add(await userWithCart(), neighbour, { quantity: 2, replaces: 'd0001' });
      expect(cart.items).toMatchObject([{ dish_id: neighbour, quantity: 2 }]);
    });

    it('leaves the cart as it was when it is refused', async () => {
      const user = await world.user({ allergens: ['peanut'] });
      await add(user, 'D0001');
      const peanut = pick((d) => d.restaurant_id === 'R001' && d.allergens.includes('peanut')).id;
      expect((await refusal(add(user, peanut, { replaces: 'D0001' }))).code).toBe('ALLERGEN_CONFLICT');
      const byName = await refusal(add(user, neighbour, { replaces: 'the dosa' }));
      expect(byName).toMatchObject({ code: 'NOT_IN_CART', message: expect.stringContaining('dish_id') });
      expect((await refusal(add(user, neighbour, { replaces: elsewhere.id }))).code).toBe('NOT_IN_CART');
      expect(await inCart(user)).toEqual(['D0001']);
    });

    it('can go to another restaurant, but not with a dish left behind', async () => {
      const user = await userWithCart();
      await add(user, neighbour);
      expect((await refusal(add(user, elsewhere.id, { replaces: 'D0001' }))).code).toBe('DIFFERENT_RESTAURANT');
      expect(await inCart(user)).toEqual(['D0001', neighbour]);

      const cart = await add(await userWithCart(), elsewhere.id, { replaces: 'D0001' });
      expect(cart.items.map((item) => item.dish_id)).toEqual([elsewhere.id]);
      expect(cart.restaurant?.restaurant_id).toBe(elsewhere.restaurant_id);
    });

    it('of a dish for itself, or together with a removal, is not one', async () => {
      const user = await userWithCart();
      await add(user, neighbour);
      const twice = await add(user, 'D0001', { quantity: 2, mode: 'set', replaces: 'D0001' });
      expect(twice.items).toMatchObject([{ dish_id: 'D0001', quantity: 2 }, { dish_id: neighbour }]);
      await add(user, 'D0001', { quantity: 0, replaces: neighbour });
      expect(await inCart(user)).toEqual([neighbour]);
    });
  });
});

describe('confirmation', () => {
  it('places an order only with the id from the preview, then empties the cart', async () => {
    const user = await userWithCart();
    const p = await preview(user);
    PreviewView.parse(p);
    expect(p).toMatchObject({ total: 343, needs_second_confirmation: false });
    expect(await orderCount(user)).toBe(0);

    const order = await place(user, p.confirmation_id);
    expect(order).toMatchObject({ status: 'PLACED', total: 343, can_cancel: true });
    expect(order.items).toEqual([
      { dish_id: 'D0001', name: 'Mysore Masala Dosa', quantity: 1, unit_price: 343 },
    ]);
    expect((await viewCart(world.ctx, user)).items).toEqual([]);
  });

  it('refuses made-up ids and ids that belong to someone else', async () => {
    const user = await userWithCart();
    for (const id of ['', 'yes', 'conf_abc', "' or 1=1 --"]) {
      expect((await refusal(place(user, id))).code).toBe('CONFIRMATION_INVALID');
    }
    const p = await preview(user);
    const thief = await userWithCart();
    expect((await refusal(place(thief, p.confirmation_id))).code).toBe('CONFIRMATION_INVALID');
    expect(await orderCount(user)).toBe(0);
    expect(await orderCount(thief)).toBe(0);
  });

  it('refuses an expired id', async () => {
    const user = await userWithCart();
    const p = await preview(user);
    world.wait(10 * 60 * 1000);
    expect((await refusal(place(user, p.confirmation_id))).code).toBe('CONFIRMATION_EXPIRED');
    expect(await orderCount(user)).toBe(0);
  });

  it('refuses an id used before, and says which order it bought', async () => {
    const user = await userWithCart();
    const p = await preview(user);
    const order = await place(user, p.confirmation_id);
    await add(user, 'D0001');
    const error = await refusal(place(user, p.confirmation_id));
    expect(error.code).toBe('CONFIRMATION_USED');
    expect(error.details).toEqual({ order_id: order.order_id });
    expect(await orderCount(user)).toBe(1);
  });

  it('lets an older preview of the same dishes buy nothing once an order is placed', async () => {
    const [user, other] = [await userWithCart(), await userWithCart()];
    const older = await preview(user);
    const newer = await preview(user);
    const theirs = await preview(other);
    await place(user, newer.confirmation_id);
    // The same dish again, and the cart is exactly what the older preview showed.
    await add(user, 'D0001');
    const error = await refusal(place(user, older.confirmation_id));
    expect(error.code).toBe('CONFIRMATION_USED');
    expect(error.message).toContain('call preview_order again');
    expect(await orderCount(user)).toBe(1);
    // What someone else was shown still counts.
    expect(await place(other, theirs.confirmation_id)).toMatchObject({ status: 'PLACED' });
  });

  it('refuses when anything the user agreed to has changed', async () => {
    const user = await userWithCart();
    const first = await preview(user);
    await add(user, 'D0001', { quantity: 2, mode: 'set' });
    expect((await refusal(place(user, first.confirmation_id))).code).toBe('CART_CHANGED');

    const second = await preview(user);
    const moved = { ...user, address: 'Somewhere else' };
    expect((await refusal(place(moved, second.confirmation_id))).code).toBe('CART_CHANGED');

    await world.ctx.db.update(dishes).set({ price: 400 }).where(eq(dishes.id, 'D0001'));
    expect((await refusal(place(user, second.confirmation_id))).code).toBe('CART_CHANGED');
    await world.ctx.db.update(dishes).set({ price: 343 }).where(eq(dishes.id, 'D0001'));

    // A refused attempt does not use the id up, so the unchanged cart can still be bought.
    expect((await place(user, second.confirmation_id)).total).toBe(686);
  });

  it('checks allergies, diet and opening hours again at the last moment', async () => {
    const user = await userWithCart();
    const p = await preview(user);

    const [jain] = await world.ctx.db.update(users).set({ diet: 'jain' }).where(eq(users.id, user.id)).returning();
    expect((await refusal(place(jain!, p.confirmation_id))).code).toBe('DIET_CONFLICT');
    expect((await refusal(preview(jain!))).code).toBe('DIET_CONFLICT');
    expect((await viewCart(world.ctx, jain!)).warnings[0]).toContain('must be removed');

    await world.ctx.db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, 'R001'));
    expect((await refusal(place(user, p.confirmation_id))).code).toBe('RESTAURANT_CLOSED');
    await world.ctx.db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, 'R001'));
    expect(await orderCount(user)).toBe(0);
  });

  it('places one order when the same id arrives several times at once', async () => {
    const user = await userWithCart();
    const p = await preview(user);
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => place(user, p.confirmation_id)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await orderCount(user)).toBe(1);
  });

  it('never charges for, or loses, a dish added while the order is being placed', async () => {
    for (let round = 0; round < 8; round++) {
      const user = await userWithCart();
      const p = await preview(user);
      const [placed, added] = await Promise.allSettled([place(user, p.confirmation_id), add(user, 'D0001')]);
      expect(added.status).toBe('fulfilled');
      const left = (await viewCart(world.ctx, user)).items[0]?.quantity;
      if (placed.status === 'fulfilled') {
        expect(placed.value.total).toBe(343);
        expect(left).toBe(1);
      } else {
        expect(placed.reason.code).toBe('CART_CHANGED');
        expect(left).toBe(2);
      }
    }
  });

  it('refuses a dish already in the cart once the user mentions an allergy to it', async () => {
    const user = await world.user();
    await add(user, pick((d) => d.restaurant_id === 'R001' && d.allergens.includes('peanut')).id);
    const before = await preview(user);
    expect((await refusal(preview(user, { exclude_allergens: ['peanut'] }))).code).toBe('ALLERGEN_CONFLICT');
    // The limit stays on the cart, so the earlier id cannot buy the dish either.
    expect((await refusal(place(user, before.confirmation_id))).code).toBe('ALLERGEN_CONFLICT');
    expect(await orderCount(user)).toBe(0);
  });

  it('refuses an empty cart, and a total above the limit the user gave', async () => {
    const user = await world.user();
    expect((await refusal(preview(user))).code).toBe('CART_EMPTY');
    await add(user, 'D0001');
    const error = await refusal(preview(user, { max_total: 300 }));
    expect(error.code).toBe('OVER_LIMIT');
    expect(error.message).toContain('₹343');
    expect((await preview(user, { max_total: 343 })).total).toBe(343);
  });
});

describe('above ₹2,000', () => {
  /** Sets the price so that 10 of them cost exactly `total`. */
  async function cartWorth(total: number) {
    const user = await world.user();
    const dish = pick((d) => d.restaurant_id === 'R019');
    await world.ctx.db.update(dishes).set({ price: total / 10 }).where(eq(dishes.id, dish.id));
    await add(user, dish.id, { quantity: 10 });
    return user;
  }

  it('asks once at exactly ₹2,000', async () => {
    const user = await cartWorth(2000);
    const p = await preview(user);
    expect(p.needs_second_confirmation).toBe(false);
    expect((await place(user, p.confirmation_id)).total).toBe(2000);
  });

  it('asks twice above it: the first yes orders nothing', async () => {
    const user = await cartWorth(2010);
    const p = await preview(user);
    expect(p.needs_second_confirmation).toBe(true);

    const first = await refusal(place(user, p.confirmation_id));
    expect(first.code).toBe('SECOND_CONFIRMATION_REQUIRED');
    expect(first.details).toMatchObject({ total: 2010 });
    expect(await orderCount(user)).toBe(0);

    // Sending the first id again must not count as the second yes.
    expect((await refusal(place(user, p.confirmation_id))).code).toBe('CONFIRMATION_USED');
    expect(await orderCount(user)).toBe(0);

    const order = await place(user, first.details.confirmation_id as string);
    expect(order.total).toBe(2010);
    expect(await orderCount(user)).toBe(1);
  });

  it('counts a fresh preview after the first yes as the second time of asking', async () => {
    const user = await cartWorth(2010);
    const first = await refusal(place(user, (await preview(user)).confirmation_id));
    const again = await preview(user);
    expect(again).toMatchObject({
      confirmation_id: first.details.confirmation_id,
      needs_second_confirmation: false,
    });
    expect((await place(user, again.confirmation_id)).total).toBe(2010);
    expect(await orderCount(user)).toBe(1);
  });

  it('asks twice again if the cart changes after the first yes', async () => {
    const user = await cartWorth(2010);
    await refusal(place(user, (await preview(user)).confirmation_id));
    const [line] = (await viewCart(world.ctx, user)).items;
    await add(user, line!.dish_id, { quantity: 20, mode: 'set' });
    const changed = await preview(user);
    expect(changed.needs_second_confirmation).toBe(true);
    expect((await refusal(place(user, changed.confirmation_id))).code).toBe('SECOND_CONFIRMATION_REQUIRED');
    expect(await orderCount(user)).toBe(0);
  });

  it('does not let a second-step id buy a cart that changed', async () => {
    const user = await cartWorth(2010);
    const first = await refusal(place(user, (await preview(user)).confirmation_id));
    const [line] = (await viewCart(world.ctx, user)).items;
    await add(user, line!.dish_id, { quantity: 20, mode: 'set' });
    const error = await refusal(place(user, first.details.confirmation_id as string));
    expect(error.code).toBe('CART_CHANGED');
  });
});

describe('one user cannot see or touch what belongs to another', () => {
  it('carts, orders, tracking and cancelling', async () => {
    const [ana, ben] = [await userWithCart(), await world.user()];
    const order = await place(ana, (await preview(ana)).confirmation_id);
    await add(ana, 'D0001');

    expect((await viewCart(world.ctx, ben)).items).toEqual([]);
    expect(await listOrders(world.ctx, ben)).toEqual([]);
    expect((await refusal(trackOrder(world.ctx, ben))).code).toBe('ORDER_NOT_FOUND');
    expect((await refusal(trackOrder(world.ctx, ben, order.order_id))).code).toBe('ORDER_NOT_FOUND');
    expect((await refusal(cancelOrder(world.ctx, ben, order.order_id))).code).toBe('ORDER_NOT_FOUND');
    await clearCart(world.ctx, ben);
    expect((await viewCart(world.ctx, ana)).items).toHaveLength(1);
    expect((await trackOrder(world.ctx, ana)).status).toBe('PLACED');
  });
});

describe('order lifecycle', () => {
  it('goes through every status in order, at the right times', async () => {
    const user = await userWithCart();
    const order = await place(user, (await preview(user)).confirmation_id);
    const [row] = await world.ctx.db.select().from(orders).where(eq(orders.id, order.order_id));
    const status = async () => (await trackOrder(world.ctx, user, order.order_id)).status;

    const { acceptMs, startCookingMs, msPerMinute } = world.ctx.pace;
    const steps = [
      [acceptMs, 'ACCEPTED'],
      [startCookingMs, 'PREPARING'],
      [row!.prepMinutes * msPerMinute, 'OUT_FOR_DELIVERY'],
      [row!.travelMinutes * msPerMinute, 'DELIVERED'],
    ] as const;
    expect(await status()).toBe('PLACED');
    for (const [wait, next] of steps) {
      const before = await status();
      world.wait(wait - 1);
      expect(await status()).toBe(before);
      world.wait(1);
      expect(await status()).toBe(next);
    }
    world.wait(1e9);
    expect(await status()).toBe('DELIVERED');
  });

  it('catches up after the server was asleep, with the times each step was due', async () => {
    const user = await userWithCart();
    const order = await place(user, (await preview(user)).confirmation_id);
    world.wait(24 * 60 * 60 * 1000);
    const later = await trackOrder(world.ctx, user);
    expect(later.timeline.map((event) => event.status)).toEqual([
      'PLACED',
      'ACCEPTED',
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ]);
    const minutes = (Date.parse(later.timeline.at(-1)!.at) - Date.parse(order.placed_at)) / 60_000;
    expect(minutes).toBeLessThan(5);
  });

  it('gives every time as the clock shows it in India, because assistants read it out as it is', async () => {
    const user = await userWithCart();
    const now = world.ctx.now();
    const { confirmation_id, expires_at } = await preview(user);
    const { placed_at, timeline } = await place(user, confirmation_id);
    const inIndia = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata' });
    expect(placed_at.slice(11)).toBe(`${inIndia}+05:30`);
    expect(timeline[0]?.at).toBe(placed_at);
    const seconds = (when: string | Date) => Math.floor(new Date(when).getTime() / 1000);
    expect(seconds(placed_at)).toBe(seconds(now));
    expect(seconds(expires_at)).toBe(seconds(now) + 10 * 60);
  });

  it('is up to date in a list too, when nothing moved it on in the meantime', async () => {
    const user = await userWithCart();
    await place(user, (await preview(user)).confirmation_id);
    world.wait(world.ctx.pace.acceptMs);
    expect((await listOrders(world.ctx, user)).map((order) => order.status)).toEqual(['ACCEPTED']);
  });

  it('can be cancelled until cooking starts', async () => {
    const user = await userWithCart();
    const first = await place(user, (await preview(user)).confirmation_id);
    world.wait(world.ctx.pace.acceptMs);
    expect((await cancelOrder(world.ctx, user, first.order_id)).status).toBe('CANCELLED');
    world.wait(1e9);
    expect((await trackOrder(world.ctx, user, first.order_id)).status).toBe('CANCELLED');
    expect((await refusal(cancelOrder(world.ctx, user, first.order_id))).message).toContain('already cancelled');

    await add(user, 'D0001');
    const second = await place(user, (await preview(user)).confirmation_id);
    world.wait(world.ctx.pace.acceptMs + world.ctx.pace.startCookingMs);
    const error = await refusal(cancelOrder(world.ctx, user, second.order_id));
    expect(error.code).toBe('TOO_LATE_TO_CANCEL');
    expect(error.message).toContain('preparing');
  });

  it('is not held up by a copy of the app that was paused in the middle of a change', async () => {
    const world = await createWorld({ stalledAfterMs: 1000 });
    const user = await world.user();
    await addToCart(world.ctx, user, AddToCartInput.parse({ dish_id: 'D0001' }));
    const { confirmation_id } = await previewOrder(world.ctx, user, {});
    const { order_id } = await placeOrder(world.ctx, user, confirmation_id);
    world.wait(world.ctx.pace.acceptMs);

    const [locked, resumed] = [gate(), gate()];
    const change = world.ctx.db.transaction(async (tx) => {
      await tx.update(orders).set({ total: 1 }).where(eq(orders.id, order_id));
      locked.open();
      await resumed.opened;
      await tx.update(orders).set({ total: 2 }).where(eq(orders.id, order_id));
    });
    await locked.opened;

    // Starting up does not wait for the lock, and reading the order gets it back from the paused copy.
    const from = Date.now();
    const simulator = await startSimulator(world.ctx);
    expect(Date.now() - from).toBeLessThan(800);
    expect(await trackOrder(world.ctx, user, order_id)).toMatchObject({ status: 'ACCEPTED', total: 343 });
    expect(Date.now() - from).toBeLessThan(4000);

    // The paused copy wakes up to an error, and nothing of its change is kept.
    resumed.open();
    await expect(change).rejects.toThrow();
    expect(await trackOrder(world.ctx, user, order_id)).toMatchObject({ total: 343 });
    simulator.stop();
    await world.close();
  });

  it('gives up on a lock that stays, instead of waiting for as long as it is held', async () => {
    const world = await createWorld({ lockWaitMs: 300 });
    const user = await world.user();
    const addDish = () => addToCart(world.ctx, user, AddToCartInput.parse({ dish_id: 'D0001' }));
    const [locked, done] = [gate(), gate()];
    const holder = world.ctx.db.transaction(async (tx) => {
      await lockCart(tx, user.id);
      locked.open();
      await done.opened;
    });
    await locked.opened;

    const from = Date.now();
    await expect(addDish()).rejects.toThrow();
    expect(Date.now() - from).toBeLessThan(2000);

    done.open();
    await holder;
    expect((await addDish()).total).toBe(343);
    await world.close();
  });

  it('is driven by the simulator with nobody asking, and survives a restart', async () => {
    const fast = { ...world.ctx, now: () => new Date(), pace: { acceptMs: 60, startCookingMs: 60, msPerMinute: 2 } };
    const seen = () => world.events.filter((e) => e.type === 'order' && e.userId === user.id);
    const user = await userWithCart();
    let simulator = await startSimulator(fast);
    const p = await previewOrder(fast, user, {});
    await placeOrder(fast, user, p.confirmation_id);

    await expect.poll(() => seen().length).toBeGreaterThanOrEqual(2);
    simulator.stop();
    simulator = await startSimulator(fast);
    await expect
      .poll(() => seen().map((e) => e.type === 'order' && e.status), { timeout: 5000 })
      .toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    simulator.stop();
  });
});
