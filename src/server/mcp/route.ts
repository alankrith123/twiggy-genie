import { requireBearerAuth } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { OAuthError, OAuthErrorCode, createMcpHandler } from '@modelcontextprotocol/server';
import { Router, type RequestHandler } from 'express';
import type { User } from '../db/schema';
import { publicUrl } from '../http';
import type { Ctx } from '../services/context';
import { findTokenOwner } from '../services/users';
import { usualOrders } from '../services/usual';
import { buildMcpServer } from './server';

/**
 * Streamable HTTP at /mcp. No session is kept: each request carries its token and gets a server built
 * for that user, so one user's connection can never see another's data, and restarts lose nothing.
 * The SDK answers both the current protocol and the older one that most clients still speak.
 */
export function mcpRoute(ctx: Ctx): Router {
  const router = Router();
  const handler = toNodeHandler(
    createMcpHandler(
      async ({ authInfo }) => {
        const user = authInfo!.extra!.user as User;
        return buildMcpServer(ctx, user, await usualOrders(ctx, user));
      },
      { onerror: (error) => console.warn('MCP request refused:', error.message) },
    ),
  );
  const verifier = {
    async verifyAccessToken(token: string) {
      const owner = await findTokenOwner(ctx, token);
      if (!owner) throw new OAuthError(OAuthErrorCode.InvalidToken, 'This token is not valid or has expired.');
      return {
        token,
        clientId: owner.user.id,
        scopes: [],
        expiresAt: Math.floor(owner.expiresAt.getTime() / 1000),
        extra: { user: owner.user },
      };
    },
  };
  /** Without a valid token, the answer says where an assistant can get one: see routes/connect.ts. */
  const bearer: RequestHandler = (req, res, next) => {
    const resourceMetadataUrl = `${publicUrl(req)}/.well-known/oauth-protected-resource/mcp`;
    requireBearerAuth({ verifier, resourceMetadataUrl })(req, res, next);
  };

  router.use((req, res, next) => {
    // Any website may call this, because only a bearer token counts here. Cookies are never read.
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': req.get('access-control-request-headers') ?? '*',
      'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version',
    });
    if (req.method === 'OPTIONS') res.status(204).end();
    else next();
  });
  router.all('/', bearer, (req, res) => {
    void handler(req, res, req.body);
  });
  return router;
}
