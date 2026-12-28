import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenieMessage } from '../src/shared/chat';
import { awaitReply, endOf } from '../src/web/lateReply';

const said = { id: '1', role: 'user', parts: [{ type: 'text', text: 'a dosa please' }] } as GenieMessage;
const reply = (...parts: object[]) => ({ id: '2', role: 'assistant', parts }) as GenieMessage;
const answered = [said, reply({ type: 'step-start' }, { type: 'text', text: 'Here you go.' })];

it('knows how a saved conversation ends', () => {
  expect(endOf([])).toBe('fine');
  expect(endOf(answered)).toBe('fine');
  expect(endOf([...answered, said])).toBe('coming');
  expect(endOf([said, reply()])).toBe('failed');
  expect(endOf([said, reply({ type: 'step-start' })])).toBe('failed');
});

describe('a page that was loaded during a reply', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** What the server says at each try. The last one repeats. */
  function start(...tries: (GenieMessage[] | Error)[]) {
    const load = vi.fn(async () => {
      const found = tries.length > 1 ? tries.shift()! : tries[0]!;
      if (found instanceof Error) throw found;
      return found;
    });
    const done = vi.fn();
    return { load, done, stop: awaitReply(load, done) };
  }

  it('asks every two seconds, and never again once the reply is there', async () => {
    const { load, done } = start([said], new Error('offline'), [], answered);
    await vi.advanceTimersByTimeAsync(7_000);
    expect(load).toHaveBeenCalledTimes(3);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(load).toHaveBeenCalledTimes(4);
    expect(done.mock.calls).toEqual([[answered]]);
  });

  it('hears about a reply that failed', async () => {
    const failed = [said, reply()];
    const { done } = start(failed);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(done.mock.calls).toEqual([[failed]]);
  });

  it('gives up after a minute', async () => {
    const { load, done } = start([said]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(load).toHaveBeenCalledTimes(30);
    expect(done.mock.calls).toEqual([[undefined]]);
  });

  it('stops when the user starts another chat, even in the middle of a try', async () => {
    const { load, done, stop } = start(answered);
    vi.advanceTimersByTime(2_000);
    stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(load).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();
  });
});
