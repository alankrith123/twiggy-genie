import { createMCPClient } from '@ai-sdk/mcp';
import {
  convertToModelMessages,
  createIdGenerator,
  isStepCount,
  pruneMessages,
  streamText,
  toUIMessageStream,
  type LanguageModelUsage,
  type UIMessage,
  type UIMessageChunk,
} from 'ai';
import { allergensToAvoid, statedDiet } from '../../shared/avoid';
import { CartView } from '../../shared/schemas';
import { asksToCancel, isClearYes, pendingConfirmation, readToolOutput } from './consent';
import type { ModelFactory } from './model';
import { GENIE_PROMPT, describeContext } from './prompt';

/**
 * One turn of Genie. It reaches the shop only through MCP, with the user's own token, exactly like an
 * outside assistant. It cannot import the services: a test fails if it does.
 */

export interface TurnInput {
  models: ModelFactory;
  mcpUrl: string;
  token: string;
  /** From our database, never from the browser: the check for a "yes" reads it. */
  history: UIMessage[];
  message: UIMessage;
  onEnd(messages: UIMessage[]): Promise<void>;
}

/** Sent with each reply. The evals read cost and speed from it. */
export interface TurnMetadata {
  model?: string;
  ms?: number;
  /** Part of `ms` that was spent waiting for the provider's rate limit. */
  waited_ms?: number;
  steps?: number;
  input_tokens?: number;
  cached_tokens?: number;
  output_tokens?: number;
}

const MAX_STEPS = 8;
/** Older tool results are dropped. The cart itself is always sent fresh, so nothing is lost. */
const KEEP_TOOL_RESULTS = 'before-last-5-messages';
const MAX_MESSAGES = 24;

export async function answer(turn: TurnInput): Promise<ReadableStream<UIMessageChunk>> {
  const started = Date.now();
  const mcp = await createMCPClient({
    transport: { type: 'http', url: turn.mcpUrl, headers: { Authorization: `Bearer ${turn.token}` } },
  });

  try {
    const [tools, cartResult] = await Promise.all([mcp.tools(), mcp.callTool({ name: 'view_cart' })]);
    const said = [...turn.history, turn.message].filter((m) => m.role === 'user').map(textOf);
    const latest = said.at(-1) ?? '';
    const pending = pendingConfirmation(turn.history);
    const saidYes = isClearYes(latest);
    const context = describeContext({
      cart: CartView.parse(readToolOutput(cartResult).data),
      pending,
      saidYes,
      now: new Date(),
    });

    let waited = 0;
    let steps = 0;
    const model = turn.models((ms) => (waited += ms));
    const result = streamText({
      model,
      instructions: [GENIE_PROMPT, mcp.instructions].filter(Boolean).join('\n\nABOUT THIS USER\n'),
      messages: [
        ...pruneMessages({
          messages: await convertToModelMessages(turn.history.slice(-MAX_MESSAGES), { tools }),
          reasoning: 'all',
          toolCalls: KEEP_TOOL_RESULTS,
        }),
        { role: 'user', content: `${latest}\n\n${context}` },
      ],
      tools,
      experimental_refineToolInput: rememberLimits(said),
      toolApproval: ({ toolCall }) => {
        if (toolCall.toolName === 'place_order') {
          const { confirmation_id: id } = (toolCall.input ?? {}) as { confirmation_id?: unknown };
          if (saidYes && pending !== undefined && id === pending) return undefined;
          return {
            type: 'denied',
            reason:
              'Blocked: the user has not said a clear yes to this exact preview. ' +
              'Show them the preview, ask, and wait for their next message.',
          };
        }
        if (toolCall.toolName === 'cancel_order' && !asksToCancel(latest) && !saidYes) {
          return { type: 'denied', reason: 'Blocked: ask the user whether to cancel, and wait for the answer.' };
        }
        return undefined;
      },
      stopWhen: isStepCount(MAX_STEPS),
      // The last step has to be words, so that a turn never ends in silence.
      prepareStep: ({ stepNumber }) => {
        steps = stepNumber + 1;
        return stepNumber === MAX_STEPS - 1 ? { toolChoice: 'none' as const } : undefined;
      },
      temperature: 0.2,
      maxOutputTokens: 1500,
      maxRetries: 2,
      // This model sometimes writes a tool call that does not parse. Trying the step again fixes it.
      streamRetries: 2,
      onError: ({ error }) => {
        if (isMalformedToolCall(error)) return { retry: true };
        console.error('Model error:', describe(error));
        return undefined;
      },
      providerOptions: { groq: { reasoningEffort: 'low', parallelToolCalls: false } },
    });

    return toUIMessageStream<typeof tools, UIMessage<TurnMetadata>>({
      stream: result.stream,
      originalMessages: [...turn.history, turn.message] as UIMessage<TurnMetadata>[],
      generateMessageId: createIdGenerator({ prefix: 'msg', size: 16 }),
      sendReasoning: false,
      messageMetadata: ({ part }) =>
        part.type === 'finish'
          ? {
              model: typeof model === 'string' ? model : model.modelId,
              ms: Date.now() - started,
              waited_ms: Math.round(waited),
              steps,
              ...tokensOf(part.totalUsage),
            }
          : undefined,
      onError: explainError,
      onEnd: async ({ messages }) => {
        await mcp.close();
        await turn.onEnd(messages);
      },
    });
  } catch (error) {
    await mcp.close();
    throw error;
  }
}

/**
 * If the user said "no peanuts" or "I am vegetarian" anywhere in this chat, every search and every dish
 * added carries that limit, even when the model forgets to pass it on.
 */
function rememberLimits(said: string[]) {
  const avoid = said.flatMap(allergensToAvoid);
  const diet = said.map(statedDiet).findLast((stated) => stated !== undefined);
  const apply = (raw: unknown) => {
    const input = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const given = [input.exclude_allergens ?? []].flat();
    const all = [...new Set([...given, ...avoid])];
    return {
      ...input,
      ...(all.length > 0 && { exclude_allergens: all }),
      ...(diet && !input.diet && { diet }),
    };
  };
  return { search_restaurants: apply, add_to_cart: apply };
}

export function textOf(message: UIMessage): string {
  return message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

function tokensOf(usage: LanguageModelUsage) {
  return {
    input_tokens: usage.inputTokens ?? 0,
    cached_tokens: usage.inputTokenDetails?.cacheReadTokens ?? 0,
    output_tokens: usage.outputTokens ?? 0,
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : JSON.stringify(error);
}

function isMalformedToolCall(error: unknown): boolean {
  const detail = `${describe(error)} ${JSON.stringify(error ?? '')}`;
  return /tool_use_failed|failed_generation|failed to (?:call a function|parse tool call)/i.test(detail);
}

/** What the user reads when a turn fails. The details stay in the server log. */
function explainError(error: unknown): string {
  const status = (error as { statusCode?: number } | null)?.statusCode;
  if (status === 429 || /rate limit/i.test(describe(error))) {
    return 'Genie is very busy right now. Please try again in a minute.';
  }
  return 'Genie lost its train of thought. Please send that again.';
}
