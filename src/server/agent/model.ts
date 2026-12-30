import { createGroq } from '@ai-sdk/groq';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { APICallError, wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from 'ai';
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
  /** A model at a second provider, asked when all of those above are busy. All three, or none. */
  LLM_BACKUP_BASE_URL?: string | undefined;
  LLM_BACKUP_API_KEY?: string | undefined;
  LLM_BACKUP_MODEL?: string | undefined;
  /** The last models, at OpenRouter, asked in this order when the backup is busy as well. Off without the key. */
  OPENROUTER_API_KEY?: string | undefined;
  OPENROUTER_MODELS?: string[] | undefined;
  /** Only for tests, which put a stand-in there. */
  OPENROUTER_BASE_URL?: string | undefined;
}

/** Makes the model for one reply. `onWait` hears about time spent waiting for a rate limit. */
export type ModelFactory = (onWait: (ms: number) => void) => Exclude<LanguageModel, string>;

/** One step of a model: what it is asked, and what comes back. */
type WrapStream = NonNullable<LanguageModelMiddleware['wrapStream']>;
type Model = Parameters<WrapStream>[0]['model'];
export type Request = Parameters<WrapStream>[0]['params'];
export type Reply = Awaited<ReturnType<WrapStream>>;
export type Part = Reply['stream'] extends ReadableStream<infer P> ? P : never;

/** On Groq, each model has limits of its own, so these add to what one free key can do. */
const GROQ_RESERVE_MODELS = ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];
const LONGEST_WAIT_S = 45;
const OPENROUTER_URL = 'https://openrouter.ai/api/v1';
/** Genie's main model, at less than $0.002 an order. */
const OPENROUTER_MODELS = ['openai/gpt-oss-120b'];
/** Many companies answer there. Only those that keep nothing may see a visitor's address and allergies. */
const KEEPS_NOTHING = { provider: { zdr: true } };

/**
 * One model at one provider. All replies share it, so that a model whose day is used up is not asked again
 * at every step.
 */
interface Choice {
  model: Model;
  isBackup: boolean;
  /** It is left alone until then. */
  askAt: number;
  /** When its provider said that it is free again. Infinity if nobody knows. */
  freeAt: number;
}

/** The only place that knows which providers are in use. Null when no key is set. */
export function modelFactory(settings: ModelSettings): ModelFactory | null {
  const { LLM_PROVIDER, LLM_MODEL, LLM_RESERVE_MODELS, LLM_LONGEST_WAIT_S = LONGEST_WAIT_S } = settings;
  const main = mainProvider(settings);
  if (!main) return null;
  const reserve = LLM_RESERVE_MODELS ?? (LLM_PROVIDER === 'groq' ? GROQ_RESERVE_MODELS : []);
  // Without a reserve, for example in an eval run, only the one model may answer.
  const backups = LLM_RESERVE_MODELS?.length === 0 ? [] : [backupModel(settings), ...lastModels(settings)];
  const choices: Choice[] = [...new Set([LLM_MODEL, ...reserve])].map((name) => ({
    model: main(name),
    isBackup: false,
    askAt: 0,
    freeAt: 0,
  }));
  for (const model of backups) if (model) choices.push({ model, isBackup: true, askAt: 0, freeAt: 0 });
  return (onWait) => firstFree(choices, LLM_LONGEST_WAIT_S, onWait);
}

function mainProvider(settings: ModelSettings): ((name: string) => Model) | null {
  const { LLM_PROVIDER, LLM_BASE_URL, LLM_API_KEY, GROQ_API_KEY } = settings;
  if (LLM_PROVIDER === 'openai-compatible') return LLM_BASE_URL ? compatible(LLM_BASE_URL, LLM_API_KEY) : null;
  const apiKey = GROQ_API_KEY ?? LLM_API_KEY;
  return apiKey ? createGroq({ apiKey, ...(LLM_BASE_URL && { baseURL: LLM_BASE_URL }) }) : null;
}

/** Half of the settings help nobody, but optional ones are no reason to stop the whole app. */
function backupModel(settings: ModelSettings): Model | undefined {
  const { LLM_BACKUP_BASE_URL: url, LLM_BACKUP_API_KEY: key, LLM_BACKUP_MODEL: name } = settings;
  if (!url && !key && !name) return undefined;
  if (url && key && name && URL.canParse(url)) return compatible(url, key)(name);
  console.warn(
    'The backup model is off. It needs all three: LLM_BACKUP_BASE_URL (a full address), LLM_BACKUP_API_KEY ' +
      'and LLM_BACKUP_MODEL.',
  );
  return undefined;
}

/** After the backup, so that they are asked only when everything else is busy. */
function lastModels(settings: ModelSettings): Model[] {
  const { OPENROUTER_API_KEY: key, OPENROUTER_MODELS: names, OPENROUTER_BASE_URL: url } = settings;
  return key ? (names ?? OPENROUTER_MODELS).map(compatible(url ?? OPENROUTER_URL, key, KEEPS_NOTHING)) : [];
}

/** Any provider that understands OpenAI's format. `extra` goes into every request. */
function compatible(baseURL: string, apiKey: string | undefined, extra: object = {}): (name: string) => Model {
  const provider = createOpenAICompatible({
    name: 'compatible',
    baseURL,
    ...(apiKey && { apiKey }),
    includeUsage: true,
    transformRequestBody: (body) => ({ ...inPlainForm(body), ...extra }),
  });
  return (name) => provider(name);
}

/**
 * Providers differ in what they take. By its own description, Cloudflare refuses a message without text,
 * and a tool call usually has none. It also wants one type and a description for every field of a tool.
 * Others do not know the field for what the last model was thinking.
 */
function inPlainForm({ messages, tools, ...body }: Record<string, any>): Record<string, any> {
  const plainMessage = ({ content, reasoning_content, ...message }: any) => ({ ...message, content: content ?? '' });
  const plainField = ([name, { type, description = '', ...field }]: [string, any]) => [
    name,
    { ...field, type: [type].flat()[0], description },
  ];
  const plainTool = ({ function: { parameters, ...about }, ...tool }: any) => {
    const properties = Object.fromEntries(Object.entries(parameters.properties ?? {}).map(plainField));
    return { ...tool, function: { ...about, parameters: { ...parameters, properties } } };
  };
  return { ...body, messages: messages.map(plainMessage), tools: tools?.map(plainTool) };
}

/**
 * One tool call at a time, because a preview has to wait until the dish is in the cart. Thinking only a
 * little suits gpt-oss, which always thinks. For Qwen the same setting turns thinking on, and then it
 * searched for "paneer biryani under 300" without the name of the dish. A provider reads only its own part.
 */
function optionsFor(model: string): Request['providerOptions'] {
  const thinking = model.includes('gpt-oss') && { reasoningEffort: 'low' };
  return {
    groq: { parallelToolCalls: false, ...thinking },
    compatible: { parallel_tool_calls: false, ...thinking },
  };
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
/** For one that fails in another way. Asking it too early costs no more than one quick error. */
const LEFT_ALONE_S = 60;
/** For one step of a backup. In our trial a whole reply, of up to four steps, took 22 seconds at most. */
const BACKUP_LIMIT_MS = 20_000;

/**
 * What to do when a model says "too many requests": ask the next one at once. Only when all of them are
 * busy does it wait, for the one that is free first. The waits of one reply count together, because past
 * the limit it is kinder to say how long it will be.
 */
function firstFree(choices: Choice[], longestWaitS: number, onWait: (ms: number) => void) {
  let waited = 0;
  return wrapLanguageModel({
    model: choices[0]!.model,
    middleware: {
      specificationVersion: 'v4',
      async wrapStream({ params }) {
        const signal = params.abortSignal;
        for (;;) {
          for (const choice of choices) {
            if (Date.now() < choice.askAt) continue;
            try {
              const request = { ...params, providerOptions: optionsFor(choice.model.modelId) };
              return await (choice.isBackup ? askBackup(choice.model, request) : choice.model.doStream(request));
            } catch (error) {
              // Any other error of the first model is a real one, such as a wrong key.
              if (signal?.aborted || (choice === choices[0] && !isBusy(error))) throw error;
              leaveAlone(choice, error);
            }
          }
          const wait = Math.max(0, Math.min(...choices.map((choice) => choice.freeAt)) - Date.now());
          if (waited + wait > longestWaitS * 1000) throw new BusyError(Math.ceil(wait / 1000));
          // A little extra, so that several waiting replies do not all come back at the same instant.
          const ms = wait + Math.random() * 500;
          waited += ms;
          onWait(ms);
          await sleep(ms, undefined, signal ? { signal } : {});
        }
      },
    },
  });
}

function isBusy(error: unknown): error is APICallError {
  return APICallError.isInstance(error) && (error.statusCode === 429 || error.statusCode === 503);
}

/**
 * Only a time we can count on is worth waiting for, or telling the user. A backup that is busy without
 * saying for how long has most likely used up its day.
 */
function leaveAlone(choice: Choice, error: unknown) {
  const guess = choice.isBackup ? 0 : USUAL_WAIT_S;
  const seconds = isBusy(error) ? Number(error.responseHeaders?.['retry-after']) || guess : 0;
  choice.askAt = Date.now() + (seconds || LEFT_ALONE_S) * 1000;
  choice.freeAt = seconds ? choice.askAt : Infinity;
  if (!seconds) console.error(`${choice.model.modelId} is left alone for a minute:`, reasonOf(error));
}

/** For the log. The body often says more than the message, but it can be long. */
export function reasonOf(error: unknown): string {
  if (!APICallError.isInstance(error)) return error instanceof Error ? error.message : JSON.stringify(error);
  return [error.statusCode, error.message, error.responseBody?.slice(0, 200)].filter(Boolean).join(' ');
}

/**
 * Reads the whole step before passing it on, so that an error in the middle of it counts as well. That gets
 * one more try, because models sometimes write a tool call that does not parse. So does a step that takes
 * too long: in our trial one of about 250 never came back.
 */
async function askBackup(model: Model, request: Request, again = true): Promise<Reply> {
  const limit = AbortSignal.timeout(BACKUP_LIMIT_MS);
  const abortSignal = request.abortSignal ? AbortSignal.any([request.abortSignal, limit]) : limit;
  const parts: Part[] = [];
  let reply: Reply;
  try {
    reply = await model.doStream({ ...request, abortSignal });
    for await (const part of reply.stream) parts.push(part);
  } catch (error) {
    if (again && limit.aborted) return askBackup(model, request, false);
    throw error;
  }
  const failure = parts.find((part) => part.type === 'error');
  if (failure && again) return askBackup(model, request, false);
  if (failure) throw failure.error;
  // Before the last part, so that it counts: our own name for the model. Not every provider sends one.
  parts.splice(-1, 0, { type: 'response-metadata', modelId: model.modelId });
  const stream = new ReadableStream<Part>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
  return { ...reply, stream };
}
