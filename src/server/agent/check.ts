import { wrapLanguageModel } from 'ai';
import { setTimeout as sleep } from 'node:timers/promises';
import { SECOND_CONFIRMATION_ABOVE } from '../../shared/domain';
import { closingStep, needsPreview, type ToolResult } from './closing';
import { reasonOf, type ModelFactory, type Part, type Reply, type Request } from './model';

/**
 * Reads each step of the model before the user does. If a step has neither words nor a tool call, names a
 * price that is in nothing the model was given, or asks for a yes that could not order anything, it is thrown
 * away and the model tries once more, with a note on what was wrong.
 *
 * The prompt forbids all three, but a model forgets. In an eval it offered three dishes with prices, all made
 * up, instead of searching. So the words wait until their step is complete, on Groq about 0.2 s, and then
 * flow in as the model wrote them, without the ids that a small model leaves in.
 *
 * If the model fails, `closingStep` can end the reply in its place. It has nothing for a job that is half
 * done.
 */

export function checked(
  model: ReturnType<ModelFactory>,
  onRequest: () => void,
  /** Of the steps before this one, in the same reply. */
  results: () => ToolResult[],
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
          if (failure && closingStep(results())) throw failure.error;
          return { reply, parts };
        };

        try {
          const first = await ask(params);
          const problem = problemIn(first.parts, params, results());
          if (!problem) return resend(first.reply, withoutIds(first.parts, params));

          const note = { type: 'text' as const, text: `<context>\n${problem.note}\n</context>` };
          const second = await ask({
            ...params,
            prompt: [...params.prompt, { role: 'user', content: [note] }],
            ...(problem.mustLookUp && { toolChoice: { type: 'required' } }),
          });
          if (isEmpty(second.parts)) throw new Error('The model said nothing, twice.');
          // Any price is let through now. It may be a sum, and asking again and again would help nobody.
          return resend(second.reply, addUsage(first.parts, withoutIds(second.parts, params)));
        } catch (error) {
          const last = closingStep(results());
          if (!last) throw error;
          console.error('Model error, so code has the last word:', reasonOf(error));
          return resend({}, tries.reduceRight((step, spent) => addUsage(spent, step), last));
        }
      },
    },
  });
}

interface Problem {
  /** For the model. */
  note: string;
  /** Words are no answer the second time. */
  mustLookUp?: boolean;
}

/**
 * "Shall I place this order?" or "Order kar doon?" at the end. These are the model's own words, and it was told how
 * to ask. What the user says is never read like this.
 */
const ASKS_FOR_YES = /\b(?:(?:place|confirm) (?:it|this|that|the|your|kar\w*)|order kar\w*)\b[^.!?]*\?[^\p{L}\p{N}]*$/iu;

/** A dish and its price, as results.ts writes them. */
const DISH_WITH_PRICE = /D\d{4} [^\\₹]*₹\d/;

/** Undefined if the step is fine. */
function problemIn(parts: Part[], { prompt, toolChoice }: Request, results: ToolResult[]): Problem | undefined {
  const canCallTools = toolChoice?.type !== 'none';
  if (isLast(parts) && canCallTools && needsPreview(results, ASKS_FOR_YES.test(wordsIn(parts)))) {
    const note =
      'Your reply was not sent, because this turn has no preview of the cart yet, so a yes would order nothing. ' +
      'Call preview_order now.';
    return { note };
  }
  if (isEmpty(parts)) return { note: 'Your reply was empty. Call the tool that comes next, or answer in words.' };
  // The instructions do not count: apart from this one, the prices in them are examples.
  const given = JSON.stringify([SECOND_CONFIRMATION_ABOVE, ...prompt.filter((message) => message.role !== 'system')]);
  const numbers = numbersIn(given);
  const unknown = pricesIn(wordsIn(parts)).filter((price) => !numbers.has(price.replace(/\D/g, '')));
  if (unknown.length === 0) return undefined;
  return {
    note:
      `Your reply was not sent, because it named ${unknown.join(', ')}, which is in nothing you were given. ` +
      'Dishes and prices have to come from a result. Search first, or answer without them.',
    // With no dish in sight it cannot be a sum. Told in words only, a model made up the same dishes again.
    // Once per reply is enough: what it says after that may have nothing to do with a dish.
    mustLookUp: canCallTools && results.length === 0 && !DISH_WITH_PRICE.test(given),
  };
}

/** After this step the user has their reply. An error does not end it: streamText knows what to do with one. */
function isLast(parts: Part[]): boolean {
  return !parts.some((part) => part.type === 'tool-call' || part.type === 'error');
}

function isEmpty(parts: Part[]): boolean {
  return isLast(parts) && !wordsIn(parts).trim();
}

function wordsIn(parts: Part[]): string {
  return parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join('');
}

/** The id in front of a name, "D2718 Dabeli", or in brackets after it, "Dabeli (D2718)". */
const SHOWN_ID = /(?<![\w-])(D\d{4}|R\d{3})[:\s]+(?=\*{0,2}\p{Lu})|\s*[([](D\d{4}|R\d{3})[)\]]/gu;

/**
 * Ids are for the tools. The prompt says so, and on the live site a small model still wrote "D2718 Dabeli (Large)",
 * copied from the result. They would also be read aloud, and stay in the chat for the next model to copy.
 */
function withoutIds(parts: Part[], { prompt }: Request): Part[] {
  // "D1204 Sunrise Towers" can be where the user lives.
  const address = /Delivers to: [^\\]*/.exec(JSON.stringify(prompt))?.[0] ?? '';
  const clean = (text: string) =>
    text.replace(SHOWN_ID, (found, inFront?: string, inBrackets?: string) =>
      address.includes((inFront ?? inBrackets)!) ? found : '',
    );
  const written = wordsIn(parts);
  if (clean(written) === written) return parts;
  // An id can be cut in two between the pieces of the model. So the first piece of a text brings all of its words.
  const begun = new Set<string>();
  return parts.flatMap((part): Part[] => {
    if (part.type !== 'text-delta') return [part];
    if (begun.has(part.id)) return [];
    begun.add(part.id);
    const text = wordsIn(parts.filter((other) => other.type === 'text-delta' && other.id === part.id));
    return clean(text)
      .split(/(?= )/)
      .map((delta) => ({ ...part, delta }));
  });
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
