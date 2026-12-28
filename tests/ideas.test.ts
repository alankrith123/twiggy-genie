import { describe, expect, it } from 'vitest';
import { rawDishes, rawRestaurant } from '../evals/dataset';
import { CITIES, DEFAULT_BUDGET } from '../src/shared/domain';
import { LOCAL_DISH, ideasFor } from '../src/web/ideas';

describe('ideas on the start page', () => {
  it.each(CITIES)('names a dish that is easy to get in %s, also as a vegetarian who avoids peanuts', (city) => {
    const places = rawDishes
      .filter((dish) => dish.name.toLowerCase().startsWith(LOCAL_DISH[city].toLowerCase()))
      .filter((dish) => dish.veg_type === 'veg' && !dish.allergens.includes('peanut') && dish.price <= DEFAULT_BUDGET)
      .map((dish) => rawRestaurant.get(dish.restaurant_id)!)
      .filter((restaurant) => restaurant.city === city && restaurant.is_open && restaurant.rating >= 4);
    expect(new Set(places).size).toBeGreaterThanOrEqual(2);
  });

  it('changes with the time of day, and always has three different ones', () => {
    const day = Array.from({ length: 24 }, (_, hour) => ideasFor(hour, 'Pune'));
    for (const { ideas } of day) expect(new Set(ideas).size).toBe(3);
    expect([2, 8, 13, 17, 20].map((hour) => day[hour]!.title)).toEqual([
      'Ideas for a late night',
      'Ideas for breakfast',
      'Ideas for lunch',
      'Ideas for the evening',
      'Ideas for dinner',
    ]);
  });
});
