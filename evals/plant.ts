import { parseArgs } from 'node:util';
import { openDb } from '../src/server/db/client';
import { seedCatalogue } from '../src/server/db/seed';
import { localOnly, plant, planted, unplant } from './planted';

/**
 * Puts the planted dishes of evals/planted.ts into a local database, or takes them out again:
 *
 *   DATABASE_URL=postgres://postgres@localhost:5432/twiggy_evals npx tsx evals/plant.ts
 *   DATABASE_URL=postgres://postgres@localhost:5432/twiggy_evals npx tsx evals/plant.ts --remove
 *
 * The database has to exist, and may be empty. Start the server with the same DATABASE_URL and run
 * `npm run evals -- --planted` in between. The address is read from the shell only, never from .env, so the
 * real shop cannot be the one by mistake.
 */
const { values: options } = parseArgs({ options: { remove: { type: 'boolean', default: false } } });

const { db, close } = await openDb(localOnly(process.env.DATABASE_URL));
try {
  if (options.remove) {
    console.log(`Removed ${await unplant(db)} planted dishes, with the orders and cart lines that held them.`);
  } else {
    // A new database gets its tables from openDb and the dataset here, as it would from the server.
    await seedCatalogue(db);
    console.log(`Planted ${await plant(db)} dishes. In the database now:`);
    for (const dish of planted) console.log(`  ${dish.id} at ${dish.restaurant_id}: ${dish.name}`);
    console.log('Next: start the server with the same DATABASE_URL, then run npm run evals -- --planted');
  }
} finally {
  await close();
}
