import { desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { users } from '../src/server/db/schema';
import { ORDER_DOSA, placeApproved, startTalking, type Talking } from './helpers/talk';
import { pick } from './helpers/world';

/** Which steps of a model are thrown away, so that it tries once more. See agent/check.ts. */

let api: Talking['api'];
let talk: Talking['talk'];
beforeAll(async () => {
  ({ api, talk } = await startTalking());
});
afterAll(() => api.close());

it('cannot name a price that is in nothing it was given', async () => {
  const chat = await talk(
    [
      { text: 'No prawn curry with your allergy. How about a chicken curry (₹240) or a veg biryani (₹1,180)?' },
      { tool: 'search_restaurants', input: { query: 'prawn curry' } },
      { text: 'Prawn curry has shellfish in it.' },
    ],
    { city: 'Chennai', allergens: ['shellfish'] },
  );
  const reply = await chat.say('I want prawn curry');
  expect(reply.words).toBe('Prawn curry has shellfish in it.');
  expect(reply.raw).not.toContain('chicken curry');
  // ₹240 is in Genie's own instructions, as an example.
  expect(chat.model.seen[1]!.prompt).toContain('it named ₹240, ₹1,180, which is in nothing you were given.');
  // Models have made up dishes twice in a row. With none in sight, it has to look first.
  expect(chat.model.seen[1]!.toolChoice).toBe('required');
  // The thrown away try is counted too: it took time and tokens.
  expect(reply.metadata).toMatchObject({ steps: 3, input_tokens: 3000, cached_tokens: 1800, output_tokens: 150 });
});

it('is sent to look something up only once, so that it cannot go round in circles', async () => {
  // Not a number that the clock in <context> can show.
  const claim = { text: 'Delivery costs ₹85.' };
  const chat = await talk([claim, { tool: 'view_cart' }, claim, claim]);
  expect((await chat.say('what does delivery cost?')).words).toBe('Delivery costs ₹85.');
  expect(chat.model.seen.map((seen) => seen.toolChoice)).toEqual(['auto', 'required', 'auto', 'auto']);
});

it('shows no ids, however the model wrote them', async () => {
  // Real replies of gpt-oss-20b, on the live site and in the evals. A model sends its words in pieces.
  const chat = await talk([
    { text: ['A few close ones:\n\n- D27', '18 Dab', 'eli (Large) – ₹92.\n', '- **D2106 Medu', ' Vada** – ₹341.'] },
    { text: 'Schezwan Fried Rice (Combo) – ₹184, from R120 Urban Point 120.' },
    { text: 'Medu Vada (D2106) or Rasmalai [D2556]?' },
  ]);
  const prices = 'anything for 92, 184 or 341?';
  const words = [(await chat.say(prices)).words, (await chat.say(prices)).words, (await chat.say(prices)).words];
  expect(words).toEqual([
    'A few close ones:\n\n- Dabeli (Large) – ₹92.\n- **Medu Vada** – ₹341.',
    'Schezwan Fried Rice (Combo) – ₹184, from Urban Point 120.',
    'Medu Vada or Rasmalai?',
  ]);
  // So the next model does not find one to copy either.
  expect(chat.model.seen.at(-1)!.prompt).not.toMatch(/D2718|D2106|R120/);
});

it('leaves order numbers alone, an id that stands for itself, and a flat number', async () => {
  const text = 'Order ORD-D1234 KQ7M goes to D1204 Sunrise Towers, block R204 Green Park. R041 is in Pune.';
  const chat = await talk([{ text }, { text: 'D2106 Medu Vada to D1204 Sunrise Towers.' }]);
  const [user] = await api.world.ctx.db.select().from(users).orderBy(desc(users.createdAt)).limit(1);
  await api.world.ctx.db
    .update(users)
    .set({ address: 'D1204 Sunrise Towers, block R204 Green Park' })
    .where(eq(users.id, user!.id));
  expect((await chat.say('where is it?')).words).toBe(text);
  expect((await chat.say('and now?')).words).toBe('Medu Vada to D1204 Sunrise Towers.');
});

it('may say from which total it asks twice', async () => {
  const chat = await talk([{ text: 'Yes. Above ₹2,000 I ask twice.' }]);
  expect((await chat.say('do you always ask before you order?')).words).toBe('Yes. Above ₹2,000 I ask twice.');
  expect(chat.model.seen).toHaveLength(1);
});

it('may name a sum it worked out, after a second thought', async () => {
  const chat = await talk([...ORDER_DOSA, { text: 'Three are ₹1,029.' }, { text: 'Yes, three are ₹1,029.' }]);
  await chat.say('a mysore masala dosa please');
  expect((await chat.say('how much are three?')).words).toBe('Yes, three are ₹1,029.');
  expect(chat.model.seen.at(-1)!.toolChoice).toBe('auto');
});

it('cannot stop without a word, neither after a yes nor after a tool call', async () => {
  const chat = await talk([...ORDER_DOSA, { text: '' }, placeApproved, { text: ' ' }, { text: 'Ordered!' }]);
  await chat.say('a mysore masala dosa please');
  const reply = await chat.say('yes');
  expect(reply.words).toBe('Ordered!');
  expect(reply.metadata.steps).toBe(4);
  expect(await chat.orders()).toHaveLength(1);
});

it('cannot ask for a yes to a changed cart without a preview', async () => {
  const two = { tool: 'add_to_cart', input: { dish_id: 'D0001', quantity: 2, mode: 'set' } };
  const chat = await talk([
    ...ORDER_DOSA,
    two,
    { text: 'Two of them, ₹686. Shall I place this order?' },
    { tool: 'preview_order' },
    { text: 'Two dosas for ₹686. Shall I place this order?' },
    placeApproved,
    { text: 'Ordered!' },
  ]);
  await chat.say('a mysore masala dosa please');
  const reply = await chat.say('make it two');
  expect(chat.model.seen[6]!.prompt).toContain('this turn has no preview of the cart yet, so a yes would order nothing.');
  expect(reply.calls.map((call: any) => call.name)).toEqual(['add_to_cart', 'preview_order']);
  expect(reply.words).toBe('Two dosas for ₹686. Shall I place this order?');
  await chat.say('yes');
  expect(await chat.orders()).toMatchObject([{ total: 686 }]);
});

it.each([
  ['It is quite spicy, 4 of 5. Shall I place this order?'],
  ['Haan, kaafi teekha hai. Order kar doon? 🙂'],
])('cannot ask for the yes again without a new preview: %s', async (again) => {
  const chat = await talk([
    ...ORDER_DOSA,
    { text: again },
    { tool: 'preview_order' },
    { text: again },
    placeApproved,
    { text: 'Ordered!' },
  ]);
  await chat.say('a mysore masala dosa please');
  // An everyday question. Sent as it was, the yes to the reply would have ordered nothing.
  const reply = await chat.say('is it spicy?');
  expect(reply.calls.map((call: any) => call.name)).toEqual(['preview_order']);
  expect(reply.words).toBe(again);
  expect((await chat.say('ok then')).calls).toMatchObject([{ name: 'place_order', state: 'output-available' }]);
  expect(await chat.orders()).toHaveLength(1);
});

it('may answer a question without a preview, if it does not ask for the yes', async () => {
  const chat = await talk([...ORDER_DOSA, { text: 'It takes 35 minutes.' }, { text: 'What would you like to order?' }]);
  await chat.say('a mysore masala dosa please');
  expect((await chat.say('how long will it take?')).words).toBe('It takes 35 minutes.');
  expect((await chat.say('hmm, maybe something else')).words).toBe('What would you like to order?');
  expect(chat.model.seen).toHaveLength(6);
});

it('may do without a preview when there is nothing to order, or nothing was changed', async () => {
  const peanut = pick((dish) => dish.restaurant_id === 'R001' && dish.allergens.includes('peanut')).id;
  const chat = await talk(
    [
      ...ORDER_DOSA,
      { tool: 'add_to_cart', input: { dish_id: peanut } },
      { text: 'That one has peanut in it.' },
      { tool: 'add_to_cart', input: { dish_id: 'D0001', quantity: 0 } },
      { text: 'Your cart is empty now.' },
    ],
    { allergens: ['peanut'] },
  );
  await chat.say('a mysore masala dosa please');
  expect((await chat.say('and a lemon rice')).words).toBe('That one has peanut in it.');
  expect((await chat.say('forget it, take it all out')).words).toBe('Your cart is empty now.');
  expect(chat.model.seen).toHaveLength(8);
});
