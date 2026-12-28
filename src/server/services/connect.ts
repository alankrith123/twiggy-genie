import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import { z } from 'zod';
import type { ConnectAsk, ConnectInput } from '../../shared/schemas';
import { connectCodes, type User } from '../db/schema';
import type { Ctx } from './context';
import { MCP_TOKEN_LASTS_MS, issueToken } from './users';

/**
 * Signing in from Claude, ChatGPT and other assistants, with OAuth 2.1. The assistant sends its user to our
 * page, the user says yes there, and the assistant swaps a code for a normal MCP token.
 *
 * Any assistant may register, as MCP asks. Nothing is stored for that: the id it gets simply holds the name
 * and the addresses it gave. Someone can make up such an id, but could just as well register. What protects
 * the user is their own yes, on a page that names the site the code goes to.
 */

const CODE_LASTS_MS = 2 * 60 * 1000;

// ---------------------------------------------------------------- who is asking

/**
 * Where the assistants we know take their answer. The page warns about any other address, also on the same
 * site: some page there may send people on to another one, and the answer with them.
 */
const KNOWN = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'https://chatgpt.com/connector/oauth/',
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://www.cursor.com/agents/mcp/oauth/callback',
];
/** Cursor opens itself with this one. */
const CURSOR = 'cursor://anysphere.cursor-mcp/oauth/callback';

/**
 * Our page opens this address, so never "javascript:" and the like. Nor any other address of an app, because
 * some of them make the app do something: with another "cursor:" address, Cursor offers to install a server.
 */
function isAllowed(address: string): boolean {
  if (address === CURSOR) return true;
  const url = URL.parse(address);
  if (!url || url.username || url.password || url.hash) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && isThisComputer(url));
}

const Assistant = z.object({
  client_name: z
    .string()
    .transform((name) => name.replace(/[^\p{L}\p{N}\p{P} ]/gu, '').trim().slice(0, 60))
    .default('')
    .transform((name) => name || 'An assistant'),
  /** Some assistants give a few. One that is allowed is enough, and they are told which ones count. */
  redirect_uris: z
    .array(z.string().max(500))
    .max(10)
    .transform((addresses) => addresses.filter(isAllowed))
    .pipe(z.array(z.string()).min(1)),
});

export function registerAssistant(body: unknown) {
  const { data } = Assistant.safeParse(body);
  if (!data) throw new OAuthError(OAuthErrorCode.InvalidRedirectUri, 'Use https, or an app on this computer.');
  return {
    client_id: Buffer.from(JSON.stringify(data)).toString('base64url'),
    ...data,
    grant_types: ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

function readId(clientId: string) {
  try {
    return Assistant.parse(JSON.parse(Buffer.from(clientId, 'base64url').toString()));
  } catch {
    throw new OAuthError(OAuthErrorCode.InvalidClient, 'This assistant is not registered here.');
  }
}

/** Checks the address first of all, because the page sends the user there, even with a no. */
export function whoAsks({ client_id, redirect_uri }: ConnectInput): ConnectAsk {
  const { client_name, redirect_uris } = readId(client_id);
  if (!redirect_uris.some((registered) => isSameAddress(registered, redirect_uri))) {
    throw new OAuthError(OAuthErrorCode.InvalidRequest, 'This assistant gave another address when it registered.');
  }
  const { protocol, host, hostname, href } = new URL(redirect_uri);
  const isSite = protocol === 'https:' && !isThisComputer({ hostname });
  const known = !isSite || KNOWN.some((start) => href.startsWith(start));
  return { name: client_name, site: isSite ? host : null, known };
}

/** Exactly as registered, except that an app on this computer may use another port each time. */
function isSameAddress(registered: string, asked: string): boolean {
  if (registered === asked) return true;
  const [one, other] = [new URL(registered), URL.parse(asked)];
  if (!other || !isThisComputer(one) || !isThisComputer(other)) return false;
  one.port = other.port = '';
  return one.href === other.href;
}

function isThisComputer({ hostname }: { hostname: string }): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

// ---------------------------------------------------------------- the user's answer, and the code

/** The address that takes the answer back to the assistant. */
export async function answerAssistant(
  ctx: Ctx,
  user: User,
  ask: ConnectInput,
  allow: boolean,
  issuer: string,
): Promise<string> {
  whoAsks(ask);
  const back = new URL(ask.redirect_uri);
  if (allow) back.searchParams.set('code', await newCode(ctx, user, ask));
  else back.searchParams.set('error', 'access_denied');
  if (ask.state !== undefined) back.searchParams.set('state', ask.state);
  // Lets an assistant that knows several servers see which one answered.
  back.searchParams.set('iss', issuer);
  return back.href;
}

async function newCode(ctx: Ctx, user: User, ask: ConnectInput): Promise<string> {
  const code = randomBytes(32).toString('base64url');
  await ctx.db.delete(connectCodes).where(lt(connectCodes.expiresAt, ctx.now()));
  await ctx.db.insert(connectCodes).values({
    codeHash: sha256(code, 'hex'),
    userId: user.id,
    clientId: ask.client_id,
    redirectUri: ask.redirect_uri,
    challenge: ask.code_challenge,
    expiresAt: new Date(ctx.now().getTime() + CODE_LASTS_MS),
  });
  return code;
}

export const CodeSwap = z.object({
  code: z.string().max(200),
  code_verifier: z.string().max(200),
  client_id: z.string().max(8_000),
  redirect_uri: z.string().max(500).optional(),
});

export async function swapCode(ctx: Ctx, input: z.infer<typeof CodeSwap>) {
  // Read and deleted in one step, so a code works once, even if it is sent twice at the same moment.
  const [found] = await ctx.db
    .delete(connectCodes)
    .where(and(eq(connectCodes.codeHash, sha256(input.code, 'hex')), gt(connectCodes.expiresAt, ctx.now())))
    .returning();
  const isRight =
    found?.clientId === input.client_id &&
    found.redirectUri === (input.redirect_uri ?? found.redirectUri) &&
    // Only the assistant that started this knows the text behind the challenge.
    found.challenge === sha256(input.code_verifier, 'base64url');
  if (!isRight) throw new OAuthError(OAuthErrorCode.InvalidGrant, 'This code is not valid. Start again.');
  const { token } = await issueToken(ctx, found.userId, 'mcp', readId(found.clientId).client_name, MCP_TOKEN_LASTS_MS);
  return { access_token: token, token_type: 'Bearer', expires_in: MCP_TOKEN_LASTS_MS / 1000 };
}

function sha256(text: string, encoding: 'hex' | 'base64url'): string {
  return createHash('sha256').update(text).digest(encoding);
}
