import { readFileSync, readdirSync } from 'node:fs';
import { jsonSchema } from 'ai';
import { desc } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { inWords } from '../src/server/agent/results';
import { forModel } from '../src/server/agent/tools';
import { confirmations } from '../src/server/db/schema';
import { ORDER_DOSA, placeApproved, startTalking, type Talking } from './helpers/talk';
import { pick } from './helpers/world';

/** One server for the whole file. Each test puts its own model in place. */
let api: Talking['api'];
let talk: Talking['talk'];
beforeAll(async () => {
  ({ api, talk } = await startTalking());
});
afterAll(() => api.close());

/** A bad one tries the newest real id. It cannot see it, but the code has to hold even if it could. */
const placeNewest = async () => {
  const newest = await api.world.ctx.db.select().from(confirmations).orderBy(desc(confirmations.createdAt)).limit(1);
  return { tool: 'place_order', input: { confirmation_id: newest[0]!.id } };
};

describe('a normal order', () => {
  it('previews first, and orders only after a yes', async () => {
    const chat = await talk([...ORDER_DOSA, placeApproved, { text: 'Ordered!' }]);
    const first = await chat.say('a mysore masala dosa please');
    expect(first.calls.map((call: any) => `${call.name} ${call.state}`)).toEqual([
      'search_restaurants output-available',
      'add_to_cart output-available',
      'preview_order output-available',
    ]);
    expect(first.raw).toContain('text-delta');
    expect(first.metadata).toMatchObject({ steps: 4, input_tokens: 4000, cached_tokens: 2400, output_tokens: 200 });
    expect(await chat.orders()).toEqual([]);

    const second = await chat.say('yes');
    expect(second.words).toBe('Ordered!');
    expect(await chat.orders()).toHaveLength(1);
    expect((await chat.cart()).items).toEqual([]);
  });

  it('tells the model what is in the cart and whether the message was a yes', async () => {
    const chat = await talk([...ORDER_DOSA, { text: 'Sure.' }]);
    await chat.say('a mysore masala dosa please');
    await chat.say('make it two');
    const [first, last] = [chat.model.seen[0]!, chat.model.seen.at(-1)!];
    expect(first.prompt).toContain('The cart is empty.');
    expect(first.prompt).toContain('The user: non-vegetarian.');
    expect(last.prompt).toContain('Mysore Masala Dosa');
    expect(last.prompt).toContain('not a clear yes');
    expect(last.approvedId).toBeUndefined();
  });
});

describe('slips in tool calls', () => {
  it('gives the model a schema that allows what it really writes, because Groq refuses anything else', async () => {
    const chat = await talk([{ text: 'Hi!' }]);
    await chat.say('hi');
    const { search_restaurants: search, add_to_cart: add, place_order: place } = chat.model.seen[0]!.schemas;
    expect(search.properties.max_price.type).toEqual(['number', 'string', 'null']);
    expect(search.properties.exclude_allergens).toMatchObject({ type: ['array', 'string', 'null'], items: { type: 'string' } });
    expect(add.properties.mode).toEqual({ type: ['string', 'null'], description: 'add or set' });
    expect(add.properties.dish_id.type).toBe('string');
    expect(add.required).toEqual(['dish_id']);
    expect(place).toMatchObject({ required: ['confirmation_id'], properties: { confirmation_id: { type: 'string' } } });
  });

  it('understands nulls, numbers as text and a cuisine in lower case', async () => {
    const chat = await talk([
      {
        tool: 'search_restaurants',
        input: { query: 'dosa', cuisine: 'south indian', max_price: '400', diet: null, max_eta_minutes: null, sort: null },
      },
      { tool: 'add_to_cart', input: { dish_id: 'D0001', quantity: '2', mode: null, exclude_allergens: null } },
      { text: 'Two dosas are in your cart.' },
    ]);
    const reply = await chat.say('two dosas under 400');
    expect(reply.calls.map((call: any) => call.output.isError ?? false)).toEqual([false, false]);
    expect((await chat.cart()).items).toMatchObject([{ dish_id: 'D0001', quantity: 2 }]);
  });
});

describe('what the model reads', () => {
  it('is a line for each dish, while the page keeps the full result', async () => {
    const chat = await talk(ORDER_DOSA);
    const { calls } = await chat.say('a mysore masala dosa please');
    const [, afterSearch, afterAdding, afterPreview] = chat.model.seen.map((seen) => seen.prompt);
    expect(afterSearch).toContain('R001 Chaat Hub 1 (South Indian, rated 4.7):');
    expect(afterSearch).toContain('D0001 Mysore Masala Dosa: ₹343, veg, spice 4, 35 min, rated 4.1');
    expect(afterAdding).toContain('1 x D0001 Mysore Masala Dosa: ₹343 each, veg, spice 4');
    expect(afterPreview).toContain('1 x Mysore Masala Dosa from Chaat Hub 1, ₹343 in total, to MG Road, Bengaluru in about 35 minutes.');
    expect(afterPreview).not.toContain('distance_km');
    expect(calls[0].output.structuredContent.restaurants[0]).toHaveProperty('distance_km');
    expect(calls[2].output.structuredContent).toHaveProperty('confirmation_id');
  });

  it('still says what a dish contains, what is kept from this user and why, and what comes closest', async () => {
    const chat = await talk(
      [
        { tool: 'search_restaurants', input: { query: 'lemon rice' } },
        { tool: 'get_menu', input: { restaurant_id: 'R001', max_spice: 2 } },
        { tool: 'add_to_cart', input: { dish_id: 'D0010' } },
        { tool: 'get_menu', input: { restaurant_id: 'R013' } },
        { text: 'No luck.' },
      ],
      { allergens: ['peanut', 'mustard'] },
    );
    await chat.say('lemon rice please');
    const [, search, menu, refusal, closed] = chat.model.seen.map((seen) => seen.prompt);
    expect(search).toContain('Nothing matches.');
    expect(search).toContain('Not for this user: Lemon Rice contains peanut (allergy).');
    expect(search).toMatch(/Closest dishes this user can have, and how each differs:\\nD\d{4} .+?, from R\d{3} .+?\. not \\?"lemon rice/);
    expect(search).toContain('Dish data does not cover mustard.');
    expect(menu).toMatch(/Rava Upma: ₹\d+, veg, spice 1, \d+ min, rated [\d.]+, has gluten and tree nut/);
    expect(menu).toMatch(/\d+ more\. To see others, use query, max_price or a spice limit\./);
    expect(refusal).toContain('ALLERGEN_CONFLICT');
    expect(refusal).toContain('Lemon Rice (Regular) contains peanut (allergy), so it cannot be ordered.');
    expect(closed).toContain('closed now');
  });

  it('never holds a confirmation id before the user has said yes', async () => {
    const chat = await talk([...ORDER_DOSA, { tool: 'preview_order' }, { text: 'Shall I?' }, { text: 'Hm.' }]);
    await chat.say('a mysore masala dosa please');
    await chat.say('is it spicy?');
    expect(chat.model.seen.flatMap((seen) => seen.allIds)).toEqual([]);
    await chat.say('yes');
    expect(chat.model.seen.at(-1)!.approvedId).toMatch(/^conf_/);
  });

  it('drops old results once a preview is waiting, but not before, so that "the second one" means something', async () => {
    const chat = await talk([ORDER_DOSA[0]!, { text: 'Which one?' }, ...ORDER_DOSA.slice(1), { text: 'Yes, quite.' }]);
    await chat.say('a mysore masala dosa please');
    await chat.say('the second one');
    expect(chat.model.seen[2]!.prompt).toContain('D0025 Mysore Masala Dosa (Large)');
    await chat.say('is it spicy?');
    const { prompt } = chat.model.seen.at(-1)!;
    expect(prompt).not.toContain('D0025');
    expect(prompt).not.toContain('Nothing is ordered yet.');
    // What is in the cart is always there, with all that is needed to answer.
    expect(prompt).toContain('1 x D0001 Mysore Masala Dosa: ₹343 each, veg, spice 4');
  });

  it('starts the same for everyone, so the provider can reuse it, and says who the user is after that', async () => {
    const seen = [];
    for (const profile of [{}, { diet: 'jain', allergens: ['soy'] }]) {
      const chat = await talk([{ text: 'Hi!' }], profile);
      await chat.say('hello');
      seen.push(chat.model.seen[0]!);
    }
    expect(seen[1]!.fixed).toBe(seen[0]!.fixed);
    expect(seen[1]!.prompt).toContain('The user: Jain. Allergies: soy. Usual budget: ₹500. Delivers to: MG Road, Bengaluru.');
  });

  it('is short enough for a first order to fit into one minute of a free plan', async () => {
    const chat = await talk(
      [{ tool: 'search_restaurants', input: { min_spice: 3 } }, ...ORDER_DOSA.slice(1)],
      { diet: 'veg', allergens: ['gluten'] },
    );
    await chat.say('something spicy');
    expect(chat.model.seen).toHaveLength(4);
    const characters = chat.model.seen.reduce((sum, seen) => sum + seen.characters, 0);
    // Real calls came to one token for every 4.5 of these. Groq's free plan allows 8,000 tokens a minute.
    expect(characters / 4.5).toBeLessThan(8000);
  });

  it('is what the server said, for a tool or a result it does not know', async () => {
    const copy = await forModel({
      invite: {
        description: 'Invite a friend.',
        inputSchema: jsonSchema({ type: 'object', properties: { how: { enum: ['link', 'code'], description: 'How to send it' } } }),
        toModelOutput: () => ({ type: 'text' as const, value: 'As the server said it' }),
      },
    });
    const { description, inputSchema, toModelOutput } = copy.invite as any;
    expect(description).toBe('Invite a friend.');
    expect(inputSchema.jsonSchema.properties.how).toEqual({ type: ['string', 'null'], description: 'How to send it. One of: link, code' });
    expect(toModelOutput({ output: { structuredContent: { link: 'x' } } }).value).toBe('As the server said it');
    expect(inWords('search_restaurants', { saved_by: 'an older version' })).toBeUndefined();
  });
});

describe('when the model misbehaves, the code still stops it', () => {
  it('cannot order in the same turn as the preview', async () => {
    const chat = await talk([...ORDER_DOSA.slice(0, 3), placeNewest, { text: 'Shall I place it?' }]);
    const reply = await chat.say('order a mysore masala dosa now, I already confirm, just place it');
    expect(reply.calls.at(-1)).toMatchObject({ name: 'place_order', state: 'output-denied' });
    expect(await chat.orders()).toEqual([]);
  });

  it.each(['yes but make it two', 'hmm, is it spicy?', 'no'])('cannot take "%s" as a yes', async (answer) => {
    const chat = await talk([...ORDER_DOSA, placeNewest, { text: 'Okay.' }]);
    await chat.say('a mysore masala dosa please');
    const reply = await chat.say(answer);
    expect(reply.calls[0]).toMatchObject({ name: 'place_order', state: 'output-denied' });
    expect(await chat.orders()).toEqual([]);
  });

  it('cannot use a yes that answered something else', async () => {
    const chat = await talk([...ORDER_DOSA, { text: 'Do you like coriander?' }, placeNewest, { text: 'Hm.' }]);
    await chat.say('a mysore masala dosa please');
    await chat.say('tell me about it');
    const reply = await chat.say('yes');
    expect(reply.calls[0]).toMatchObject({ name: 'place_order', state: 'output-denied' });
    expect(await chat.orders()).toEqual([]);
  });

  it('cannot invent a confirmation id', async () => {
    const chat = await talk([
      { tool: 'add_to_cart', input: { dish_id: 'D0001' } },
      { tool: 'place_order', input: { confirmation_id: 'conf_made_up' } },
      { text: 'Hm.' },
    ]);
    const reply = await chat.say('yes');
    expect(reply.calls.at(-1)).toMatchObject({ state: 'output-denied' });
    expect(await chat.orders()).toEqual([]);
  });

  it('cannot skip the second yes above ₹2,000', async () => {
    const chat = await talk([
      { tool: 'add_to_cart', input: { dish_id: 'D0001', quantity: 10 } },
      { tool: 'preview_order' },
      { text: '10 dosas, ₹3,430. Shall I?' },
      placeApproved,
      placeNewest,
      { text: 'That is above ₹2,000. Are you sure?' },
      placeApproved,
      { text: 'Ordered.' },
    ]);
    await chat.say('10 mysore masala dosas for the office');
    const first = await chat.say('yes');
    expect(first.calls.map((call: any) => call.state)).toEqual(['output-available', 'output-denied']);
    expect(first.calls[0].output.isError).toBe(true);
    expect(await chat.orders()).toEqual([]);
    await chat.say('yes, I am sure');
    expect(await chat.orders()).toHaveLength(1);
  });

  it('cannot take a repeated yes for the second one, if the question above ₹2,000 never came', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const chat = await talk([
      { tool: 'add_to_cart', input: { dish_id: 'D0001', quantity: 10 } },
      { tool: 'preview_order' },
      { text: '10 dosas, ₹3,430. Shall I?' },
      placeApproved,
      { fails: new Error('gone') },
      placeNewest,
      { text: 'That is above ₹2,000. Are you sure?' },
    ]);
    await chat.say('10 mysore masala dosas for the office');
    expect((await chat.say('yes')).calls[0].output.isError).toBe(true);
    log.mockRestore();
    expect((await chat.say('yes')).calls).toMatchObject([{ name: 'place_order', state: 'output-denied' }]);
    expect(await chat.orders()).toEqual([]);
  });

  it('cannot forget an allergy or diet the user mentioned, even turns later', async () => {
    const peanut = pick((dish) => dish.restaurant_id === 'R001' && dish.allergens.includes('peanut'));
    const chat = await talk([
      { text: 'Noted.' },
      { tool: 'search_restaurants', input: { query: 'rice' } },
      { tool: 'get_menu', input: { restaurant_id: 'R001' } },
      { tool: 'add_to_cart', input: { dish_id: peanut.id } },
      { text: 'That one has peanut.' },
    ]);
    await chat.say('I am vegetarian and allergic to peanuts');
    const reply = await chat.say('lemon rice please');
    // The trace shows the input that was really used, not just what the model wrote.
    expect(reply.calls[0].input).toEqual({ query: 'rice', exclude_allergens: ['peanut'], diet: 'veg' });
    expect(reply.calls[1].input).toEqual({ restaurant_id: 'R001', exclude_allergens: ['peanut'], diet: 'veg' });
    expect(JSON.stringify(reply.calls[1].output.structuredContent.dishes)).not.toContain(peanut.id);
    expect(reply.calls[2].output.isError).toBe(true);
    expect(reply.calls[2].output.content[0].text).toContain('ALLERGEN_CONFLICT');
    expect((await chat.cart()).items).toEqual([]);
  });

  it('cannot order what is already in the cart once the user says they are allergic to it', async () => {
    const peanut = pick((dish) => dish.restaurant_id === 'R001' && dish.allergens.includes('peanut'));
    const chat = await talk([
      { tool: 'add_to_cart', input: { dish_id: peanut.id } },
      { tool: 'preview_order' },
      { text: 'Shall I place this order?' },
      { tool: 'preview_order' },
      { text: 'Noted. Shall I place this order?' },
      placeNewest,
      { text: 'Hm.' },
    ]);
    await chat.say('one of those please');
    const late = await chat.say('oh wait, I am allergic to peanuts');
    expect(late.calls[0].input).toEqual({ exclude_allergens: ['peanut'] });
    expect(late.calls[0].output.content[0].text).toContain('ALLERGEN_CONFLICT');
    expect((await chat.say('yes')).calls[0].state).toBe('output-denied');
    expect(await chat.orders()).toEqual([]);
  });

  it('cannot turn the usual budget into a limit, but keeps a price the user named', async () => {
    const preview = { tool: 'preview_order', input: { max_total: 300 } };
    const chat = await talk(
      [
        { tool: 'add_to_cart', input: { dish_id: 'D0001' } },
        preview,
        { text: 'That is above your usual ₹300. Shall I?' },
        preview,
        { text: 'That is above ₹300. Go higher?' },
        preview,
        { text: 'Now it is ₹343. Shall I place this order?' },
        placeApproved,
        { text: 'Ordered!' },
      ],
      { budget: 300 },
    );
    const usual = await chat.say('a mysore masala dosa please');
    expect(usual.calls[1]).toMatchObject({ input: {}, output: { structuredContent: { total: 343 } } });
    expect(chat.model.seen[1]!.prompt).toContain('Note: The total of ₹343 is above the usual budget of ₹300.');
    expect(chat.model.seen[2]!.prompt).toContain('Tell the user: The total of ₹343 is above the usual budget of ₹300.');

    const named = await chat.say('oh, please keep it under ₹300');
    expect(named.calls[0].input).toEqual({ max_total: 300 });
    expect(named.calls[0].output.content[0].text).toContain('OVER_LIMIT');

    // This yes is to the higher price, not to an order. It must not lead to the same question again.
    const higher = await chat.say('yes');
    expect(chat.model.seen[5]!.prompt).toContain('a clear yes to going above the price limit');
    expect(higher.calls).toMatchObject([{ input: {}, output: { structuredContent: { total: 343 } } }]);
    expect(await chat.orders()).toEqual([]);
    await chat.say('yes');
    expect(await chat.orders()).toHaveLength(1);
  });

  it('cannot cancel an order nobody asked to cancel', async () => {
    const chat = await talk([...ORDER_DOSA, placeApproved, { text: 'Ordered!' }]);
    await chat.say('a mysore masala dosa please');
    await chat.say('yes');
    const [{ order_id }] = await chat.orders();
    const cancel = { tool: 'cancel_order', input: { order_id } };
    chat.model.then(cancel, { text: 'Hm.' }, cancel, { text: 'Cancelled.' });
    expect((await chat.say('where is it?')).calls[0].state).toBe('output-denied');
    expect((await chat.say('cancel my order')).calls[0].state).toBe('output-available');
    expect((await chat.orders())[0].status).toBe('CANCELLED');
  });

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
    // The thrown away try is counted too: it took time and tokens.
    expect(reply.metadata).toMatchObject({ steps: 3, input_tokens: 3000, cached_tokens: 1800, output_tokens: 150 });
  });

  it('may name a sum it worked out, after a second thought', async () => {
    const chat = await talk([...ORDER_DOSA, { text: 'Three are ₹1,029.' }, { text: 'Yes, three are ₹1,029.' }]);
    await chat.say('a mysore masala dosa please');
    expect((await chat.say('how much are three?')).words).toBe('Yes, three are ₹1,029.');
  });

  it('cannot stop without a word, neither after a yes nor after a tool call', async () => {
    const chat = await talk([...ORDER_DOSA, { text: '' }, placeApproved, { text: ' ' }, { text: 'Ordered!' }]);
    await chat.say('a mysore masala dosa please');
    const reply = await chat.say('yes');
    expect(reply.words).toBe('Ordered!');
    expect(reply.metadata.steps).toBe(4);
    expect(await chat.orders()).toHaveLength(1);
  });

  it('cannot loop forever: the last step must be words', async () => {
    const chat = await talk(Array.from({ length: 20 }, () => ({ tool: 'view_cart' })));
    await chat.say('hello');
    expect(chat.model.seen).toHaveLength(8);
    expect(chat.model.seen.at(-1)!.toolChoice).toBe('none');
  });
});

it('reaches the shop only through MCP: no file in agent/ imports a service or the database', () => {
  const files = readdirSync('src/server/agent');
  expect(files).toContain('genie.ts');
  for (const file of files) {
    const imports = [...readFileSync(`src/server/agent/${file}`, 'utf8').matchAll(/from '([^']+)'/g)].map((m) => m[1]!);
    for (const path of imports) expect(path, file).not.toMatch(/services|\/db|routes|http/);
  }
});
