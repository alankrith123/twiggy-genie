import { createApp } from './app';
import { start } from './start';

/**
 * The same app as index.ts, started the way Vercel wants it: it opens no port, because Vercel hands it
 * each request, and it serves no pages, because Vercel does that. It runs no simulator, because Vercel
 * pauses the app when nobody is waiting for it. The settings are in vercel.json.
 */
const { ctx, models, speech } = await start({ simulator: false });

export default createApp({ ctx, models, speech, production: true });
