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

const Env = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: optional,
  GROQ_API_KEY: optional,
  LLM_PROVIDER: z.enum(['groq', 'openai-compatible']).default('groq'),
  LLM_BASE_URL: optional,
  LLM_API_KEY: optional,
  LLM_MODEL: z.string().default('openai/gpt-oss-120b'),
});

export const env = Env.parse(process.env);
export const isProduction = env.NODE_ENV === 'production';

if (isProduction && !env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set. In production, point it at your Neon database.');
}
