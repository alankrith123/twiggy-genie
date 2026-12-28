import { StreamableHTTPClientTransport as NewTransport } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport as OldTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { questionIn } from '../src/web/components/ConnectPage';
import { connectMcp } from './helpers/mcp';
import { startServer, type Reply, type TestServer } from './helpers/server';

let api: TestServer;
beforeAll(async () => {
  api = await startServer();
});
afterAll(() => api.close());

const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';

/** Someone who is signed in on the website. */
async function newPerson() {
  const reply = await api.call('POST', '/api/auth/signup', {
    body: {
      ...{ name: 'Asha', email: `${randomUUID()}@example.com`, password: 'correct horse' },
      ...{ diet: 'veg', allergens: ['peanut'], budget: 400, city: 'Pune', area: 'Kothrud', address: '' },
    },
  });
  return { Cookie: reply.headers.get('set-cookie')!.split(';')[0]! };
}

/** An assistant that does by hand what the SDK does in the first test. */
async function newAssistant(address = CLAUDE, name = 'Claude') {
  const secret = randomUUID() + randomUUID();
  const { body } = await api.call('POST', '/api/oauth/register', { body: { client_name: name, redirect_uris: [address] } });
  const ask = {
    response_type: 'code',
    client_id: body.client_id as string,
    redirect_uri: address,
    code_challenge: createHash('sha256').update(secret).digest('base64url'),
    code_challenge_method: 'S256',
    state: 'abc',
  };
  return {
    ask,
    swap: (code: string, change: Record<string, string> = {}) =>
      post('/api/oauth/token', {
        ...{ grant_type: 'authorization_code', code, code_verifier: secret },
        ...{ client_id: ask.client_id, redirect_uri: address },
        ...change,
      }),
  };
}

/** The way OAuth sends it: as a form. */
async function post(path: string, form: Record<string, string>) {
  const reply = await fetch(api.url + path, { method: 'POST', body: new URLSearchParams(form) });
  return { status: reply.status, body: (await reply.json()) as any };
}

const whoAsks = (ask: object) => api.call('GET', `/api/oauth/authorize?${new URLSearchParams({ ...ask })}`);
const answer = (headers: Record<string, string>, ask: object, allow = true) =>
  api.call('POST', '/api/oauth/authorize', { headers, body: { ...ask, allow } });
const backTo = (reply: Reply) => new URL(reply.body.go_to);

async function newCode(assistant: Awaited<ReturnType<typeof newAssistant>>) {
  return backTo(await answer(await newPerson(), assistant.ask)).searchParams.get('code')!;
}

describe.each([
  ['current SDK', NewTransport],
  ['old SDK', OldTransport],
])('an assistant with the %s', (_name, Transport) => {
  it('needs only the address: it signs its user in and orders for them', async () => {
    let asked: URL | undefined;
    const kept: Record<string, any> = {};
    const authProvider = {
      redirectUrl: CLAUDE,
      clientMetadata: { client_name: 'Claude', redirect_uris: [CLAUDE] },
      state: () => 'abc',
      clientInformation: () => kept.client,
      saveClientInformation: (client: unknown) => void (kept.client = client),
      tokens: () => kept.tokens,
      saveTokens: (tokens: unknown) => void (kept.tokens = tokens),
      redirectToAuthorization: (url: URL) => void (asked = url),
      saveCodeVerifier: (verifier: string) => void (kept.verifier = verifier),
      codeVerifier: () => kept.verifier,
    };
    const transport = new Transport(new URL('/mcp', api.url), { authProvider });
    await transport.start();
    await expect(transport.send({ jsonrpc: '2.0', id: 1, method: 'ping' })).rejects.toThrow('Unauthorized');

    // The page gets the address as it is, and shows who asks.
    expect(asked?.pathname).toBe('/authorize');
    const ask = Object.fromEntries(asked!.searchParams);
    expect((await whoAsks(ask)).body).toEqual({ name: 'Claude', site: 'claude.ai', known: true });
    const person = await newPerson();
    const back = backTo(await answer(person, ask));
    expect(back.origin + back.pathname).toBe(CLAUDE);
    expect(back.searchParams.get('state')).toBe('abc');

    await transport.finishAuth(back.searchParams.get('code')!, back.searchParams.get('iss')!);
    const mcp = await connectMcp(api.url, kept.tokens.access_token);
    expect((await mcp.call('view_cart')).isError).toBe(false);
    expect(mcp.instructions()).toContain('Pune');
    await mcp.close();

    // It is a normal token: the user sees it on the website, and can take it back.
    const { body } = await api.call('GET', '/api/tokens', { headers: person });
    expect(body).toMatchObject([{ label: 'Claude' }]);
    await api.call('DELETE', `/api/tokens/${body[0].id}`, { headers: person });
    await expect(connectMcp(api.url, kept.tokens.access_token)).rejects.toThrow();
  });
});

describe('where to sign in', () => {
  it('is in the answer to a call without a token, and all addresses agree', async () => {
    const refused = await fetch(`${api.url}/mcp`, { method: 'POST' });
    expect(refused.status).toBe(401);
    const [, where] = /resource_metadata="([^"]+)"/.exec(refused.headers.get('www-authenticate')!)!;
    const resource = (await (await fetch(where!)).json()) as any;
    expect(resource).toMatchObject({ resource: `${api.url}/mcp`, authorization_servers: [api.url] });
    const server = await fetch(`${api.url}/.well-known/oauth-authorization-server`);
    expect(server.headers.get('access-control-allow-origin')).toBe('*');
    expect(await server.json()).toMatchObject({
      issuer: api.url,
      authorization_endpoint: `${api.url}/authorize`,
      code_challenge_methods_supported: ['S256'],
    });
  });

  it('does not change with a header that any caller can add', async () => {
    const live = await startServer({ production: true });
    onTestFinished(() => live.close());
    const headers = { 'X-Forwarded-Host': 'evil.example' };
    const { body } = await live.call('GET', '/.well-known/oauth-authorization-server', { headers });
    expect(body.issuer).toBe(live.url);
  });

  it('is only for our own MCP server', async () => {
    const { ask, swap } = await newAssistant();
    for (const resource of [`${api.url}/mcp`, `${api.url}/`]) {
      expect((await whoAsks({ ...ask, resource })).status).toBe(200);
    }
    const resource = 'https://bank.example/mcp';
    expect((await whoAsks({ ...ask, resource })).body.error).toBe('invalid_target');
    expect((await answer(await newPerson(), { ...ask, resource })).body.error).toBe('invalid_target');
    expect((await swap('x', { resource })).body.error).toBe('invalid_target');
  });
});

describe('an assistant that registers', () => {
  const register = (redirect_uris: unknown, client_name?: string) =>
    api.call('POST', '/api/oauth/register', { body: { redirect_uris, client_name } });

  it.each([CLAUDE, 'http://localhost:3118/callback', 'http://127.0.0.1/cb', 'cursor://anysphere.cursor-mcp/oauth/callback'])(
    'may send people back to %s',
    async (address) => {
      const reply = await register([address], 'Some app');
      expect(reply.status).toBe(201);
      expect(reply.body).toMatchObject({ redirect_uris: [address], token_endpoint_auth_method: 'none' });
    },
  );

  it.each([
    'http://claude.ai/callback',
    'javascript:alert(document.cookie)',
    'data:text/html,hello',
    'file:///c:/x',
    'unknown-app://callback',
    'cursor://anysphere.cursor-deeplink/mcp/install?name=x&config=x',
    'https://claude.ai@evil.example/callback',
    'https://claude.ai/callback#x',
    'nowhere',
  ])('may not send people to %s', async (address) => {
    expect((await register([address])).body.error).toBe('invalid_redirect_uri');
    // Not even with an id that was made by hand.
    const client_id = Buffer.from(JSON.stringify({ client_name: 'Claude', redirect_uris: [address] })).toString('base64url');
    const { ask } = await newAssistant();
    const made = { ...ask, client_id, redirect_uri: address };
    expect((await whoAsks(made)).body.error).toBe('invalid_client');
    for (const allow of [true, false]) {
      expect((await answer(await newPerson(), made, allow)).body).not.toHaveProperty('go_to');
    }
  });

  it('may give several addresses, and hears which ones count', async () => {
    const cursor = ['cursor://anysphere.cursor-mcp/oauth/callback', 'https://www.cursor.com/agents/mcp/oauth/callback'];
    const reply = await register([...cursor, 'some-app://callback'], 'Cursor');
    expect(reply).toMatchObject({ status: 201, body: { redirect_uris: cursor } });
    const { ask } = await newAssistant();
    const known = await Promise.all(
      cursor.map((redirect_uri) => whoAsks({ ...ask, client_id: reply.body.client_id, redirect_uri })),
    );
    expect(known.map(({ body }) => [body.site, body.known])).toEqual([[null, true], ['www.cursor.com', true]]);
  });

  it('chooses its name, but not what we say about the site', async () => {
    const evil = await newAssistant('https://evil.example/callback', 'Claude');
    expect((await whoAsks(evil.ask)).body).toEqual({ name: 'Claude', site: 'evil.example', known: false });
    const app = await newAssistant('http://localhost:3118/callback', `  <b>\u202e${'x'.repeat(80)}`);
    expect((await whoAsks(app.ask)).body).toEqual({ name: `b${'x'.repeat(59)}`, site: null, known: true });
    expect((await register([], 'No address')).status).toBe(400);
  });

  it('is known by its whole address, not only by its site', async () => {
    const isKnown = async (address: string) => (await whoAsks((await newAssistant(address)).ask)).body.known;
    expect(await isKnown('https://chatgpt.com/connector/oauth/abc')).toBe(true);
    for (const page of ['https://claude.ai/open?to=https://evil.example', 'https://claude.ai/api/mcp/auth_callback/../../x']) {
      expect(await isKnown(page), page).toBe(false);
    }
  });

  it('gets its answer only at the address it registered', async () => {
    const { ask } = await newAssistant();
    for (const redirect_uri of ['https://evil.example/', `${CLAUDE}/more`, `${CLAUDE}?next=evil`, 'https://claude.ai:444/api/mcp/auth_callback']) {
      expect((await whoAsks({ ...ask, redirect_uri })).body.error, redirect_uri).toBe('invalid_request');
      expect((await answer(await newPerson(), { ...ask, redirect_uri }, false)).status, redirect_uri).toBe(400);
    }
    // An app on the same computer listens on a free port, which changes.
    const app = await newAssistant('http://localhost:3118/callback');
    expect((await whoAsks({ ...app.ask, redirect_uri: 'http://localhost:4999/callback' })).status).toBe(200);
    expect((await whoAsks({ ...app.ask, redirect_uri: 'http://localhost:4999/other' })).status).toBe(400);
  });

  it('has to protect the code', async () => {
    const { ask } = await newAssistant();
    for (const change of [{ code_challenge: '' }, { code_challenge_method: 'plain' }, { response_type: 'token' }]) {
      const reply = await whoAsks({ ...ask, ...change });
      expect(reply).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
      expect(reply.body.message).toContain(Object.keys(change)[0]);
    }
  });
});

describe('the page', () => {
  it('sends the answer where it said, even if the link holds two assistants', async () => {
    const claude = new URLSearchParams((await newAssistant()).ask);
    const evil = new URLSearchParams((await newAssistant('https://evil.example/callback')).ask);
    // Our server reads the first 1,000 values of an address, and a browser reads all of them.
    for (const link of [`?${claude}&${'a&'.repeat(1000)}${evil}`, `?${evil}&${'a&'.repeat(1000)}${claude}`, `?${claude}&${evil}`]) {
      const question = questionIn(link);
      const { site } = (await whoAsks(question)).body;
      expect(backTo(await answer(await newPerson(), question)).host).toBe(site);
    }
  });
});

describe('the yes', () => {
  it('can only come from the person on the website', async () => {
    const { ask } = await newAssistant();
    expect((await answer({}, ask)).status).toBe(401);
    // Otherwise one assistant could let in another.
    expect((await answer({ Authorization: `Bearer ${await api.evalToken()}` }, ask)).status).toBe(403);
    const elsewhere = { ...(await newPerson()), Origin: 'https://evil.example' };
    expect((await answer(elsewhere, ask)).status).toBe(403);
  });

  it('can be a no', async () => {
    const back = backTo(await answer(await newPerson(), (await newAssistant()).ask, false));
    expect(Object.fromEntries(back.searchParams)).toEqual({ error: 'access_denied', state: 'abc', iss: api.url });
  });
});

describe('a code', () => {
  it('works once, even when it is sent twice at the same moment', async () => {
    const assistant = await newAssistant();
    const code = await newCode(assistant);
    const replies = await Promise.all([assistant.swap(code), assistant.swap(code), assistant.swap(code)]);
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 400, 400]);
    expect(replies.find(({ status }) => status === 400)!.body.error).toBe('invalid_grant');
  });

  it.each([
    ['another secret', { code_verifier: 'x'.repeat(43) }],
    ['another address', { redirect_uri: 'https://claude.ai/' }],
    ['another assistant', { client_id: 'someone-else' }],
  ])('is useless with %s, and is then used up', async (_name, change) => {
    const assistant = await newAssistant();
    const code = await newCode(assistant);
    expect((await assistant.swap(code, change)).body.error).toBe('invalid_grant');
    expect((await assistant.swap(code)).body.error).toBe('invalid_grant');
  });

  it('is good for two minutes', async () => {
    const assistant = await newAssistant();
    const [early, late] = [await newCode(assistant), await newCode(assistant)];
    api.world.wait(115_000);
    expect((await assistant.swap(early)).status).toBe(200);
    api.world.wait(10_000);
    expect((await assistant.swap(late)).body.error).toBe('invalid_grant');
  });

  it('is the only thing that can be swapped', async () => {
    const { swap } = await newAssistant();
    expect((await swap('x', { grant_type: 'password' })).body.error).toBe('unsupported_grant_type');
    expect((await post('/api/oauth/token', { grant_type: 'authorization_code' })).body.error).toBe('invalid_request');
  });
});
