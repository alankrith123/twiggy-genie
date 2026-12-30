import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { modelFactory, type ModelFactory, type ModelSettings } from '../src/server/agent/model';
import { startServer, type TestServer } from './helpers/server';

/** The real Groq client, talking to a server that stands in for Groq. */
let api: TestServer;
let current: ModelFactory;
beforeAll(async () => {
  api = await startServer({ models: (onWait) => current(onWait) });
});
afterAll(() => api.close());

type Reply = (send: (event: object) => void, request: any) => { status?: number; headers?: object } | void;

/** Stands in for a provider: answers with whatever the test queued, and keeps what it was asked. */
async function standIn(replies: Reply[], { givesName = true } = {}) {
  const requests: any[] = [];
  const keys: (string | undefined)[] = [];
  const server = await new Promise<Server>((resolve) => {
    const listening = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      keys.push(req.headers.authorization);
      const request = requests[requests.push(JSON.parse(body)) - 1];
      const events: object[] = [];
      const send = (event: object) => events.push({ ...(givesName && { model: request.model }), ...event });
      const { status = 200, headers = {} } = replies.shift()!(send, request) ?? {};
      res.writeHead(status, { 'Content-Type': status === 200 ? 'text/event-stream' : 'application/json', ...headers });
      if (status === 200) for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`);
      res.end(status === 200 ? 'data: [DONE]\n\n' : JSON.stringify(events[0] ?? {}));
    }).listen(0, '127.0.0.1', () => resolve(listening));
  });
  onTestFinished(() => void server.close());
  return { requests, keys, server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/openai/v1` };
}

/** The app with a stand-in for api.groq.com, and one user who talks to it. */
async function fakeGroq(replies: Reply[], settings: Partial<ModelSettings> = {}) {
  const { requests, keys, url } = await standIn(replies);
  current = modelFactory({
    LLM_PROVIDER: 'groq',
    LLM_MODEL: 'openai/gpt-oss-120b',
    LLM_BASE_URL: url,
    GROQ_API_KEY: 'test-key',
    ...settings,
  })!;

  const token = await api.evalToken();
  const chatId = randomUUID();
  return {
    requests,
    keys,
    asked: () => requests.splice(0).map((request) => request.model.split('/')[1]),
    orders: async () => (await api.call('GET', '/api/orders', { token })).body,
    async say(text: string) {
      const response = await fetch(`${api.url}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ chat_id: chatId, text }),
      });
      const raw = await response.text();
      const reply = (await api.call('GET', '/api/chat', { token })).body.messages.at(-1);
      const words = reply?.parts.map((part: any) => part.text ?? '').join('');
      return { words, metadata: reply?.metadata, error: /"errorText":"([^"]+)"/.exec(raw)?.[1] };
    },
  };
}

const chunk = (delta: object, finish: string | null = null) => ({
  id: 'c',
  object: 'chat.completion.chunk',
  created: 1,
  choices: [{ index: 0, delta, finish_reason: finish }],
});
const says =
  (text: string): Reply =>
  (send) => {
    send(chunk({ role: 'assistant', content: text }));
    send(chunk({}, 'stop'));
  };
const calls =
  (name: string, input: object | ((request: any) => object) = {}): Reply =>
  (send, request) => {
    const args = JSON.stringify(typeof input === 'function' ? input(request) : input);
    const call = { index: 0, id: `call_${randomUUID()}`, type: 'function', function: { name, arguments: args } };
    send(chunk({ role: 'assistant', tool_calls: [call] }));
    send(chunk({}, 'tool_calls'));
  };
const looksInCart = calls('view_cart');
const busy =
  (seconds?: number, status = 429): Reply =>
  () => ({ status, headers: seconds ? { 'retry-after': String(seconds) } : {} });

it('waits out a rate limit and retries a tool call that does not parse', async () => {
  const groq = await fakeGroq(
    [
      busy(1),
      (send) => send({ error: { message: 'Failed to call a function.', type: 'invalid_request_error', code: 'tool_use_failed', failed_generation: '{oops' } }),
      says('Hello there.'),
    ],
    { LLM_RESERVE_MODELS: [] },
  );
  const { words, metadata } = await groq.say('hi');
  expect(words).toBe('Hello there.');
  expect(metadata.waited_ms).toBeGreaterThanOrEqual(1000);
  // The refused request does not count, the broken one does.
  expect(metadata).toMatchObject({ model: 'openai/gpt-oss-120b', steps: 2 });
  expect(groq.requests).toHaveLength(3);
  expect(groq.requests[0]).toMatchObject({
    model: 'openai/gpt-oss-120b',
    stream: true,
    reasoning_effort: 'low',
    parallel_tool_calls: false,
  });
  expect(groq.requests[0].tools).toHaveLength(8);
});

it('asks the next model when one is busy, and says who answered', async () => {
  const groq = await fakeGroq([looksInCart, busy(1), says('It is empty.'), says('Hi.'), says('Me again.')]);
  const first = await groq.say('what is in my cart?');
  expect(first).toMatchObject({
    words: 'It is empty.',
    metadata: { model: 'openai/gpt-oss-120b + openai/gpt-oss-20b', waited_ms: 0, steps: 2 },
  });
  expect(groq.asked()).toEqual(['gpt-oss-120b', 'gpt-oss-120b', 'gpt-oss-20b']);

  // It remembers who is busy, and goes back to the best one as soon as it is free.
  await groq.say('hi');
  expect(groq.asked()).toEqual(['gpt-oss-20b']);
  await sleep(1000);
  await groq.say('hi');
  expect(groq.asked()).toEqual(['gpt-oss-120b']);
});

it('asks only gpt-oss to think little, because the same setting makes Qwen forget the dish in a search', async () => {
  const groq = await fakeGroq([busy(20), busy(20), says('Hi.')]);
  await groq.say('hi');
  expect(groq.requests.map(({ model, reasoning_effort }) => [model, reasoning_effort])).toEqual([
    ['openai/gpt-oss-120b', 'low'],
    ['openai/gpt-oss-20b', 'low'],
    ['qwen/qwen3.8-27b', undefined],
  ]);

  // Not every provider puts "openai/" in front of the name.
  const elsewhere = await fakeGroq([says('Hi.')], { LLM_MODEL: 'gpt-oss-120b', LLM_RESERVE_MODELS: [] });
  await elsewhere.say('hi');
  expect(elsewhere.requests[0].reasoning_effort).toBe('low');
});

it('counts an overloaded model as busy, and passes over a reserve model that is gone', async () => {
  const groq = await fakeGroq([busy(undefined, 503), busy(undefined, 404), says('Hi.')]);
  expect((await groq.say('hi')).metadata.model).toBe('qwen/qwen3.8-27b');
  expect(groq.asked()).toEqual(['gpt-oss-120b', 'gpt-oss-20b', 'qwen3.8-27b']);
});

it('waits only when all of them are busy, for the one that is free first', async () => {
  const groq = await fakeGroq([busy(20), busy(1), busy(9), says('Hi.')]);
  const { metadata } = await groq.say('hi');
  expect(metadata.waited_ms).toBeGreaterThan(900);
  expect(metadata.waited_ms).toBeLessThan(1600);
  expect(groq.asked()).toEqual(['gpt-oss-120b', 'gpt-oss-20b', 'qwen3.8-27b', 'gpt-oss-20b']);
});

it('says how long it will be, instead of waiting, when the day is used up', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const groq = await fakeGroq([busy(864), busy(700), busy(800)]);
  const started = Date.now();
  expect((await groq.say('hi')).error).toBe('Genie is very busy right now. Please try again in about 12 minutes.');
  expect((await groq.say('hi')).error).toMatch(/^Genie is very busy right now\./);
  log.mockRestore();
  expect(Date.now() - started).toBeLessThan(1000);
  expect(groq.asked()).toHaveLength(3);
});

it('adds up the waits of one reply', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const groq = await fakeGroq([busy(1), looksInCart, busy(2)], { LLM_RESERVE_MODELS: [], LLM_LONGEST_WAIT_S: 2 });
  expect((await groq.say('hi')).error).toBe('Genie is very busy right now. Please try again in about 5 seconds.');
  log.mockRestore();
});

it('does not hide a wrong key behind a reserve model', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const groq = await fakeGroq([busy(undefined, 401)]);
  expect((await groq.say('hi')).error).toBe('Genie lost its train of thought. Please send that again.');
  log.mockRestore();
  expect(groq.asked()).toEqual(['gpt-oss-120b']);
});

describe('a backup at a second provider', () => {
  const NAME = '@cf/openai/gpt-oss-120b';
  const allBusy = (seconds: number) => [busy(seconds), busy(seconds), busy(seconds)];
  const thinksAndLooks: Reply = (send, request) => {
    send(chunk({ role: 'assistant', reasoning: 'I need the cart.' }));
    looksInCart(send, request);
  };
  const breaksOff: Reply = (send) => {
    send(chunk({ role: 'assistant', content: 'I fou' }));
    send({ error: { message: 'Something went wrong.' } });
  };

  async function withBackup(groqReplies: Reply[], backupReplies: Reply[]) {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    const backup = await standIn(backupReplies, { givesName: false });
    const groq = await fakeGroq(groqReplies, {
      LLM_BACKUP_BASE_URL: backup.url,
      LLM_BACKUP_API_KEY: 'backup-key',
      LLM_BACKUP_MODEL: NAME,
    });
    return { groq, backup, log };
  }

  it('answers at once when every other model is busy, and each provider only gets its own key', async () => {
    const { groq, backup } = await withBackup(allBusy(60), [says('Hi.'), says('Me again.')]);
    expect(await groq.say('hi')).toMatchObject({ words: 'Hi.', metadata: { model: NAME, waited_ms: 0, steps: 1 } });
    expect(await groq.say('hi')).toMatchObject({ words: 'Me again.' });
    expect(groq.keys).toEqual(Array(3).fill('Bearer test-key'));
    expect(backup.keys).toEqual(Array(2).fill('Bearer backup-key'));
    expect(JSON.stringify([groq.requests, backup.requests])).not.toMatch(/test-key|backup-key/);
    expect(backup.requests[0]).toMatchObject({ model: NAME, reasoning_effort: 'low', parallel_tool_calls: false });
  });

  it('takes over in the middle of a reply, in a form that any provider takes', async () => {
    const { groq, backup } = await withBackup([thinksAndLooks, ...allBusy(60)], [says('It is empty.')]);
    const { words, metadata } = await groq.say('what is in my cart?');
    expect(words).toBe('It is empty.');
    // This provider says neither its model's name nor how many tokens it took.
    expect(metadata).toMatchObject({ model: `openai/gpt-oss-120b + ${NAME}`, input_tokens: 0, output_tokens: 0 });

    const { messages, ...rest } = backup.requests[0];
    const usual = ['model', 'max_tokens', 'temperature', 'stream', 'stream_options', 'tools', 'tool_choice'];
    expect(Object.keys(rest).sort()).toEqual([...usual, 'parallel_tool_calls', 'reasoning_effort'].sort());
    expect(messages.map((message: any) => [message.role, Object.keys(message).sort().join(' ')])).toEqual([
      ['system', 'content role'],
      ['user', 'content role'],
      ['assistant', 'content role tool_calls'],
      ['tool', 'content role tool_call_id'],
    ]);
    // What Cloudflare asks for: text in every message, and one type and a description for every field.
    expect(messages[2].content).toBe('');
    const fields = rest.tools.flatMap((tool: any) => Object.values(tool.function.parameters.properties));
    expect(fields.length).toBeGreaterThan(20);
    for (const { type, description } of fields) expect([typeof type, typeof description]).toEqual(['string', 'string']);
    expect(messages[3]).toMatchObject({ tool_call_id: messages[2].tool_calls[0].id });
  });

  it('can finish an order that the first provider began', async () => {
    const approved = ({ messages }: any) => ({ confirmation_id: /conf_[\w-]+/.exec(messages.at(-1).content)![0] });
    const question = 'One dosa, ₹343. Shall I place this order?';
    const { groq, backup } = await withBackup(
      [
        calls('search_restaurants', { query: 'mysore masala dosa' }),
        calls('add_to_cart', { dish_id: 'D0001' }),
        ...allBusy(60),
      ],
      [calls('preview_order'), says(question), calls('place_order', approved), says('Ordered!')],
    );
    expect((await groq.say('a mysore masala dosa please')).words).toBe(question);
    expect(await groq.orders()).toEqual([]);
    expect((await groq.say('yes')).words).toBe('Ordered!');
    expect(await groq.orders()).toMatchObject([{ total: 343, items: [{ dish_id: 'D0001', quantity: 1 }] }]);
    expect(backup.requests).toHaveLength(4);
  });

  it('steps back as soon as the first provider is free, even in the same reply', async () => {
    const { groq, backup } = await withBackup([...allBusy(0.001), says('It is empty.'), says('Hi.')], [thinksAndLooks]);
    const { words, metadata } = await groq.say('what is in my cart?');
    expect(words).toBe('It is empty.');
    expect(metadata.model).toBe(`${NAME} + openai/gpt-oss-120b`);
    expect((await groq.say('hi')).metadata.model).toBe('openai/gpt-oss-120b');
    expect(backup.requests).toHaveLength(1);
  });

  it.each<[string, Reply[]]>([
    ['its day is used up', [busy()]],
    ['its key is wrong', [busy(undefined, 401)]],
    ['it breaks off twice', [breaksOff, breaksOff]],
  ])('is left alone when %s, and the user hears when the others are free', async (_, replies) => {
    const asked = replies.length;
    // Groq's free plan gives a call back every 14.4 minutes.
    const { groq, backup, log } = await withBackup(allBusy(864), replies);
    const answer = 'Genie is very busy right now. Please try again in about 15 minutes.';
    expect((await groq.say('hi')).error).toBe(answer);
    expect((await groq.say('hi')).error).toBe(answer);
    expect(backup.requests).toHaveLength(asked);
    expect(groq.requests).toHaveLength(3);
    const lines = log.mock.calls.map((line) => line.join(' '));
    expect(lines.filter((line) => line.startsWith(`${NAME} is left alone`))).toHaveLength(1);
    expect(lines.join()).not.toMatch(/test-key|backup-key/);
  });

  it('does not stand in the way of a short wait when it fails', async () => {
    const { groq } = await withBackup([...allBusy(1), says('Hi.')], [busy()]);
    const { words, metadata } = await groq.say('hi');
    expect(words).toBe('Hi.');
    expect(metadata.model).toBe('openai/gpt-oss-120b');
    expect(metadata.waited_ms).toBeGreaterThan(900);
  });

  it('is waited for when it says that it is free first', async () => {
    const { groq } = await withBackup(allBusy(100), [busy(1), says('Hi.')]);
    const { words, metadata } = await groq.say('hi');
    expect(words).toBe('Hi.');
    expect(metadata.model).toBe(NAME);
    expect(metadata.waited_ms).toBeGreaterThan(900);
  });

  it('gets one more try when it breaks off once', async () => {
    const { groq, backup } = await withBackup(allBusy(100), [breaksOff, says('Hi.')]);
    expect((await groq.say('hi')).words).toBe('Hi.');
    expect(backup.requests).toHaveLength(2);
  });

  it('is not blamed when the reply is stopped', async () => {
    const { backup, log } = await withBackup(allBusy(100), []);
    backup.server.removeAllListeners('request');
    const stop = new AbortController();
    const model = current(() => {}) as any;
    const step = model.doStream({ prompt: [], abortSignal: stop.signal });
    const reached = new Promise((resolve) => backup.server.once('request', resolve));
    await reached;
    stop.abort();
    await expect(step).rejects.toMatchObject({ name: 'AbortError' });
    expect(log).not.toHaveBeenCalled();
  });

  /** Lets time run out for one step of the backup after the other, as soon as each has reached it. */
  function timeRunsOut(backup: Awaited<ReturnType<typeof standIn>>, times: number) {
    const answer = backup.server.listeners('request')[0] as (...args: unknown[]) => void;
    const limits: AbortController[] = [];
    const timeout = AbortSignal.timeout;
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      if (ms !== 20_000) return timeout.call(AbortSignal, ms);
      return limits[limits.push(new AbortController()) - 1]!.signal;
    });
    onTestFinished(() => spy.mockRestore());
    backup.server.removeAllListeners('request').on('request', (...args) => {
      if (limits.length > times) answer(...args);
      else limits.at(-1)!.abort(new DOMException('Too slow', 'TimeoutError'));
    });
    return limits;
  }

  it('gets one more try when it does not answer in time', async () => {
    const { groq, backup, log } = await withBackup(allBusy(100), [says('Hi.')]);
    timeRunsOut(backup, 1);
    expect(await groq.say('hi')).toMatchObject({ words: 'Hi.', metadata: { model: NAME } });
    expect(log).not.toHaveBeenCalled();
  });

  it('counts as broken when it does not answer in time twice', async () => {
    const { groq, backup } = await withBackup(allBusy(100), []);
    const limits = timeRunsOut(backup, 2);
    expect((await groq.say('hi')).error).toBe('Genie is very busy right now. Please try again in about 2 minutes.');
    expect(limits).toHaveLength(2);
  });

  it.each<[string, Partial<ModelSettings>]>([
    ['the key is missing', { LLM_BACKUP_BASE_URL: 'http://127.0.0.1:9', LLM_BACKUP_MODEL: NAME }],
    ['the address is not one', { LLM_BACKUP_BASE_URL: 'cloudflare', LLM_BACKUP_API_KEY: 'k', LLM_BACKUP_MODEL: NAME }],
  ])('is off, with a warning, when %s', async (_, settings) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const groq = await fakeGroq([busy(1), busy(1), busy(1), says('Hi.')], settings);
    expect(warn.mock.calls.flat()).toEqual([expect.stringContaining('The backup model is off.')]);
    warn.mockRestore();
    expect((await groq.say('hi')).words).toBe('Hi.');
  });

  it('is off when only one model may answer, as in an eval run', async () => {
    const backup = await standIn([]);
    const groq = await fakeGroq([busy(1), says('Hi.')], {
      LLM_RESERVE_MODELS: [],
      LLM_BACKUP_BASE_URL: backup.url,
      LLM_BACKUP_API_KEY: 'backup-key',
      LLM_BACKUP_MODEL: NAME,
    });
    expect((await groq.say('hi')).metadata.model).toBe('openai/gpt-oss-120b');
    expect(backup.requests).toEqual([]);
  });
});

describe('the last models at OpenRouter', () => {
  const LAST = 'openai/gpt-oss-120b';
  const SECOND = 'b/two';
  const allBusy = () => [busy(60), busy(60), busy(60)];

  /** Stand-ins for all three providers. Without `backupReplies` there is no backup. */
  async function withLast(groqReplies: Reply[], backupReplies: Reply[] | null, lastReplies: Reply[], settings = {}) {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    const backup = backupReplies && (await standIn(backupReplies, { givesName: false }));
    const last = await standIn(lastReplies);
    const groq = await fakeGroq(groqReplies, {
      ...(backup && { LLM_BACKUP_BASE_URL: backup.url, LLM_BACKUP_API_KEY: 'backup-key', LLM_BACKUP_MODEL: '@cf/one' }),
      OPENROUTER_API_KEY: 'last-key',
      OPENROUTER_BASE_URL: last.url,
      ...settings,
    });
    return { groq, backup, last };
  }

  it('answer only after the backup, and get only their own key', async () => {
    const { groq, backup, last } = await withLast(allBusy(), [busy()], [says('Hi.'), says('Me again.')]);
    expect(await groq.say('hi')).toMatchObject({ words: 'Hi.', metadata: { model: LAST, waited_ms: 0, steps: 1 } });
    expect(await groq.say('hi')).toMatchObject({ words: 'Me again.' });
    expect(groq.requests).toHaveLength(3);
    expect(backup!.requests).toHaveLength(1);
    expect(last.keys).toEqual(Array(2).fill('Bearer last-key'));
    expect(JSON.stringify([groq.requests, backup!.requests, last.requests])).not.toMatch(/test-key|backup-key|last-key/);
    // Only there, because no other provider knows that field.
    const keepsNothing = { provider: { zdr: true } };
    expect(last.requests[0]).toMatchObject({ model: LAST, reasoning_effort: 'low', parallel_tool_calls: false, ...keepsNothing });
    for (const request of [...groq.requests, ...backup!.requests]) expect(request).not.toHaveProperty('provider');
  });

  it('are asked in the order of the settings, the second one when the first has no credit', async () => {
    const { groq, last } = await withLast(allBusy(), [busy()], [busy(undefined, 402), says('Hi.'), says('Me again.')], {
      OPENROUTER_MODELS: [LAST, SECOND],
    });
    expect(await groq.say('hi')).toMatchObject({ words: 'Hi.', metadata: { model: SECOND, waited_ms: 0 } });
    expect(await groq.say('hi')).toMatchObject({ words: 'Me again.' });
    expect(last.requests.map(({ model, reasoning_effort, provider }) => [model, reasoning_effort, provider])).toEqual([
      [LAST, 'low', { zdr: true }],
      [SECOND, undefined, { zdr: true }],
      [SECOND, undefined, { zdr: true }],
    ]);
  });

  it('are not asked while the backup answers', async () => {
    const { groq, last } = await withLast(allBusy(), [says('Hi.')], []);
    expect((await groq.say('hi')).metadata.model).toBe('@cf/one');
    expect(last.requests).toEqual([]);
  });

  it('work without a backup, with the models from the settings', async () => {
    const { groq, last } = await withLast(allBusy(), null, [says('Hi.')], { OPENROUTER_MODELS: ['a/one'] });
    expect((await groq.say('hi')).words).toBe('Hi.');
    expect(last.requests[0].model).toBe('a/one');
  });

  it('are off when only one model may answer, as in an eval run', async () => {
    const { groq, last } = await withLast([busy(1), says('Hi.')], null, [], { LLM_RESERVE_MODELS: [] });
    expect((await groq.say('hi')).metadata.model).toBe('openai/gpt-oss-120b');
    expect(last.requests).toEqual([]);
  });
});

it.each([
  ['none', '300', [], 300],
  ['a/one, b/two', '', ['a/one', 'b/two'], undefined],
  ['', '', undefined, undefined],
])('reads the settings for reserve models "%s" and the longest wait "%s"', async (models, wait, list, seconds) => {
  vi.stubEnv('DATABASE_URL', 'postgres://not-used');
  vi.stubEnv('LLM_RESERVE_MODELS', models);
  vi.stubEnv('LLM_LONGEST_WAIT_S', wait);
  vi.resetModules();
  const { env } = await import('../src/server/env');
  vi.unstubAllEnvs();
  expect(env.LLM_RESERVE_MODELS).toEqual(list);
  expect(env.LLM_LONGEST_WAIT_S).toBe(seconds);
});

it('reads the models at OpenRouter as a list', async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://not-used');
  vi.stubEnv('OPENROUTER_MODELS', 'a/one, b/two');
  vi.resetModules();
  const { env } = await import('../src/server/env');
  vi.unstubAllEnvs();
  expect(env.OPENROUTER_MODELS).toEqual(['a/one', 'b/two']);
});
