import { didNothing, type GenieMessage } from '../shared/chat';

const ASK_EVERY_MS = 2_000;
const ASK_FOR_MS = 60_000;

/**
 * How a conversation from the server ends: with a reply that is still coming, with one that failed, or
 * well. A reply that is under way when the page is loaded does not stream in. The server finishes it anyway.
 */
export function endOf(messages: GenieMessage[]): 'coming' | 'failed' | 'fine' {
  const last = messages.at(-1);
  if (last?.role === 'user') return 'coming';
  return last && didNothing(last) ? 'failed' : 'fine';
}

/**
 * Loads the conversation again until the reply is in it. After a minute it gives up, and `done` gets
 * nothing. Returns a function that stops it.
 */
export function awaitReply(
  load: () => Promise<GenieMessage[]>,
  done: (messages: GenieMessage[] | undefined) => void,
): () => void {
  const until = Date.now() + ASK_FOR_MS;
  let stopped = false;
  let next: ReturnType<typeof setTimeout>;

  const ask = async () => {
    // A failed try is no reason to stop: the connection may be back for the next one.
    const messages = await load().catch(() => []);
    if (stopped) return;
    if (messages.length > 0 && endOf(messages) !== 'coming') done(messages);
    else if (Date.now() >= until) done(undefined);
    else next = setTimeout(ask, ASK_EVERY_MS);
  };
  next = setTimeout(ask, ASK_EVERY_MS);

  return () => {
    stopped = true;
    clearTimeout(next);
  };
}
