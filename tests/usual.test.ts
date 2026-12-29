import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AddToCartInput } from '../src/shared/schemas';
import { restaurants, type User } from '../src/server/db/schema';
import { addToCart } from '../src/server/services/cart';
import { cancelOrder, placeOrder, previewOrder } from '../src/server/services/orders';
import { usualOrders } from '../src/server/services/usual';
import { createWorld, pick, type World } from './helpers/world';

let world: World;
beforeAll(async () => {
  world = await createWorld();
});
afterAll(() => world.close());

const dosa = pick((d) => d.allergens.length === 0 && d.veg_type === 'veg');
const withPeanut = pick((d) => d.allergens.includes('peanut'));
const chicken = pick(
  (d) => d.veg_type === 'nonveg' && !d.allergens.includes('peanut') && d.restaurant_id !== withPeanut.restaurant_id,
);
const side = pick((d) => d.restaurant_id === dosa.restaurant_id && d.id !== dosa.id);

/** Each order is a minute later than the one before. */
async function buy(user: User, ...dishes: [id: string, quantity?: number][]) {
  world.wait(60_000);
  for (const [dish_id, quantity = 1] of dishes) {
    await addToCart(world.ctx, user, AddToCartInput.parse({ dish_id, quantity }));
  }
  const { confirmation_id } = await previewOrder(world.ctx, user, {});
  return placeOrder(world.ctx, user, confirmation_id);
}
const usual = async (user: User) =>
  (await usualOrders(world.ctx, user)).map(({ times, items }) => [
    times,
    ...items.map((item) => `${item.quantity} x ${item.dish_id}`),
  ]);

describe('the usual', () => {
  it('is what was ordered most, with the newest first for a tie', async () => {
    const user = await world.user();
    expect(await usual(user)).toEqual([]);

    await buy(user, [chicken.id]);
    await buy(user, [dosa.id, 2]);
    expect(await usual(user)).toEqual([
      [1, `2 x ${dosa.id}`],
      [1, `1 x ${chicken.id}`],
    ]);

    await buy(user, [chicken.id, 3]);
    expect(await usual(user)).toEqual([
      [2, `3 x ${chicken.id}`],
      [1, `2 x ${dosa.id}`],
    ]);
  });

  it('knows which one was last, because "the same as last time" is not always the usual', async () => {
    const user = await world.user();
    const list = async () => (await usualOrders(world.ctx, user)).map(({ items, last }) => [items[0]!.dish_id, last]);
    await buy(user, [dosa.id]);
    await buy(user, [dosa.id]);
    await buy(user, [chicken.id]);
    expect(await list()).toEqual([[dosa.id, false], [chicken.id, true]]);

    // Three are offered, and the last one is always among them.
    await buy(user, [chicken.id]);
    await buy(user, [side.id]);
    await buy(user, [side.id]);
    await buy(user, [withPeanut.id]);
    expect((await list()).at(-1)).toEqual([withPeanut.id, true]);
    expect(await list()).toHaveLength(3);
    // If they cannot have that one now, none is called the last.
    const allergic = await usualOrders(world.ctx, { ...user, allergens: ['peanut'] });
    expect(allergic.map(({ last }) => last)).toEqual([false, false, false]);
  });

  it('keeps dishes together that are ordered together', async () => {
    const user = await world.user();
    await buy(user, [dosa.id], [side.id]);
    await buy(user, [side.id], [dosa.id]);
    await buy(user, [dosa.id]);
    expect(await usual(user)).toEqual([
      [2, ...[dosa.id, side.id].sort().map((id) => `1 x ${id}`)],
      [1, `1 x ${dosa.id}`],
    ]);
  });

  it('does not count cancelled orders, or those of anyone else', async () => {
    const user = await world.user();
    const { order_id } = await buy(user, [dosa.id]);
    await cancelOrder(world.ctx, user, order_id);
    await buy(await world.user(), [dosa.id]);
    expect(await usual(user)).toEqual([]);
  });

  it('never offers what the user cannot have now', async () => {
    const user = await world.user();
    await buy(user, [withPeanut.id]);
    await buy(user, [chicken.id]);
    expect(await usual({ ...user, allergens: ['peanut'] })).toEqual([[1, `1 x ${chicken.id}`]]);
    expect(await usual({ ...user, diet: 'veg', allergens: ['peanut'] })).toEqual([]);
    expect(await usual({ ...user, city: 'Pune' })).toEqual([]);

    const place = eq(restaurants.id, chicken.restaurant_id);
    await world.ctx.db.update(restaurants).set({ isOpen: false }).where(place);
    expect(await usual(user)).toEqual([[1, `1 x ${withPeanut.id}`]]);
    await world.ctx.db.update(restaurants).set({ isOpen: true }).where(place);
  });
});
