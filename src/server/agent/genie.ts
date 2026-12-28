import { createMCPClient } from '@ai-sdk/mcp';
import {
  convertToModelMessages,
  createIdGenerator,
  isStepCount,
  pruneMessages,
  RetryError,
  streamText,
  toUIMessageStream,
  type LanguageModelUsage,
  type UIMessage,
  type UIMessageChunk,
} from 'ai';
import { allergensToAvoid, statedDiet } from '../../shared/avoid';
import { BUSY, readToolOutput, textOf, type GenieMessage } from '../../shared/chat';
import { askedToGoHigher, asksToCancel, isClearYes, pendingConfirmation } from '../../shared/consent';
import { CartView } from '../../shared/schemas';
import { checked } from './check';
import type { ToolResult } from './closing';
import { BusyError, type ModelFactory } from './model';
import { GENIE_PROMPT, aboutUser, describeContext } from './prompt';
import { forModel } from './tools';

/**
 * One turn of Genie. It reaches the shop only through MCP, with the user's own token, exactly like an
 * outside assistant. It cannot import the services: a test fails if it does.
 */

export interface TurnInput {
  models: ModelFactory;
  mcpUrl: string;
  token: string;
  /** The usual budget in the profile. */
  budget: number;
  /** From our database, never from the browser: the check for a "yes" reads it. */
  history: UIMessage[];
  message: UIMessage;
  onEnd(messages: UIMessage[]): Promise<void>;
}

const MAX_STEPS = 8;
/** Drops tool results from before the last reply. The cart itself is always sent fresh. */
const OLDER = 'before-last-5-messages';
const MAX_MESSAGES = 24;

export async function answer(turn: TurnInput): Promise<ReadableStream<UIMessageChunk>> {
  const started = Date.now();
  const mcp = await createMCPClient({
    transport: { type: 'http', url: turn.mcpUrl, headers: { Authorization: `Bearer ${turn.token}` } },
  });

  try {
    const [tools, cartResult] = await Promise.all([
      mcp.tools().then(forModel),
      mcp.callTool({ name: 'view_cart' }),
    ]);
    const said = [...turn.history, turn.message].filter((m) => m.role === 'user').map(textOf);
    const latest = said.at(-1) ?? '';
    const pending = pendingConfirmation(turn.history);
    const saidYes = isClearYes(latest);
    const goHigher = saidYes && askedToGoHigher(turn.history);
    const context = describeContext({
      user: aboutUser(mcp.instructions),
      cart: CartView.parse(readToolOutput(cartResult).data),
      pending,
      saidYes,
      goHigher,
      now: new Date(),
    });

    let waited = 0;
    let requests = 0;
    let results: ToolResult[] = [];
    const answeredBy = new Set<string>();
    const result = streamText({
      model: checked(
        turn.models((ms) => (waited += ms)),
        () => (requests += 1),
        () => results,
      ),
      instructions: GENIE_PROMPT,
      messages: [
        ...pruneMessages({
          messages: await convertToModelMessages(turn.history.slice(-MAX_MESSAGES), { tools }),
          reasoning: 'all',
          // Once there is a preview, the cart in <context> says it all. Before that, "the second one" may
          // refer to a dish in the last search.
          toolCalls: pending ? 'all' : OLDER,
        }),
        { role: 'user', content: `${latest}\n\n${context}` },
      ],
      tools,
      experimental_refineToolInput: rememberLimits(said, turn.budget, goHigher),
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
      // Not every provider listens to "one tool call at a time", and a preview has to wait for the dish.
      toolCallConcurrency: 1,
      stopWhen: isStepCount(MAX_STEPS),
      prepareStep: ({ stepNumber, steps }) => {
        results = steps.flatMap((step) => step.toolResults);
        // The last step has to be words, so that a turn never ends in silence.
        return stepNumber === MAX_STEPS - 1 ? { toolChoice: 'none' } : undefined;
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
    });

    return toUIMessageStream<typeof tools, GenieMessage>({
      stream: result.stream,
      originalMessages: [...turn.history, turn.message] as GenieMessage[],
      generateMessageId: createIdGenerator({ prefix: 'msg', size: 16 }),
      sendReasoning: false,
      messageMetadata({ part }) {
        if (part.type === 'finish-step') answeredBy.add(part.response.modelId);
        if (part.type !== 'finish') return undefined;
        return {
          model: [...answeredBy].join(' + '),
          ms: Date.now() - started,
          waited_ms: Math.round(waited),
          steps: requests,
          ...tokensOf(part.totalUsage),
        };
      },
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
 * If the user said "no peanuts" or "I am vegetarian" anywhere in this chat, every search, every dish
 * added and every preview carries that limit, even when the model forgets to pass it on.
 *
 * A price limit is only one if the user named it. Models also pass on the usual budget, which the server
 * just warns about, and then keep asking the same question. It ends when the user agrees to go higher.
 */
function rememberLimits(said: string[], budget: number, goHigher: boolean) {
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
  const namedBudget = said.some((text) => new RegExp(`(?<!\\d)${budget}(?!\\d)`).test(text.replaceAll(',', '')));
  const applyToTotal = (raw: unknown) => {
    const { max_total: limit, ...input } = apply(raw) as Record<string, unknown>;
    const isLimit = limit != null && !goHigher && (Number(limit) !== budget || namedBudget);
    return isLimit ? { ...input, max_total: limit } : input;
  };
  return { search_restaurants: apply, get_menu: apply, add_to_cart: apply, preview_order: applyToTotal };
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
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (cause instanceof BusyError) return `${BUSY} Please try again in about ${roughly(cause.seconds)}.`;
  if (/rate limit/i.test(describe(cause))) return `${BUSY} Please try again in a minute.`;
  return 'Genie lost its train of thought. Please send that again.';
}

function roughly(seconds: number): string {
  return seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : `${Math.ceil(seconds / 5) * 5} seconds`;
}
