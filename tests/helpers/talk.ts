import { randomUUID } from 'node:crypto';
import type { ModelFactory } from '../../src/server/agent/model';
import { textOf } from '../../src/shared/chat';
import { scriptedModel, type Script, type Seen } from './model';
import { startServer } from './server';

/** The whole app with a Genie whose model follows a script, and users who talk to it. */
export async function startTalking() {
  let current: ModelFactory;
  const api = await startServer({ models: (onWait) => current(onWait) });

  const post = (token: string, body: object, signal?: AbortSignal) =>
    fetch(`${api.url}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      ...(signal && { signal }),
    });

  /** One user in one chat. The script replaces the one of the chat before. */
  async function talk(script: Script, profile: Record<string, unknown> = {}) {
    const model = scriptedModel(script);
    current = model.factory;
    const token = await api.evalToken(profile);
    const chatId = randomUUID();
    const shop = (path: string) => api.call('GET', path, { token }).then((reply) => reply.body);

    return {
      model,
      token,
      chatId,
      cart: () => shop('/api/cart'),
      orders: () => shop('/api/orders'),
      /** The conversation as the server has it. */
      messages: async () => (await shop('/api/chat')).messages,
      async say(text: string, extra: object = {}) {
        const response = await post(token, { chat_id: chatId, text, ...extra });
        const raw = await response.text();
        const { messages } = await shop('/api/chat');
        const reply = messages.at(-1);
        const calls = (reply?.parts ?? [])
          .filter((part: any) => part.type === 'dynamic-tool')
          .map((part: any) => ({ name: part.toolName, state: part.state, input: part.input, output: part.output }));
        const words = reply ? textOf(reply) : '';
        return { status: response.status, raw, calls, words, metadata: reply?.metadata, messages };
      },
    };
  }

  return { api, post, talk };
}
export type Talking = Awaited<ReturnType<typeof startTalking>>;

export const ORDER_DOSA: Script = [
  { tool: 'search_restaurants', input: { query: 'mysore masala dosa' } },
  // With the name, as our model has to send it: see `always` in agent/tools.ts.
  { tool: 'add_to_cart', input: { dish: 'Mysore Masala Dosa', dish_id: 'D0001' } },
  { tool: 'preview_order' },
  { text: 'One Mysore Masala Dosa, ₹343. Shall I place this order?' },
];

/** A good model places the order with the id that <context> gives it. */
export const placeApproved = ({ approvedId }: Seen) => ({
  tool: 'place_order',
  input: { confirmation_id: approvedId ?? 'conf_guess' },
});
