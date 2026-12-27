import { and, eq, isNotNull, lte } from 'drizzle-orm';
import type { OrderStatus } from '../../shared/domain';
import { orderEvents, orders, type OrderRow } from '../db/schema';
import type { Ctx, Pace } from './context';

const NEXT: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'PREPARING',
  PREPARING: 'OUT_FOR_DELIVERY',
  OUT_FOR_DELIVERY: 'DELIVERED',
};

/** When an order that reached `status` at `since` moves on. Null when it has nowhere to go. */
export function nextStepAt(
  status: OrderStatus,
  since: Date,
  order: Pick<OrderRow, 'prepMinutes' | 'travelMinutes'>,
  pace: Pace,
): Date | null {
  const waits: Partial<Record<OrderStatus, number>> = {
    PLACED: pace.acceptMs,
    ACCEPTED: pace.startCookingMs,
    PREPARING: order.prepMinutes * pace.msPerMinute,
    OUT_FOR_DELIVERY: order.travelMinutes * pace.msPerMinute,
  };
  const wait = waits[status];
  return wait === undefined ? null : new Date(since.getTime() + wait);
}

/**
 * Moves an order through every step that is due. Called by the simulator's timer, and before an order
 * is read, so the status is right even if the server was asleep when a step was due.
 */
export async function advanceOrder(ctx: Ctx, orderId: string): Promise<OrderRow | undefined> {
  for (;;) {
    const [order] = await ctx.db.select().from(orders).where(eq(orders.id, orderId));
    const due = order?.nextStatusAt;
    const status = order && NEXT[order.status];
    if (!order || !due || !status || due > ctx.now()) return order;

    const moved = await ctx.db.transaction(async (tx) => {
      // The status check makes this safe to run twice at once: only one of them finds the old status.
      const rows = await tx
        .update(orders)
        .set({ status, nextStatusAt: nextStepAt(status, due, order, ctx.pace) })
        .where(and(eq(orders.id, orderId), eq(orders.status, order.status)))
        .returning({ id: orders.id });
      if (rows.length > 0) await tx.insert(orderEvents).values({ orderId, status, at: due });
      return rows.length > 0;
    });
    if (moved) ctx.bus.publish(order.userId, { type: 'order', order_id: orderId, status });
  }
}

/** Brings all of one user's orders up to date. */
export async function advanceDueOrders(ctx: Ctx, userId: string): Promise<void> {
  const due = await ctx.db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.userId, userId), lte(orders.nextStatusAt, ctx.now())));
  for (const { id } of due) await advanceOrder(ctx, id);
}

/**
 * The order simulator. One timer per active order, and none when nothing is being delivered: polling
 * would keep a serverless database awake around the clock.
 */
export async function startSimulator(ctx: Ctx): Promise<{ stop(): void }> {
  const timers = new Map<string, NodeJS.Timeout>();
  const RETRY_MS = 5_000;
  let stopped = false;

  const forget = (orderId: string) => {
    clearTimeout(timers.get(orderId));
    timers.delete(orderId);
  };
  const wakeAt = (orderId: string, at: Date) => {
    forget(orderId);
    if (stopped) return;
    const delay = Math.max(0, at.getTime() - ctx.now().getTime());
    timers.set(orderId, setTimeout(() => void step(orderId), delay));
  };
  const step = async (orderId: string) => {
    try {
      const order = await advanceOrder(ctx, orderId);
      if (order?.nextStatusAt) wakeAt(orderId, order.nextStatusAt);
      else forget(orderId);
    } catch (error) {
      console.error(`Could not move order ${orderId} on, trying again:`, error);
      wakeAt(orderId, new Date(ctx.now().getTime() + RETRY_MS));
    }
  };

  const unsubscribe = ctx.bus.subscribeAll((event) => {
    if (event.type !== 'order') return;
    if (event.status === 'PLACED') void step(event.order_id);
    if (event.status === 'CANCELLED') forget(event.order_id);
  });

  // Pick up orders that were on their way when the server last stopped. The first visitor does not wait
  // for this: an order is also brought up to date whenever it is read.
  const active = await ctx.db.select({ id: orders.id }).from(orders).where(isNotNull(orders.nextStatusAt));
  void (async () => {
    for (const { id } of active) if (!stopped) await step(id);
  })();

  return {
    stop() {
      stopped = true;
      unsubscribe();
      for (const orderId of [...timers.keys()]) forget(orderId);
    },
  };
}
