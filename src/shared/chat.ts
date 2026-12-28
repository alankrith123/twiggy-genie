import type { UIMessage } from 'ai';

/** Chat helpers used by the server, the web app and the evals. */

/** Sent with each reply. The evals read cost and speed from it. */
export interface TurnMetadata {
  /**
   * Who answered. More than one, joined by " + ", if a reserve model had to help. "code" stands for last
   * words that no model could write.
   */
  model?: string;
  ms?: number;
  /** Part of `ms` that was spent waiting for the provider's rate limit. */
  waited_ms?: number;
  /** How often the model was asked, repeats included. */
  steps?: number;
  input_tokens?: number;
  cached_tokens?: number;
  output_tokens?: number;
}

export type GenieMessage = UIMessage<TurnMetadata>;

/** Starts the message for when no model is free. How long to wait comes after it. The evals look for it. */
export const BUSY = 'Genie is very busy right now.';

export function textOf(message: UIMessage): string {
  return message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

/** A reply that failed before it said or did anything is saved like this. */
export function didNothing(message: UIMessage): boolean {
  return message.parts.every((part) => part.type === 'step-start');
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
