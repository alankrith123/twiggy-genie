import { afterEach, expect, it, vi } from 'vitest';

const ADDRESS = 'postgresql://someone:p%40ss@db-pooler.example/shop?sslmode=require&channel_binding=require';

async function settingsWith(databaseUrl: string) {
  vi.stubEnv('DATABASE_URL', databaseUrl);
  vi.resetModules();
  return (await import('../src/server/env')).env;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each([ADDRESS, `"${ADDRESS}"`, `DATABASE_URL='${ADDRESS}'`, `psql '${ADDRESS}'\n`])(
  'finds the address of the database in %j',
  async (pasted) => expect((await settingsWith(pasted)).DATABASE_URL).toBe(ADDRESS),
);

it('leaves an address alone that has a quote in it', async () => {
  const address = `postgres://someone:it's"me"@db.example/shop`;
  expect((await settingsWith(address)).DATABASE_URL).toBe(address);
});

it.each(['', 'later'])('stops at once and says why when it is given %j', async (pasted) => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('stopped');
  });
  await expect(settingsWith(pasted)).rejects.toThrow('stopped');
  expect(said).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('It starts with postgresql://'));
  if (pasted) expect(said.mock.calls.join()).not.toContain(pasted);
});
