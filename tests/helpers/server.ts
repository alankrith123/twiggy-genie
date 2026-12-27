import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type AppOptions } from '../../src/server/app';
import { createWorld } from './world';

export interface Reply {
  status: number;
  body: any;
  headers: Headers;
}

/** The whole app on a free port, with a small HTTP client. */
export async function startServer(options: Partial<Omit<AppOptions, 'ctx'>> = {}) {
  const world = await createWorld();
  const server = await new Promise<Server>((resolve) => {
    const listening = createApp({ ctx: world.ctx, ...options }).listen(0, '127.0.0.1', () => resolve(listening));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function call(
    method: string,
    path: string,
    { body, token, headers }: { body?: unknown; token?: string; headers?: Record<string, string> } = {},
  ): Promise<Reply> {
    const response = await fetch(url + path, {
      method,
      headers: {
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...headers,
      },
      ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
  }

  return {
    world,
    url,
    call,
    async evalToken(profile: Record<string, unknown> = {}): Promise<string> {
      const reply = await call('POST', '/api/eval/token', {
        body: { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500, ...profile },
      });
      if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
      return reply.body.token;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await world.close();
    },
  };
}
export type TestServer = Awaited<ReturnType<typeof startServer>>;
