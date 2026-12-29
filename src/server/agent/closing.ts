import { readToolOutput } from '../../shared/chat';
import { SECOND_CONFIRMATION_ABOVE, rupees } from '../../shared/domain';
import { CartView, OrderView, PreviewView } from '../../shared/schemas';
import { ADDRESS_LENGTH, asData } from '../../shared/trust';
import type { Part } from './model';

/**
 * The last words of a reply, for when the model cannot write them: none is free any more, or it fails. By
 * then the order may be placed, and "please try again" would sound as if it was not. So code says what
 * happened, and asks what there is to ask.
 */

export interface ToolResult {
  toolName: string;
  output: unknown;
}

/** A step just like one of a model. Undefined if what the user asked for is not done yet. */
export function closingStep(results: ToolResult[]): Part[] | undefined {
  const words = closingWords(results);
  if (!words) return undefined;
  const id = 'closing';
  return [
    { type: 'stream-start', warnings: [] },
    // So that the evals do not count these words as the model's.
    { type: 'response-metadata', modelId: 'code' },
    { type: 'text-start', id },
    ...words.split(/(?= )/).map((delta) => ({ type: 'text-delta' as const, id, delta })),
    { type: 'text-end', id },
    {
      type: 'finish',
      finishReason: { unified: 'stop', raw: undefined },
      usage: {
        inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 0, text: 0, reasoning: 0 },
      },
    },
  ];
}

/** Looking something up changes nothing about what there is to say. */
const LOOKING = new Set(['search_restaurants', 'get_menu', 'view_cart', 'track_order']);

function lastChange(results: ToolResult[]): ToolResult | undefined {
  return results.findLast(({ toolName }) => !LOOKING.has(toolName));
}

/**
 * Something new is in the cart, and no preview came after it. Or nothing was done at all, and Genie is about to
 * ask for the yes again: its last message will show no preview then. Either way a yes could not order anything.
 */
export function needsPreview(results: ToolResult[], asksForYes: boolean): boolean {
  const last = lastChange(results);
  if (!last) return asksForYes;
  if (last.toolName !== 'add_to_cart') return false;
  const { isError, data } = readToolOutput(last.output);
  return !isError && CartView.parse(data).items.length > 0;
}

function closingWords(results: ToolResult[]): string | undefined {
  const last = lastChange(results);
  const { isError, data } = readToolOutput(last?.output);
  if (data.error === 'SECOND_CONFIRMATION_REQUIRED') {
    return (
      `Nothing is ordered yet. The total is ${rupees(Number(data.total))}, and above ` +
      `${rupees(SECOND_CONFIRMATION_ABOVE)} I ask twice. Shall I place this order?`
    );
  }
  if (isError) return undefined;
  switch (last?.toolName) {
    case 'preview_order': {
      const preview = PreviewView.parse(data);
      return [describe(preview), ...preview.warnings, 'Shall I place this order?'].join(' ');
    }
    case 'place_order': {
      const order = OrderView.parse(data);
      return `Your order is placed: ${describe(order)} Your order number is ${order.order_id}.`;
    }
    case 'cancel_order':
      return `Your order ${OrderView.parse(data).order_id} is cancelled.`;
    default:
      return undefined;
  }
}

function describe({ items, restaurant, total, address, eta_minutes: minutes }: PreviewView | OrderView): string {
  return (
    `${items.map((item) => `${item.quantity} × ${asData(item.name)}`).join(', ')} from ` +
    `${asData(restaurant?.name ?? '')} for ${rupees(total)}. It should reach ${asData(address, ADDRESS_LENGTH)} ` +
    `in about ${minutes} minutes.`
  );
}
