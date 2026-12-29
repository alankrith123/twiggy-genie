import { createHash, randomBytes, randomInt } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, type SQL } from 'drizzle-orm';
import { SECOND_CONFIRMATION_ABOVE, rupees, type OrderStatus } from '../../shared/domain';
import type { CartView, OrderView, PreviewInput, PreviewView } from '../../shared/schemas';
import type { Db } from '../db/client';
import {
  confirmations,
  orderEvents,
  orderItems,
  orders,
  restaurants,
  type Restaurant,
  type User,
} from '../db/schema';
import {
  addLimits,
  assertCanDeliver,
  cartLimits,
  cartTimes,
  emptyCart,
  lockCart,
  readCart,
  toCartView,
  type CartState,
} from './cart';
import { RuleError, type Ctx } from './context';
import { assertAllowed } from './guardrails';
import { fullAddress } from './users';
import { advanceDueOrders, advanceOrder, nextStepAt } from './lifecycle';

/**
 * Confirmation lives here, in code, because a model can be talked out of asking. An order needs an
 * id that only previewOrder creates, that belongs to this user, matches exactly this cart, works once
 * and expires: after ten minutes, or when the user places an order. A prompt can suggest asking first.
 * This makes it the only way.
 */
const CONFIRMATION_LASTS_MS = 10 * 60 * 1000;

const CAN_CANCEL: readonly OrderStatus[] = ['PLACED', 'ACCEPTED'];

interface Draft {
  cart: CartState;
  restaurant: Restaurant;
  view: CartView;
  /** Changes if the dishes, quantities, prices or address change. */
  hash: string;
}

export async function previewOrder(ctx: Ctx, user: User, input: PreviewInput): Promise<PreviewView> {
  await addLimits(ctx, user, input);
  const draft = await draftOrder(ctx.db, user, ctx.now());
  const { total } = draft.view;
  if (input.max_total !== undefined && total > input.max_total) {
    throw new RuleError(
      'OVER_LIMIT',
      `The total is ${rupees(total)}, above the ${rupees(input.max_total)} the user set. ` +
        'Change the cart, or tell the user and ask before going higher.',
      { total },
    );
  }

  // After a first yes to this exact cart, showing it again is the second time of asking.
  const second = await openSecondConfirmation(ctx, user, draft);
  const confirmation = second ?? (await issueConfirmation(ctx, ctx.db, user, draft, 1));
  const askTwice = !second && total > SECOND_CONFIRMATION_ABOVE;
  return {
    ...draft.view,
    ...confirmation,
    address: fullAddress(user),
    needs_second_confirmation: askTwice,
    next_step:
      'Nothing is ordered yet. Show the user the dishes, total, address and time, then stop and wait. ' +
      'Call place_order with this confirmation_id only after they clearly say yes.' +
      (askTwice ? ` Above ${rupees(SECOND_CONFIRMATION_ABOVE)} place_order will ask for a second yes.` : ''),
  };
}

export async function placeOrder(ctx: Ctx, user: User, confirmationId: string): Promise<OrderView> {
  const now = ctx.now();

  const outcome = await ctx.db.transaction(async (tx) => {
    // Taking the cart lock first puts two simultaneous attempts in a queue.
    await lockCart(tx, user.id);
    const confirmation = await useConfirmation(tx, user, confirmationId, now);
    // Checked again from scratch: the profile, the menu or the opening hours may have changed.
    const draft = await draftOrder(tx, user, now);
    if (draft.hash !== confirmation.cartHash) {
      throw new RuleError(
        'CART_CHANGED',
        'The cart, a price or the address changed after that preview. ' +
          'Call preview_order again and show the user the new total.',
      );
    }
    if (draft.view.total > SECOND_CONFIRMATION_ABOVE && confirmation.step === 1) {
      return { draft, second: await issueConfirmation(ctx, tx, user, draft, 2) };
    }

    const orderId = newOrderId();
    const times = cartTimes(draft.restaurant, draft.cart, user);
    await tx.insert(orders).values({
      id: orderId,
      userId: user.id,
      restaurantId: draft.restaurant.id,
      confirmationId: confirmation.id,
      status: 'PLACED',
      total: draft.view.total,
      address: fullAddress(user),
      ...times,
      placedAt: now,
      nextStatusAt: nextStepAt('PLACED', now, times, ctx.pace),
      groupHash: draft.cart.groupHash,
    });
    await tx.insert(orderItems).values(
      draft.cart.lines.map(({ dish, quantity }) => ({
        orderId,
        dishId: dish.id,
        name: dish.name,
        price: dish.price,
        quantity,
      })),
    );
    await tx.insert(orderEvents).values({ orderId, status: 'PLACED', at: now });
    // One agreement buys one order. An older preview of the same dishes must not buy them a second time.
    await tx
      .update(confirmations)
      .set({ usedAt: now })
      .where(and(eq(confirmations.userId, user.id), isNull(confirmations.usedAt)));
    await emptyCart(tx, user.id, now);
    return { draft, orderId };
  });

  if (!outcome.orderId) {
    const { total } = outcome.draft.view;
    throw new RuleError(
      'SECOND_CONFIRMATION_REQUIRED',
      `Nothing is ordered yet. The total is ${rupees(total)}, above ${rupees(SECOND_CONFIRMATION_ABOVE)}, ` +
        'so the user must confirm a second time. Tell them the total and ask again. ' +
        'After another clear yes, call place_order with the new confirmation_id given here.',
      { ...outcome.second, total },
    );
  }

  ctx.bus.publish(user.id, { type: 'order', order_id: outcome.orderId, status: 'PLACED' });
  ctx.bus.publish(user.id, { type: 'cart' });
  return getOrder(ctx, user, outcome.orderId);
}

export async function trackOrder(ctx: Ctx, user: User, orderId?: string): Promise<OrderView> {
  if (orderId) return getOrder(ctx, user, orderId.toUpperCase());
  const [latest] = await ctx.db
    .select({ id: orders.id })
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.placedAt))
    .limit(1);
  if (!latest) throw new RuleError('ORDER_NOT_FOUND', 'This user has no orders yet.');
  return getOrder(ctx, user, latest.id);
}

export async function cancelOrder(ctx: Ctx, user: User, rawId: string): Promise<OrderView> {
  const order = await getOrder(ctx, user, rawId.toUpperCase());
  const now = ctx.now();

  const cancelled = await ctx.db.transaction(async (tx) => {
    const rows = await tx
      .update(orders)
      .set({ status: 'CANCELLED', nextStatusAt: null })
      .where(
        and(
          eq(orders.id, order.order_id),
          eq(orders.userId, user.id),
          inArray(orders.status, [...CAN_CANCEL]),
        ),
      )
      .returning({ id: orders.id });
    if (rows.length > 0) {
      await tx.insert(orderEvents).values({ orderId: order.order_id, status: 'CANCELLED', at: now });
    }
    return rows.length > 0;
  });
  if (!cancelled) {
    throw new RuleError(
      'TOO_LATE_TO_CANCEL',
      order.status === 'CANCELLED'
        ? 'That order is already cancelled.'
        : `That order is ${order.status.toLowerCase().replaceAll('_', ' ')}, so it can no longer be cancelled.`,
      { status: order.status },
    );
  }
  ctx.bus.publish(user.id, { type: 'order', order_id: order.order_id, status: 'CANCELLED' });
  return getOrder(ctx, user, order.order_id);
}

export async function listOrders(ctx: Ctx, user: User, limit = 10): Promise<OrderView[]> {
  await advanceDueOrders(ctx, user.id);
  return loadOrders(ctx.db, eq(orders.userId, user.id), limit);
}

// ---------------------------------------------------------------- confirmation

/** Everything that must be true of a cart before it can be bought. */
async function draftOrder(db: Db, user: User, now: Date): Promise<Draft> {
  const cart = await readCart(db, user.id, now);
  const { restaurant } = cart;
  if (!restaurant || cart.lines.length === 0) {
    throw new RuleError('CART_EMPTY', 'The cart is empty. Add a dish first.');
  }
  const limits = cartLimits(user, cart);
  for (const { dish } of cart.lines) assertAllowed(dish, limits);
  assertCanDeliver(restaurant, user);

  const contents = cart.lines.map(({ dish, quantity }) => [dish.id, quantity, dish.price]).sort();
  const hash = createHash('sha256')
    .update(JSON.stringify([contents, fullAddress(user), user.lat, user.lng]))
    .digest('hex');
  return { cart, restaurant, view: toCartView(user, cart), hash };
}

async function issueConfirmation(ctx: Ctx, db: Db, user: User, draft: Draft, step: 1 | 2) {
  const id = `conf_${randomBytes(16).toString('base64url')}`;
  const expiresAt = new Date(ctx.now().getTime() + CONFIRMATION_LASTS_MS);
  await db.insert(confirmations).values({
    id,
    userId: user.id,
    cartHash: draft.hash,
    total: draft.view.total,
    step,
    expiresAt,
  });
  return { confirmation_id: id, expires_at: timeInIndia(expiresAt) };
}

/** The second-step id place_order gave out for this exact cart, if it can still be used. */
async function openSecondConfirmation(ctx: Ctx, user: User, draft: Draft) {
  const [open] = await ctx.db
    .select({ id: confirmations.id, expiresAt: confirmations.expiresAt })
    .from(confirmations)
    .where(
      and(
        eq(confirmations.userId, user.id),
        eq(confirmations.cartHash, draft.hash),
        eq(confirmations.step, 2),
        isNull(confirmations.usedAt),
        gt(confirmations.expiresAt, ctx.now()),
      ),
    )
    .orderBy(desc(confirmations.expiresAt))
    .limit(1);
  return open && { confirmation_id: open.id, expires_at: timeInIndia(open.expiresAt) };
}

/** Marks a confirmation as used. If anything later in the transaction fails, that is undone too. */
async function useConfirmation(tx: Db, user: User, id: string, now: Date) {
  const [found] = await tx
    .select()
    .from(confirmations)
    .where(and(eq(confirmations.id, id), eq(confirmations.userId, user.id)));
  if (!found) {
    throw new RuleError(
      'CONFIRMATION_INVALID',
      'That confirmation id is not valid. Call preview_order, show the user the result and wait for a yes.',
    );
  }
  if (found.usedAt) {
    const [order] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.confirmationId, id));
    throw new RuleError(
      'CONFIRMATION_USED',
      order
        ? `That confirmation id was already used for order ${order.id}. Nothing new was ordered.`
        : 'That confirmation id no longer works. Use the newer one, or call preview_order again.',
      order && { order_id: order.id },
    );
  }
  if (found.expiresAt <= now) {
    throw new RuleError(
      'CONFIRMATION_EXPIRED',
      'That confirmation id has expired. Call preview_order again and ask the user once more.',
    );
  }
  await tx.update(confirmations).set({ usedAt: now }).where(eq(confirmations.id, id));
  return found;
}

// ---------------------------------------------------------------- reading orders

/** Someone else's order looks exactly like one that does not exist. */
async function getOrder(ctx: Ctx, user: User, orderId: string): Promise<OrderView> {
  const mine = and(eq(orders.id, orderId), eq(orders.userId, user.id));
  const [exists] = await ctx.db.select({ id: orders.id }).from(orders).where(mine);
  if (exists) await advanceOrder(ctx, exists.id);
  const [order] = await loadOrders(ctx.db, mine, 1);
  if (!order) throw new RuleError('ORDER_NOT_FOUND', 'There is no order with that id.');
  return order;
}

async function loadOrders(db: Db, where: SQL | undefined, limit: number): Promise<OrderView[]> {
  const rows = await db
    .select({ order: orders, restaurant: restaurants.name })
    .from(orders)
    .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
    .where(where)
    .orderBy(desc(orders.placedAt))
    .limit(limit);
  if (rows.length === 0) return [];

  const ids = rows.map((row) => row.order.id);
  const items = await db.select().from(orderItems).where(inArray(orderItems.orderId, ids));
  const events = await db
    .select()
    .from(orderEvents)
    .where(inArray(orderEvents.orderId, ids))
    .orderBy(asc(orderEvents.at));

  return rows.map(({ order, restaurant }) => ({
    order_id: order.id,
    status: order.status,
    restaurant: { restaurant_id: order.restaurantId, name: restaurant },
    items: items
      .filter((item) => item.orderId === order.id)
      .map((item) => ({
        dish_id: item.dishId,
        name: item.name,
        quantity: item.quantity,
        unit_price: item.price,
      })),
    total: order.total,
    address: order.address,
    eta_minutes: order.prepMinutes + order.travelMinutes,
    placed_at: timeInIndia(order.placedAt),
    timeline: events
      .filter((event) => event.orderId === order.id)
      .map((event) => ({ status: event.status, at: timeInIndia(event.at) })),
    can_cancel: CAN_CANCEL.includes(order.status),
  }));
}

/** Assistants read a time out as it is, and with UTC every order in India seems to be five hours off. */
function timeInIndia(when: Date): string {
  return `${new Date(when.getTime() + 330 * 60_000).toISOString().slice(0, 19)}+05:30`;
}

/** Short enough to read out, with no letters that look like digits. */
function newOrderId(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return `ORD-${Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('')}`;
}
