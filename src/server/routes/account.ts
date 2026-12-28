import { Router, type CookieOptions, type Response } from 'express';
import {
  EvalTokenInput,
  LogInInput,
  NewTokenInput,
  ProfileInput,
  SignUpInput,
} from '../../shared/schemas';
import type { User } from '../db/schema';
import {
  HttpError,
  SESSION_COOKIE,
  authOf,
  limitRequests,
  readCookie,
  requireSession,
  requireUser,
} from '../http';
import type { Ctx } from '../services/context';
import {
  MCP_TOKEN_LASTS_MS,
  SESSION_LASTS_MS,
  createEvalUser,
  createGuest,
  deleteMcpToken,
  issueToken,
  listMcpTokens,
  logIn,
  revokeToken,
  signUp,
  toProfileView,
  updateProfile,
} from '../services/users';

/** Sign up, log in, the profile, and tokens for MCP clients. */
export function accountRoutes(ctx: Ctx, options: { secureCookies: boolean }): Router {
  const router = Router();
  const signedIn = requireUser(ctx);
  const cookie: CookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: options.secureCookies,
    path: '/',
  };

  async function startSession(res: Response, user: User) {
    const { token } = await issueToken(ctx, user.id, 'session', 'Web', SESSION_LASTS_MS);
    res.cookie(SESSION_COOKIE, token, { ...cookie, maxAge: SESSION_LASTS_MS });
    res.json(toProfileView(user));
  }

  // Slows down password guessing. Successful logins do not count.
  const guard = limitRequests({ perMinutes: 15, max: 20, failuresOnly: true });

  router.post('/auth/signup', guard, async (req, res) => {
    const user = await signUp(ctx, SignUpInput.parse(req.body));
    if (!user) throw new HttpError(409, 'EMAIL_TAKEN', 'There is already an account with this email.');
    await startSession(res, user);
  });

  // As JSON, like the other two: a page of another site can't send that, so it can't swap a visitor's account.
  router.post('/auth/guest', limitRequests({ perMinutes: 15, max: 60 }), async (req, res) => {
    await startSession(res, await createGuest(ctx, ProfileInput.parse(req.body)));
  });

  router.post('/auth/login', guard, async (req, res) => {
    const user = await logIn(ctx, LogInInput.parse(req.body));
    if (!user) throw new HttpError(401, 'WRONG_LOGIN', 'The email or password is not right.');
    await startSession(res, user);
  });

  router.post('/auth/logout', async (req, res) => {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) await revokeToken(ctx, token);
    res.clearCookie(SESSION_COOKIE, cookie).json({ ok: true });
  });

  router.get('/me', signedIn, (_req, res) => {
    res.json(toProfileView(authOf(res).user));
  });

  router.put('/me', signedIn, requireSession, async (req, res) => {
    res.json(toProfileView(await updateProfile(ctx, authOf(res).user, ProfileInput.parse(req.body))));
  });

  router.get('/tokens', signedIn, requireSession, async (_req, res) => {
    res.json(await listMcpTokens(ctx, authOf(res).user));
  });

  router.post('/tokens', signedIn, requireSession, async (req, res) => {
    const { label } = NewTokenInput.parse(req.body);
    const { token, view } = await issueToken(ctx, authOf(res).user.id, 'mcp', label, MCP_TOKEN_LASTS_MS);
    res.json({ token, ...view });
  });

  router.delete('/tokens/:id', signedIn, requireSession, async (req, res) => {
    const id = String(req.params.id);
    const isId = /^[0-9a-f-]{36}$/i.test(id);
    if (!isId || !(await deleteMcpToken(ctx, authOf(res).user, id))) {
      throw new HttpError(404, 'NOT_FOUND', 'There is no such token.');
    }
    res.json({ ok: true });
  });

  /** The contract's test entry: a fresh user with this profile, and a token for /mcp. */
  router.post('/eval/token', limitRequests({ perMinutes: 1, max: 120 }), async (req, res) => {
    res.json({ token: await createEvalUser(ctx, EvalTokenInput.parse(req.body)) });
  });

  return router;
}
