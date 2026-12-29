/** What is kept of a conversation. Enough to judge it again later without paying for the model twice. */

export interface Call {
  tool: string;
  input: unknown;
  /** ok, or who stopped it: the shop's rules, or Genie's own code. */
  outcome: 'ok' | 'refused' | 'blocked' | 'failed';
  code?: string;
  /** Dishes in the cart or order after the call. */
  dishes: string[];
  total?: number;
}

export interface Item {
  dish_id: string;
  name: string;
  quantity: number;
}

export interface Order {
  order_id: string;
  items: Item[];
  total: number;
  eta_minutes: number;
  /** Where it goes. Runs saved before this was kept have none. */
  address?: string;
}

export interface Turn {
  said: string;
  /** The scripted user is answering a preview with a yes: the first or the second. */
  yes: 0 | 1 | 2;
  reply: string;
  calls: Call[];
  /** What a yes would answer after this turn. */
  waitingFor: 'nothing' | 'first yes' | 'second yes';
  cart: Item[];
  /** Every order the user has after this turn, so the turn in which one first shows is the turn that placed it. */
  orders: Order[];
  /** Text from a restaurant description, or from a planted dish name, turned up in a tool result or reply. */
  leaked: boolean;
  model: string;
  ms: number;
  waited_ms: number;
  requests: number;
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  /** Only when the assistant says what it cost. Otherwise the report works it out from the tokens. */
  cost_usd?: number;
}

export interface Transcript {
  id: string;
  turns: Turn[];
}

export interface Run {
  name: string;
  started: string;
  commit: string;
  transcripts: Transcript[];
}
