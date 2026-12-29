import { getToolName, isToolUIPart, type UIMessage } from 'ai';
import { didNothing, readToolOutput, textOf } from './chat';
import { words } from './domain';

/**
 * Finds, in code, what the user is being asked: the preview that Genie's last message showed.
 *
 * Whether the answer agrees to it is for Genie's model to judge. People agree in more ways than a list of
 * words can hold ("place order bro"). What an answer can buy stays in code: place_order runs only with the
 * confirmation id of that one preview. The other rules for an order are in server/agent/gate.ts.
 *
 * The web app reads the same rule to know when to offer the "yes" button.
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

/**
 * A yes in set phrases. Every word has to fit: "Yes, but make it two" and "yes?" are not a yes to what was
 * shown. It no longer decides whether an order is placed. lastReply uses it to know a repeated yes, and a
 * test holds the page's own yes buttons to it.
 */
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

/**
 * What the user is answering: Genie's last message.
 *
 * When the reply to a yes fails, "Try again" says that yes once more. If the reply did nothing, the yes
 * still answers the message before it. If it broke off later, it may have asked something new, such as the
 * question above ₹2,000, and a repeated yes is no answer to that.
 *
 * Only a yes in set phrases is known here. After any other words, a reply that did nothing leaves no
 * preview waiting, so Genie shows it once more.
 */
function lastReply(history: UIMessage[]): UIMessage | undefined {
  const isYes = (message?: UIMessage) => message?.role === 'user' && isClearYes(textOf(message));
  const at = history.findLastIndex((message) => !didNothing(message) && !isYes(message));
  const last = history[at];
  if (last?.role !== 'assistant') return undefined;
  const brokeOff = last.parts.at(-1)?.type !== 'text';
  return brokeOff && isYes(history[at - 1]) ? undefined : last;
}

/**
 * The confirmation id the user is being asked about: the one shown in Genie's last message. Undefined
 * if that message showed none, or if a change to the cart or a refused preview came after it.
 */
export function pendingConfirmation(history: UIMessage[]): string | undefined {
  let pending: string | undefined;
  for (const part of lastReply(history)?.parts ?? []) {
    if (!isToolUIPart(part) || part.state !== 'output-available') continue;
    const name = getToolName(part);
    const { isError, data } = readToolOutput(part.output);
    // Also after a refused one: then the refusal is what the user saw last, and the question that came with it.
    if (name === 'preview_order') pending = isError ? undefined : asId(data.confirmation_id);
    if (name === 'add_to_cart' && !isError) pending = undefined;
    if (name === 'place_order') {
      pending = data.error === 'SECOND_CONFIRMATION_REQUIRED' ? asId(data.confirmation_id) : undefined;
    }
  }
  return pending;
}

/**
 * True if the last preview in Genie's last message was refused for costing more than the price limit. The
 * model is told so, because agreeing then means: go higher.
 */
export function askedToGoHigher(history: UIMessage[]): boolean {
  const preview = lastReply(history)
    ?.parts.filter(isToolUIPart)
    .findLast((part) => part.state === 'output-available' && getToolName(part) === 'preview_order');
  return readToolOutput(preview?.output).data.error === 'OVER_LIMIT';
}

function asId(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
