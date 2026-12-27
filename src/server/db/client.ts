import path from 'node:path';
import { sql } from 'drizzle-orm';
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

/** Our transactions only talk to the database, so one that sits still this long belongs to a paused app. */
const STALLED_AFTER_MS = 5_000;

/** Connects to Postgres and brings the tables up to date. */
export async function openDb(url: string, { stalledAfterMs = STALLED_AFTER_MS } = {}): Promise<OpenDb> {
  // Neon's URL says sslmode=require. The driver checks the certificate as well, and warns about the
  // difference on every start unless it is asked for by name.
  const connectionString = url.replace('sslmode=require', 'sslmode=verify-full');
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  // Neon closes idle connections, and stalled ones are ended below. Without a listener on both the pool
  // and the connection, Node treats that as fatal and exits.
  pool.on('error', () => {});
  pool.on('connect', (client) => {
    client.on('error', (error) => console.warn('A database connection was closed:', error.message));
  });

  const db = drizzle(pool, { schema });
  // Vercel can pause a copy of the app in the middle of a transaction. Its locks would stop everyone
  // else, so Postgres ends a transaction that sits still. This is set in each one, because Neon ignores
  // it as a connection setting.
  const begin = db.transaction.bind(db);
  db.transaction = (work, config) =>
    begin(async (tx) => {
      await tx.execute(sql.raw(`set local idle_in_transaction_session_timeout = ${stalledAfterMs}`));
      return work(tx);
    }, config);

  await migrate(db, { migrationsFolder: path.resolve('drizzle') });
  return { db, close: () => pool.end() };
}
