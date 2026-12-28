import { createApp } from './app';
import { env, isProduction } from './env';
import { start } from './start';
import { serveWeb } from './web';

const { ctx, models, speech, stop } = await start({ simulator: true });
const app = createApp({ ctx, models, speech, production: isProduction, web: await serveWeb(isProduction) });
const server = app.listen(env.PORT, (error) => {
  // Express reports a port that is already taken here, not by throwing.
  if (error) throw error;
  console.log(`Twiggy Genie is running at http://localhost:${env.PORT}`);
});
// Browsers and proxies, such as Render's, use an open connection again. Node closes it after five idle seconds,
// sometimes just as the next request is on its way, and that request then fails.
server.keepAliveTimeout = 120_000;

// Render's free plan puts the app to sleep after 15 minutes without a request, and waking it can take minutes.
// A request to its own public address counts, so it asks itself. /healthz lets the database sleep.
if (env.RENDER_EXTERNAL_URL) {
  const address = `${env.RENDER_EXTERNAL_URL}/healthz`;
  const ask = () => fetch(address, { signal: AbortSignal.timeout(30_000) }).then((response) => response.text());
  setInterval(() => void ask().catch((error) => console.warn('Could not reach', address, error)), 10 * 60_000).unref();
}

async function shutDown() {
  server.close();
  // Open event streams would otherwise keep the process alive.
  server.closeAllConnections();
  await stop();
  process.exit(0);
}
process.once('SIGTERM', shutDown);
process.once('SIGINT', shutDown);
