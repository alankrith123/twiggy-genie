import { afterEach, expect, it, vi } from 'vitest';

const ADDRESS = 'postgresql://someone:p%40ss@db-pooler.example/shop?sslmode=require&channel_binding=require';
const KEY = 'gsk_made-up';
const line = (name: string, value: string) => ` ${name}="${value}"\n`;

async function settingsWith(databaseUrl: string, others: Record<string, string> = {}) {
  for (const [name, value] of Object.entries({ DATABASE_URL: databaseUrl, ...others })) vi.stubEnv(name, value);
  vi.resetModules();
  return (await import('../src/server/env')).env;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each([ADDRESS, `"${ADDRESS}"`, `${ADDRESS}"`, `DATABASE_URL='${ADDRESS}'`, `psql '${ADDRESS}'\n`])(
  'finds the address of the database in %j',
  async (pasted) => expect((await settingsWith(pasted)).DATABASE_URL).toBe(ADDRESS),
);

it('leaves an address alone that has a quote in it', async () => {
  const address = `postgres://someone:it's"me"@db.example/shop`;
  expect((await settingsWith(address)).DATABASE_URL).toBe(address);
});

it('takes every other setting as it was meant, too', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { GROQ_API_KEY, LLM_BACKUP_API_KEY, LLM_BACKUP_MODEL, LLM_API_KEY, LLM_MODEL } = await settingsWith(ADDRESS, {
    GROQ_API_KEY: line('GROQ_API_KEY', KEY),
    LLM_BACKUP_API_KEY: "'abc=='",
    LLM_BACKUP_MODEL: 'MODEL=abc',
    LLM_API_KEY: '""',
    LLM_MODEL: '',
  });
  expect({ GROQ_API_KEY, LLM_BACKUP_API_KEY, LLM_BACKUP_MODEL, LLM_API_KEY, LLM_MODEL }).toEqual({
    GROQ_API_KEY: KEY,
    LLM_BACKUP_API_KEY: 'abc==',
    LLM_BACKUP_MODEL: 'MODEL=abc',
    LLM_API_KEY: undefined,
    LLM_MODEL: 'openai/gpt-oss-120b',
  });
  expect(warned).not.toHaveBeenCalled();
});

it('says when the key for Groq is something else, without showing it', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await settingsWith(ADDRESS, { GROQ_API_KEY: 'something-else' });
  expect(warned).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('does not begin with gsk_'));
  expect(warned.mock.calls.join()).not.toContain('something-else');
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
