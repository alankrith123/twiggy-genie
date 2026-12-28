import { getToolName, isToolUIPart, type UIMessage } from 'ai';
import { readToolOutput, textOf } from './chat';
import { words } from './domain';

/**
 * Decides, in code, whether the user agreed to buy. The model does not get a vote: place_order runs
 * only if the message just before this one showed a preview, and this message is plainly a yes to it.
 *
 * The server enforces this. The web app reads the same rule to know when to offer the "yes" button.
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
    'all good great perfect fine right correct lets let us go do hai to sure thing genie of course quickly fast jaldi se ' +
    // How Whisper sometimes writes "haan". It is also what it makes of a grunt, so it is no yes on its own.
    'hanh'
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
 * What the user is answering: Genie's last message.
 *
 * When the reply to a yes fails, "Try again" says that yes once more. If the reply did nothing, the yes
 * still answers the message before it. If it broke off later, it may have asked something new, such as the
 * question above ₹2,000, and a repeated yes is no answer to that.
 */
function lastReply(history: UIMessage[]): UIMessage | undefined {
  const isYes = (message?: UIMessage) => message?.role === 'user' && isClearYes(textOf(message));
  const didNothing = (message: UIMessage) => message.parts.every((part) => part.type === 'step-start');
  const at = history.findLastIndex((message) => !didNothing(message) && !isYes(message));
  const last = history[at];
  if (last?.role !== 'assistant') return undefined;
  const brokeOff = last.parts.at(-1)?.type !== 'text';
  return brokeOff && isYes(history[at - 1]) ? undefined : last;
}

/**
 * The confirmation id the user is being asked about: the one shown in Genie's last message. Undefined
 * if that message showed none, or changed the cart after showing it.
 */
export function pendingConfirmation(history: UIMessage[]): string | undefined {
  let pending: string | undefined;
  for (const part of lastReply(history)?.parts ?? []) {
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

/** True if Genie's last message said that the order costs more than the limit. A yes then means: go higher. */
export function askedToGoHigher(history: UIMessage[]): boolean {
  const preview = lastReply(history)
    ?.parts.filter(isToolUIPart)
    .findLast((part) => part.state === 'output-available' && getToolName(part) === 'preview_order');
  return readToolOutput(preview?.output).data.error === 'OVER_LIMIT';
}

function asId(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
