import { AREAS } from '../../shared/areas';
import {
  ALLERGENS,
  CITIES,
  DEFAULT_BUDGET,
  DIETS,
  allergenLabel,
  isTrackedAllergen,
  type City,
  type Diet,
} from '../../shared/domain';
import type { ProfileInput } from '../../shared/schemas';

export const EMPTY_PROFILE: ProfileInput = {
  diet: 'veg',
  allergens: [],
  budget: DEFAULT_BUDGET,
  city: 'Bengaluru',
  area: AREAS.Bengaluru[0].name,
  address: '',
};

const DIET_CHOICES: Record<Diet, { label: string; hint: string }> = {
  veg: { label: 'Vegetarian', hint: 'No egg, no meat' },
  jain: { label: 'Jain', hint: 'No onion, garlic or roots' },
  eggetarian: { label: 'Eggetarian', hint: 'Vegetarian plus egg' },
  nonveg: { label: 'Non-veg', hint: 'Everything' },
};

/** Diet, allergies, budget and address. Used when signing up and when editing the profile. */
export function ProfileFields({ value, onChange }: { value: ProfileInput; onChange(value: ProfileInput): void }) {
  const set = (change: Partial<ProfileInput>) => onChange({ ...value, ...change });
  const other = value.allergens.filter((name) => !isTrackedAllergen(name));
  const tracked = value.allergens.filter(isTrackedAllergen);

  return (
    <>
      <fieldset>
        <legend>What do you eat?</legend>
        <div className="choices">
          {DIETS.map((diet) => (
            <label key={diet} className="choice">
              <input type="radio" name="diet" checked={value.diet === diet} onChange={() => set({ diet })} />
              <span>
                <b>{DIET_CHOICES[diet].label}</b>
                <small>{DIET_CHOICES[diet].hint}</small>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>Any allergies?</legend>
        <div className="chips">
          {ALLERGENS.map((name) => (
            <label key={name} className="chip">
              <input
                type="checkbox"
                checked={value.allergens.includes(name)}
                onChange={(event) =>
                  set({
                    allergens: event.target.checked
                      ? [...value.allergens, name]
                      : value.allergens.filter((other) => other !== name),
                  })
                }
              />
              <span>{allergenLabel(name)}</span>
            </label>
          ))}
        </div>
        <label className="field">
          <span>Something else</span>
          <input
            type="text"
            placeholder="for example sesame, fish"
            maxLength={100}
            defaultValue={other.join(', ')}
            onBlur={(event) =>
              set({ allergens: [...tracked, ...event.target.value.split(',').map((part) => part.trim()).filter(Boolean)] })
            }
          />
          <small>Restaurants do not list these, so Genie can only go by the dish name.</small>
        </label>
      </fieldset>

      <div className="row">
        <label className="field">
          <span>City</span>
          <select
            value={value.city}
            onChange={(event) => {
              const city = event.target.value as City;
              set({ city, area: AREAS[city][0].name });
            }}
          >
            {CITIES.map((city) => (
              <option key={city}>{city}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Area</span>
          <select value={value.area} onChange={(event) => set({ area: event.target.value })}>
            {AREAS[value.city].map((area) => (
              <option key={area.name}>{area.name}</option>
            ))}
          </select>
        </label>
      </div>

      <label className="field">
        <span>Flat, building, street</span>
        <input
          type="text"
          autoComplete="street-address"
          maxLength={200}
          value={value.address}
          onChange={(event) => set({ address: event.target.value })}
        />
      </label>

      <label className="field">
        <span>Usual budget for an order, in ₹</span>
        <input
          type="number"
          min={50}
          max={100000}
          step={10}
          required
          value={Number.isNaN(value.budget) ? '' : value.budget}
          onChange={(event) => set({ budget: event.target.valueAsNumber })}
        />
      </label>
    </>
  );
}
