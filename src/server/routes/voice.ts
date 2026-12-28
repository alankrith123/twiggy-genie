import express, { Router } from 'express';
import { HttpError, limitRequests, requireSession, requireUser } from '../http';
import type { Ctx } from '../services/context';
import type { SpeechToText } from '../speech';

/** What browsers record in: Chrome, Edge and Firefox make the first or last, Safari the second. */
const RECORDINGS = ['audio/webm', 'audio/mp4', 'audio/ogg'];
/** Safari's 30 seconds come to about 700 kB. The others need far less. */
const LARGEST = '1mb';

/**
 * Turns speech into words and hands them back. It does nothing with them: the page sends them through the
 * chat like typed ones, so a spoken yes meets the same checks. Neither the recording nor the words are kept.
 */
export function voiceRoutes(ctx: Ctx, speech: SpeechToText | null): Router {
  const router = Router();
  router.post(
    '/voice',
    requireUser(ctx),
    requireSession,
    limitRequests({ perMinutes: 1, max: 6, by: 'user' }),
    limitRequests({ perMinutes: 24 * 60, max: 40, by: 'user' }),
    express.raw({ type: RECORDINGS, limit: LARGEST }),
    async (req, res) => {
      if (!speech) throw new HttpError(503, 'NO_VOICE', 'Voice is not set up here. Please type instead.');
      const type = req.is(RECORDINGS);
      if (!type || !Buffer.isBuffer(req.body)) {
        throw new HttpError(415, 'NOT_A_RECORDING', 'This is not a recording we can read. Please type instead.');
      }
      const text = await speech(new Uint8Array(req.body), type);
      if (!text) {
        throw new HttpError(422, 'NO_WORDS', 'I could not make out the words. Please try again, or type them.');
      }
      res.json({ text });
    },
  );
  return router;
}
