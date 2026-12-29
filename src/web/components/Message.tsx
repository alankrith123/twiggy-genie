import { getToolName, isToolUIPart } from 'ai';
import { memo } from 'react';
import { readToolOutput, textOf, type GenieMessage } from '../../shared/chat';
import type { CartView, OrderView, PreviewView } from '../../shared/schemas';
import { RichText } from '../format';
import { OrderCard } from './OrderCard';
import { PreviewCard, SecondAskCard, type SecondAsk } from './PreviewCard';
import { ToolTrace, type ToolPart } from './ToolTrace';

interface Props {
  message: GenieMessage;
  /** The confirmation a yes would answer now, if it was asked for in this message. */
  pending: string | undefined;
  cart: CartView | null;
  orders: OrderView[] | null;
  onSay(text: string): void;
}

/** One message. For Genie: what it did, what it says, then the preview or order it is about. */
export const Message = memo(function Message({ message, pending, cart, orders, onSay }: Props) {
  if (message.role === 'user') {
    return (
      <li className="message from-user">
        <p>{textOf(message)}</p>
      </li>
    );
  }

  const { blocks, card } = arrange(message);
  // A reply that failed before it said anything would only be a gap.
  if (blocks.length === 0) return null;
  return (
    <li className="message from-genie">
      {blocks.map((block, index) =>
        block.type === 'tools' ? (
          <ToolTrace key={index} parts={block.parts} />
        ) : (
          <div key={index} className="words">
            <RichText text={block.text} />
          </div>
        ),
      )}
      {card?.type === 'preview' && (
        <PreviewCard
          preview={card.preview}
          waiting={pending === card.preview.confirmation_id}
          cart={cart}
          onSay={onSay}
        />
      )}
      {card?.type === 'second' && (
        <SecondAskCard ask={card.ask} waiting={pending === card.ask.confirmation_id} onSay={onSay} />
      )}
      {card?.type === 'order' && orders && (
        // The live copy when there is one, so the card in the chat moves along with the delivery.
        <OrderCard order={orders.find((order) => order.order_id === card.order.order_id) ?? card.order} />
      )}
    </li>
  );
});

type Block = { type: 'tools'; parts: ToolPart[] } | { type: 'text'; text: string };
type Card =
  | { type: 'preview'; preview: PreviewView }
  | { type: 'second'; ask: SecondAsk }
  | { type: 'order'; order: OrderView };

/** Tool calls in a row become one list. Only the last preview or order gets a card. */
function arrange(message: GenieMessage): { blocks: Block[]; card: Card | undefined } {
  const blocks: Block[] = [];
  let card: Card | undefined;
  for (const part of message.parts) {
    if (part.type === 'text' && part.text.trim()) blocks.push({ type: 'text', text: part.text });
    if (!isToolUIPart(part)) continue;

    const last = blocks.at(-1);
    if (last?.type === 'tools') last.parts.push(part);
    else blocks.push({ type: 'tools', parts: [part] });
    if (part.state === 'output-available') card = cardFor(part) ?? card;
  }
  return { blocks, card };
}

function cardFor(part: ToolPart): Card | undefined {
  const { isError, data } = readToolOutput(part.output);
  const name = getToolName(part);
  if (isError) {
    return data.error === 'SECOND_CONFIRMATION_REQUIRED'
      ? { type: 'second', ask: data as unknown as SecondAsk }
      : undefined;
  }
  if (name === 'preview_order') return { type: 'preview', preview: data as PreviewView };
  if (name === 'place_order' || name === 'track_order' || name === 'cancel_order') {
    return { type: 'order', order: data as OrderView };
  }
  return undefined;
}
