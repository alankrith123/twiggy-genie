import { consumeStream, pipeUIMessageStreamToResponse, type UIMessage } from 'ai';
import { and, desc, eq } from 'drizzle-orm';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { randomUUID } from 'node:crypto';
import { beforeRetry } from '../../shared/chat';
import { ChatInput } from '../../shared/schemas';
import { answer } from '../agent/genie';
import type { ModelFactory } from '../agent/model';
import { chats } from '../db/schema';
import { HttpError, authOf, limitRequests, requireUser } from '../http';
import type { Ctx } from '../services/context';

/** A spending cap for the whole site: anyone can sign up, and every turn costs money. */
const TURNS_PER_DAY = 5_000;

/** Longer than a reply takes, waiting for a free model included. */
const LOST_AFTER_MS = 90_000;
/** Looks like any other reply that failed. */
const LOST_REPLY: UIMessage = { id: 'lost', role: 'assistant', parts: [] };

export function chatRoutes(ctx: Ctx, models: ModelFactory | null): Router {
  const router = Router();
  /** Chats with a reply on its way. A second message then would overwrite the first one's history. */
  const answering = new Set<string>();
  const dailyCap = rateLimit({
    windowMs: 24 * 60 * 60 * 1000,
    limit: TURNS_PER_DAY,
    keyGenerator: () => 'everyone',
    message: { error: 'TOO_MANY_REQUESTS', message: 'Genie is done for today. Please come back tomorrow.' },
  });

  router.use('/chat', requireUser(ctx));

  /** The latest conversation, so a page reload picks up where it was. */
  router.get('/chat', async (_req, res) => {
    const [chat] = await ctx.db
      .select({ id: chats.id, messages: chats.messages, updatedAt: chats.updatedAt })
      .from(chats)
      .where(eq(chats.userId, authOf(res).user.id))
      .orderBy(desc(chats.updatedAt))
      .limit(1);
    if (!chat) {
      res.json({ id: null, messages: [] });
      return;
    }
    // It ends with what the user said while the reply is on its way, and the page then waits for it. If the
    // server stopped in the middle, no reply will come, so there is nothing to wait for.
    const messages = chat.messages as UIMessage[];
    const age = ctx.now().getTime() - chat.updatedAt.getTime();
    const isLost = messages.at(-1)?.role === 'user' && age > LOST_AFTER_MS;
    res.json({ id: chat.id, messages: isLost ? [...messages, LOST_REPLY] : messages });
  });

  router.post('/chat', limitRequests({ perMinutes: 1, max: 60 }), dailyCap, async (req, res) => {
    if (!models) {
      throw new HttpError(503, 'NO_MODEL', 'Genie has no model key yet. Set GROQ_API_KEY and restart.');
    }
    const { user, token } = authOf(res);
    // Only the new text is taken from the browser. The rest of the conversation comes from our database.
    const { chat_id: chatId, text } = ChatInput.parse(req.body);

    const [chat] = await ctx.db.select().from(chats).where(eq(chats.id, chatId));
    if (chat && chat.userId !== user.id) throw new HttpError(404, 'NOT_FOUND', 'There is no such chat.');
    if (answering.has(chatId)) {
      throw new HttpError(409, 'STILL_ANSWERING', 'Genie is still answering your last message.');
    }
    answering.add(chatId);

    const history = beforeRetry((chat?.messages ?? []) as UIMessage[], text);
    const message: UIMessage = { id: randomUUID(), role: 'user', parts: [{ type: 'text', text }] };
    const save = async (messages: UIMessage[]) => {
      await ctx.db
        .insert(chats)
        .values({ id: chatId, userId: user.id, messages, updatedAt: ctx.now() })
        .onConflictDoUpdate({
          target: chats.id,
          set: { messages, updatedAt: ctx.now() },
          setWhere: and(eq(chats.id, chatId), eq(chats.userId, user.id)),
        });
    };

    try {
      // Saved before the reply as well, so a page reload in the meantime does not lose what the user said.
      await save([...history, message]);
      const stream = await answer({
        models,
        mcpUrl: `http://127.0.0.1:${req.socket.localPort}/mcp`,
        token,
        profile: { diet: user.diet, allergens: user.allergens, budget: user.budget },
        history,
        message,
        onEnd: (messages) => save(messages).finally(() => answering.delete(chatId)),
      });
      // Read to the end even if the browser goes away, so the turn is always finished and saved.
      const [forBrowser, forUs] = stream.tee();
      void consumeStream({ stream: forUs });
      pipeUIMessageStreamToResponse({ response: res, stream: forBrowser });
    } catch (error) {
      answering.delete(chatId);
      throw error;
    }
  });

  return router;
}
