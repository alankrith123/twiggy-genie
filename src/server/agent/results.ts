import type { z } from 'zod';
import { SECOND_CONFIRMATION_ABOVE, allergenLabel, rupees } from '../../shared/domain';
import {
  CartView,
  MenuView,
  OrderView,
  PreviewView,
  SearchResult,
  type DishView,
  type RestaurantView,
} from '../../shared/schemas';
import { ADDRESS_LENGTH, asData } from '../../shared/trust';

/**
 * Tool results as our own model reads them: a line for each dish instead of JSON. Every later step of a
 * turn sends the results so far again, and a free plan counts each word, so long results make people wait.
 * Only the model's copy is short. The page, the database and outside assistants keep the full result.
 *
 * Names and addresses were written by other people, so each one goes through asData on its way in. The
 * sentences around them are the app's own.
 */
export function inWords(tool: string, result: unknown): string | undefined {
  return READERS[tool]?.(result);
}

const READERS: Record<string, (result: unknown) => string | undefined> = {
  search_restaurants: reader(SearchResult, describeSearch),
  get_menu: reader(MenuView, describeMenu),
  add_to_cart: reader(CartView, describeCart),
  view_cart: reader(CartView, describeCart),
  preview_order: reader(PreviewView, describePreview),
  place_order: reader(OrderView, (order) =>
    lines('Tell the user, in the language of their message:', describeOrder(order)),
  ),
  track_order: reader(OrderView, describeOrder),
  cancel_order: reader(OrderView, describeOrder),
};

/** Undefined for anything unexpected, such as a result an older version saved. The model then gets it as it is. */
function reader<T>(schema: z.ZodType<T>, describe: (result: T) => string) {
  return (result: unknown) => {
    const parsed = schema.safeParse(result);
    return parsed.success ? describe(parsed.data) : undefined;
  };
}

/** The model offers three dishes at most, so it gets the best ones, not all of them. */
const RESTAURANTS_SHOWN = 3;
const MENU_SHOWN = 12;

function describeSearch(found: SearchResult): string {
  return lines(
    found.summary,
    found.filters.note,
    ...found.restaurants
      .slice(0, RESTAURANTS_SHOWN)
      .flatMap((place) => [`${describePlace(place)}:`, ...place.dishes.map(describeDish)]),
    found.blocked.length > 0 &&
      `Not for this user: ${found.blocked.map((group) => `${describeNames(group.examples)} ${group.reason}`).join('; ')}.`,
    found.alternatives.length > 0 && 'Closest dishes this user can have, and how each differs:',
    ...found.alternatives.map(
      (dish) =>
        `${describeDish(dish)}, from ${dish.restaurant_id} ${asData(dish.restaurant_name)}. ${dish.differs.join(', ')}`,
    ),
    found.did_you_mean.length > 0 &&
      `Similar names, ask which one they meant: ${found.did_you_mean.map(describePlace).join('; ')}.`,
  );
}

function describeMenu({ restaurant, note, dishes, blocked_dishes: blocked }: MenuView): string {
  const best = dishes.toSorted((a, b) => b.rating - a.rating).slice(0, MENU_SHOWN);
  const more = dishes.length - best.length;
  const reasons = [...new Set(blocked.map((dish) => dish.reason))];
  return lines(
    `${describePlace(restaurant)}, open ${asData(restaurant.open_hours)}.`,
    note,
    ...best.map(describeDish),
    more > 0 && `${more} more. To see others, use query, max_price or a spice limit.`,
    ...reasons.map((reason) => {
      const names = blocked.filter((dish) => dish.reason === reason).map((dish) => dish.name);
      return `Not for this user: ${describeNames([...new Set(names)])} ${reason}.`;
    }),
  );
}

export function describeCart(cart: CartView): string {
  if (cart.items.length === 0) return lines('The cart is empty.', cart.note);
  const place = `${cart.restaurant?.restaurant_id} ${asData(cart.restaurant?.name ?? '')}`;
  return lines(
    `Cart from ${place}: total ${rupees(cart.total)}, ${cart.eta_minutes} min.`,
    ...cart.items.map(
      (item) =>
        `${item.quantity} x ${item.dish_id} ${asData(item.name)}: ${rupees(item.unit_price)} each, ${item.veg_type}, ` +
        `spice ${item.spice_level}${describeAllergens(item.allergens)}`,
    ),
    cart.note,
    // Not "tell the user": in the middle of a swap that made a model stop half way.
    ...cart.warnings.map((warning) => `Note: ${warning}`),
  );
}

/**
 * Worded so that it does no harm if the model repeats it as it is: no ids. The confirmation id is left
 * out too. The model gets it in <context>, together with the user's answer to the preview.
 *
 * The language is in the instructions as well, but every model answered every Hinglish order of the evals in
 * English, like the example there. This is the last thing they read before they write.
 */
function describePreview(preview: PreviewView): string {
  return lines(
    'Nothing is ordered yet. Tell the user about this preview in the language of their message, ask, and stop.',
    `${describeItems(preview.items)} from ${asData(preview.restaurant?.name ?? '')}, ` +
      `${rupees(preview.total)} in total, to ${asData(preview.address, ADDRESS_LENGTH)} ` +
      `in about ${preview.eta_minutes} minutes.`,
    preview.needs_second_confirmation &&
      `Above ${rupees(SECOND_CONFIRMATION_ABOVE)}, so after a yes they will be asked once more.`,
    ...preview.warnings.map((warning) => `Tell the user: ${warning}`),
  );
}

function describeOrder(order: OrderView): string {
  const isOver = order.status === 'DELIVERED' || order.status === 'CANCELLED';
  // The minutes are counted from the start. Asked again later, a model would still say "in 25 minutes".
  const due = new Date(Date.parse(order.placed_at) + order.eta_minutes * 60_000);
  return lines(
    `Order ${order.order_id}: ${order.status}. ${describeItems(order.items)} from ${asData(order.restaurant.name)}, ` +
      `${rupees(order.total)} in total, to ${asData(order.address, ADDRESS_LENGTH)}.`,
    `Placed at ${indiaTime(order.placed_at)}` +
      (isOver ? '.' : `, estimated ${order.eta_minutes} min, so at ${indiaTime(due)}.`) +
      (order.can_cancel ? ' Can still be cancelled.' : ''),
  );
}

function describeItems(items: { quantity: number; name: string }[]): string {
  return items.map((item) => `${item.quantity} x ${asData(item.name)}`).join(', ');
}

function describePlace(place: RestaurantView): string {
  const about = [asData(place.cuisine), `rated ${place.rating}`, `${place.distance_km} km`];
  if (!place.is_open) about.push('closed now');
  return `${place.restaurant_id} ${asData(place.name)} (${about.join(', ')})`;
}

function describeDish(dish: DishView): string {
  return (
    `${dish.dish_id} ${asData(dish.name)}: ${rupees(dish.price)}, ${dish.veg_type}, spice ${dish.spice_level}, ` +
    `${dish.eta_minutes} min, rated ${dish.rating}${describeAllergens(dish.allergens)}`
  );
}

function describeNames(names: string[]): string {
  return names.map((name) => asData(name)).join(', ');
}

function describeAllergens(names: string[]): string {
  return names.length > 0 ? `, has ${names.map(allergenLabel).join(' and ')}` : '';
}

export function indiaTime(when: Date | string): string {
  return new Date(when).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * A line for each part, and never more. The app's own sentences name dishes and restaurants too ("Removed X
 * from the cart"), so a name cannot start a line of its own that way either, or bring a tag along.
 */
function lines(...parts: unknown[]): string {
  return parts
    .filter(Boolean)
    .map((part) => asData(String(part), Infinity))
    .join('\n');
}
