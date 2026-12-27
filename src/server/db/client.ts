import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema';

/** The database, or a transaction on it: services take either. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface OpenDb {
  db: Db;
  close(): Promise<void>;
}

/** Connects to Postgres and brings the tables up to date. */
export async function openDb(url: string): Promise<OpenDb> {
  // Neon's URL says sslmode=require. The driver checks the certificate as well, and warns about the
  // difference on every start unless it is asked for by name.
  const connectionString = url.replace('sslmode=require', 'sslmode=verify-full');
  const pool = new pg.Pool({ connectionString, max: 10, idleTimeoutMillis: 30_000 });
  // Neon closes idle connections. Without a listener, Node treats that as fatal and exits.
  pool.on('error', (error) => console.warn('Idle database connection closed:', error.message));
  const db = drizzle(pool, { schema });
  await migrate(db, { migrationsFolder: path.resolve('drizzle') });
  return { db, close: () => pool.end() };
}
