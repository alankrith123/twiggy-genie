import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { modelFactory, type ModelFactory, type ModelSettings } from '../src/server/agent/model';
import { startServer, type TestServer } from './helpers/server';

/** The real Groq client, talking to a server that stands in for Groq. */
let api: TestServer;
let current: ModelFactory;
beforeAll(async () => {
  api = await startServer({ models: (onWait) => current(onWait) });
});
afterAll(() => api.close());

type Reply = (send: (event: object) => void) => { status?: number; headers?: object } | void;

/** Stands in for api.groq.com, answers with whatever the test queued, and puts it to use. */
async function fakeGroq(replies: Reply[], settings: Partial<ModelSettings> = {}) {
  const requests: any[] = [];
  const server = await new Promise<Server>((resolve) => {
    const listening = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { model } = requests[requests.push(JSON.parse(body)) - 1];
      const events: object[] = [];
      const { status = 200, headers = {} } = replies.shift()!((event) => events.push({ model, ...event })) ?? {};
      res.writeHead(status, { 'Content-Type': status === 200 ? 'text/event-stream' : 'application/json', ...headers });
      if (status === 200) for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`);
      res.end(status === 200 ? 'data: [DONE]\n\n' : JSON.stringify(events[0] ?? {}));
    }).listen(0, '127.0.0.1', () => resolve(listening));
  });
  onTestFinished(() => void server.close());
  current = modelFactory({
    LLM_PROVIDER: 'groq',
    LLM_MODEL: 'openai/gpt-oss-120b',
    LLM_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/openai/v1`,
    GROQ_API_KEY: 'test-key',
    ...settings,
  })!;

  const token = await api.evalToken();
  const chatId = randomUUID();
  return {
    requests,
    asked: () => requests.splice(0).map((request) => request.model.split('/')[1]),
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
const looksInCart: Reply = (send) => {
  const call = { index: 0, id: 'call_1', type: 'function', function: { name: 'view_cart', arguments: '{}' } };
  send(chunk({ role: 'assistant', tool_calls: [call] }));
  send(chunk({}, 'tool_calls'));
};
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
