import express, { type RequestHandler, Router } from 'express';
import path from 'node:path';

/** The built React app in production, or Vite with live reload in development. One port either way. */
export async function serveWeb(production: boolean): Promise<RequestHandler> {
  if (!production) {
    // Loaded on demand because Vite is a development package.
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
    return vite.middlewares;
  }

  const dir = path.resolve('dist/web');
  const router = Router();
  // File names under assets/ contain a hash of their content, so browsers may keep them for good.
  router.use('/assets', express.static(path.join(dir, 'assets'), { immutable: true, maxAge: '1y' }));
  router.use(express.static(dir, { index: false }));
  router.get(/.*/, (_req, res) => {
    res.set('Cache-Control', 'no-cache').sendFile(path.join(dir, 'index.html'));
  });
  return router;
}
