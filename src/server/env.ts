import { z } from 'zod';

try {
  process.loadEnvFile();
} catch {
  // No .env file: normal in production, where the host sets the variables.
}

/** Hosts keep what was pasted as it is, also the name and the quotes from a line of a .env file. */
function pasted(name: string): string | undefined {
  const line = process.env[name]?.trim() ?? '';
  const value = line.startsWith(`${name}=`) ? line.slice(name.length + 1) : line;
  return value.replace(/^["']+|["']+$/g, '').trim() || undefined;
}

const optional = z.string().optional();
const listOf = (names: string | undefined) => names?.split(',').map((name) => name.trim());
const NO_DATABASE = 'Set it to your Neon connection string. It starts with postgresql://. See .env.example.';

const Env = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().default(3000),
  /** Neon's page can put "psql" in front. */
  DATABASE_URL: z
    .string({ error: NO_DATABASE })
    .transform((value) => /postgres(?:ql)?:\/\/\S+$/.exec(value)?.[0])
    .pipe(z.string({ error: NO_DATABASE })),
  GROQ_API_KEY: optional,
  LLM_PROVIDER: z.enum(['groq', 'openai-compatible']).default('groq'),
  LLM_BASE_URL: optional,
  LLM_API_KEY: optional,
  LLM_MODEL: z.string().default('openai/gpt-oss-120b'),
  /** Names with commas between them. "none" turns the reserve off. */
  LLM_RESERVE_MODELS: optional.transform((names) => (names === 'none' ? [] : listOf(names))),
  LLM_LONGEST_WAIT_S: optional.pipe(z.coerce.number<string>().min(0).optional()),
  LLM_BACKUP_BASE_URL: optional,
  LLM_BACKUP_API_KEY: optional,
  LLM_BACKUP_MODEL: optional,
  OPENROUTER_API_KEY: optional,
  /** Names with commas between them. */
  OPENROUTER_MODELS: optional.transform(listOf),
  /** This app's public address. Render sets it by itself, other hosts don't. */
  RENDER_EXTERNAL_URL: optional,
});

const parsed = Env.safeParse(Object.fromEntries(Object.keys(Env.shape).map((name) => [name, pasted(name)])));
if (!parsed.success) {
  console.error(`The settings are not right.\n${z.prettifyError(parsed.error)}`);
  process.exit(1);
}
export const env = parsed.data;
if (env.GROQ_API_KEY && !env.GROQ_API_KEY.startsWith('gsk_')) {
  console.warn('GROQ_API_KEY does not begin with gsk_, so Groq will most likely refuse it. Copy the whole key again.');
}
export const isProduction = env.NODE_ENV === 'production';
