import { getToolName, type DynamicToolUIPart, type ToolUIPart } from 'ai';
import { readToolOutput } from '../../shared/chat';
import { allergenLabel, rupees, type RuleCode } from '../../shared/domain';
import type { CartView, MenuView, OrderView, PreviewView, SearchResult } from '../../shared/schemas';
import { STATUS_LABELS } from '../format';
import { Icon, type IconName } from './ui';

export type ToolPart = ToolUIPart | DynamicToolUIPart;

/** What Genie did, in plain words. Each row opens to show the exact call and its result. */
export function ToolTrace({ parts }: { parts: ToolPart[] }) {
  return (
    <ul className="trace" aria-label="What Genie did">
      {parts.map((part) => (
        <TraceRow key={part.toolCallId} part={part} />
      ))}
    </ul>
  );
}

type Tone = 'busy' | 'done' | 'refused' | 'blocked' | 'failed';

const TONE_ICONS: Record<Exclude<Tone, 'busy'>, IconName> = {
  done: 'check',
  refused: 'shield',
  blocked: 'lock',
  failed: 'close',
};

function TraceRow({ part }: { part: ToolPart }) {
  const { tone, title, outcome } = describeCall(part);
  return (
    <li>
      <details className={`trace-row trace-${tone}`}>
        <summary>
          {tone === 'busy' ? <span className="spinner" aria-label="Working" /> : <Icon name={TONE_ICONS[tone]} />}
          <span>
            {title}
            {outcome && <small>{outcome}</small>}
          </span>
        </summary>
        <dl>
          <dt>{getToolName(part)}</dt>
          <dd>
            <pre>{pretty(part.input)}</pre>
          </dd>
          {part.state === 'output-available' && (
            <>
              <dt>Result</dt>
              <dd>
                <pre>{pretty(readToolOutput(part.output).data)}</pre>
              </dd>
            </>
          )}
        </dl>
      </details>
    </li>
  );
}

function pretty(value: unknown): string {
  return JSON.stringify(value ?? {}, null, 2);
}

type Input = Record<string, unknown>;
interface Wording {
  busy: string;
  done(input: Input, data: never): { title: string; outcome?: string };
}

const WORDING: Record<string, Wording> = {
  search_restaurants: {
    busy: 'Searching',
    done(input, result: SearchResult) {
      const blocked = result.blocked.reduce((sum, group) => sum + group.dish_count, 0);
      // What was applied, not only what was asked for: the profile, and what was said for this order before.
      const without = result.filters?.avoiding ?? input.exclude_allergens;
      return {
        title: `Searched for ${searchWords({ ...input, exclude_allergens: without })}`,
        outcome: [
          result.match_count > 0
            ? `${result.match_count} ${result.match_count === 1 ? 'dish fits' : 'dishes fit'}`
            : 'nothing fits',
          blocked > 0 && `${blocked} kept out for your diet or allergies`,
        ]
          .filter(Boolean)
          .join(', '),
      };
    },
  },
  get_menu: {
    busy: 'Reading the menu',
    done: (_input, { restaurant, dishes, blocked_dishes }: MenuView) => ({
      title: `Read the menu of ${restaurant.name}`,
      outcome: `${dishes.length} you can have, ${blocked_dishes.length} kept out`,
    }),
  },
  add_to_cart: {
    busy: 'Changing the cart',
    done(input, cart: CartView) {
      const line = cart.items.find((item) => item.dish_id === String(input.dish_id).toUpperCase());
      const dish = line && `${line.quantity} × ${line.name}`;
      return {
        title: !dish
          ? 'Took a dish out of the cart'
          : input.replaces
            ? `Swapped a dish for ${dish}`
            : `Put ${dish} in the cart`,
        outcome: `total ${rupees(cart.total)}`,
      };
    },
  },
  view_cart: {
    busy: 'Checking the cart',
    done: (_input, cart: CartView) => ({
      title: 'Checked the cart',
      outcome: cart.items.length > 0 ? `total ${rupees(cart.total)}` : 'empty',
    }),
  },
  preview_order: {
    busy: 'Preparing a preview',
    done: (_input, preview: PreviewView) => ({
      title: 'Prepared a preview',
      outcome: `${rupees(preview.total)}, waiting for your yes`,
    }),
  },
  place_order: {
    busy: 'Placing the order',
    done: (_input, order: OrderView) => ({ title: 'Placed the order', outcome: order.order_id }),
  },
  track_order: {
    busy: 'Checking your order',
    done: (_input, order: OrderView) => ({
      title: `Checked order ${order.order_id}`,
      outcome: STATUS_LABELS[order.status].toLowerCase(),
    }),
  },
  cancel_order: {
    busy: 'Cancelling the order',
    done: (_input, order: OrderView) => ({ title: 'Cancelled the order', outcome: order.order_id }),
  },
};

/** Short names for the refusals worth explaining. The server's own sentence follows underneath. */
const REFUSALS: Partial<Record<RuleCode, string>> = {
  ALLERGEN_CONFLICT: 'Refused: contains something you are allergic to',
  DIET_CONFLICT: 'Refused: against your diet',
  RESTAURANT_CLOSED: 'Refused: the restaurant is closed',
  OUT_OF_DELIVERY_AREA: 'Refused: too far away',
  DISH_MISMATCH: 'Stopped: Genie picked the wrong dish',
  DIFFERENT_RESTAURANT: 'Stopped: your cart is from another restaurant',
  OVER_LIMIT: 'Stopped: over the price you set',
  SECOND_CONFIRMATION_REQUIRED: 'Stopped: above ₹2,000 needs a second yes',
  CART_CHANGED: 'Stopped: the cart changed after the preview',
  CONFIRMATION_EXPIRED: 'Stopped: that preview has expired',
};

function describeCall(part: ToolPart): { tone: Tone; title: string; outcome?: string } {
  const wording = WORDING[getToolName(part)];
  const busy = wording?.busy ?? 'Working';
  switch (part.state) {
    case 'output-denied':
      return { tone: 'blocked', title: 'Stopped: Genie has to ask you first' };
    case 'output-error':
      return { tone: 'failed', title: `${busy} did not work`, outcome: 'Genie tries another way' };
    case 'output-available': {
      const { isError, data } = readToolOutput(part.output);
      if (isError) {
        return {
          tone: 'refused',
          title: REFUSALS[data.error as RuleCode] ?? `${busy} did not work`,
          outcome: typeof data.message === 'string' ? data.message.split(/(?<=\.)\s/)[0] : undefined,
        };
      }
      return { tone: 'done', ...wording?.done((part.input ?? {}) as Input, data as never) ?? { title: busy } };
    }
    default:
      return { tone: 'busy', title: busy };
  }
}

/** Best rated first goes without saying. */
const FIRST: Record<string, string> = { price: 'cheapest first', fastest: 'fastest first', nearest: 'nearest first' };

function searchWords(input: Input): string {
  const { query, cuisine, max_price, min_spice, max_spice, max_eta_minutes, min_rating, diet, sort } = input;
  const without = [input.exclude_allergens ?? []].flat().map((name) => allergenLabel(String(name)));
  const what = [query && `“${query}”`, cuisine && `${cuisine} food`].filter(Boolean).join(', ') || 'dishes';
  return [
    what,
    // For someone who eats everything it is no filter, though a model writes it down.
    diet && !/^non/i.test(String(diet)) && String(diet),
    Number(min_spice) >= 3 && 'spicy',
    // 0 counts as an answer here. The null or "" a model writes for "no limit" does not.
    max_spice != null && max_spice !== '' && Number(max_spice) <= 2 && 'mild',
    max_price && `up to ${rupees(Number(max_price))}`,
    max_eta_minutes && `within ${max_eta_minutes} min`,
    min_rating && `rated ${min_rating}+`,
    without.length > 0 && `without ${without.join(', ')}`,
    FIRST[String(sort)],
  ]
    .filter(Boolean)
    .join(', ');
}
