/** `npm run db:setup`: create the tables and load the dataset, then exit. The server also does this on start. */
import { env } from '../env';
import { openDb } from './client';
import { seedCatalogue } from './seed';

const { db, close } = await openDb(env.DATABASE_URL, '.data/pg');
const counts = await seedCatalogue(db);
console.log(`Database ready: ${counts.restaurants} restaurants, ${counts.dishes} dishes.`);
await close();
