import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { openDb } from '../../src/server/db/client';
import { seedCatalogue } from '../../src/server/db/seed';

declare module 'vitest' {
  export interface ProvidedContext {
    postgres: { server: string; template: string };
  }
}

/**
 * Runs once before the tests and gives them a real Postgres: the server in TEST_DATABASE_URL, as in CI,
 * or a temporary one started with the Postgres programs on this computer. DATABASE_URL is never used,
 * so a test run cannot touch real data.
 */
export default async function setup(project: TestProject) {
  const given = process.env.TEST_DATABASE_URL;
  const { server, stop } = given ? { server: given, stop: async () => {} } : await startTemporary();

  // The dataset is loaded once. Every test file then gets its own copy, which takes a moment.
  const template = `twiggy_template_${randomBytes(6).toString('hex')}`;
  await runSql(server, `create database ${template}`);
  const { db, close } = await openDb(databaseUrl(server, template));
  await seedCatalogue(db);
  await close();
  project.provide('postgres', { server, template });

  return async () => {
    if (given) await runSql(server, `drop database ${template}`);
    await stop();
  };
}

export function databaseUrl(server: string, name: string): string {
  const url = new URL(server);
  url.pathname = `/${name}`;
  return url.href;
}

export async function runSql(server: string, sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: server });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

async function startTemporary() {
  const programs = findPrograms();
  const dir = await mkdtemp(path.join(tmpdir(), 'twiggy-tests-'));
  const data = path.join(dir, 'data');
  const port = await freePort();

  await run(programs, 'initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C', '--no-sync']);
  // Nothing here has to survive a crash, so it does not wait for the disk.
  const settings = `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories= -c fsync=off -c max_connections=200`;
  await run(programs, 'pg_ctl', ['-D', data, '-l', path.join(dir, 'log'), '-o', settings, '-w', 'start']);

  return {
    server: `postgres://postgres@127.0.0.1:${port}/postgres`,
    async stop() {
      await run(programs, 'pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

/** Folders that hold one folder per installed version, each with a bin folder. */
const INSTALLED_IN = [
  'C:/Program Files/PostgreSQL',
  '/usr/lib/postgresql',
  '/opt/homebrew/opt',
  '/usr/local/opt',
  '/Applications/Postgres.app/Contents/Versions',
];

function findPrograms(): string {
  const initdb = process.platform === 'win32' ? 'initdb.exe' : 'initdb';
  const installed = INSTALLED_IN.filter((dir) => existsSync(dir)).flatMap((dir) =>
    readdirSync(dir)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((version) => path.join(dir, version, 'bin')),
  );
  const folders = [...(process.env.PATH ?? '').split(path.delimiter), ...installed];
  const found = folders.find((folder) => existsSync(path.join(folder, initdb)));
  if (found) return found;
  throw new Error(
    'The tests need Postgres. Install it, or set TEST_DATABASE_URL to a server where they may create databases.',
  );
}

function run(folder: string, program: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    // Ignoring the output matters: the server pg_ctl leaves running would keep a pipe open for good.
    const child = spawn(path.join(folder, program), args, { stdio: 'ignore' });
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${program} failed with code ${code}: ${args.join(' ')}`)),
    );
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}
