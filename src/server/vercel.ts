import { modelFactory } from './agent/model';
import { createApp } from './app';
import { openDb } from './db/client';
import { seedCatalogue } from './db/seed';
import { env } from './env';
import { DEMO_PACE, type Ctx } from './services/context';
import { EventBus } from './services/events';
import { startSimulator } from './services/lifecycle';

/**
 * The same app as index.ts, started the way Vercel wants it: it opens no port, because Vercel hands it
 * each request, and it serves no pages, because Vercel does that. The settings are in vercel.json.
 */
const database = await openDb(env.DATABASE_URL);
await seedCatalogue(database.db);

const ctx: Ctx = { db: database.db, bus: new EventBus(), now: () => new Date(), pace: DEMO_PACE };
await startSimulator(ctx);

export default createApp({ ctx, models: modelFactory(env), production: true });
