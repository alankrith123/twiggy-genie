import { Fragment, type ReactNode } from 'react';
import type { OrderStatus } from '../shared/domain';
import type { UsualOrder } from '../shared/schemas';

/** Turning data into words and simple markup. */

export const STATUS_LABELS: Record<OrderStatus, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Cooking',
  OUT_FOR_DELIVERY: 'On the way',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

const SPICE = ['No spice', 'Mild', 'A little spicy', 'Spicy', 'Very spicy', 'Extremely spicy'];

export function spiceLabel(level: number): string {
  return SPICE[level] ?? '';
}

/** "Meera, Ravi (2)". */
export function namesOf(asked: { name: string; quantity: number }[]): string {
  return asked.map(({ name, quantity }) => (quantity > 1 ? `${name} (${quantity})` : name)).join(', ');
}

export function dishList({ items }: { items: { quantity: number; name: string }[] }): string {
  return items.map((item) => `${item.quantity} × ${item.name}`).join(', ');
}

/** What the start page offers to someone who has ordered before, in the words it then sends to Genie. */
export function usualIdea(usual: UsualOrder): string {
  const opening = usual.times > 1 ? 'My usual' : usual.last ? 'The same as last time' : 'Once more';
  return `${opening}: ${dishList(usual)} from ${usual.restaurant.name}`;
}

export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * The model writes narrow spaces in "total ₹272", where the words then look stuck together, and a special
 * hyphen in "ORD-7K2M", which nobody can search for after copying it.
 */
export function plainMarks(text: string): string {
  return text.replace(/[\u2009\u200a\u202f]/g, ' ').replace(/[\u2010\u2011]/g, '-');
}

/**
 * Paragraphs, bullet lists and **bold**, which is all Genie writes. Everything stays text inside React
 * elements, so nothing in a reply or a restaurant name can become markup.
 */
export function RichText({ text }: { text: string }) {
  return plainMarks(text)
    .trim()
    .split(/\n{2,}/)
    .map((block, index) => <Fragment key={index}>{renderBlock(block)}</Fragment>);
}

const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+/;

function renderBlock(block: string): ReactNode {
  const lines = block.split('\n').filter((line) => line.trim());
  const groups: { bullets: boolean; lines: string[] }[] = [];
  for (const line of lines) {
    const bullets = BULLET.test(line);
    const last = groups.at(-1);
    if (last?.bullets === bullets) last.lines.push(line);
    else groups.push({ bullets, lines: [line] });
  }
  return groups.map((group, index) =>
    group.bullets ? (
      <ul key={index}>
        {group.lines.map((line, item) => (
          <li key={item}>{withBold(line.replace(BULLET, ''))}</li>
        ))}
      </ul>
    ) : (
      <p key={index}>
        {group.lines.map((line, item) => (
          <Fragment key={item}>
            {item > 0 && <br />}
            {withBold(line)}
          </Fragment>
        ))}
      </p>
    ),
  );
}

function withBold(line: string): ReactNode {
  // With a capture group, split puts the bold parts at the odd positions. While the words come in, the end
  // of a bold part may still be missing.
  return line.split(/\*\*(.*?)(?:\*\*|$)/g).map((part, index) => (index % 2 ? <b key={index}>{part}</b> : part));
}
