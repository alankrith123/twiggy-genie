import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, gt, lt } from 'drizzle-orm';
import { AREAS, findArea } from '../../shared/areas';
import type {
  EvalTokenInput,
  LogInInput,
  ProfileInput,
  ProfileView,
  SignUpInput,
  TokenView,
} from '../../shared/schemas';
import type { Db } from '../db/client';
import { tokens, users, type User } from '../db/schema';
import type { Ctx } from './context';

const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_LASTS_MS = 30 * DAY_MS;
export const MCP_TOKEN_LASTS_MS = 90 * DAY_MS;
const EVAL_TOKEN_LASTS_MS = DAY_MS;

// ---------------------------------------------------------------- accounts

/** Null when the email is already registered. */
export async function signUp(ctx: Ctx, input: SignUpInput): Promise<User | null> {
  const [user] = await ctx.db
    .insert(users)
    .values({
      name: input.name,
      email: input.email,
      passwordHash: await hashPassword(input.password),
      ...profileColumns(input),
    })
    .onConflictDoNothing({ target: users.email })
    .returning();
  return user ?? null;
}

/** For someone who only wants to look. With no email and no password, nobody can log in to it later. */
export async function createGuest(ctx: Ctx, profile: ProfileInput): Promise<User> {
  const [guest] = await ctx.db
    .insert(users)
    .values({ name: 'Guest', ...profileColumns(profile) })
    .returning();
  return guest!;
}

/** Null for a wrong password and for an unknown email alike. */
export async function logIn(ctx: Ctx, input: LogInInput): Promise<User | null> {
  const [user] = await ctx.db.select().from(users).where(eq(users.email, input.email));
  // Do the same work when there is no such user, so timing does not reveal who has an account.
  const ok = await verifyPassword(input.password, user?.passwordHash ?? (await unusedHash()));
  return user && ok ? user : null;
}

export async function updateProfile(ctx: Ctx, user: User, input: ProfileInput): Promise<User> {
  const [updated] = await ctx.db
    .update(users)
    .set(profileColumns(input))
    .where(eq(users.id, user.id))
    .returning();
  // The cart may now hold something the new profile rules out, so let the page show the warning.
  ctx.bus.publish(user.id, { type: 'cart' });
  return updated!;
}

function profileColumns(input: ProfileInput) {
  const { lat, lng } = findArea(input.city, input.area)!;
  const { diet, allergens, budget, city, area, address } = input;
  return { diet, allergens, budget, city, area, address, lat, lng };
}

export function toProfileView(user: User): ProfileView {
  const { name, email, diet, allergens, budget, city, area, address } = user;
  return { name, email, diet, allergens, budget, city, area, address };
}

export function fullAddress(user: Pick<User, 'address' | 'area' | 'city'>): string {
  return [user.address, user.area, user.city].filter(Boolean).join(', ');
}

// ---------------------------------------------------------------- tokens

export interface TokenOwner {
  user: User;
  kind: 'session' | 'mcp';
  expiresAt: Date;
}

/** The token itself is returned once and never stored. */
export async function issueToken(
  ctx: Ctx,
  userId: string,
  kind: 'session' | 'mcp',
  label: string,
  lastsMs: number,
  db: Db = ctx.db,
): Promise<{ token: string; view: TokenView }> {
  const token = `twg_${randomBytes(32).toString('base64url')}`;
  const [row] = await db
    .insert(tokens)
    .values({
      userId,
      kind,
      label,
      tokenHash: hashToken(token),
      expiresAt: new Date(ctx.now().getTime() + lastsMs),
    })
    .returning();
  return { token, view: toTokenView(row!) };
}

export async function findTokenOwner(ctx: Ctx, token: string): Promise<TokenOwner | null> {
  const [row] = await ctx.db
    .select({ user: users, kind: tokens.kind, expiresAt: tokens.expiresAt })
    .from(tokens)
    .innerJoin(users, eq(users.id, tokens.userId))
    .where(and(eq(tokens.tokenHash, hashToken(token)), gt(tokens.expiresAt, ctx.now())));
  return row ?? null;
}

export async function revokeToken(ctx: Ctx, token: string): Promise<void> {
  await ctx.db.delete(tokens).where(eq(tokens.tokenHash, hashToken(token)));
}

export async function listMcpTokens(ctx: Ctx, user: User): Promise<TokenView[]> {
  const rows = await ctx.db
    .select()
    .from(tokens)
    .where(and(eq(tokens.userId, user.id), eq(tokens.kind, 'mcp'), gt(tokens.expiresAt, ctx.now())))
    .orderBy(desc(tokens.createdAt));
  return rows.map(toTokenView);
}

export async function deleteMcpToken(ctx: Ctx, user: User, id: string): Promise<boolean> {
  const rows = await ctx.db
    .delete(tokens)
    .where(and(eq(tokens.id, id), eq(tokens.userId, user.id), eq(tokens.kind, 'mcp')))
    .returning({ id: tokens.id });
  return rows.length > 0;
}

/** A long random token cannot be guessed, so a plain fast hash is enough here, unlike for passwords. */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function toTokenView(row: typeof tokens.$inferSelect): TokenView {
  return {
    id: row.id,
    label: row.label,
    created_at: row.createdAt.toISOString(),
    expires_at: row.expiresAt.toISOString(),
  };
}

// ---------------------------------------------------------------- eval users

/** A new user with the given profile, living at the centre of the city. */
export async function createEvalUser(ctx: Ctx, input: EvalTokenInput): Promise<string> {
  const area = AREAS[input.city][0];
  return ctx.db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        name: 'Eval user',
        isEval: true,
        diet: input.diet,
        allergens: input.allergens,
        budget: input.budget,
        city: input.city,
        area: area.name,
        address: '',
        lat: area.lat,
        lng: area.lng,
      })
      .returning({ id: users.id });
    const { token } = await issueToken(ctx, user!.id, 'mcp', 'Eval', EVAL_TOKEN_LASTS_MS, tx);
    return token;
  });
}

/** Run at start: eval users whose token ran out can never be used again. */
export async function deleteOldEvalUsers(ctx: Ctx): Promise<void> {
  const cutoff = new Date(ctx.now().getTime() - 2 * EVAL_TOKEN_LASTS_MS);
  await ctx.db.delete(users).where(and(eq(users.isEval, true), lt(users.createdAt, cutoff)));
}

// ---------------------------------------------------------------- passwords

/** scrypt at a strength OWASP recommends, using 32 MB so that it fits a small server. */
const SCRYPT = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const KEY_BYTES = 32;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, KEY_BYTES, SCRYPT, (error, key) =>
      error ? reject(error) : resolve(key),
    ),
  );
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}:${(await derive(password, salt)).toString('base64')}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt = '', key = ''] = stored.split(':');
  return timingSafeEqual(await derive(password, Buffer.from(salt, 'base64')), Buffer.from(key, 'base64'));
}

let dummy: Promise<string> | undefined;
function unusedHash(): Promise<string> {
  return (dummy ??= hashPassword(randomBytes(16).toString('hex')));
}
