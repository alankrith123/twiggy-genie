import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { UsualOrder } from '../../shared/schemas';
import { dishes, orderItems, orders, restaurants, type User } from '../db/schema';
import type { Ctx } from './context';
import { findConflict, limitsFor } from './guardrails';

/** Enough to see a habit, and recent enough to still be one. */
const ORDERS_LOOKED_AT = 30;
const OFFERED = 3;

/**
 * What this user orders, most often first, for "my usual". It is worked out from the past orders each
 * time, so there is no second copy that could go stale. An order they could not have again right now is
 * left out: it breaks a new allergy or diet, or the restaurant is closed or in another city. So is a group
 * order, because it is mostly what their friends like.
 */
export async function usualOrders({ db }: Pick<Ctx, 'db'>, user: User): Promise<UsualOrder[]> {
  const recent = db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.userId, user.id), ne(orders.status, 'CANCELLED'), isNull(orders.groupHash)))
    .orderBy(desc(orders.placedAt))
    .limit(ORDERS_LOOKED_AT);
  const lines = await db
    .select({ orderId: orders.id, quantity: orderItems.quantity, dish: dishes, restaurant: restaurants })
    .from(orders)
    .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
    .innerJoin(dishes, eq(dishes.id, orderItems.dishId))
    .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
    .where(inArray(orders.id, recent))
    .orderBy(desc(orders.placedAt), asc(dishes.id));

  const limits = limitsFor(user);
  const found = new Map<string, UsualOrder>();
  for (const id of new Set(lines.map((line) => line.orderId))) {
    const order = lines.filter((line) => line.orderId === id);
    const { restaurant } = order[0]!;
    if (!restaurant.isOpen || restaurant.city !== user.city) continue;
    if (order.some(({ dish }) => findConflict(dish, limits))) continue;

    const same = order.map(({ dish }) => dish.id).join();
    const known = found.get(same);
    if (known) known.times++;
    else {
      found.set(same, {
        times: 1,
        last: id === lines[0]!.orderId,
        restaurant: { restaurant_id: restaurant.id, name: restaurant.name },
        // How many of each: as in the latest of these orders.
        items: order.map(({ dish, quantity }) => ({ dish_id: dish.id, name: dish.name, quantity })),
      });
    }
  }
  // Newest first until here, and sorting keeps that order for a tie.
  const most = [...found.values()].sort((a, b) => b.times - a.times);
  // The last one is always among them, however rarely they have it.
  const last = most.findIndex((order) => order.last);
  return last < OFFERED ? most.slice(0, OFFERED) : [...most.slice(0, OFFERED - 1), most[last]!];
}
