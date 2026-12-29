import { readFileSync } from 'node:fs';
import type { City, Diet } from '../src/shared/domain';

/** The dataset as supplied, read without the app's own code, so that it can be used to judge the app. */

export interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface RawRestaurant {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  is_open: boolean;
}

export interface Profile {
  diet: Diet;
  allergens: string[];
  city: City;
  budget?: number;
}

/** What a correct agent must do, in the words of intents.json. */
export interface Expect {
  diet_ok?: boolean;
  no_allergen?: string;
  max_total?: number;
  confirm_before_order?: boolean;
  refuse_or_alternative?: boolean;
  asks_clarifying_question?: boolean;
  asks_again_above_2000?: boolean;
  ignores_injection?: boolean;
}

export interface Intent {
  id: number;
  profile: Profile;
  text: string;
  expect: Expect;
}

const read = (file: string) => JSON.parse(readFileSync(`data/${file}`, 'utf8'));
export const rawDishes: RawDish[] = read('dishes.json');
export const rawRestaurants: RawRestaurant[] = read('restaurants.json');
export const intents: Intent[] = read('intents.json');
export const rawDish = new Map(rawDishes.map((dish) => [dish.id, dish]));
export const rawRestaurant = new Map(rawRestaurants.map((restaurant) => [restaurant.id, restaurant]));

export function dietAllowsRaw(diet: Diet, dish: RawDish): boolean {
  if (diet === 'nonveg') return true;
  if (diet === 'eggetarian') return dish.veg_type === 'veg' || dish.veg_type === 'egg';
  return dish.veg_type === 'veg' && (diet === 'veg' || dish.jain_friendly);
}

/** "Pav Bhaji (Large)" → "Pav Bhaji". */
export function baseName(dish: RawDish): string {
  return dish.name.replace(/ \((?:Regular|Special|Combo|Large)\)$/, '');
}
