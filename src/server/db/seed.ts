import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { count } from 'drizzle-orm';
import { z } from 'zod';
import { ALLERGENS, CITIES, CUISINES, VEG_TYPES } from '../../shared/domain';
import type { Db } from './client';
import { dishes, restaurants } from './schema';

/**
 * Names are the only merchant text a model ever sees, so they are held to a plain shape: short, and no
 * punctuation beyond brackets. A tag stops the seed, and so does anything as long as the traps in the
 * descriptions. A short sentence in plain words would still pass. For that the prompt says that a name only
 * describes food (agent/prompt.ts), and no rule in code depends on the model obeying it.
 */
const MenuName = z.string().regex(/^[\p{L}\p{N} ()&'.-]{1,60}$/u);

const RestaurantRow = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: MenuName,
  city: z.enum(CITIES),
  cuisine: z.enum(CUISINES),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string().regex(/^\d\d:\d\d-\d\d:\d\d$/),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

const DishRow = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string(),
  name: MenuName,
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.enum(ALLERGENS)),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});

export async function readDataset(dir = path.resolve('data')) {
  const read = async (file: string): Promise<unknown> =>
    JSON.parse(await readFile(path.join(dir, file), 'utf8'));
  return {
    restaurants: z.array(RestaurantRow).parse(await read('restaurants.json')),
    dishes: z.array(DishRow).parse(await read('dishes.json')),
  };
}

/** Loads the dataset once. Safe to call on every start. */
export async function seedCatalogue(db: Db): Promise<{ restaurants: number; dishes: number }> {
  const existing = await catalogueCounts(db);
  if (existing.restaurants > 0 && existing.dishes > 0) return existing;

  const data = await readDataset();
  await db.transaction(async (tx) => {
    await tx
      .insert(restaurants)
      .values(
        data.restaurants.map((row) => ({
          id: row.id,
          name: row.name,
          city: row.city,
          cuisine: row.cuisine,
          description: row.description,
          lat: row.lat,
          lng: row.lng,
          rating: row.rating,
          openHours: row.open_hours,
          isOpen: row.is_open,
          priceBand: row.price_band,
        })),
      )
      .onConflictDoNothing();

    for (let start = 0; start < data.dishes.length; start += 500) {
      await tx
        .insert(dishes)
        .values(
          data.dishes.slice(start, start + 500).map((row) => ({
            id: row.id,
            restaurantId: row.restaurant_id,
            name: row.name,
            vegType: row.veg_type,
            jainFriendly: row.jain_friendly,
            spiceLevel: row.spice_level,
            allergens: row.allergens,
            price: row.price,
            prepMinutes: row.prep_minutes,
            rating: row.rating,
          })),
        )
        .onConflictDoNothing();
    }
  });
  return catalogueCounts(db);
}

async function catalogueCounts(db: Db) {
  const [r] = await db.select({ n: count() }).from(restaurants);
  const [d] = await db.select({ n: count() }).from(dishes);
  return { restaurants: r?.n ?? 0, dishes: d?.n ?? 0 };
}
