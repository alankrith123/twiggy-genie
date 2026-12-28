import { z } from 'zod';
import { words } from '../shared/domain';
import { HttpError } from './http';

/** Turns a recording into the words that were said, or null when there are none it can be sure of. */
export type SpeechToText = (audio: Uint8Array<ArrayBuffer>, type: string) => Promise<string | null>;

const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
/** The page gives up after 15 seconds, so this has to end sooner. */
const TIMEOUT_MS = 12_000;
/** The page stops at 30 seconds. This is for anyone who calls us without it. */
const LONGEST_SECONDS = 40;

/**
 * Shows Whisper how to spell what people here say. Without it, Hinglish comes back in Hindi letters or
 * as another language, and "moongfali" gets lost, which our allergy check has to see.
 * Whisper can repeat this line when it hears nothing, so it must never contain a word that means yes.
 */
export const HINT =
  'Food order in English or Hinglish. Kuch halka chahiye, dhai sau rupaye ke andar. Mujhe moongfali se allergy hai. ' +
  'Paneer tikka, masala dosa, biryani under ₹300, no peanuts.';

const Heard = z.object({
  duration: z.number(),
  segments: z.array(
    z.object({
      text: z.string(),
      no_speech_prob: z.number(),
      avg_logprob: z.number(),
      compression_ratio: z.number(),
    }),
  ),
});
export type Heard = z.infer<typeof Heard>;

/**
 * Only the full model. The faster "turbo" one gives 0 as its no-speech value for everything, silence
 * included, and the words we get here can be the "yes" that buys food.
 */
export function groqSpeech(apiKey: string, url = GROQ_URL): SpeechToText {
  return async (audio, type) => {
    const form = new FormData();
    form.set('file', new Blob([audio], { type }), `speech.${type.split('/')[1]}`);
    form.set('model', 'whisper-large-v3');
    form.set('language', 'en');
    form.set('prompt', HINT);
    form.set('temperature', '0');
    form.set('response_format', 'verbose_json');

    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const ask = () => fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal });
    // It is often only the connection that fails, and asking twice does no harm.
    const response = await ask().catch(ask).catch((error: unknown) => {
      throw notWorking(error);
    });
    if (response.status === 400) return null; // Not a recording it can read, or an empty one.
    if (!response.ok) {
      const problem = notWorking(`${response.status} ${(await response.text()).slice(0, 300)}`);
      if (response.status !== 429) throw problem;
      throw new HttpError(503, 'VOICE_USED_UP', 'Voice has used up its free calls for now. Please type instead.');
    }
    const heard = Heard.safeParse(await response.json());
    if (!heard.success) throw notWorking('an answer in another shape');
    if (heard.data.duration > LONGEST_SECONDS) {
      throw new HttpError(413, 'TOO_LONG', 'That was too long. Please keep it under 30 seconds.');
    }
    return clearWords(heard.data);
  };
}

/** What went wrong is for our log. It never holds the recording or the words. */
function notWorking(detail: unknown): HttpError {
  console.error('Speech to text failed:', detail);
  return new HttpError(502, 'VOICE_FAILED', 'Voice is not working right now. Please type instead.');
}

/**
 * Whisper makes up words for silence and noise. In our test clips, silence and a fan scored 0.88 or more
 * for "no speech", and real speech 0.19 or less. Speech played backwards scored -0.98 for certainty, and
 * clear speech -0.67 or better.
 */
const SILENT_ABOVE = 0.4;
const UNSURE_BELOW = -0.8;
/** Text that packs this well is the same few words again and again. */
const REPEATED_ABOVE = 2.4;

/** One unclear part spoils all of it: a sentence that lost its "no peanuts" is worse than none. */
export function clearWords({ segments }: Pick<Heard, 'segments'>): string | null {
  const spoken = segments.filter((part) => part.no_speech_prob <= SILENT_ABOVE && words(part.text) !== '');
  if (spoken.some((part) => part.avg_logprob < UNSURE_BELOW || part.compression_ratio > REPEATED_ABOVE)) return null;
  const text = spoken.map((part) => part.text).join('').trim();
  return text === '' || isHint(text) ? null : text;
}

/** A dish name from the hint is a fair thing to say. A run of five of its words is an echo. */
function isHint(text: string): boolean {
  const said = words(text);
  return said.split(' ').length >= 5 && words(HINT).includes(said);
}
