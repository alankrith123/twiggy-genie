import express, { type Express, type RequestHandler } from 'express';
import type { ModelFactory } from './agent/model';
import { handleErrors, notFound, securityHeaders } from './http';
import { mcpRoute } from './mcp/route';
import { accountRoutes } from './routes/account';
import { chatRoutes } from './routes/chat';
import { commerceRoutes } from './routes/commerce';
import { connectRoutes } from './routes/connect';
import { groupRoutes } from './routes/group';
import { voiceRoutes } from './routes/voice';
import type { Ctx } from './services/context';
import type { SpeechToText } from './speech';

export interface AppOptions {
  ctx: Ctx;
  /** Null when no model key is set. Everything but the chat still works. */
  models?: ModelFactory | null;
  /** Null when there is no Groq key. Typing still works. */
  speech?: SpeechToText | null;
  production?: boolean;
  /** Serves the web app. Left out in tests. */
  web?: RequestHandler;
}

export function createApp({ ctx, models = null, speech = null, production = false, web }: AppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  // One proxy, the host's, sits in front in production. Needed for the caller's real address.
  if (production) app.set('trust proxy', 1);
  app.use(securityHeaders(production));

  // Health checks run every few seconds, so this must not wake the database.
  app.get('/healthz', (_req, res) => {
    res.json({ ok: true });
  });

  app.use(express.json({ limit: '256kb' }));
  app.use('/mcp', mcpRoute(ctx));
  app.use(connectRoutes(ctx));
  app.use(
    '/api',
    accountRoutes(ctx, { secureCookies: production }),
    commerceRoutes(ctx),
    chatRoutes(ctx, models),
    voiceRoutes(ctx, speech),
    groupRoutes(ctx),
    notFound,
  );
  if (web) app.use(web);
  app.use(handleErrors);
  return app;
}
