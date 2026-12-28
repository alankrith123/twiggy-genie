import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { ConnectInput } from '../../shared/schemas';
import { authOf, limitRequests, publicUrl, requireSession, requireUser } from '../http';
import type { Ctx } from '../services/context';
import { CodeSwap, answerAssistant, registerAssistant, swapCode, whoAsks } from '../services/connect';

/**
 * How Claude, ChatGPT and others find out where to sign in, and get their token. The names and addresses
 * are fixed by OAuth and MCP. The page in between is src/web/components/ConnectPage.tsx.
 */
export function connectRoutes(ctx: Ctx): Router {
  const router = Router();
  // Assistants that run in a browser call these from their own site. None of them reads a cookie.
  router.use(['/.well-known', '/api/oauth/register', '/api/oauth/token'], anySite);

  router.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (req, res) => {
    const url = publicUrl(req);
    res.json({
      resource: `${url}/mcp`,
      resource_name: 'Twiggy Genie',
      authorization_servers: [url],
      bearer_methods_supported: ['header'],
    });
  });

  router.get('/.well-known/oauth-authorization-server', (req, res) => {
    const url = publicUrl(req);
    res.json({
      issuer: url,
      authorization_endpoint: `${url}/authorize`,
      registration_endpoint: `${url}/api/oauth/register`,
      token_endpoint: `${url}/api/oauth/token`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    });
  });

  // Claude's requests for all its users come from a few addresses, so this is generous.
  const limit = limitRequests({ perMinutes: 1, max: 300 });

  router.post('/api/oauth/register', limit, (req, res) => {
    res.status(201).json(registerAssistant(req.body));
  });

  router.post('/api/oauth/token', limit, express.urlencoded({ extended: false }), async (req, res) => {
    if (req.body?.grant_type !== 'authorization_code') {
      throw new OAuthError(OAuthErrorCode.UnsupportedGrantType, 'Only authorization_code works here.');
    }
    checkResource(req.body.resource, publicUrl(req));
    res.set('Cache-Control', 'no-store').json(await swapCode(ctx, read(CodeSwap, req.body)));
  });

  router.get('/api/oauth/authorize', limit, (req, res) => {
    const ask = read(ConnectInput, req.query);
    checkResource(ask.resource, publicUrl(req));
    res.json(whoAsks(ask));
  });

  router.post('/api/oauth/authorize', requireUser(ctx), requireSession, async (req, res) => {
    const { allow, ...ask } = read(ConnectInput.extend({ allow: z.boolean() }), req.body);
    const url = publicUrl(req);
    checkResource(ask.resource, url);
    const go_to = await answerAssistant(ctx, authOf(res).user, ask, allow, url);
    res.set('Cache-Control', 'no-store').json({ go_to });
  });
  return router;
}

const anySite: RequestHandler = (req, res, next) => {
  res.set({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': req.get('access-control-request-headers') ?? '*',
  });
  if (req.method === 'OPTIONS') res.status(204).end();
  else next();
};

/** A token from here opens our MCP server and nothing else, so an assistant that wants another one is lost. */
function checkResource(resource: unknown, url: string): void {
  if (resource === undefined || [`${url}/mcp`, url].includes(String(resource).replace(/\/$/, ''))) return;
  throw new OAuthError(OAuthErrorCode.InvalidTarget, `This server only signs in to ${url}/mcp.`);
}

function read<T>(schema: z.ZodType<T>, input: unknown): T {
  const { data, error } = schema.safeParse(input);
  if (error) {
    const fields = [...new Set(error.issues.map(({ path }) => path.join('.')))].join(', ');
    throw new OAuthError(OAuthErrorCode.InvalidRequest, `Missing or wrong: ${fields}.`);
  }
  return data as T;
}
