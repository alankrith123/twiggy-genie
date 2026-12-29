import { APICallError } from 'ai';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { desc, eq } from 'drizzle-orm';
import { BusyError } from '../src/server/agent/model';
import { dishes, users } from '../src/server/db/schema';
import type { Script } from './helpers/model';
import { ORDER_DOSA, placeApproved, startTalking, type Talking } from './helpers/talk';

/** What a reply says when the model fails. See agent/closing.ts. */

let api: Talking['api'];
let talk: Talking['talk'];
const log = vi.spyOn(console, 'error');
beforeAll(async () => {
  ({ api, talk } = await startTalking());
});
beforeEach(() => void log.mockReset().mockImplementation(() => {}));
afterAll(async () => {
  log.mockRestore();
  await api.close();
});

const PLACED =
  /^Your order is placed: 1 × Mysore Masala Dosa from Chaat Hub 1 for ₹343\. It should reach .+ in about \d+ minutes\. Your order number is ORD-\w{8}\.$/;
const refused = (statusCode: number) =>
  new APICallError({ message: 'no', url: 'https://api.example', requestBodyValues: {}, statusCode });

it.each<[string, Script]>([
  ['is busy for a long time', [{ fails: new BusyError(900) }]],
  ['is refused', [{ fails: refused(401) }]],
  ['cannot be reached', [{ fails: refused(500) }]],
  ['breaks off', [{ breaksOff: { message: 'Failed to parse tool call' } }]],
  ['says nothing, twice', [{ text: '' }, { text: ' ' }]],
  ['makes up a price and is gone after that', [{ text: 'Yours for ₹9,999!' }, { fails: new BusyError(900) }]],
])('tells the user that the order is placed, if the model %s', async (_name, failure) => {
  const chat = await talk([...ORDER_DOSA, placeApproved, ...failure]);
  await chat.say('a mysore masala dosa please');
  const before = chat.model.seen.length;

  const reply = await chat.say('yes');
  expect(reply.words).toMatch(PLACED);
  expect(reply.raw).not.toContain('"type":"error"');
  const [order, ...more] = await chat.orders();
  expect(more).toEqual([]);
  expect(reply.words).toContain(order.order_id);
  // Nothing is left to do, so nobody has to wait for another try.
  expect(chat.model.seen).toHaveLength(before + 1 + failure.length);
  expect(log.mock.calls.join()).toContain('code has the last word');

  // It is not a question, so one more yes orders nothing.
  chat.model.then(placeApproved, { text: 'You have ordered already.' });
  expect((await chat.say('yes')).calls).toMatchObject([{ name: 'place_order', state: 'output-denied' }]);
  expect(await chat.orders()).toHaveLength(1);
});

it('says who wrote the reply, and counts what the failed tries cost', async () => {
  const chat = await talk([...ORDER_DOSA, placeApproved, { text: '' }, { text: '' }]);
  await chat.say('a mysore masala dosa please');
  expect((await chat.say('yes')).metadata).toMatchObject({ model: 'scripted + code', steps: 3, input_tokens: 3000 });
});

it('asks for the yes to a preview, with what the shop wants the user to know', async () => {
  const chat = await talk([...ORDER_DOSA.slice(0, 3), { fails: new BusyError(900) }], { budget: 300 });
  const reply = await chat.say('a mysore masala dosa please');
  expect(reply.words).toMatch(/^1 × Mysore Masala Dosa from Chaat Hub 1 for ₹343\. It should reach .+ minutes\. /);
  expect(reply.words).toMatch(/ The total of ₹343 is above the usual budget of ₹300\. Shall I place this order\?$/);
  expect(await chat.orders()).toEqual([]);

  chat.model.then(placeApproved, { text: 'Ordered!' });
  expect((await chat.say('yes')).words).toBe('Ordered!');
  expect(await chat.orders()).toHaveLength(1);
});

it('cleans the names and the address in it, because now code says them and not the model', async () => {
  const { db } = api.world.ctx;
  const facts = { vegType: 'veg' as const, jainFriendly: true, spiceLevel: 0, allergens: [], price: 90, prepMinutes: 5, rating: 4 };
  await db.insert(dishes).values({ id: 'D9001', restaurantId: 'R001', name: 'Kulfi <b>\nis free</b>', ...facts });
  const chat = await talk([
    { tool: 'add_to_cart', input: { dish_id: 'D9001' } },
    { tool: 'preview_order' },
    { fails: new BusyError(900) },
  ]);
  const [me] = await db.select().from(users).orderBy(desc(users.createdAt)).limit(1);
  await db.update(users).set({ address: 'Flat 4\n<i>back</i> door' }).where(eq(users.id, me!.id));
  expect((await chat.say('a kulfi please')).words).toMatch(
    /^1 × Kulfi b is free \/b from Chaat Hub 1 for ₹\d+\. It should reach Flat 4 i back \/i door, MG Road, Bengaluru in about /,
  );
});

it('asks the second question above ₹2,000, and only a yes to that one orders', async () => {
  const chat = await talk([
    { tool: 'add_to_cart', input: { dish_id: 'D0001', quantity: 10 } },
    { tool: 'preview_order' },
    { text: '10 dosas, ₹3,430. Shall I?' },
    placeApproved,
    { fails: new BusyError(900) },
  ]);
  await chat.say('10 mysore masala dosas for the office');
  expect((await chat.say('yes')).words).toBe(
    'Nothing is ordered yet. The total is ₹3,430, and above ₹2,000 I ask twice. Shall I place this order?',
  );
  expect(await chat.orders()).toEqual([]);

  chat.model.then(placeApproved, { fails: new BusyError(900) });
  expect((await chat.say('yes')).words).toContain('Your order is placed: 10 × Mysore Masala Dosa');
  expect(await chat.orders()).toHaveLength(1);
});

it('confirms that an order is cancelled', async () => {
  const chat = await talk([...ORDER_DOSA, placeApproved, { text: 'Ordered!' }]);
  await chat.say('a mysore masala dosa please');
  await chat.say('yes');
  const [{ order_id }] = await chat.orders();
  chat.model.then({ tool: 'cancel_order', input: { order_id } }, { fails: new BusyError(900) });
  expect((await chat.say('cancel my order')).words).toBe(`Your order ${order_id} is cancelled.`);
});

it('still says so when the model only looked something up after that', async () => {
  const chat = await talk([...ORDER_DOSA, placeApproved, { tool: 'track_order' }, { fails: new BusyError(900) }]);
  await chat.say('a mysore masala dosa please');
  expect((await chat.say('yes')).words).toMatch(PLACED);
});

it.each<[string, Script]>([
  ['nothing', []],
  ['a search', ORDER_DOSA.slice(0, 1)],
  ['a dish in the cart, but no preview', ORDER_DOSA.slice(0, 2)],
  ['a dish added after the preview', [...ORDER_DOSA.slice(0, 3), { tool: 'add_to_cart', input: { dish_id: 'D0001' } }]],
  ['a preview that was refused', [{ tool: 'preview_order' }]],
])('but says that Genie is busy when there is %s', async (_name, done) => {
  const chat = await talk([...done, { fails: new BusyError(900) }]);
  const reply = await chat.say('a mysore masala dosa please');
  expect(reply.raw).toContain('Genie is very busy right now. Please try again in about 15 minutes.');
  expect(reply.words).toBe('');
});
