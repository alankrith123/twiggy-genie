import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import {
  DIET_LABELS,
  MAX_QUANTITY,
  allergenLabel,
  baseName,
  parseAllergens,
  rupees,
  strictest,
  type Diet,
} from '../../shared/domain';
import type { AddToCartInput, CartView, PreviewInput } from '../../shared/schemas';
import type { Db } from '../db/client';
import {
  cartItems,
  carts,
  dishes,
  restaurants,
  type Dish,
  type Guests,
  type Restaurant,
  type User,
} from '../db/schema';
import { RuleError, type Ctx } from './context';
import { travelMinutes } from './geo';
import {
  assertAllowed,
  findConflict,
  limitsFor,
  untrackedWarnings,
  type Limits,
} from './guardrails';

export interface CartState {
  restaurant: Restaurant | null;
  lines: CartLine[];
  /** Given in chat for this order only. */
  extraAllergens: string[];
  extraDiet: Diet | null;
  /** Null once the link has expired, so that it does not open an order made later. */
  groupHash: string | null;
}

interface CartLine {
  dish: Dish;
  quantity: number;
  guests: Guests;
}

/** "No peanuts today" should not still apply next week. */
const EXTRA_LIMITS_LAST_MS = 6 * 60 * 60 * 1000;

export async function viewCart(ctx: Ctx, user: User): Promise<CartView> {
  return toCartView(user, await readCart(ctx.db, user.id, ctx.now()));
}

/** Adds, changes or removes one dish. Every rule is checked here, whoever is calling. */
export async function addToCart(ctx: Ctx, user: User, input: AddToCartInput): Promise<CartView> {
  const notes: string[] = [];

  const view = await ctx.db.transaction(async (tx) => {
    await lockCart(tx, user.id);
    const cart = await readCart(tx, user.id, ctx.now());
    const { dish, restaurant } = await findDish(tx, input.dish_id);
    // A model wrote the id of one dish while it meant another: the id came from the wrong line of the result.
    // An id says nothing about what it stands for, so whoever names the dish too gets the two compared.
    const named = input.dish === undefined ? undefined : await otherDishNamed(input.dish, dish, () => dishNames(tx));
    if (named) {
      throw new RuleError(
        'DISH_MISMATCH',
        `The name says ${named}, but the id is that of ${dish.name}. Nothing was changed. Look at the ` +
          'result again: take the dish_id and the name of the dish the user wants, both from the same entry.',
      );
    }

    const { extraDiet, extraAllergens } = tighten(cart, input);
    const limits = limitsFor(user, { diet: extraDiet, allergens: extraAllergens });

    const line = cart.lines.find((line) => line.dish.id === dish.id);
    const inCart = line?.quantity ?? 0;
    const removing = input.quantity === 0;
    if (removing) {
      if (inCart === 0) throw new RuleError('NOT_IN_CART', `${dish.name} is not in the cart.`);
      await removeItems(tx, user.id, [dish.id]);
    } else {
      assertAllowed(dish, limits, limitsFor(user));
      assertCanDeliver(restaurant, user);

      // One step, so that a swap cannot be left half done: models forgot to take the old dish out.
      const old = input.replaces?.toUpperCase();
      const swapping = old !== undefined && old !== dish.id;
      if (swapping && !cart.lines.some((line) => line.dish.id === old)) {
        throw new RuleError('NOT_IN_CART', 'The dish to replace is not in the cart. Use its dish_id from view_cart.');
      }
      const others = cart.lines.filter(
        (line) => line.dish.restaurantId !== restaurant.id && !(swapping && line.dish.id === old),
      );
      if (others.length > 0 && !input.start_new_cart) {
        const place = cart.restaurant?.name;
        const same = await sameDishAt(tx, others[0]!.dish.restaurantId, dish, limits);
        throw new RuleError(
          'DIFFERENT_RESTAURANT',
          `The cart has dishes from ${place}, and one order comes from one restaurant. ` +
            (same
              ? `${place} has ${same.name} too: ${same.id}, ${rupees(same.price)}. Add that one instead. Only if the ` +
                `user insists on ${restaurant.name}, ask whether to empty the cart, and then send start_new_cart true.`
              : `Ask the user whether to give those up for ${dish.name} from ${restaurant.name}. ` +
                'If they agree, call add_to_cart again with start_new_cart true.'),
        );
      }
      const startingEmpty = input.start_new_cart;
      if (startingEmpty) await removeItems(tx, user.id);
      else if (swapping) await removeItems(tx, user.id, [old]);

      const quantity = (input.mode === 'set' || startingEmpty ? 0 : inCart) + input.quantity;
      if (quantity > MAX_QUANTITY) {
        throw new RuleError('QUANTITY_LIMIT', `One order can have at most ${MAX_QUANTITY} of a dish.`);
      }
      // With fewer than friends asked for, nobody can say whose was dropped, so their names go.
      const guests = quantity < askedByGuests(line) ? {} : line?.guests;
      await tx
        .insert(cartItems)
        .values({ userId: user.id, dishId: dish.id, quantity, addedAt: ctx.now() })
        .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { quantity, guests } });
    }

    // A new limit, or a changed profile, can rule out something that was fine when it was added.
    for (const line of (await readCart(tx, user.id, ctx.now())).lines) {
      const conflict = findConflict(line.dish, limits);
      if (!conflict) continue;
      await removeItems(tx, user.id, [line.dish.id]);
      notes.push(`Removed ${line.dish.name} from the cart: it ${conflict.reason}.`);
    }

    const stillThere = await tx.$count(cartItems, eq(cartItems.userId, user.id));
    await tx
      .update(carts)
      .set({
        restaurantId: stillThere > 0 ? (removing ? cart.restaurant?.id : restaurant.id) : null,
        extraAllergens,
        extraDiet,
        updatedAt: ctx.now(),
      })
      .where(eq(carts.userId, user.id));

    return toCartView(user, await readCart(tx, user.id, ctx.now()));
  });

  ctx.bus.publish(user.id, { type: 'cart' });
  return { ...view, warnings: [...notes, ...view.warnings] };
}

export async function clearCart(ctx: Ctx, user: User): Promise<CartView> {
  await ctx.db.transaction(async (tx) => {
    await lockCart(tx, user.id);
    await emptyCart(tx, user.id, ctx.now());
  });
  ctx.bus.publish(user.id, { type: 'cart' });
  return viewCart(ctx, user);
}

function askedByGuests(line: CartLine | undefined): number {
  return Object.values(line?.guests ?? {}).reduce((sum, guest) => sum + guest.quantity, 0);
}

type ExtraLimits = Pick<PreviewInput, 'diet' | 'exclude_allergens'>;

/** The limits given for this order so far, plus new ones. They only ever get stricter. */
export function tighten(cart: CartState, extra: ExtraLimits) {
  return {
    extraDiet: cart.extraDiet ? strictest(cart.extraDiet, extra.diet) : (extra.diet ?? null),
    extraAllergens: [...new Set([...cart.extraAllergens, ...parseAllergens(extra.exclude_allergens ?? [])])],
  };
}

// ---------------------------------------------------------------- shared with orders.ts

/** Keeps a limit the user mentions late, so that it also covers what is already in the cart. */
export async function addLimits(ctx: Ctx, user: User, extra: ExtraLimits): Promise<void> {
  if (!extra.diet && !extra.exclude_allergens?.length) return;
  await ctx.db.transaction(async (tx) => {
    await lockCart(tx, user.id);
    const cart = await readCart(tx, user.id, ctx.now());
    await tx
      .update(carts)
      .set({ ...tighten(cart, extra), updatedAt: ctx.now() })
      .where(eq(carts.userId, user.id));
  });
  ctx.bus.publish(user.id, { type: 'cart' });
}

/** Holds the user's cart until the transaction ends, so it cannot change while it is being bought. */
export async function lockCart(tx: Db, userId: string): Promise<void> {
  await tx.insert(carts).values({ userId }).onConflictDoNothing();
  await tx.select({ userId: carts.userId }).from(carts).where(eq(carts.userId, userId)).for('update');
}

export async function readCart(db: Db, userId: string, now: Date): Promise<CartState> {
  const [row] = await db
    .select()
    .from(carts)
    .leftJoin(restaurants, eq(restaurants.id, carts.restaurantId))
    .where(eq(carts.userId, userId));
  const lines = await db
    .select({ dish: dishes, quantity: cartItems.quantity, guests: cartItems.guests })
    .from(cartItems)
    .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
    .where(eq(cartItems.userId, userId))
    .orderBy(asc(cartItems.addedAt), asc(cartItems.dishId));

  const fresh = row && now.getTime() - row.carts.updatedAt.getTime() < EXTRA_LIMITS_LAST_MS;
  const { groupHash = null, groupUntil = null } = row?.carts ?? {};
  return {
    restaurant: row?.restaurants ?? null,
    lines,
    extraAllergens: fresh ? row.carts.extraAllergens : [],
    extraDiet: fresh ? row.carts.extraDiet : null,
    groupHash: groupUntil && groupUntil > now ? groupHash : null,
  };
}

/** Removes the dishes, the limits that were given for this order, and the link for friends. */
export async function emptyCart(tx: Db, userId: string, now: Date): Promise<void> {
  await removeItems(tx, userId);
  await tx
    .update(carts)
    .set({
      restaurantId: null,
      extraAllergens: [],
      extraDiet: null,
      groupHash: null,
      groupUntil: null,
      updatedAt: now,
    })
    .where(eq(carts.userId, userId));
}

export function cartLimits(user: User, cart: CartState): Limits {
  return limitsFor(user, { diet: cart.extraDiet, allergens: cart.extraAllergens });
}

/**
 * Limits that hold for this order and that `known` does not have, such as "no peanuts" from an older chat. An
 * assistant that is not told offers a dish with peanuts. And after "change my shellfish allergy to tomato" it
 * would say that the profile was changed.
 */
export function describeExtras(limits: Limits, known: Pick<Limits, 'diet' | 'allergens'>): string | undefined {
  const extra = limits.allergens.filter((name) => !known.allergens.includes(name));
  const said = extra.map((name) => `no ${allergenLabel(name)}`);
  if (limits.diet !== known.diet) said.unshift(`only ${DIET_LABELS[limits.diet]}`);
  if (said.length === 0) return undefined;
  return (
    `For this order only, as said in a chat: ${said.join(', ')}. The user can lift that in the cart. ` +
    'The profile is unchanged.'
  );
}

export function assertCanDeliver(restaurant: Restaurant, user: User): void {
  if (restaurant.city !== user.city) {
    throw new RuleError(
      'OUT_OF_DELIVERY_AREA',
      `${restaurant.name} is in ${restaurant.city} and cannot deliver to ${user.city}. ` +
        `Use search_restaurants to find a place in ${user.city}.`,
    );
  }
  if (!restaurant.isOpen) {
    throw new RuleError(
      'RESTAURANT_CLOSED',
      `${restaurant.name} is closed now and cannot take orders. Offer another restaurant.`,
    );
  }
}

export function cartTotal(cart: CartState): number {
  return cart.lines.reduce((sum, line) => sum + line.dish.price * line.quantity, 0);
}

/** Dishes cook side by side, so the slowest one decides. */
export function cartTimes(restaurant: Restaurant, cart: CartState, user: User) {
  return {
    prepMinutes: Math.max(...cart.lines.map((line) => line.dish.prepMinutes)),
    travelMinutes: travelMinutes(restaurant, user),
  };
}

export function toCartView(user: User, cart: CartState): CartView {
  const limits = cartLimits(user, cart);
  const total = cartTotal(cart);
  const times = cart.restaurant && cart.lines.length > 0 ? cartTimes(cart.restaurant, cart, user) : null;

  const warnings = cart.lines.flatMap(({ dish }) => {
    const conflict = findConflict(dish, limits);
    return conflict ? [`${dish.name} ${conflict.reason}. It must be removed before ordering.`] : [];
  });
  if (times && !cart.restaurant!.isOpen) {
    warnings.push(`${cart.restaurant!.name} is closed now, so this cannot be ordered.`);
  }
  if (total > user.budget) {
    warnings.push(`The total of ${rupees(total)} is above the usual budget of ${rupees(user.budget)}.`);
  }
  if (cart.lines.length > 0) warnings.push(...untrackedWarnings(limits));

  return {
    restaurant: cart.restaurant && { restaurant_id: cart.restaurant.id, name: cart.restaurant.name },
    items: cart.lines.map(({ dish, quantity }) => ({
      dish_id: dish.id,
      name: dish.name,
      quantity,
      unit_price: dish.price,
      line_total: dish.price * quantity,
      veg_type: dish.vegType,
      spice_level: dish.spiceLevel,
      allergens: dish.allergens,
    })),
    total,
    eta_minutes: times && times.prepMinutes + times.travelMinutes,
    avoiding: limits.allergens,
    diet: limits.diet,
    note: describeExtras(limits, user),
    warnings,
  };
}

async function findDish(db: Db, rawId: string) {
  const [found] = await db
    .select({ dish: dishes, restaurant: restaurants })
    .from(dishes)
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
    .where(eq(dishes.id, rawId.toUpperCase()));
  if (!found) {
    throw new RuleError(
      'DISH_NOT_FOUND',
      'There is no dish with that id. Use an id from search_restaurants or get_menu.',
    );
  }
  return found;
}

/**
 * The other dish that was named next to this dish's id, if there is one. It wants proof. The first version
 * wanted the name and nothing else, and within the hour it refused the right dish on the live site: the
 * model had written "D2106 Medu Vada", and after the refusal it gave up. So more words, fewer words and
 * typing mistakes all pass. What does not pass is the whole name of another dish: "Chole Bhature (Combo)"
 * with the id of a Rasmalai.
 */
export async function otherDishNamed(
  said: string,
  dish: Pick<Dish, 'id' | 'name'>,
  allNames: () => Promise<string[]>,
): Promise<string | undefined> {
  const words = (text: string): string[] => text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const own = words(dish.name);
  // The result writes the id in front of the name, and a model copies the line as it stands.
  const told = words(said).filter((word) => word !== dish.id.toLowerCase());
  // The name itself, or fewer words of it. Nearly every call ends here, without the list of names.
  if (told.every((word) => own.includes(word))) return undefined;

  /** Where a name stands in the text, word after word. */
  const places = (name: string[]) =>
    told.flatMap((_, from) =>
      name.every((word, i) => told[from + i] === word) ? [{ from, to: from + name.length }] : [],
    );
  // This dish can be named as well, with or without the part in brackets: Masala Dosa for a Masala Dosa (Combo).
  const mine = [own, words(dish.name.replace(/\(.*/, ''))].flatMap(places);
  const others = (await allNames())
    .map((name) => ({ name, words: words(name) }))
    .map((other) => ({ ...other, at: places(other.words) }))
    // Another dish is named: its whole name is there, and it has a word that this dish's name does not have.
    .filter((other) => other.at.length > 0 && other.words.some((word) => !own.includes(word)))
    // And this dish is named nowhere else. "Medu Vada instead of Idli Sambar" is a Medu Vada, but in
    // "Medu Vada (Large)" the two words are only a part of the other name.
    .filter((other) =>
      mine.every((part) => other.at.some((whole) => whole.from <= part.from && part.to <= whole.to)),
    )
    .sort((a, b) => b.words.length - a.words.length);
  return others[0]?.name;
}

/** For "and an idli sambar": the same dish on the menu of the cart's restaurant, if the user may have it. */
async function sameDishAt(db: Db, restaurantId: string, dish: Dish, limits: Limits): Promise<Dish | undefined> {
  const menu = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, restaurantId))
    .orderBy(desc(dishes.rating), asc(dishes.id));
  const same = menu.filter((one) => baseName(one.name) === baseName(dish.name) && !findConflict(one, limits));
  return same.find((one) => one.name === dish.name) ?? same[0];
}

/** Every dish name in the shop, each of them once. */
export async function dishNames(db: Db): Promise<string[]> {
  const rows = await db.selectDistinct({ name: dishes.name }).from(dishes).orderBy(asc(dishes.name));
  return rows.map((row) => row.name);
}

async function removeItems(tx: Db, userId: string, dishIds?: string[]): Promise<void> {
  await tx
    .delete(cartItems)
    .where(and(eq(cartItems.userId, userId), dishIds && inArray(cartItems.dishId, dishIds)));
}
