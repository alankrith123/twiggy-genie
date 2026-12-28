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

/**
 * Tool results as our own model reads them: a line for each dish instead of JSON. Every later step of a
 * turn sends the results so far again, and a free plan counts each word, so long results make people wait.
 * Only the model's copy is short. The page, the database and outside assistants keep the full result.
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
  place_order: reader(OrderView, describeOrder),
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
      `Not for this user: ${found.blocked.map((group) => `${group.examples.join(', ')} ${group.reason}`).join('; ')}.`,
    found.alternatives.length > 0 && 'Closest dishes this user can have, and how each differs:',
    ...found.alternatives.map(
      (dish) => `${describeDish(dish)}, from ${dish.restaurant_id} ${dish.restaurant_name}. ${dish.differs.join(', ')}`,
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
    `${describePlace(restaurant)}, ${restaurant.distance_km} km away, open ${restaurant.open_hours}.`,
    note,
    ...best.map(describeDish),
    more > 0 && `${more} more. To see others, use query, max_price or a spice limit.`,
    ...reasons.map((reason) => {
      const names = blocked.filter((dish) => dish.reason === reason).map((dish) => dish.name);
      return `Not for this user: ${[...new Set(names)].join(', ')} ${reason}.`;
    }),
  );
}

export function describeCart(cart: CartView): string {
  if (cart.items.length === 0) return 'The cart is empty.';
  return lines(
    `Cart from ${cart.restaurant?.restaurant_id} ${cart.restaurant?.name}: total ${rupees(cart.total)}, ${cart.eta_minutes} min.`,
    ...cart.items.map(
      (item) =>
        `${item.quantity} x ${item.dish_id} ${item.name}: ${rupees(item.unit_price)} each, ${item.veg_type}, ` +
        `spice ${item.spice_level}${describeAllergens(item.allergens)}`,
    ),
    // Not "tell the user": in the middle of a swap that made a model stop half way.
    ...cart.warnings.map((warning) => `Note: ${warning}`),
  );
}

/**
 * Worded so that it does no harm if the model repeats it as it is: no ids. The confirmation id is left
 * out too. The model gets it in <context>, once the user has said yes.
 */
function describePreview(preview: PreviewView): string {
  return lines(
    'Nothing is ordered yet. Tell the user about this preview, ask, and stop.',
    `${describeItems(preview.items)} from ${preview.restaurant?.name}, ${rupees(preview.total)} in total, ` +
      `to ${preview.address} in about ${preview.eta_minutes} minutes.`,
    preview.needs_second_confirmation &&
      `Above ${rupees(SECOND_CONFIRMATION_ABOVE)}, so after a yes they will be asked once more.`,
    ...preview.warnings.map((warning) => `Tell the user: ${warning}`),
  );
}

function describeOrder(order: OrderView): string {
  return lines(
    `Order ${order.order_id}: ${order.status}. ${describeItems(order.items)} from ${order.restaurant.name}, ` +
      `${rupees(order.total)} in total, to ${order.address}.`,
    `Placed at ${indiaTime(order.placed_at)}, estimated ${order.eta_minutes} min.${order.can_cancel ? ' Can still be cancelled.' : ''}`,
  );
}

function describeItems(items: { quantity: number; name: string }[]): string {
  return items.map((item) => `${item.quantity} x ${item.name}`).join(', ');
}

function describePlace(place: RestaurantView): string {
  return `${place.restaurant_id} ${place.name} (${place.cuisine}, rated ${place.rating}${place.is_open ? '' : ', closed now'})`;
}

function describeDish(dish: DishView): string {
  return (
    `${dish.dish_id} ${dish.name}: ${rupees(dish.price)}, ${dish.veg_type}, spice ${dish.spice_level}, ` +
    `${dish.eta_minutes} min, rated ${dish.rating}${describeAllergens(dish.allergens)}`
  );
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

function lines(...parts: unknown[]): string {
  return parts.filter(Boolean).join('\n');
}
