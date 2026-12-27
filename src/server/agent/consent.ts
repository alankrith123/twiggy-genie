import { getToolName, isToolUIPart, type UIMessage } from 'ai';
import { words } from '../../shared/domain';

/**
 * Decides, in code, whether the user agreed to buy. The model does not get a vote: place_order runs
 * only if the message just before this one showed a preview, and this message is plainly a yes to it.
 */

const YES_PHRASES =
  /👍|👌|✅|\b(?:go ahead|do it|place it|place (?:the|my|this) order|order it|book it|get it|sounds good|looks good|works for me|kar ?do|kar ?dijiye|kar ?lo|mangwa ?do|mangwa ?lo|order karo|theek hai|thik hai|chalega|ho jaye)\b|कर दो|कर दीजिए|ठीक है/gu;

const YES_WORDS = new Set(
  (
    'yes yep yeah yup yea ya yess yesss haan haanji han hanji haa ok okay okk sure confirm confirmed ' +
    'proceed absolutely definitely certainly bilkul zaroor pakka हाँ हां जी'
  ).split(' '),
);

/** Words that can surround a yes without changing it. Anything else, such as "but" or "two", might. */
const NEUTRAL_WORDS = new Set(
  (
    'please pls plz thanks thank you now the my this that it is its i im am and then ji bhai yaar na order ' +
    'all good great perfect fine right correct lets let us go do hai to sure thing genie of course quickly fast jaldi se'
  ).split(' '),
);

/** Every word has to fit. "Yes, but make it two" and "yes?" are not a yes to what was shown. */
export function isClearYes(text: string): boolean {
  if (text.includes('?')) return false;
  const plain = words(text.toLowerCase().replace(/['’]/g, '').replace(YES_PHRASES, ' yes '));
  const all = plain.split(' ').filter(Boolean);
  return (
    all.length > 0 &&
    all.length <= 12 &&
    all.every((word) => YES_WORDS.has(word) || NEUTRAL_WORDS.has(word)) &&
    all.some((word) => YES_WORDS.has(word))
  );
}

export function asksToCancel(text: string): boolean {
  return /\b(cancel|stop (?:the|my|that|this) order|don'?t want (?:it|the order)|rok do|nahi chahiye)\b/i.test(text);
}

/**
 * The confirmation id the user is being asked about: the one shown in Genie's last message. Undefined
 * if that message showed none, or changed the cart after showing it.
 */
export function pendingConfirmation(history: UIMessage[]): string | undefined {
  const last = history.at(-1);
  if (last?.role !== 'assistant') return undefined;

  let pending: string | undefined;
  for (const part of last.parts) {
    if (!isToolUIPart(part) || part.state !== 'output-available') continue;
    const name = getToolName(part);
    const { isError, data } = readToolOutput(part.output);
    if (name === 'preview_order' && !isError) pending = asId(data.confirmation_id);
    if (name === 'add_to_cart' && !isError) pending = undefined;
    if (name === 'place_order') {
      pending = data.error === 'SECOND_CONFIRMATION_REQUIRED' ? asId(data.confirmation_id) : undefined;
    }
  }
  return pending;
}

function asId(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** MCP results carry typed data on success, and text only when they are refusals. */
export function readToolOutput(output: unknown): { isError: boolean; data: Record<string, unknown> } {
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
    return { isError: true, data: {} };
  }
}
