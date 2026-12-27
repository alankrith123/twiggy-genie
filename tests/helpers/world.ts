import { rawDishes, rawRestaurant, type RawDish, type RawRestaurant } from '../../evals/dataset';
import { AREAS } from '../../src/shared/areas';
import type { City } from '../../src/shared/domain';
import { users, type User } from '../../src/server/db/schema';
import { DEMO_PACE, RuleError, type Ctx } from '../../src/server/services/context';
import type { UserEvent } from '../../src/shared/schemas';
import { EventBus } from '../../src/server/services/events';
import { openTestDb } from './db';

/** Services on a fresh database, with a clock the test controls. */
export async function createWorld(options?: Parameters<typeof openTestDb>[0]) {
  const { db, close } = await openTestDb(options);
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
