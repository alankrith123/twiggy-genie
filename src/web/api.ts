import { z } from 'zod';
import type { GenieMessage } from '../shared/chat';
import {
  CartView,
  ConnectAsk,
  GroupLink,
  GroupMenu,
  GroupView,
  OrderView,
  OwnGroup,
  ProfileView,
  TokenView,
  UsualOrder,
  type LogInInput,
  type ProfileInput,
  type SignUpInput,
} from '../shared/schemas';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The server stops waiting for its database sooner than this, so its own answer comes first if it can. */
export const GIVE_UP_AFTER_MS = 15_000;

/** Every reply is checked against the schema the server uses, so a mismatch shows up here at once. */
async function request<T>(
  method: string,
  path: string,
  schema: z.ZodType<T>,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  let response: Response;
  const content = contentOf(body);
  try {
    response = await fetch(`/api${path}`, {
      method,
      signal: AbortSignal.timeout(GIVE_UP_AFTER_MS),
      ...content,
      headers: { ...headers, ...content.headers },
    });
  } catch (error) {
    if ((error as Error).name === 'TimeoutError') {
      throw new ApiError(0, 'TIMEOUT', 'Twiggy is taking too long to answer. Please try again.');
    }
    throw new ApiError(0, 'OFFLINE', 'Could not reach Twiggy. Check your connection and try again.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(
      response.status,
      data?.error ?? 'UNKNOWN',
      data?.message ?? 'Something went wrong. Please try again.',
    );
  }
  return schema.parse(data);
}

/** A recording goes as it is, anything else as JSON. */
function contentOf(body: unknown): { headers?: Record<string, string>; body?: BodyInit } {
  if (body === undefined) return {};
  if (body instanceof Blob) return { headers: { 'Content-Type': body.type }, body };
  return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

const Done = z.object({ ok: z.literal(true) });
const SavedChat = z.object({ id: z.string().nullable(), messages: z.array(z.custom<GenieMessage>()) });

export const api = {
  me: () => request('GET', '/me', ProfileView),
  signUp: (input: SignUpInput) => request('POST', '/auth/signup', ProfileView, input),
  tryIt: (input: ProfileInput) => request('POST', '/auth/guest', ProfileView, input),
  logIn: (input: LogInInput) => request('POST', '/auth/login', ProfileView, input),
  logOut: () => request('POST', '/auth/logout', Done),
  saveProfile: (input: ProfileInput) => request('PUT', '/me', ProfileView, input),

  cart: () => request('GET', '/cart', CartView),
  setQuantity: (dishId: string, quantity: number) =>
    request('POST', '/cart/items', CartView, { dish_id: dishId, quantity, mode: 'set' }),
  clearCart: () => request('DELETE', '/cart', CartView),
  group: () => request('GET', '/cart/group', OwnGroup),
  shareCart: () => request('POST', '/cart/group', GroupLink),
  stopSharing: () => request('DELETE', '/cart/group', OwnGroup),
  orders: () => request('GET', '/orders', z.array(OrderView)),
  usual: () => request('GET', '/orders/usual', z.array(UsualOrder)),
  cancelOrder: (id: string) => request('POST', `/orders/${id}/cancel`, OrderView),

  chat: () => request('GET', '/chat', SavedChat),
  voice: (recording: Blob) => request('POST', '/voice', z.object({ text: z.string() }), recording),

  tokens: () => request('GET', '/tokens', z.array(TokenView)),
  createToken: (label: string) => request('POST', '/tokens', TokenView.extend({ token: z.string() }), { label }),
  deleteToken: (id: string) => request('DELETE', `/tokens/${id}`, Done),

  /** An assistant wants to connect. Both calls get the same question, from questionIn() in ConnectPage. */
  whoAsks: (question: Record<string, string>) =>
    request('GET', `/oauth/authorize?${new URLSearchParams(question)}`, ConnectAsk),
  answerAssistant: (question: Record<string, string>, allow: boolean) =>
    request('POST', '/oauth/authorize', z.object({ go_to: z.string() }), { ...question, allow }),
};

/** What a friend with a link can do. There is no account behind it, so the link goes along every time. */
export function friendApi(link: string, guest: string) {
  const headers = { 'X-Group-Link': link, 'X-Group-Guest': guest };
  return {
    view: () => request('GET', '/group', GroupView, undefined, headers),
    menu: () => request('GET', '/group/menu', GroupMenu, undefined, headers),
    want: (dishId: string, name: string, quantity: number) =>
      request('PUT', `/group/dishes/${dishId}`, GroupView, { guest, name, quantity }, headers),
  };
}

export function messageOf(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
}
