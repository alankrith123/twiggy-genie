import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface OpenDb {
  db: Db;
  close(): Promise<void>;
}

const MIGRATIONS = { migrationsFolder: path.resolve('drizzle') };

/**
 * Connects and brings the tables up to date. With no URL it uses PGlite, real Postgres compiled
 * to WebAssembly, so the project runs on a new machine with nothing to install.
 */
export async function openDb(url?: string, localDir?: string): Promise<OpenDb> {
  if (!url) return openLocalDb(localDir);

  const pool = new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 30_000 });
  // Neon closes idle connections. Without a listener, Node treats that as fatal and exits.
  pool.on('error', (error) => console.warn('Idle database connection closed:', error.message));
  const db = drizzlePg(pool, { schema });
  await migratePg(db, MIGRATIONS);
  return { db, close: () => pool.end() };
}

async function openLocalDb(dir?: string): Promise<OpenDb> {
  // Loaded on demand because these are development packages.
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  if (dir) await mkdir(dir, { recursive: true });
  const client = new PGlite(dir);
  const db = drizzle(client, { schema });
  await migrate(db, MIGRATIONS);
  return { db, close: () => client.close() };
}
