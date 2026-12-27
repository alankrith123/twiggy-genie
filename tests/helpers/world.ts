import { readFileSync } from 'node:fs';
import { AREAS } from '../../src/shared/areas';
import type { City, Diet } from '../../src/shared/domain';
import { users, type User } from '../../src/server/db/schema';
import { DEMO_PACE, RuleError, type Ctx } from '../../src/server/services/context';
import type { UserEvent } from '../../src/shared/schemas';
import { EventBus } from '../../src/server/services/events';
import { openTestDb } from './db';

/** The dataset as supplied, to check answers against something our own code did not produce. */
export interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}
export interface RawRestaurant {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  description: string;
  rating: number;
  is_open: boolean;
}
const readRaw = (file: string) => JSON.parse(readFileSync(`data/${file}`, 'utf8'));
export const rawDishes: RawDish[] = readRaw('dishes.json');
export const rawRestaurants: RawRestaurant[] = readRaw('restaurants.json');
export const rawRestaurant = new Map(rawRestaurants.map((r) => [r.id, r]));

export function dietAllowsRaw(diet: Diet, dish: RawDish): boolean {
  if (diet === 'nonveg') return true;
  if (diet === 'eggetarian') return dish.veg_type === 'veg' || dish.veg_type === 'egg';
  return dish.veg_type === 'veg' && (diet === 'veg' || dish.jain_friendly);
}

/** Services on a fresh database, with a clock the test controls. */
export async function createWorld() {
  const { db, close } = await openTestDb();
  let time = Date.now();
  const ctx: Ctx = { db, bus: new EventBus(), now: () => new Date(time), pace: DEMO_PACE };
  const events: (UserEvent & { userId: string })[] = [];
  ctx.bus.subscribeAll((event, userId) => events.push({ ...event, userId }));

  return {
    ctx,
    events,
    close,
    wait(ms: number) {
      time += ms;
    },
    async user(profile: Partial<Pick<User, 'diet' | 'allergens' | 'city' | 'budget'>> = {}): Promise<User> {
      const city = profile.city ?? 'Bengaluru';
      const area = AREAS[city][0];
      const [user] = await db
        .insert(users)
        .values({
          name: 'Test user',
          diet: 'nonveg',
          allergens: [],
          budget: 500,
          ...profile,
          city,
          area: area.name,
          address: '',
          lat: area.lat,
          lng: area.lng,
        })
        .returning();
      return user!;
    },
  };
}
export type World = Awaited<ReturnType<typeof createWorld>>;

/** Runs something that must be refused, and returns the refusal. */
export async function refusal(promise: Promise<unknown>): Promise<RuleError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RuleError) return error;
    throw error;
  }
  throw new Error('Expected this to be refused, but it was allowed.');
}

/** An orderable dish from the raw data. */
export function pick(test: (dish: RawDish, restaurant: RawRestaurant) => boolean, city: City = 'Bengaluru'): RawDish {
  const dish = rawDishes.find((d) => {
    const r = rawRestaurant.get(d.restaurant_id)!;
    return r.city === city && r.is_open && test(d, r);
  });
  if (!dish) throw new Error('The dataset has no such dish.');
  return dish;
}
