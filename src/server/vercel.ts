import { createApp } from './app';
import { start } from './start';

/**
 * The same app as index.ts, started the way Vercel wants it: it opens no port, because Vercel hands it
 * each request, and it serves no pages, because Vercel does that. The settings are in vercel.json.
 */
const { ctx, models } = await start();

export default createApp({ ctx, models, production: true });
