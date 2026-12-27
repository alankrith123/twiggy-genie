import { desc, eq } from 'drizzle-orm';
import type { OrderStatus } from '../../shared/domain';
import type { UserEvent } from '../../shared/schemas';
import { carts, orders, users } from '../db/schema';
import type { Ctx } from './context';
import { advanceDueOrders } from './lifecycle';

const CHECK_EVERY_MS = 2_000;
/** More than anyone has on the way at once. */
const RECENT_ORDERS = 5;

/**
 * Calls `tell` when this user's cart or one of their orders changes, until `signal` stops it.
 *
 * The database is what counts. A host like Vercel runs several copies of the app, and only the copy that
 * made a change hears of it on its bus. So the database is asked every few seconds, and the bus just
 * makes that happen at once when the change was made here.
 */
export async function watchUser(
  ctx: Ctx,
  userId: string,
  tell: (event: UserEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  let known = await takeSnapshot(ctx, userId);
  if (signal.aborted) return;

  let timer: NodeJS.Timeout | undefined;
  let checking = false;
  let checkAgain = false;
  const check = async () => {
    // News that comes in during a check may be too late for it, so that takes another one.
    checkAgain = checking;
    if (checking) return;
    checking = true;
    clearTimeout(timer);
    do {
      checkAgain = false;
      try {
        const now = await takeSnapshot(ctx, userId);
        if (signal.aborted) return;
        differences(known, now).forEach(tell);
        known = now;
      } catch (error) {
        if (signal.aborted) return;
        console.warn('Could not look for news, trying again soon:', error);
      }
    } while (checkAgain);
    checking = false;
    timer = setTimeout(check, CHECK_EVERY_MS);
  };

  timer = setTimeout(check, CHECK_EVERY_MS);
  const unsubscribe = ctx.bus.subscribe(userId, () => void check());
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    unsubscribe();
  });
}

interface Snapshot {
  cart: string;
  orders: Map<string, OrderStatus>;
}

async function takeSnapshot(ctx: Ctx, userId: string): Promise<Snapshot> {
  // This also moves orders on when no simulator is running, because the host paused the app.
  await advanceDueOrders(ctx, userId);
  const [cart, recent] = await Promise.all([
    // The profile is included because it decides what the cart warns about.
    ctx.db
      .select({
        changed: carts.updatedAt,
        diet: users.diet,
        allergens: users.allergens,
        budget: users.budget,
        lat: users.lat,
        lng: users.lng,
      })
      .from(users)
      .leftJoin(carts, eq(carts.userId, users.id))
      .where(eq(users.id, userId)),
    ctx.db
      .select({ id: orders.id, status: orders.status })
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.placedAt))
      .limit(RECENT_ORDERS),
  ]);
  return { cart: JSON.stringify(cart), orders: new Map(recent.map(({ id, status }) => [id, status])) };
}

function differences(before: Snapshot, now: Snapshot): UserEvent[] {
  const events: UserEvent[] = before.cart === now.cart ? [] : [{ type: 'cart' }];
  for (const [order_id, status] of now.orders) {
    if (before.orders.get(order_id) !== status) events.push({ type: 'order', order_id, status });
  }
  return events;
}
