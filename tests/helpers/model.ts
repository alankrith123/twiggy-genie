import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ModelFactory } from '../../src/server/agent/model';

export type Step =
  | { text: string }
  | { tool: string; input?: Record<string, unknown> }
  | { fails: Error };

/** Everything the model was sent for one step, as text. */
export interface Seen {
  prompt: string;
  /** The id that <context> tells the model to use, if any. */
  approvedId: string | undefined;
  /** Every confirmation id in sight, latest last. A badly behaved model would try these. */
  allIds: string[];
  toolChoice: string | undefined;
  /** The input schema of each tool, as the model gets it. */
  schemas: Record<string, any>;
}
export type Script = (Step | ((seen: Seen) => Step))[];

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
        };
        seen.push(now);
        const next = queue.shift() ?? { text: '(end of script)' };
        const step = typeof next === 'function' ? next(now) : next;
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
  if ('text' in step) {
    return [
      { type: 'stream-start', warnings: [] },
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: step.text },
      { type: 'text-end', id: 't' },
      finish('stop'),
    ];
  }
  return [
    { type: 'stream-start', warnings: [] },
    {
      type: 'tool-call',
      toolCallId: `call_${Math.random().toString(36).slice(2)}`,
      toolName: step.tool,
      input: JSON.stringify(step.input ?? {}),
    },
    finish('tool-calls'),
  ];
}
