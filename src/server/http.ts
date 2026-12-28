import { OAuthError } from '@modelcontextprotocol/server';
import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { ZodError } from 'zod';
import type { User } from './db/schema';
import { RuleError, type Ctx } from './services/context';
import { findTokenOwner } from './services/users';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------- who is calling

export const SESSION_COOKIE = 'twiggy_session';

export interface Auth {
  user: User;
  token: string;
  kind: 'session' | 'mcp';
}

export function authOf(res: Response): Auth {
  return res.locals.auth as Auth;
}

/** Accepts a session cookie from our web app, or a bearer token from anything else. */
export function requireUser(ctx: Ctx): RequestHandler {
  return async (req, res, next) => {
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
    const token = bearer ?? readCookie(req, SESSION_COOKIE);
    const owner = token ? await findTokenOwner(ctx, token) : null;
    if (!token || !owner) throw new HttpError(401, 'NOT_SIGNED_IN', 'Sign in first.');
    // Browsers attach cookies to requests other sites start, so check where a change came from.
    if (!bearer && !['GET', 'HEAD'].includes(req.method) && !isSameOrigin(req)) {
      throw new HttpError(403, 'WRONG_ORIGIN', 'This request came from another site.');
    }
    res.locals.auth = { user: owner.user, kind: owner.kind, token } satisfies Auth;
    next();
  };
}

/** MCP tokens can shop. Only the signed-in person can change their address, diet or tokens. */
export const requireSession: RequestHandler = (_req, res, next) => {
  if (authOf(res).kind !== 'session') {
    throw new HttpError(403, 'SESSION_ONLY', 'Sign in on the website to change this.');
  }
  next();
};

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return undefined;
}

/** This site's address, as the caller typed it. Not from X-Forwarded-Host, which any caller can add. */
export function publicUrl(req: Request): string {
  return `${req.protocol}://${req.get('host')}`;
}

function isSameOrigin(req: Request): boolean {
  const origin = req.get('origin');
  // Browsers always send Origin with a cross-site POST, so none means it was not one.
  if (!origin) return true;
  try {
    return new URL(origin).host === req.host;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- limits, headers, errors

/**
 * On Render everyone comes through the same proxies, so the nearest address says nothing. Cloudflare stands in
 * front there, names the visitor in this header and refuses a made-up one. Elsewhere anyone could send it.
 */
function visitor(req: Request): string {
  return ipKeyGenerator((process.env.RENDER && req.get('CF-Connecting-IP')) || req.ip!);
}

/** Counts by address, or by account once requireUser has run. */
export function limitRequests(options: {
  perMinutes: number;
  max: number;
  failuresOnly?: boolean;
  by?: 'address' | 'user';
}) {
  return rateLimit({
    windowMs: options.perMinutes * 60_000,
    limit: options.max,
    skipSuccessfulRequests: options.failuresOnly ?? false,
    keyGenerator: (req, res) => (options.by === 'user' ? authOf(res).user.id : visitor(req)),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'TOO_MANY_REQUESTS', message: 'Too many requests. Wait a little and try again.' },
  });
}

export function securityHeaders(production: boolean): RequestHandler {
  return (_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Permissions-Policy': 'microphone=(self), geolocation=(), camera=()',
    });
    if (production) {
      // Not in development, where Vite injects inline scripts to reload the page.
      res.set({
        'Strict-Transport-Security': 'max-age=31536000',
        'Content-Security-Policy':
          "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
          "media-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      });
    }
    next();
  };
}

export const notFound: RequestHandler = () => {
  throw new HttpError(404, 'NOT_FOUND', 'There is nothing at this address.');
};

/** Every error leaves as { error, message }, and only expected ones say what happened. */
export const handleErrors: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof RuleError) {
    const status = error.code.endsWith('NOT_FOUND') ? 404 : 409;
    res.status(status).json({ error: error.code, message: error.message, ...error.details });
  } else if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.code, message: error.message });
  } else if (error instanceof OAuthError) {
    res.status(400).json({ ...error.toResponseObject(), message: error.message });
  } else if (error instanceof ZodError) {
    const issues = error.issues.map(({ path, message }) => ({ field: path.join('.'), message }));
    const message = issues.map(({ field, message }) => (field ? `${field}: ${message}` : message)).join(' ');
    res.status(400).json({ error: 'INVALID_INPUT', message, issues });
  } else if (typeof error?.status === 'number' && error.status < 500) {
    // From Express itself: JSON that does not parse, or a body that is too large.
    res.status(error.status).json({ error: 'BAD_REQUEST', message: 'The request could not be read.' });
  } else {
    console.error(error);
    res.status(500).json({ error: 'SERVER_ERROR', message: 'Something went wrong on our side.' });
  }
};
