import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { openDb, type OpenDb } from '../../src/server/db/client';
import { seedCatalogue } from '../../src/server/db/seed';

/**
 * A fresh database holding the full dataset. In-process by default, so tests need nothing installed.
 * With TEST_DATABASE_URL set (as in CI) it uses that server instead, where requests truly run at the
 * same time and the race tests mean something.
 */
export async function openTestDb(): Promise<OpenDb> {
  const server = process.env.TEST_DATABASE_URL;
  if (!server) {
    const open = await openDb();
    await seedCatalogue(open.db);
    return open;
  }

  const name = `twiggy_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: server });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  const open = await openDb(url.href);
  await seedCatalogue(open.db);
  return {
    db: open.db,
    async close() {
      await open.close();
      await admin.query(`drop database ${name}`);
      await admin.end();
    },
  };
}
