import { wrapLanguageModel } from 'ai';
import { setTimeout as sleep } from 'node:timers/promises';
import { reasonOf, type ModelFactory, type Part, type Reply, type Request } from './model';

/**
 * Reads each step of the model before the user does. If a step has neither words nor a tool call, or names
 * a price that is in nothing the model was given, it is thrown away and the model tries once more, with a
 * note on what was wrong.
 *
 * The prompt forbids both, but a model forgets. In an eval it offered three dishes with prices, all made up,
 * instead of searching. So the words wait until their step is complete, on Groq about 0.2 s, and then flow
 * in as the model wrote them.
 *
 * If the model fails, `closing` can end the reply in its place. It has nothing for a job that is half done.
 */

export function checked(
  model: ReturnType<ModelFactory>,
  onRequest: () => void,
  closing: () => Part[] | undefined,
) {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: 'v4',
      async wrapStream({ params, model: inner }) {
        const tries: Part[][] = [];
        const ask = async (request: Request) => {
          onRequest();
          const reply = await inner.doStream(request);
          const parts: Part[] = [];
          for await (const part of reply.stream) parts.push(part);
          tries.push(parts);
          // streamText would ask again. There is no need to, if only the last words are missing.
          const failure = parts.find((part) => part.type === 'error');
          if (failure && closing()) throw failure.error;
          return { reply, parts };
        };

        try {
          const first = await ask(params);
          const problem = problemIn(first.parts, params.prompt);
          if (!problem) return resend(first.reply, first.parts);

          const note = { type: 'text' as const, text: `<context>\n${problem}\n</context>` };
          const second = await ask({ ...params, prompt: [...params.prompt, { role: 'user', content: [note] }] });
          if (isEmpty(second.parts)) throw new Error('The model said nothing, twice.');
          // Any price is let through now. It may be a sum, and asking again and again would help nobody.
          return resend(second.reply, addUsage(first.parts, second.parts));
        } catch (error) {
          const last = closing();
          if (!last) throw error;
          console.error('Model error, so code has the last word:', reasonOf(error));
          return resend({}, tries.reduceRight((step, spent) => addUsage(spent, step), last));
        }
      },
    },
  });
}

/** The note for the model. Undefined if the step is fine. */
function problemIn(parts: Part[], prompt: Request['prompt']): string | undefined {
  if (isEmpty(parts)) return 'Your reply was empty. Call the tool that comes next, or answer in words.';
  // The instructions do not count: the prices in them are examples.
  const given = numbersIn(JSON.stringify(prompt.filter((message) => message.role !== 'system')));
  const unknown = pricesIn(wordsIn(parts)).filter((price) => !given.has(price.replace(/\D/g, '')));
  if (unknown.length === 0) return undefined;
  return (
    `Your reply was not sent, because it named ${unknown.join(', ')}, which is in nothing you were given. ` +
    'Dishes and prices have to come from a result. Search first, or answer without them.'
  );
}

/** An error is not empty: streamText knows what to do with it. */
function isEmpty(parts: Part[]): boolean {
  return !wordsIn(parts).trim() && !parts.some((part) => part.type === 'tool-call' || part.type === 'error');
}

function wordsIn(parts: Part[]): string {
  return parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join('');
}

function pricesIn(text: string): string[] {
  return [...new Set(text.match(/₹\s*\d[\d,]*\d|₹\s*\d/g))];
}

/** Both "2,000" and the digits around a comma, which in JSON may just separate two numbers. */
function numbersIn(text: string): Set<string> {
  const grouped = text.match(/\d[\d,]*\d/g) ?? [];
  return new Set([...(text.match(/\d+/g) ?? []), ...grouped.map((number) => number.replaceAll(',', ''))]);
}

/** Between two pieces of text, which are about a word each. */
const PAUSE_MS = 15;
/** However long the reply is. */
const LONGEST_MS = 500;

/** Only words are paced. Thinking and tool calls go on at once, because nobody sees them being written. */
function resend(reply: Omit<Reply, 'stream'>, parts: Part[]): Reply {
  const pause = Math.min(PAUSE_MS, LONGEST_MS / parts.filter((part) => part.type === 'text-delta').length);
  const stream = new ReadableStream<Part>({
    async start(controller) {
      const started = Date.now();
      let sent = 0;
      for (const part of parts) {
        if (part.type === 'text-delta') {
          // By the clock, not by a fixed sleep: timers are late, on Windows by up to 15 ms each.
          const early = started + pause * sent++ - Date.now();
          if (early > 0) await sleep(early);
        }
        controller.enqueue(part);
      }
      controller.close();
    },
  });
  return { ...reply, stream };
}

/** A try that was thrown away cost tokens as well. */
function addUsage(first: Part[], second: Part[]): Part[] {
  const spent = first.find((part) => part.type === 'finish')?.usage;
  if (!spent) return second;
  const sum = <T extends Record<string, number | undefined>>(a: T, b: T) =>
    Object.fromEntries(Object.entries(b).map(([kind, count]) => [kind, (count ?? 0) + (a[kind] ?? 0)])) as T;
  return second.map((part) => {
    if (part.type !== 'finish') return part;
    const inputTokens = sum(spent.inputTokens, part.usage.inputTokens);
    const outputTokens = sum(spent.outputTokens, part.usage.outputTokens);
    return { ...part, usage: { ...part.usage, inputTokens, outputTokens } };
  });
}
