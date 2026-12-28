import { createGroq } from '@ai-sdk/groq';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { setTimeout as sleep } from 'node:timers/promises';

export interface ModelSettings {
  LLM_PROVIDER: 'groq' | 'openai-compatible';
  LLM_MODEL: string;
  /** Asked in this order when the models before them are busy. */
  LLM_RESERVE_MODELS?: string[] | undefined;
  /** The longest one reply may wait for rate limits, all its requests together. */
  LLM_LONGEST_WAIT_S?: number | undefined;
  LLM_BASE_URL?: string | undefined;
  LLM_API_KEY?: string | undefined;
  GROQ_API_KEY?: string | undefined;
}

/** Makes the model for one reply. `onWait` hears about time spent waiting for a rate limit. */
export type ModelFactory = (onWait: (ms: number) => void) => Exclude<LanguageModel, string>;

/** On Groq, each model has limits of its own, so these add to what one free key can do. */
const GROQ_RESERVE_MODELS = ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];
const LONGEST_WAIT_S = 45;

/** The only place that knows which provider is in use. Null when no key is set. */
export function modelFactory(settings: ModelSettings): ModelFactory | null {
  const { LLM_PROVIDER, LLM_MODEL, LLM_BASE_URL, LLM_LONGEST_WAIT_S = LONGEST_WAIT_S } = settings;
  const reserve = settings.LLM_RESERVE_MODELS ?? (LLM_PROVIDER === 'groq' ? GROQ_RESERVE_MODELS : []);
  const models = [...new Set([LLM_MODEL, ...reserve])];
  const freeAt = new Map<string, number>();
  const patient = (onWait: (ms: number) => void) => patientFetch(models, freeAt, LLM_LONGEST_WAIT_S, onWait);

  if (LLM_PROVIDER === 'openai-compatible') {
    if (!LLM_BASE_URL) return null;
    return (onWait) =>
      createOpenAICompatible({
        name: 'custom',
        baseURL: LLM_BASE_URL,
        ...(settings.LLM_API_KEY && { apiKey: settings.LLM_API_KEY }),
        includeUsage: true,
        fetch: patient(onWait),
      })(LLM_MODEL);
  }
  const apiKey = settings.GROQ_API_KEY ?? settings.LLM_API_KEY;
  if (!apiKey) return null;
  return (onWait) =>
    createGroq({
      apiKey,
      ...(LLM_BASE_URL && { baseURL: LLM_BASE_URL }),
      fetch: patient(onWait),
    })(LLM_MODEL);
}

/** Every model is busy, for longer than anyone should have to wait. */
export class BusyError extends Error {
  override readonly name = 'BusyError';
  constructor(readonly seconds: number) {
    super(`Rate limit: no model is free for another ${seconds} s.`);
  }
}

/** For a provider that says it is busy, but not for how long. */
const USUAL_WAIT_S = 5;
/** A reserve model that fails in another way, for example because it no longer exists, is left alone. */
const BROKEN_FOR_S = 60 * 60;

/**
 * What to do when a model says "too many requests": send the same request to the next one at once. Only
 * when all of them are busy does it wait, for the one that is free first. The waits of one reply count
 * together, because past the limit it is kinder to say how long it will be. `freeAt` is shared by all
 * replies, so a model whose day is used up is not asked again at every step.
 */
function patientFetch(
  models: string[],
  freeAt: Map<string, number>,
  longestWaitS: number,
  onWait: (ms: number) => void,
): typeof fetch {
  let waited = 0;
  return async (input, init) => {
    for (;;) {
      for (const model of models) {
        if (Date.now() < (freeAt.get(model) ?? 0)) continue;
        const response = await fetch(input, withModel(init, model));
        const busy = isBusy(response);
        // Any other error of the first model is a real one, such as a wrong key.
        if (response.ok || (model === models[0] && !busy)) return response;
        const seconds = busy ? Number(response.headers.get('retry-after')) || USUAL_WAIT_S : BROKEN_FOR_S;
        freeAt.set(model, Date.now() + seconds * 1000);
        await response.body?.cancel();
      }
      const wait = Math.max(0, Math.min(...models.map((model) => freeAt.get(model) ?? 0)) - Date.now());
      if (waited + wait > longestWaitS * 1000) throw new BusyError(Math.ceil(wait / 1000));
      // A little extra, so that several waiting replies do not all come back at the same instant.
      const ms = wait + Math.random() * 500;
      waited += ms;
      onWait(ms);
      await sleep(ms, undefined, init?.signal ? { signal: init.signal } : {});
    }
  };
}

function isBusy({ status }: Response): boolean {
  return status === 429 || status === 503;
}

/**
 * Thinking only a little suits gpt-oss, which always thinks. For Qwen the same setting turns thinking on,
 * and then it searched for "paneer biryani under 300" without the name of the dish.
 */
function withModel(init: RequestInit | undefined, model: string): RequestInit | undefined {
  if (typeof init?.body !== 'string') return init;
  const { reasoning_effort, ...body } = JSON.parse(init.body) as Record<string, unknown>;
  const thinking = model.startsWith('openai/gpt-oss') && { reasoning_effort };
  return { ...init, body: JSON.stringify({ ...body, ...thinking, model }) };
}
