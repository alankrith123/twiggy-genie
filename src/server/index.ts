import { modelFactory } from './agent/model';
import { createApp } from './app';
import { openDb } from './db/client';
import { seedCatalogue } from './db/seed';
import { env, isProduction } from './env';
import { DEMO_PACE, type Ctx } from './services/context';
import { EventBus } from './services/events';
import { startSimulator } from './services/lifecycle';
import { deleteOldEvalUsers } from './services/users';
import { serveWeb } from './web';

const database = await openDb(env.DATABASE_URL, '.data/pg');
await seedCatalogue(database.db);

const ctx: Ctx = { db: database.db, bus: new EventBus(), now: () => new Date(), pace: DEMO_PACE };
await deleteOldEvalUsers(ctx);
const simulator = await startSimulator(ctx);

const models = modelFactory(env);
if (!models) console.warn('No model key is set, so the chat is off. Put GROQ_API_KEY in .env to turn it on.');
const app = createApp({ ctx, models, production: isProduction, web: await serveWeb(isProduction) });
const server = app.listen(env.PORT, () => {
  console.log(`Twiggy Genie is running at http://localhost:${env.PORT}`);
});

async function shutDown() {
  simulator.stop();
  server.close();
  // Open event streams would otherwise keep the process alive.
  server.closeAllConnections();
  await database.close();
  process.exit(0);
}
process.once('SIGTERM', shutDown);
process.once('SIGINT', shutDown);
