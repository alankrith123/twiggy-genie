import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gt } from 'drizzle-orm';
import {
  AddToCartInput,
  type GroupDishInput,
  type GroupLink,
  type GroupMenu,
  type GroupView,
  type OwnGroup,
} from '../../shared/schemas';
import type { Db } from '../db/client';
import { cartItems, carts, orders, users, type Guests, type User } from '../db/schema';
import { addToCart, lockCart, readCart, toCartView } from './cart';
import { getMenu } from './catalog';
import { RuleError, type Ctx } from './context';
import { trackOrder } from './orders';

/**
 * Group orders: friends add dishes to someone's cart with a link, without an account.
 *
 * The link opens the functions for friends in this file and nothing else. Friends see the cart and the
 * dishes on offer, and change only what they asked for themselves. They cannot order. Each dish goes
 * through addToCart, so it meets every rule of the owner. The owner still sees a preview and says yes,
 * and a preview from before a friend's change no longer works.
 */

const LINK_LASTS_MS = 2 * 60 * 60 * 1000;
/** How long friends can follow the order afterwards. */
const ORDER_SHOWN_MS = 3 * 60 * 60 * 1000;
const MAX_DISHES_EACH = 10;
/** A friend is only a browser, so someone with a leaked link could be many friends. */
const MAX_DISHES_TOGETHER = 50;

// ---------------------------------------------------------------- the owner

/** A new link each time. An older one stops working. */
export async function shareCart(ctx: Ctx, user: User): Promise<GroupLink> {
  const link = randomBytes(24).toString('base64url');
  const groupUntil = new Date(ctx.now().getTime() + LINK_LASTS_MS);
  await ctx.db.transaction(async (tx) => {
    await lockCart(tx, user.id);
    const cart = await readCart(tx, user.id, ctx.now());
    if (!cart.restaurant) {
      throw new RuleError('CART_EMPTY', 'Add a dish first. Your friends then choose from the same restaurant.');
    }
    await tx.update(carts).set({ groupHash: hash(link), groupUntil }).where(eq(carts.userId, user.id));
  });
  return { link, until: groupUntil.toISOString() };
}

/** What friends asked for stays in the cart. */
export async function stopSharing(ctx: Ctx, user: User): Promise<OwnGroup> {
  await ctx.db.update(carts).set({ groupHash: null, groupUntil: null }).where(eq(carts.userId, user.id));
  return ownGroup(ctx, user);
}

export async function ownGroup(ctx: Ctx, user: User): Promise<OwnGroup> {
  const [open] = await ctx.db
    .select({ until: carts.groupUntil })
    .from(carts)
    .where(and(eq(carts.userId, user.id), gt(carts.groupUntil, ctx.now())));
  const { lines } = await readCart(ctx.db, user.id, ctx.now());
  return {
    until: open?.until?.toISOString() ?? null,
    asked: Object.fromEntries(
      lines.map(({ dish, guests }) => [dish.id, asked(guests)] as const).filter(([, who]) => who.length > 0),
    ),
  };
}

// ---------------------------------------------------------------- friends

export async function viewGroup(ctx: Ctx, link: string, guest: string): Promise<GroupView> {
  const owner = await ownerOfCart(ctx.db, link, ctx.now());
  if (!owner) return viewOrdered(ctx, link);

  const cart = await readCart(ctx.db, owner.id, ctx.now());
  const { restaurant, total } = toCartView(owner, cart);
  return {
    owner: firstName(owner),
    restaurant,
    status: null,
    items: cart.lines.map(({ dish, quantity, guests }) => ({
      dish_id: dish.id,
      name: dish.name,
      quantity,
      unit_price: dish.price,
      asked: asked(guests),
      mine: guests[guest]?.quantity ?? 0,
    })),
    total,
    eta_minutes: null,
  };
}

/** Only dishes the owner may order. It does not say what is missing, because that would tell their allergies. */
export async function groupMenu(ctx: Ctx, link: string): Promise<GroupMenu> {
  const owner = await ownerOfCart(ctx.db, link, ctx.now());
  if (!owner) throw linkOver();
  const cart = await readCart(ctx.db, owner.id, ctx.now());
  if (!cart.restaurant) return [];
  const menu = await getMenu(ctx, owner, {
    restaurant_id: cart.restaurant.id,
    diet: cart.extraDiet ?? undefined,
    exclude_allergens: cart.extraAllergens,
  });
  return menu.dishes.map(({ dish_id, name, price, veg_type, spice_level, allergens }) => ({
    dish_id,
    name,
    price,
    veg_type,
    spice_level,
    allergens,
  }));
}

/** Sets how many of a dish this friend wants. What the owner and other friends asked for stays as it is. */
export async function askForDish(
  ctx: Ctx,
  link: string,
  rawId: string,
  { guest, name, quantity }: GroupDishInput,
): Promise<GroupView> {
  // The id as addToCart reads it. "d0001" would otherwise look like a dish nobody has asked for yet, and
  // replace what everyone else wants.
  const dishId = rawId.trim().toUpperCase();
  const found = await ownerOfCart(ctx.db, link, ctx.now());
  if (!found) throw linkOver();

  await ctx.db.transaction(async (tx) => {
    await lockCart(tx, found.id);
    // Asked again now that nobody else can change the cart: it may just have been ordered.
    const owner = await ownerOfCart(tx, link, ctx.now());
    if (!owner) throw linkOver();

    const { restaurant, lines } = await readCart(tx, owner.id, ctx.now());
    if (!restaurant) {
      throw new RuleError('CART_EMPTY', `The cart is empty. ${firstName(owner)} has to choose a restaurant first.`);
    }
    const line = lines.find(({ dish }) => dish.id === dishId);
    const before = line?.guests[guest]?.quantity ?? 0;
    if (quantity === before) return;
    const all = lines.reduce((sum, { guests }) => sum + (guests[guest]?.quantity ?? 0), 0);
    if (all - before + quantity > MAX_DISHES_EACH) {
      throw new RuleError('QUANTITY_LIMIT', `Each friend can add up to ${MAX_DISHES_EACH} dishes.`);
    }
    const inCart = lines.reduce((sum, line) => sum + line.quantity, 0);
    if (quantity > before && inCart - before + quantity > MAX_DISHES_TOGETHER) {
      throw new RuleError('QUANTITY_LIMIT', `This order is full. Friends can fill it to ${MAX_DISHES_TOGETHER} dishes.`);
    }

    const together = (line?.quantity ?? 0) - before + quantity;
    const change = AddToCartInput.parse({ dish_id: dishId, quantity: together, mode: 'set' });
    await addToCart({ ...ctx, db: tx }, owner, change).catch((error: unknown) => {
      throw forFriends(error);
    });
    if (together === 0) return;
    const { [guest]: _mine, ...others } = line?.guests ?? {};
    await tx
      .update(cartItems)
      .set({ guests: quantity > 0 ? { ...others, [guest]: { name, quantity } } : others })
      .where(and(eq(cartItems.userId, owner.id), eq(cartItems.dishId, dishId)));
  });

  // addToCart said so too, but before this was saved.
  ctx.bus.publish(found.id, { type: 'cart' });
  return viewGroup(ctx, link, guest);
}

// ---------------------------------------------------------------- helpers

async function viewOrdered(ctx: Ctx, link: string): Promise<GroupView> {
  const since = new Date(ctx.now().getTime() - ORDER_SHOWN_MS);
  const [found] = await ctx.db
    .select({ id: orders.id, owner: users })
    .from(orders)
    .innerJoin(users, eq(users.id, orders.userId))
    .where(and(eq(orders.groupHash, hash(link)), gt(orders.placedAt, since)))
    .orderBy(desc(orders.placedAt))
    .limit(1);
  if (!found) throw linkOver();
  const { restaurant, status, items, total, eta_minutes } = await trackOrder(ctx, found.owner, found.id);
  return {
    owner: firstName(found.owner),
    restaurant,
    status,
    items: items.map((item) => ({ ...item, asked: [], mine: 0 })),
    total,
    // Anyone can look up how long a dish takes to cook, and the exact rest would tell where the owner lives.
    eta_minutes: Math.ceil(eta_minutes / 10) * 10,
  };
}

async function ownerOfCart(db: Db, link: string, now: Date): Promise<User | undefined> {
  const [found] = await db
    .select({ owner: users })
    .from(carts)
    .innerJoin(users, eq(users.id, carts.userId))
    .where(and(eq(carts.groupHash, hash(link)), gt(carts.groupUntil, now)));
  return found?.owner;
}

/** Our refusals are written for the owner's assistant. They name the owner's allergy, diet or city. */
function forFriends(error: unknown): unknown {
  return error instanceof RuleError && error.code !== 'QUANTITY_LIMIT'
    ? new RuleError('DISH_NOT_FOUND', 'That dish is not on offer for this order. Please pick another one.')
    : error;
}

function linkOver(): RuleError {
  return new RuleError('GROUP_NOT_FOUND', 'This link does not work any more. Ask your friend for a new one.');
}

function asked(guests: Guests) {
  return Object.values(guests).sort((a, b) => a.name.localeCompare(b.name));
}

function firstName(user: User): string {
  return user.name.split(' ')[0]!;
}

function hash(link: string): string {
  return createHash('sha256').update(link).digest('hex');
}
