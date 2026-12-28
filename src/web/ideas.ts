import type { City } from '../shared/domain';

/** A dish that several well rated places in the city sell. A test checks this against the dataset. */
export const LOCAL_DISH: Record<City, string> = {
  Bengaluru: 'Masala dosa',
  Mumbai: 'Pav bhaji',
  Delhi: 'Chole bhature',
  Hyderabad: 'Veg dum biryani',
  Chennai: 'Idli sambar',
  Pune: 'Pav bhaji',
};

/**
 * What the start page suggests at this time of day. Nobody should start with "nothing found", so an idea
 * names a dish only if this city has it. The others name a price, a time or a taste.
 */
export function ideasFor(hour: number, city: City): { title: string; ideas: string[] } {
  const dish = LOCAL_DISH[city];
  const pick = (time: string, ...ideas: string[]) => ({
    title: `Ideas for ${time}`,
    ideas: [...ideas, 'Something spicy under ₹300 in 30 minutes'],
  });
  if (hour >= 5 && hour < 11) return pick('breakfast', 'A light breakfast, not spicy', `${dish} from somewhere good`);
  if (hour >= 11 && hour < 16) return pick('lunch', 'A filling lunch under ₹250', 'Kuch halka chahiye, teekha nahi');
  if (hour >= 16 && hour < 19) return pick('the evening', 'A quick evening snack', `${dish}, as fast as possible`);
  if (hour >= 19 && hour < 23) return pick('dinner', 'Dinner for two under ₹800', `${dish} from a top rated place`);
  return pick('a late night', 'Something small, as fast as possible', `${dish}, please`);
}
