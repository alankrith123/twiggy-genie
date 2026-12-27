import { randomBytes } from 'node:crypto';
import { inject } from 'vitest';
import { openDb, type OpenDb } from '../../src/server/db/client';
import { databaseUrl, runSql } from './postgres';

/** A database of its own, holding the full dataset. */
export async function openTestDb(options?: Parameters<typeof openDb>[1]): Promise<OpenDb> {
  const { server, template } = inject('postgres');
  const name = `twiggy_test_${randomBytes(6).toString('hex')}`;
  await runSql(server, `create database ${name} template ${template}`);
  const { db, close } = await openDb(databaseUrl(server, name), options);
  return {
    db,
    async close() {
      await close();
      await runSql(server, `drop database ${name}`);
    },
  };
}
