import type { UIMessage } from 'ai';

/** Chat helpers used by the server, the web app and the evals. */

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

export type GenieMessage = UIMessage<TurnMetadata>;

/** Shown when the model's provider refuses more requests. The evals stop when they see it. */
export const BUSY = 'Genie is very busy right now. Please try again in a minute.';

export function textOf(message: UIMessage): string {
  return message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

export interface ToolOutput {
  isError: boolean;
  data: Record<string, unknown>;
}

/** MCP results carry typed data on success, and text only when they are refusals. */
export function readToolOutput(output: unknown): ToolOutput {
  const result = (output ?? {}) as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content?: { type: string; text?: string }[];
  };
  if (result.structuredContent) return { isError: result.isError === true, data: result.structuredContent };
  try {
    const data = JSON.parse(result.content?.[0]?.text ?? '{}') as Record<string, unknown>;
    return { isError: result.isError === true, data };
  } catch {
    return { isError: true, data: { message: result.content?.[0]?.text } };
  }
}
