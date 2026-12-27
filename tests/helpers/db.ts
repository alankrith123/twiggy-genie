import { openDb, type OpenDb } from '../../src/server/db/client';
import { seedCatalogue } from '../../src/server/db/seed';

/** A fresh in-memory Postgres holding the full dataset. */
export async function openTestDb(): Promise<OpenDb> {
  const open = await openDb();
  await seedCatalogue(open.db);
  return open;
}
