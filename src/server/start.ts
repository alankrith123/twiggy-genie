import { modelFactory } from './agent/model';
import { openDb } from './db/client';
import { seedCatalogue } from './db/seed';
import { env } from './env';
import { DEMO_PACE, type Ctx } from './services/context';
import { EventBus } from './services/events';
import { startSimulator } from './services/lifecycle';
import { deleteOldEvalUsers } from './services/users';
import { groqSpeech } from './speech';

/**
 * What the app needs before its first request, on any host. The simulator needs a host that keeps
 * running; without it, an order moves on when someone reads or watches it.
 */
export async function start({ simulator: withSimulator }: { simulator: boolean }) {
  const database = await openDb(env.DATABASE_URL);
  await seedCatalogue(database.db);

  const ctx: Ctx = { db: database.db, bus: new EventBus(), now: () => new Date(), pace: DEMO_PACE };
  const simulator = withSimulator ? await startSimulator(ctx) : null;
  // The first visitor does not wait for the cleaning up.
  void deleteOldEvalUsers(ctx).catch((error) => console.warn('Could not delete old test users:', error));

  const models = modelFactory(env);
  if (!models) console.warn('No model key is set, so the chat is off. Put GROQ_API_KEY in .env to turn it on.');

  return {
    ctx,
    models,
    speech: env.GROQ_API_KEY ? groqSpeech(env.GROQ_API_KEY) : null,
    async stop() {
      simulator?.stop();
      await database.close();
    },
  };
}
