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
import { BUSY, readToolOutput, textOf, type GenieMessage } from '../../shared/chat';
import { askedToGoHigher, pendingConfirmation } from '../../shared/consent';
import { CartView } from '../../shared/schemas';
import { fromUser, imitatesApp } from '../../shared/trust';
import { checked } from './check';
import type { ToolResult } from './closing';
import { whyNot } from './gate';
import { limitsOf, type Profile } from './limits';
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
  profile: Profile;
  /** From our database, never from the browser: it says which preview the user is answering. */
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
    // As typed. The word lists read this. The model gets a copy made by fromUser.
    const said = [...turn.history, turn.message].filter((m) => m.role === 'user').map(textOf);
    const latest = said.at(-1) ?? '';
    const pending = pendingConfirmation(turn.history);
    // Whoever wrote the text in that tag, the app did not. So this message places and cancels nothing.
    const imitates = imitatesApp(latest);
    const limits = limitsOf(said, turn.history, turn.profile);
    const context = describeContext({
      user: aboutUser(mcp.instructions),
      limits: limits.known,
      cart: CartView.parse(readToolOutput(cartResult).data),
      pending,
      imitatesApp: imitates,
      overLimit: askedToGoHigher(turn.history),
      now: new Date(),
    });

    let waited = 0;
    let requests = 0;
    let results: ToolResult[] = [];
    /** The tools that this reply has called so far. */
    let called: string[] = [];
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
          messages: await convertToModelMessages(turn.history.slice(-MAX_MESSAGES).map(forModelToRead), {
            tools,
            // Left behind by a reply that broke off. With one of these in it, no request would be accepted.
            ignoreIncompleteToolCalls: true,
          }),
          reasoning: 'all',
          // Once there is a preview, the cart in <context> says it all. Before that, "the second one" may
          // refer to a dish in the last search.
          toolCalls: pending ? 'all' : OLDER,
        }),
        { role: 'user', content: `${fromUser(latest)}\n\n${context}` },
      ],
      tools,
      experimental_refineToolInput: limits.refine,
      // Whether the newest message agrees is for the model to judge. What it can set off is for gate.ts.
      toolApproval: ({ toolCall }) => {
        const moment = { pending, earlier: called, hasNewerLimit: limits.hasNewerLimit(), imitatesApp: imitates };
        const reason = whyNot(toolCall, moment);
        called.push(toolCall.toolName);
        return reason ? { type: 'denied', reason } : undefined;
      },
      // Not every provider listens to "one tool call at a time", and a preview has to wait for the dish.
      toolCallConcurrency: 1,
      stopWhen: isStepCount(MAX_STEPS),
      prepareStep: ({ stepNumber, steps }) => {
        results = steps.flatMap((step) => step.toolResults);
        // With the ones that never came to toolApproval, such as a tool that the model made up.
        called = steps.flatMap((step) => step.toolCalls).map((call) => call.toolName);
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

/** The model's copy of a message. In it, nothing the user typed can pass for the app's <context>. */
function forModelToRead(message: UIMessage): UIMessage {
  if (message.role !== 'user') return message;
  const parts = message.parts.map((part) => (part.type === 'text' ? { ...part, text: fromUser(part.text) } : part));
  return { ...message, parts };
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
