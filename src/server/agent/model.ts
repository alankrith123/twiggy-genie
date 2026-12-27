import { createGroq } from '@ai-sdk/groq';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { setTimeout as sleep } from 'node:timers/promises';

export interface ModelSettings {
  LLM_PROVIDER: 'groq' | 'openai-compatible';
  LLM_MODEL: string;
  LLM_BASE_URL?: string | undefined;
  LLM_API_KEY?: string | undefined;
  GROQ_API_KEY?: string | undefined;
}

/** Makes the model for one turn. `onWait` hears about time spent waiting for a rate limit. */
export type ModelFactory = (onWait: (ms: number) => void) => LanguageModel;

/** The only place that knows which provider is in use. Null when no key is set. */
export function modelFactory(settings: ModelSettings): ModelFactory | null {
  const { LLM_PROVIDER, LLM_MODEL, LLM_BASE_URL } = settings;
  if (LLM_PROVIDER === 'openai-compatible') {
    if (!LLM_BASE_URL) return null;
    return (onWait) =>
      createOpenAICompatible({
        name: 'custom',
        baseURL: LLM_BASE_URL,
        ...(settings.LLM_API_KEY && { apiKey: settings.LLM_API_KEY }),
        includeUsage: true,
        fetch: patientFetch(onWait),
      })(LLM_MODEL);
  }
  const apiKey = settings.GROQ_API_KEY ?? settings.LLM_API_KEY;
  if (!apiKey) return null;
  return (onWait) =>
    createGroq({
      apiKey,
      ...(LLM_BASE_URL && { baseURL: LLM_BASE_URL }),
      fetch: patientFetch(onWait),
    })(LLM_MODEL);
}

const MAX_ATTEMPTS = 6;
/** A longer wait means a daily limit. Better to say so than to hang. */
const LONGEST_WAIT_S = 65;

/** Waits as long as the provider asks when it says "too many requests", then tries again. */
export function patientFetch(onWait: (ms: number) => void): typeof fetch {
  return async (input, init) => {
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(input, init);
      if (response.status !== 429 || attempt === MAX_ATTEMPTS) return response;
      const asked = Number(response.headers.get('retry-after'));
      const seconds = asked > 0 ? asked : 2 ** attempt;
      if (seconds > LONGEST_WAIT_S) return response;
      await response.body?.cancel();
      // A little extra, so that several waiting turns do not all come back at the same instant.
      const ms = seconds * 1000 + Math.random() * 500;
      onWait(ms);
      await sleep(ms, undefined, init?.signal ? { signal: init.signal } : {});
    }
  };
}
