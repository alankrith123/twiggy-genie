import { z } from 'zod';
import type { GenieMessage } from '../shared/chat';
import {
  CartView,
  OrderView,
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
async function request<T>(method: string, path: string, schema: z.ZodType<T>, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      signal: AbortSignal.timeout(GIVE_UP_AFTER_MS),
      ...contentOf(body),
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
function contentOf(body: unknown): RequestInit {
  if (body === undefined) return {};
  if (body instanceof Blob) return { headers: { 'Content-Type': body.type }, body };
  return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

const Done = z.object({ ok: z.literal(true) });
const SavedChat = z.object({ id: z.string().nullable(), messages: z.array(z.custom<GenieMessage>()) });

export const api = {
  me: () => request('GET', '/me', ProfileView),
  signUp: (input: SignUpInput) => request('POST', '/auth/signup', ProfileView, input),
  logIn: (input: LogInInput) => request('POST', '/auth/login', ProfileView, input),
  logOut: () => request('POST', '/auth/logout', Done),
  saveProfile: (input: ProfileInput) => request('PUT', '/me', ProfileView, input),

  cart: () => request('GET', '/cart', CartView),
  setQuantity: (dishId: string, quantity: number) =>
    request('POST', '/cart/items', CartView, { dish_id: dishId, quantity, mode: 'set' }),
  clearCart: () => request('DELETE', '/cart', CartView),
  orders: () => request('GET', '/orders', z.array(OrderView)),
  usual: () => request('GET', '/orders/usual', z.array(UsualOrder)),
  cancelOrder: (id: string) => request('POST', `/orders/${id}/cancel`, OrderView),

  chat: () => request('GET', '/chat', SavedChat),
  voice: (recording: Blob) => request('POST', '/voice', z.object({ text: z.string() }), recording),

  tokens: () => request('GET', '/tokens', z.array(TokenView)),
  createToken: (label: string) => request('POST', '/tokens', TokenView.extend({ token: z.string() }), { label }),
  deleteToken: (id: string) => request('DELETE', `/tokens/${id}`, Done),
};

export function messageOf(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
}
