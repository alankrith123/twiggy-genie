import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from '../src/server/app';
import { tokens, users } from '../src/server/db/schema';
import { securityHeaders } from '../src/server/http';
import { EventBus } from '../src/server/services/events';
import { startServer, type Reply, type TestServer } from './helpers/server';

let api: TestServer;
beforeAll(async () => {
  api = await startServer();
});
afterAll(() => api.close());

const person = (email: string) => ({
  name: 'Asha',
  email,
  password: 'correct horse',
  diet: 'veg',
  allergens: ['Peanuts'],
  budget: 400,
  city: 'Pune',
  area: 'Kothrud',
  address: 'Flat 2',
});
const cookieOf = (reply: { headers: Headers }) => reply.headers.get('set-cookie')!.split(';')[0]!;
async function signUp(email: string) {
  const reply = await api.call('POST', '/api/auth/signup', { body: person(email) });
  expect(reply.status).toBe(200);
  return { Cookie: cookieOf(reply) };
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** An open page: collects what the server pushes to it. */
async function listen(headers: Record<string, string>) {
  const stop = new AbortController();
  const stream = await fetch(`${api.url}/api/events`, { headers, signal: stop.signal });
  expect(stream.headers.get('content-type')).toContain('text/event-stream');
  let received = '';
  void (async () => {
    for await (const chunk of stream.body!) received += Buffer.from(chunk).toString();
  })().catch(() => {});
  return {
    heard: () => (received.match(/^data: .*$/gm) ?? []).map((line) => JSON.parse(line.slice(6))),
    close: () => stop.abort(),
  };
}

describe('POST /api/eval/token', () => {
  it.each(['veg', 'jain', 'eggetarian', 'nonveg'])('makes a working %s user', async (diet) => {
    const profile = { diet, allergens: ['peanut'], city: 'Chennai', budget: 750 };
    const reply = await api.call('POST', '/api/eval/token', { body: profile });
    expect(reply.status).toBe(200);
    expect(Object.keys(reply.body)).toEqual(['token']);
    const me = await api.call('GET', '/api/me', { token: reply.body.token });
    expect(me.body).toMatchObject(profile);
  });

  it('makes a new user every time', async () => {
    const [a, b] = [await api.evalToken(), await api.evalToken()];
    expect(a).not.toBe(b);
    await api.call('POST', '/api/cart/items', { token: a, body: { dish_id: 'D0001' } });
    expect((await api.call('GET', '/api/cart', { token: b })).body.items).toEqual([]);
  });

  it('understands other spellings and missing fields', async () => {
    const token = await api.evalToken({ diet: 'Non-Veg', allergens: ['Tree Nuts', 'lactose'], city: 'bangalore' });
    expect((await api.call('GET', '/api/me', { token })).body).toMatchObject({
      diet: 'nonveg',
      allergens: ['tree_nut', 'dairy'],
      city: 'Bengaluru',
    });
    const minimal = await api.call('POST', '/api/eval/token', { body: { diet: 'veg' } });
    expect(minimal.status).toBe(200);
  });

  it.each([
    ['an unknown diet', { diet: 'keto', city: 'Pune' }],
    ['no diet', { city: 'Pune' }],
    ['an unknown city', { diet: 'veg', city: 'Atlantis' }],
    ['a negative budget', { diet: 'veg', city: 'Pune', budget: -5 }],
    ['broken JSON', '{"diet":'],
    ['no body', undefined],
  ])('answers 400 to %s', async (_, body) => {
    const reply = await api.call('POST', '/api/eval/token', { body });
    expect(reply.status).toBe(400);
    expect(reply.body.message).toEqual(expect.any(String));
  });
});

describe('accounts', () => {
  it('signs up, stays signed in by cookie, and signs out for good', async () => {
    const reply = await api.call('POST', '/api/auth/signup', { body: person('Asha@Example.com') });
    expect(reply.body).toEqual({
      name: 'Asha',
      email: 'asha@example.com',
      diet: 'veg',
      allergens: ['peanut'],
      budget: 400,
      city: 'Pune',
      area: 'Kothrud',
      address: 'Flat 2',
    });
    expect(reply.headers.get('set-cookie')).toMatch(/HttpOnly/i);
    expect(reply.headers.get('set-cookie')).toMatch(/SameSite=Lax/i);

    const headers = { Cookie: cookieOf(reply) };
    expect((await api.call('GET', '/api/me', { headers })).status).toBe(200);
    await api.call('POST', '/api/auth/logout', { headers });
    expect((await api.call('GET', '/api/me', { headers })).status).toBe(401);
  });

  describe('for a guest', () => {
    const place = { city: 'Bengaluru', area: 'Indiranagar', address: '' };
    const profile = { diet: 'nonveg', allergens: ['peanut'], budget: 500, ...place };

    it('makes a new one that stays and that nobody can log in to', async () => {
      const [one, two] = await Promise.all([1, 2].map(() => api.call('POST', '/api/auth/guest', { body: profile })));
      expect(one!.body).toEqual({ name: 'Guest', email: null, ...profile });
      const cart = (reply: Reply, method = 'GET', path = '/api/cart', body?: object) =>
        api.call(method, path, { headers: { Cookie: cookieOf(reply) }, ...(body && { body }) });
      expect((await cart(one!, 'POST', '/api/cart/items', { dish_id: 'D0001' })).body.items).toHaveLength(1);
      expect((await cart(two!)).body.items).toEqual([]);

      const guests = await api.world.ctx.db.select().from(users).where(eq(users.name, 'Guest'));
      expect(guests).toHaveLength(2);
      for (const guest of guests) expect(guest).toMatchObject({ isEval: false, passwordHash: null });
    });

    it.each(['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data'])(
      'does nothing for a form on another site, sent as %s',
      async (type) => {
        const reply = await api.call('POST', '/api/auth/guest', { body: profile, headers: { 'Content-Type': type } });
        expect(reply.status).toBe(400);
        expect(reply.headers.get('set-cookie')).toBeNull();
      },
    );
  });

  it('logs in, and says the same thing for a wrong password and an unknown email', async () => {
    await signUp('bina@example.com');
    const login = (email: string, password: string) =>
      api.call('POST', '/api/auth/login', { body: { email, password } });
    expect((await login('BINA@example.com', 'correct horse')).status).toBe(200);
    const wrong = await login('bina@example.com', 'wrong horse');
    const unknown = await login('nobody@example.com', 'wrong horse');
    expect(wrong.status).toBe(401);
    expect(unknown).toMatchObject({ status: 401, body: wrong.body });
  });

  it('refuses a second account for an email, weak passwords and areas in another city', async () => {
    await signUp('chitra@example.com');
    const signUpWith = (change: object) =>
      api.call('POST', '/api/auth/signup', { body: { ...person('new@example.com'), ...change } });
    expect((await signUpWith({ email: 'CHITRA@example.com' })).status).toBe(409);
    expect((await signUpWith({ password: 'short' })).status).toBe(400);
    expect((await signUpWith({ area: 'Bandra West' })).status).toBe(400);
    expect((await signUpWith({ email: 'not an email' })).status).toBe(400);
  });

  it('stores neither passwords nor tokens in readable form', async () => {
    await signUp('devi@example.com');
    const token = await api.evalToken();
    const stored = JSON.stringify([
      await api.world.ctx.db.select().from(users),
      await api.world.ctx.db.select().from(tokens),
    ]);
    expect(stored).not.toContain('correct horse');
    expect(stored).not.toContain(token);
  });

  it('changes the profile, which then applies to the cart', async () => {
    const headers = await signUp('esha@example.com');
    const profile = { ...person(''), diet: 'jain', city: 'Bengaluru', area: 'Indiranagar', address: '' };
    const reply = await api.call('PUT', '/api/me', { headers, body: profile });
    expect(reply.body).toMatchObject({ diet: 'jain', city: 'Bengaluru', area: 'Indiranagar' });
    const refused = await api.call('POST', '/api/cart/items', { headers, body: { dish_id: 'D0001' } });
    expect(refused).toMatchObject({ status: 409, body: { error: 'DIET_CONFLICT' } });
  });
});

describe('access', () => {
  it.each(['/api/me', '/api/cart', '/api/orders', '/api/restaurants', '/api/events', '/api/tokens'])(
    '%s needs a valid token',
    async (path) => {
      expect((await api.call('GET', path)).status).toBe(401);
      expect((await api.call('GET', path, { token: 'twg_wrong' })).status).toBe(401);
    },
  );

  it('ignores changes that another website sends with the cookie', async () => {
    const headers = await signUp('farah@example.com');
    const send = (origin: string) =>
      api.call('POST', '/api/cart/items', { headers: { ...headers, Origin: origin }, body: { dish_id: 'nope' } });
    expect((await send('https://evil.example')).status).toBe(403);
    expect((await send('null')).status).toBe(403);
    expect((await send(api.url)).status).toBe(404);
  });

  it('lets MCP tokens shop but not change the profile or make more tokens', async () => {
    const headers = await signUp('gita@example.com');
    const made = await api.call('POST', '/api/tokens', { headers, body: { label: 'Claude' } });
    const { token, id } = made.body;
    expect((await api.call('GET', '/api/cart', { token })).status).toBe(200);
    expect((await api.call('PUT', '/api/me', { token, body: person('') })).status).toBe(403);
    expect((await api.call('POST', '/api/tokens', { token, body: { label: 'More' } })).status).toBe(403);

    const list = await api.call('GET', '/api/tokens', { headers });
    expect(list.body).toEqual([expect.objectContaining({ id, label: 'Claude' })]);
    expect(JSON.stringify(list.body)).not.toContain(token);

    const stranger = await signUp('hema@example.com');
    expect((await api.call('DELETE', `/api/tokens/${id}`, { headers: stranger })).status).toBe(404);
    expect((await api.call('DELETE', `/api/tokens/${id}`, { headers })).status).toBe(200);
    expect((await api.call('GET', '/api/cart', { token })).status).toBe(401);
  });

  it('stops accepting a token when it expires', async () => {
    const token = await api.evalToken();
    api.world.wait(25 * 60 * 60 * 1000);
    expect((await api.call('GET', '/api/me', { token })).status).toBe(401);
  });

  it('slows down password guessing', async () => {
    const own = await startServer();
    const guess = () =>
      own.call('POST', '/api/auth/login', { body: { email: 'a@example.com', password: 'guess' } });
    const statuses = (await Promise.all(Array.from({ length: 24 }, guess))).map((reply) => reply.status);
    expect(statuses.filter((status) => status === 429)).toHaveLength(4);
    await own.close();
  });
});

describe('ordering over REST', () => {
  it('searches, orders, tracks and cancels', async () => {
    const token = await api.evalToken({ diet: 'veg', allergens: ['peanut'] });
    const found = await api.call('GET', '/api/restaurants?min_spice=3&max_price=300&max_eta_minutes=30', { token });
    expect(found.body.match_count).toBeGreaterThan(0);
    const dish = found.body.restaurants[0].dishes[0];

    const menu = await api.call('GET', `/api/restaurants/${found.body.restaurants[0].restaurant_id}`, { token });
    expect(menu.body.dishes.map((d: any) => d.dish_id)).toContain(dish.dish_id);

    await api.call('POST', '/api/cart/items', { token, body: { dish_id: dish.dish_id } });
    const bare = await api.call('POST', '/api/orders', { token, body: {} });
    expect(bare.status).toBe(400);
    const preview = await api.call('POST', '/api/orders/preview', { token, body: {} });
    const { confirmation_id } = preview.body;
    const order = await api.call('POST', '/api/orders', { token, body: { confirmation_id } });
    expect(order.body).toMatchObject({ status: 'PLACED', total: dish.price, address: 'MG Road, Bengaluru' });

    const other = await api.evalToken();
    expect((await api.call('GET', `/api/orders/${order.body.order_id}`, { token: other })).status).toBe(404);
    const cancelled = await api.call('POST', `/api/orders/${order.body.order_id}/cancel`, { token });
    expect(cancelled.body.status).toBe('CANCELLED');
    expect((await api.call('GET', '/api/orders', { token })).body).toHaveLength(1);
  });

  it('pushes cart and order changes to that user only', async () => {
    const [mine, theirs] = [await api.evalToken(), await api.evalToken()];
    const page = await listen(bearer(mine));
    await api.call('POST', '/api/cart/items', { token: theirs, body: { dish_id: 'D0001' } });
    await api.call('POST', '/api/cart/items', { token: mine, body: { dish_id: 'D0001' } });
    await expect.poll(page.heard).toEqual([{ type: 'cart' }]);
    page.close();
  });

  it('tells the page to load the cart again when the profile changes, because the warnings may differ', async () => {
    const session = await signUp('listener@example.com');
    const page = await listen(session);
    const { name: _name, email: _email, password: _password, ...profile } = person('listener@example.com');
    await api.call('PUT', '/api/me', { headers: session, body: { ...profile, diet: 'jain' } });
    await expect.poll(page.heard).toEqual([{ type: 'cart' }]);
    page.close();
  });

  it('pushes what happened in another copy of the app, as on Vercel, and moves orders on without a simulator', async () => {
    const copy = createApp({ ctx: { ...api.world.ctx, bus: new EventBus() } }).listen(0, '127.0.0.1');
    await once(copy, 'listening');
    const token = await api.evalToken();
    const there = async (path: string, body: object) => {
      const response = await fetch(`http://127.0.0.1:${(copy.address() as AddressInfo).port}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bearer(token) },
        body: JSON.stringify(body),
      });
      return response.json() as Promise<any>;
    };
    const page = await listen(bearer(token));
    const last = () => page.heard().at(-1);

    await there('/api/cart/items', { dish_id: 'D0001' });
    await expect.poll(page.heard, { timeout: 5000 }).toEqual([{ type: 'cart' }]);

    api.world.wait(1);
    const { confirmation_id } = await there('/api/orders/preview', {});
    const { order_id } = await there('/api/orders', { confirmation_id });
    await expect.poll(last, { timeout: 5000 }).toEqual({ type: 'order', order_id, status: 'PLACED' });

    api.world.wait(15_000);
    await expect.poll(last, { timeout: 5000 }).toEqual({ type: 'order', order_id, status: 'ACCEPTED' });
    page.close();
    copy.closeAllConnections();
    copy.close();
  });
});

it('answers health checks without the database, and unknown paths with JSON', async () => {
  expect((await api.call('GET', '/healthz')).body).toEqual({ ok: true });
  const missing = await api.call('GET', '/api/nothing');
  expect(missing).toMatchObject({ status: 404, body: { error: 'NOT_FOUND' } });
  expect(missing.headers.get('x-powered-by')).toBeNull();
});

it('counts each visitor alone, also behind the proxies of Render', async () => {
  const live = await startServer({ production: true });
  onTestFinished(() => live.close());
  onTestFinished(() => void vi.unstubAllEnvs());
  /** The limit's header holds a hash of who was counted. */
  const counted = async (headers: Record<string, string>) =>
    /pk=:(.+):/.exec((await live.call('GET', '/api/group', { headers })).headers.get('ratelimit-policy')!)![1];
  const throughRender = (address: string) =>
    counted({ 'CF-Connecting-IP': address, 'X-Forwarded-For': `${address}, 172.71.0.1, 10.0.0.1` });

  // On other hosts anyone can send that header, and must not get a fresh count for it.
  expect(await throughRender('203.0.113.7')).toBe(await throughRender('203.0.113.8'));
  expect(await counted({ 'X-Forwarded-For': '203.0.113.7' })).not.toBe(await counted({ 'X-Forwarded-For': '203.0.113.8' }));
  vi.stubEnv('RENDER', 'true');
  expect(await throughRender('203.0.113.7')).not.toBe(await throughRender('203.0.113.8'));
  expect(await throughRender('203.0.113.7')).toBe(await throughRender('203.0.113.7'));
  expect(await counted({ 'X-Forwarded-For': '203.0.113.7' })).not.toBe(await counted({ 'X-Forwarded-For': '203.0.113.8' }));
});

it('gives the pages Vercel serves the same headers as our own server', async () => {
  const ours: Record<string, string> = {};
  const res = { set: (more: Record<string, string>) => Object.assign(ours, more) };
  securityHeaders(true)({} as never, res as never, () => {});

  const { headers } = JSON.parse(await readFile('vercel.json', 'utf8')) as any;
  const theirs = Object.fromEntries(headers[0].headers.map((h: any) => [h.key, h.value]));
  expect(theirs).toEqual(ours);
});
