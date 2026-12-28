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

async function shutDown() {
  server.close();
  // Open event streams would otherwise keep the process alive.
  server.closeAllConnections();
  await stop();
  process.exit(0);
}
process.once('SIGTERM', shutDown);
process.once('SIGINT', shutDown);
