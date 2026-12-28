import { wrapLanguageModel, type LanguageModelMiddleware } from 'ai';

/**
 * Reads each step of the model before the user does. If a step has neither words nor a tool call, or names
 * a price that is in nothing the model was given, it is thrown away and the model tries once more, with a
 * note on what was wrong.
 *
 * The prompt forbids both, but a model forgets. In an eval it offered three dishes with prices, all made up,
 * instead of searching. The words now reach the page when their step is complete, on Groq about 0.2 s later.
 */

type WrapStream = NonNullable<LanguageModelMiddleware['wrapStream']>;
type Request = Parameters<WrapStream>[0]['params'];
type Reply = Awaited<ReturnType<WrapStream>>;
type Part = Reply['stream'] extends ReadableStream<infer P> ? P : never;
type Model = Parameters<typeof wrapLanguageModel>[0]['model'];

export function checked(model: Model, onRequest: () => void) {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: 'v4',
      async wrapStream({ params, model: inner }) {
        const ask = async (request: Request) => {
          onRequest();
          const reply = await inner.doStream(request);
          const parts: Part[] = [];
          for await (const part of reply.stream) parts.push(part);
          return { reply, parts };
        };

        const first = await ask(params);
        const problem = problemIn(first.parts, params.prompt);
        if (!problem) return resend(first.reply, first.parts);

        const note = { type: 'text' as const, text: `<context>\n${problem}\n</context>` };
        const second = await ask({ ...params, prompt: [...params.prompt, { role: 'user', content: [note] }] });
        if (isEmpty(second.parts)) throw new Error('The model said nothing, twice.');
        // Any price is let through now. It may be a sum, and asking again and again would help nobody.
        return resend(second.reply, addUsage(first.parts, second.parts));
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

function resend(reply: Reply, parts: Part[]): Reply {
  const stream = new ReadableStream<Part>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
  return { ...reply, stream };
}

/** The first try cost tokens as well. */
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
