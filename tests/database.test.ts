import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OpenDb } from '../src/server/db/client';
import * as t from '../src/server/db/schema';
import { seedCatalogue } from '../src/server/db/seed';
import { openTestDb } from './helpers/db';

let open: OpenDb;
beforeAll(async () => {
  open = await openTestDb();
});
afterAll(() => open.close());

const readJson = async (file: string) => JSON.parse(await readFile(`data/${file}`, 'utf8')) as any[];

describe('seeded catalogue', () => {
  it('holds every restaurant exactly as supplied', async () => {
    const rows = await open.db.select().from(t.restaurants).orderBy(t.restaurants.id);
    const asSupplied = rows.map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      open_hours: r.openHours,
      is_open: r.isOpen,
      price_band: r.priceBand,
    }));
    expect(asSupplied).toHaveLength(120);
    expect(asSupplied).toEqual(await readJson('restaurants.json'));
  });

  it('holds every dish exactly as supplied', async () => {
    const rows = await open.db.select().from(t.dishes).orderBy(t.dishes.id);
    const asSupplied = rows.map((d) => ({
      id: d.id,
      restaurant_id: d.restaurantId,
      name: d.name,
      veg_type: d.vegType,
      jain_friendly: d.jainFriendly,
      spice_level: d.spiceLevel,
      allergens: d.allergens,
      price: d.price,
      prep_minutes: d.prepMinutes,
      rating: d.rating,
    }));
    expect(asSupplied).toHaveLength(3000);
    expect(asSupplied).toEqual(await readJson('dishes.json'));
  });

  it('can be seeded again without duplicating anything', async () => {
    expect(await seedCatalogue(open.db)).toEqual({ restaurants: 120, dishes: 3000 });
  });
});

describe('constraints that hold even if the code above them has a bug', () => {
  it('refuses an order with no confirmation, and a confirmation used twice', async () => {
    const user = await insertUser();
    const order = {
      userId: user.id,
      restaurantId: 'R001',
      status: 'PLACED' as const,
      total: 100,
      address: 'x',
      prepMinutes: 10,
      travelMinutes: 10,
      placedAt: new Date(),
    };
    await expect(
      open.db.insert(t.orders).values({ ...order, id: 'ORD-1', confirmationId: 'conf_made_up' }),
    ).rejects.toThrow();

    await open.db.insert(t.confirmations).values({
      id: 'conf_real',
      userId: user.id,
      cartHash: 'hash',
      total: 100,
      step: 1,
      expiresAt: new Date(),
    });
    await open.db.insert(t.orders).values({ ...order, id: 'ORD-1', confirmationId: 'conf_real' });
    await expect(
      open.db.insert(t.orders).values({ ...order, id: 'ORD-2', confirmationId: 'conf_real' }),
    ).rejects.toThrow();
  });

  it('refuses unknown allergens and impossible quantities', async () => {
    await expect(
      open.db
        .update(t.dishes)
        .set({ allergens: ['mystery' as 'soy'] })
        .where(eq(t.dishes.id, 'D0001')),
    ).rejects.toThrow();

    const user = await insertUser();
    await open.db.insert(t.carts).values({ userId: user.id, restaurantId: 'R001' });
    for (const quantity of [0, -1, 51]) {
      await expect(
        open.db.insert(t.cartItems).values({ userId: user.id, dishId: 'D0001', quantity }),
      ).rejects.toThrow();
    }
  });
});

async function insertUser() {
  const [user] = await open.db
    .insert(t.users)
    .values({
      name: 'Test',
      diet: 'veg',
      allergens: [],
      budget: 500,
      city: 'Bengaluru',
      area: 'MG Road',
      address: '',
      lat: 12.97,
      lng: 77.59,
    })
    .returning();
  return user!;
}
