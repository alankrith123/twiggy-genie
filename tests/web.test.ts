import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GenieMessage } from '../src/shared/chat';
import { isClearYes, pendingConfirmation } from '../src/shared/consent';
import { GIVE_UP_AFTER_MS, api, messageOf } from '../src/web/api';
import { ProfileInput, type CartView, type OrderView, type PreviewView } from '../src/shared/schemas';
import { GUEST } from '../src/web/components/AuthScreen';
import { Message } from '../src/web/components/Message';
import { CartPanel } from '../src/web/components/CartPanel';
import { YES, YES_AGAIN } from '../src/web/components/PreviewCard';
import { RichText, usualIdea } from '../src/web/format';
import { whileInUse } from '../src/web/whileInUse';

const cart: CartView = {
  restaurant: { restaurant_id: 'R001', name: 'Chaat Hub 1' },
  items: [
    {
      dish_id: 'D0001',
      name: 'Mysore Masala Dosa',
      quantity: 2,
      unit_price: 343,
      line_total: 686,
      veg_type: 'veg',
      spice_level: 4,
      allergens: [],
    },
  ],
  total: 686,
  eta_minutes: 31,
  avoiding: ['peanut'],
  diet: 'veg',
  warnings: [],
};
const preview: PreviewView = {
  ...cart,
  confirmation_id: 'conf_1',
  expires_at: new Date(Date.now() + 600_000).toISOString(),
  address: 'MG Road, Bengaluru',
  needs_second_confirmation: false,
  next_step: '',
};
const order: OrderView = {
  order_id: 'ORD-1',
  status: 'PLACED',
  restaurant: cart.restaurant!,
  items: cart.items,
  total: 686,
  address: 'MG Road',
  eta_minutes: 31,
  placed_at: preview.expires_at,
  timeline: [{ status: 'PLACED', at: preview.expires_at }],
  can_cancel: true,
};

const succeeded = (data: object) => ({ structuredContent: data });
const refused = (data: object) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify(data) }] });

function call(toolName: string, output: unknown, input: object = {}) {
  return { type: 'dynamic-tool', toolName, toolCallId: toolName, state: 'output-available', input, output };
}

function show(parts: object[], { now = cart, orders = [] }: { now?: CartView; orders?: OrderView[] | null } = {}): string {
  const message = { id: 'm', role: 'assistant', parts } as GenieMessage;
  const pending = pendingConfirmation([message]);
  return renderToStaticMarkup(createElement(Message, { message, pending, cart: now, orders, onSay: () => {} }));
}

it('shows no gap for a reply that failed before it said anything', () => {
  expect(show([])).toBe('');
  expect(show([{ type: 'step-start' }])).toBe('');
});

it('calls a dish free of something only if the dish data says so', () => {
  // "Listed as free of tomato" stood right next to "Dish data does not cover tomato".
  const card = (avoiding: string[]) => show([call('preview_order', succeeded({ ...preview, avoiding }))]);
  expect(card(['shellfish', 'tree_nut', 'tomato'])).toContain('Listed as free of shellfish, tree nut<');
  expect(card(['tomato'])).not.toContain('Listed as free of');
});

it('lets a visitor in as the example on the start page', () => {
  expect(ProfileInput.parse(GUEST)).toEqual(GUEST);
  expect(GUEST).toMatchObject({ diet: 'veg', allergens: ['peanut'], budget: 500, city: 'Bengaluru' });
});

describe('the yes button', () => {
  it('says something the server accepts as a yes', () => {
    expect([YES, YES_AGAIN].map(isClearYes)).toEqual([true, true]);
  });

  it('is there while the preview can be answered', () => {
    expect(show([call('preview_order', succeeded(preview))])).toContain(`>${YES}</button>`);
  });

  it('is gone once the cart, the time or the conversation has moved on', () => {
    const more: CartView = { ...cart, items: [{ ...cart.items[0]!, quantity: 3 }] };
    expect(show([call('preview_order', succeeded(preview))], { now: more })).toContain('Your cart has changed since.');

    const late = { ...preview, expires_at: new Date(Date.now() - 1000).toISOString() };
    expect(show([call('preview_order', succeeded(late))])).toContain('This preview has expired.');

    const changedLater = [call('preview_order', succeeded(preview)), call('add_to_cart', succeeded(more))];
    for (const html of [
      show([call('preview_order', succeeded(preview))], { now: more }),
      show([call('preview_order', succeeded(late))]),
      show(changedLater),
    ]) {
      expect(html).not.toContain(YES);
    }
  });

  it('is asked for twice above ₹2,000', () => {
    const html = show([
      call(
        'place_order',
        refused({
          error: 'SECOND_CONFIRMATION_REQUIRED',
          message: 'Nothing is ordered yet. The total is ₹3,681.',
          confirmation_id: 'conf_2',
          expires_at: preview.expires_at,
          total: 3681,
        }),
      ),
    ]);
    expect(html).toContain('Nothing is ordered yet');
    expect(html).toContain('>Yes, order for ₹3,681</button>');
  });
});

describe('the tool trace', () => {
  it('says what was done, in words', () => {
    const html = show([
      call(
        'search_restaurants',
        succeeded({ match_count: 12, blocked: [{ reason: 'contains peanut', dish_count: 3, examples: [] }] }),
        { query: 'dosa', max_price: 300, min_spice: 3, exclude_allergens: ['tree_nut'] },
      ),
    ]);
    expect(html).toContain('Searched for “dosa”, spicy, up to ₹300, without tree nut');
    expect(html).toContain('12 dishes fit, 3 kept out for your diet or allergies');
  });

  it('names every allergen that was kept out, and what comes first', () => {
    const filters = { avoiding: ['shellfish', 'peanut'] };
    const html = show([
      call('search_restaurants', succeeded({ match_count: 70, blocked: [], filters }), { exclude_allergens: ['shellfish'], sort: 'nearest' }),
    ]);
    expect(html).toContain('Searched for dishes, without shellfish, peanut, nearest first<');
  });

  it('leaves out a filter the model sent empty', () => {
    const titleFor = (input: object) =>
      show([call('search_restaurants', succeeded({ match_count: 1, blocked: [] }), input)]);
    expect(titleFor({ min_spice: 3, max_spice: null, max_price: null })).toContain('Searched for dishes, spicy<');
    expect(titleFor({ min_spice: '', max_spice: '' })).toContain('Searched for dishes<');
    expect(titleFor({ max_spice: 0 })).toContain('Searched for dishes, mild<');
    expect(titleFor({ diet: 'nonveg' })).toContain('Searched for dishes<');
    expect(titleFor({ diet: 'vegetarian' })).toContain('Searched for dishes, vegetarian<');
  });

  it('calls a swap a swap', () => {
    const titleFor = (input: object) => show([call('add_to_cart', succeeded(cart), { dish_id: 'd0001', ...input })]);
    expect(titleFor({ replaces: 'D0002' })).toContain('Swapped a dish for 2 × Mysore Masala Dosa');
    expect(titleFor({ replaces: null })).toContain('Put 2 × Mysore Masala Dosa in the cart');
  });

  it('shows what the rules stopped', () => {
    const allergic = show([
      call('add_to_cart', refused({ error: 'ALLERGEN_CONFLICT', message: 'Lemon Rice contains peanut (allergy). Offer.' })),
    ]);
    expect(allergic).toContain('Refused: contains something you are allergic to');
    expect(allergic).toContain('Lemon Rice contains peanut (allergy).');

    const message = 'The name says Chole Bhature (Combo), but the id is that of Rasmalai (Large). Nothing was changed.';
    const mixedUp = show([call('add_to_cart', refused({ error: 'DISH_MISMATCH', message }))]);
    expect(mixedUp).toContain('Stopped: Genie picked the wrong dish');
    // Under the title, only the first sentence: the rest is for the assistant.
    expect(mixedUp).toContain('<small>The name says Chole Bhature (Combo), but the id is that of Rasmalai (Large).</small>');

    const tooSoon = show([{ ...call('place_order', undefined), state: 'output-denied' }]);
    expect(tooSoon).toContain('Stopped: Genie has to ask you first');
  });
});

describe('an order in the chat', () => {
  it('is the live order, not the one from when the message was written', () => {
    const parts = [call('place_order', succeeded(order))];
    expect(show(parts)).toContain('role="status">Placed<');
    // After a reload the message is there first. Its "Placed" may be long out of date.
    expect(show(parts, { orders: null })).not.toMatch(/Placed<|Cancel order/);
    const later = show(parts, { orders: [{ ...order, status: 'OUT_FOR_DELIVERY', can_cancel: false }] });
    expect(later).toContain('role="status">On the way<');
    expect(later).not.toContain('Cancel order');
  });

  it('says that time is sped up, while it is on its way', () => {
    const card = (status: OrderView['status']) => show([call('track_order', succeeded({ ...order, status }))]);
    expect(card('PREPARING')).toContain('Sped up for this demo');
    expect(card('DELIVERED')).not.toContain('Sped up');
    expect(card('CANCELLED')).not.toContain('Sped up');
  });
});

it('offers to order the same as before', () => {
  const usual = { times: 1, last: true, restaurant: cart.restaurant!, items: cart.items };
  expect(usualIdea(usual)).toBe('The same as last time: 2 × Mysore Masala Dosa from Chaat Hub 1');
  expect(usualIdea({ ...usual, times: 2 })).toBe('My usual: 2 × Mysore Masala Dosa from Chaat Hub 1');
  // What they had last is from a place that is closed now, for example.
  expect(usualIdea({ ...usual, last: false })).toBe('Once more: 2 × Mysore Masala Dosa from Chaat Hub 1');
});

describe('a limit that came with one order', () => {
  const emptied: CartView = { ...cart, restaurant: null, items: [], total: 0, eta_minutes: null };
  const panel = (now: CartView, me: { diet: CartView['diet']; allergens: string[] }) =>
    renderToStaticMarkup(
      createElement(CartPanel, {
        shop: { cart: now, orders: [], failed: false, setCart: () => {}, reload: () => {} },
        me,
        busy: false,
        open: true,
        onClose: () => {},
        onSay: () => {},
      }),
    );

  it('says what the cart keeps to, in words that are true for people who eat meat', () => {
    vi.stubGlobal('sessionStorage', { getItem: () => null });
    const line = (now: Partial<CartView>) => /class="safe">.*?<\/svg> ([^<]+)</.exec(panel({ ...cart, ...now }, { diet: now.diet!, allergens: [] }))?.[1];
    expect(line({ diet: 'veg', avoiding: ['peanut'] })).toBe('Only vegetarian, nothing listed with peanut');
    // The live site said "Only non-vegetarian", next to a rasmalai.
    expect(line({ diet: 'nonveg', avoiding: ['shellfish', 'peanut'] })).toBe('Nothing listed with shellfish or peanut');
    expect(line({ diet: 'nonveg', avoiding: [] })).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('can be lifted by the user, also when nothing is left in the cart', () => {
    vi.stubGlobal('sessionStorage', { getItem: () => null });
    // The profile allows meat. "A veg meal today" came with an order, and the dish has been taken out since.
    const lifted = panel(emptied, { diet: 'nonveg', allergens: ['peanut'] });
    expect(lifted).toContain('Stricter than your profile, for this order only.');
    expect(lifted).toContain('>Lift it</button>');
    const withDish = panel({ ...cart, avoiding: ['peanut', 'milk'] }, { diet: 'veg', allergens: ['peanut'] });
    expect(withDish).toContain('>Empty the cart to lift it</button>');
    vi.unstubAllGlobals();
  });

  it('is not offered when the cart only follows the profile', () => {
    vi.stubGlobal('sessionStorage', { getItem: () => null });
    for (const now of [cart, emptied]) {
      expect(panel(now, { diet: 'veg', allergens: ['peanut'] })).not.toContain('Stricter than your profile');
    }
    vi.unstubAllGlobals();
  });
});

describe('text from Genie', () => {
  const html = (text: string) => renderToStaticMarkup(createElement(RichText, { text }));

  it('keeps paragraphs, bullets and bold', () => {
    expect(html('Two ideas:\n- **Dosa**, ₹120\n- Idli\n\nWhich one?')).toBe(
      '<p>Two ideas:</p><ul><li><b>Dosa</b>, ₹120</li><li>Idli</li></ul><p>Which one?</p>',
    );
  });

  it('is bold from the first word, while the rest is still on its way', () => {
    expect(html('Try the **')).not.toContain('*');
    expect(html('Try the **Paneer')).toBe('<p>Try the <b>Paneer</b></p>');
    expect(html('Try the **Paneer Biryani** or')).toBe('<p>Try the <b>Paneer Biryani</b> or</p>');
  });

  it('puts normal spaces and hyphens where the model writes special ones', () => {
    expect(html('Total\u202f₹272, in 20\u202fmin')).toBe('<p>Total ₹272, in 20 min</p>');
    expect(html('Order ORD\u2011RBQGQ6U4')).toBe('<p>Order ORD-RBQGQ6U4</p>');
  });

  it('never turns text into markup', () => {
    const out = html('**<img src=x onerror=alert(1)>** [click](javascript:alert(1))');
    expect(out).not.toMatch(/<(?:img|a)\b/);
    expect(out).toContain('&lt;img');
  });
});

describe('a request from the page', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('gives up when the server does not answer in time, and says what to do', async () => {
    const never = vi.fn(
      (_url: string, { signal }: RequestInit) =>
        new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason))),
    );
    vi.stubGlobal('fetch', never);
    const timer = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal);

    const answer = api.cart().catch(messageOf);
    expect(timeout).toHaveBeenCalledWith(GIVE_UP_AFTER_MS);
    timer.abort(new DOMException('Too slow', 'TimeoutError'));
    expect(await answer).toBe('Twiggy is taking too long to answer. Please try again.');
    timeout.mockRestore();
  });
});

describe('the live connection', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is open only while someone is using the page, so an old tab does not use up the free hours', () => {
    vi.useFakeTimers();
    const page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal('document', page);
    const log: string[] = [];
    const leave = whileInUse(
      () => log.push('open'),
      () => log.push('close'),
    );
    const hide = (hidden: boolean) => {
      page.hidden = hidden;
      page.dispatchEvent(new Event('visibilitychange'));
    };

    hide(true);
    hide(false);
    expect(log).toEqual(['open', 'close', 'open']);

    vi.advanceTimersByTime(9 * 60_000);
    page.dispatchEvent(new Event('keydown'));
    vi.advanceTimersByTime(9 * 60_000);
    expect(log).toHaveLength(3);
    vi.advanceTimersByTime(60_000);
    expect(log.at(-1)).toBe('close');
    page.dispatchEvent(new Event('pointerdown'));
    expect(log.at(-1)).toBe('open');

    leave();
    page.dispatchEvent(new Event('keydown'));
    expect(log).toEqual(['open', 'close', 'open', 'close', 'open', 'close']);
  });
});
