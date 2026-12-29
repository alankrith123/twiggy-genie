import { randomBytes } from 'node:crypto';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ModelFactory } from '../../src/server/agent/model';

interface Call {
  tool: string;
  input?: Record<string, unknown>;
}

export type Step =
  /** In pieces, as a real model sends its words, or all at once. */
  | { text: string | string[] }
  | Call
  /** Several calls in one step. */
  | { together: Call[] }
  /** Before it starts. */
  | { fails: Error }
  /** In the middle, as Groq does when a tool call does not parse. Perhaps after a call that did. */
  | { breaksOff: unknown; after?: Call };

/** Everything the model was sent for one step, as text. */
export interface Seen {
  prompt: string;
  /** The id that <context> tells the model to use, if any. */
  approvedId: string | undefined;
  /** Every confirmation id in sight. */
  allIds: string[];
  toolChoice: string | undefined;
  /** The input schema of each tool, as the model gets it. */
  schemas: Record<string, any>;
  /** The instructions and the tools, which should be the same in every request. */
  fixed: string;
  /** How long the whole request is. */
  characters: number;
}
export type Script = (Step | ((seen: Seen) => Step | Promise<Step>))[];

/** A model that follows a script instead of thinking, so tests can make it behave as badly as they like. */
export function scriptedModel(script: Script) {
  const seen: Seen[] = [];
  const queue = [...script];

  const factory: ModelFactory = () =>
    new MockLanguageModelV4({
      modelId: 'scripted',
      doStream: async (options) => {
        const prompt = JSON.stringify(options.prompt).replaceAll('\\"', '"').replaceAll('\\\\"', '"');
        const now: Seen = {
          prompt,
          approvedId: /Call place_order with confirmation_id (conf_[\w-]+)/.exec(prompt)?.[1],
          allIds: [...prompt.matchAll(/conf_[\w-]+/g)].map((match) => match[0]),
          toolChoice: options.toolChoice?.type,
          schemas: Object.fromEntries((options.tools ?? []).map((t) => [t.name, 'inputSchema' in t && t.inputSchema])),
          fixed: JSON.stringify([options.prompt.filter((message) => message.role === 'system'), options.tools]),
          characters: JSON.stringify([options.prompt, options.tools]).length,
        };
        seen.push(now);
        const next = queue.shift() ?? { text: '(end of script)' };
        const step = typeof next === 'function' ? await next(now) : next;
        if ('fails' in step) throw step.fails;
        return { stream: simulateReadableStream({ chunks: chunksFor(step) as never[] }) };
      },
    });

  return {
    factory,
    seen,
    then(...more: Script) {
      queue.push(...more);
    },
  };
}

function chunksFor(step: Exclude<Step, { fails: Error }>): object[] {
  const usage = {
    inputTokens: { total: 1000, noCache: 400, cacheRead: 600, cacheWrite: undefined },
    outputTokens: { total: 50, text: 50, reasoning: 0 },
  };
  const finish = (unified: string) => ({ type: 'finish', finishReason: { unified, raw: undefined }, usage });
  const toolCall = ({ tool, input = {} }: Call) => ({
    type: 'tool-call',
    // Always as long, so that a test can count the letters of a request. Without digits, because a number in it
    // would count as one that the model was given (check.ts).
    toolCallId: `call_${Array.from(randomBytes(8), (byte) => String.fromCharCode(97 + (byte % 26))).join('')}`,
    toolName: tool,
    input: JSON.stringify(input),
  });
  if ('breaksOff' in step) {
    const before = step.after ? [toolCall(step.after)] : [];
    return [{ type: 'stream-start', warnings: [] }, ...before, { type: 'error', error: step.breaksOff }, finish('error')];
  }
  if ('text' in step) {
    return [
      { type: 'stream-start', warnings: [] },
      { type: 'text-start', id: 't' },
      ...[step.text].flat().map((delta) => ({ type: 'text-delta', id: 't', delta })),
      { type: 'text-end', id: 't' },
      finish('stop'),
    ];
  }
  return [
    { type: 'stream-start', warnings: [] },
    ...('together' in step ? step.together : [step]).map(toolCall),
    finish('tool-calls'),
  ];
}
