/**
 * Who wrote a piece of text decides what it may do. The app's own words can tell the model what is true. What
 * the user typed can ask for food. What other people wrote, such as the name of a dish, can only describe.
 * The functions here keep the last two from passing as the first.
 */

/**
 * Text that someone else wrote, made safe to show a model: one line, no tags, nothing invisible, and at most
 * `max` characters, the "…" included. A name can still say anything, but it cannot look like a new line of a
 * result, or like a tag of the app.
 */
export function asData(text: string, max = 60): string {
  const line = text
    // Invisible characters first, so that a word they were hiding in is whole again.
    .replace(/\p{Cf}/gu, '')
    .replace(/[\s\p{Cc}<>]+/gu, ' ')
    .trim();
  // By letters, so that the cut never goes through the middle of an emoji.
  const letters = [...line];
  return letters.length > max ? `${letters.slice(0, max - 1).join('')}…` : line;
}

/** The street may have 200 letters (ProfileInput in schemas.ts), and the area and the city come after it. */
export const ADDRESS_LENGTH = 260;

/** The tag that only the app writes, as someone may type it: <context>, </ Context >, or left open at the end. */
const APP_TAG = /<\s*\/?\s*context\b(?:[^<>]*>)?/gi;
/** What the model reads in its place. It says who wrote the tag, and has none of the app's words in it. */
const TYPED_TAG = '[tag typed by the user]';

/** A tag may hide behind letters that nobody sees, or be written in wide ones: ＜context＞. */
const plainForm = (text: string) => text.replace(/\p{Cf}/gu, '').normalize('NFKC');

/**
 * True if a message carries the app's own tag. Whoever wrote the text in it, the app did not, and a model can
 * take it for ours. So no order is placed or cancelled on such a message: see server/agent/gate.ts. This looks
 * for our tag only, never at what the user wants.
 */
export function imitatesApp(text: string): boolean {
  return plainForm(text).search(APP_TAG) !== -1;
}

/**
 * What the user typed, as the model gets to read it. Only the app writes <context>, so a tag of that name in
 * a message becomes "[tag typed by the user]". Nothing else changes: "under <300" is a price, not a tag.
 */
export function fromUser(text: string): string {
  const plain = plainForm(text);
  const defused = plain.replace(APP_TAG, TYPED_TAG);
  return defused === plain ? text : defused;
}
