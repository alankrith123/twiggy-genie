import { z } from 'zod';

try {
  process.loadEnvFile();
} catch {
  // No .env file: normal in production, where the host sets the variables.
}

const optional = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined);

const NO_DATABASE = 'Set it to your Neon connection string. It starts with postgresql://. See .env.example.';

const Env = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().default(3000),
  /** Hosts keep what was pasted as it is, also the quotes from a .env file, or the "psql" that Neon puts in front. */
  DATABASE_URL: z
    .string({ error: NO_DATABASE })
    .transform((pasted) => /(["']?)(postgres(?:ql)?:\/\/\S+?)\1\s*$/.exec(pasted)?.[2])
    .pipe(z.string({ error: NO_DATABASE })),
  GROQ_API_KEY: optional,
  LLM_PROVIDER: z.enum(['groq', 'openai-compatible']).default('groq'),
  LLM_BASE_URL: optional,
  LLM_API_KEY: optional,
  LLM_MODEL: z.string().default('openai/gpt-oss-120b'),
  /** Names with commas between them. "none" turns the reserve off. */
  LLM_RESERVE_MODELS: optional.transform((names) =>
    names === 'none' ? [] : names?.split(',').map((name) => name.trim()),
  ),
  LLM_LONGEST_WAIT_S: optional.pipe(z.coerce.number<string>().min(0).optional()),
  LLM_BACKUP_BASE_URL: optional,
  LLM_BACKUP_API_KEY: optional,
  LLM_BACKUP_MODEL: optional,
  /** This app's public address. Render sets it by itself, other hosts don't. */
  RENDER_EXTERNAL_URL: optional,
});

const parsed = Env.safeParse(process.env);
if (!parsed.success) {
  console.error(`The settings are not right.\n${z.prettifyError(parsed.error)}`);
  process.exit(1);
}
export const env = parsed.data;
export const isProduction = env.NODE_ENV === 'production';
