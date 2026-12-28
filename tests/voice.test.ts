import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { HINT, clearWords, groqSpeech } from '../src/server/speech';
import { isClearYes } from '../src/shared/consent';
import { words } from '../src/shared/domain';
import { isOver, record, saidSomething, speakable } from '../src/web/voice';
import { startServer, type TestServer } from './helpers/server';

/** One part of an answer from Whisper, with the values it gave for a clearly spoken sentence. */
const part = (text: string, no_speech_prob = 0.02, avg_logprob = -0.2, compression_ratio = 0.9) => ({
  text,
  no_speech_prob,
  avg_logprob,
  compression_ratio,
});

describe('the voice route', () => {
  let groq: Server;
  let api: TestServer;
  let answer: { status: number; body: unknown };
  let asked: { path?: string; key?: string; form: string }[] = [];

  beforeAll(async () => {
    groq = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        asked.push({ path: req.url, key: req.headers.authorization, form: Buffer.concat(chunks).toString('latin1') });
        res.writeHead(answer.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer.body));
      });
    });
    await new Promise<void>((resolve) => groq.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(groq.address() as AddressInfo).port}/transcriptions`;
    api = await startServer({ speech: groqSpeech('test-key', url) });
  });
  afterAll(async () => {
    await api.close();
    groq.close();
  });
  afterEach(() => {
    asked = [];
    vi.restoreAllMocks();
  });

  let people = 0;
  async function visitor(): Promise<string> {
    const reply = await api.call('POST', '/api/auth/signup', {
      body: {
        name: 'Asha',
        email: `voice-${people++}@example.com`,
        password: 'correct horse',
        diet: 'veg',
        allergens: [],
        budget: 400,
        city: 'Pune',
        area: 'Kothrud',
        address: '',
      },
    });
    return reply.headers.get('set-cookie')!.split(';')[0]!;
  }
  const hears = (...segments: ReturnType<typeof part>[]) => {
    answer = { status: 200, body: { duration: 3, segments } };
  };
  async function speak(headers: Record<string, string>, recording: BodyInit = 'sound') {
    const reply = await fetch(`${api.url}/api/voice`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/webm;codecs=opus', ...headers },
      body: recording,
    });
    return { status: reply.status, body: await reply.json() };
  }

  it('hands back the words, and keeps and logs nothing', async () => {
    const log = (['log', 'info', 'warn', 'error'] as const).map((name) => vi.spyOn(console, name));
    hears(part(' Kuch halka aur healthy chahiye.'));
    const Cookie = await visitor();
    expect(await speak({ Cookie })).toEqual({ status: 200, body: { text: 'Kuch halka aur healthy chahiye.' } });
    expect(asked[0]!.key).toBe('Bearer test-key');
    expect(asked[0]!.form).toContain('whisper-large-v3\r\n');
    expect(asked[0]!.form).toContain('filename="speech.webm"');
    expect(log.flatMap((spy) => spy.mock.calls)).toEqual([]);
    expect((await api.call('GET', '/api/chat', { headers: { Cookie } })).body).toEqual({ id: null, messages: [] });
  });

  it('is only for someone signed in on our own page', async () => {
    const Cookie = await visitor();
    expect(await speak({})).toMatchObject({ status: 401 });
    expect(await speak({ Cookie, Origin: 'https://elsewhere.example' })).toMatchObject({ status: 403 });
    const { token } = (await api.call('POST', '/api/tokens', { headers: { Cookie }, body: { label: 'Claude' } })).body;
    expect(await speak({ Authorization: `Bearer ${token}` })).toMatchObject({ status: 403 });
    expect(asked).toEqual([]);
  });

  it('takes recordings only, and only short ones', async () => {
    const Cookie = await visitor();
    expect(await speak({ Cookie, 'Content-Type': 'text/plain' })).toMatchObject({ status: 415 });
    expect(await speak({ Cookie, 'Content-Type': 'video/webm' })).toMatchObject({ status: 415 });
    expect(await speak({ Cookie }, 'x'.repeat(1_100_000))).toMatchObject({ status: 413 });
    expect(asked).toEqual([]);

    answer = { status: 200, body: { duration: 90, segments: [part('A very long story.')] } };
    expect(await speak({ Cookie })).toMatchObject({ status: 413, body: { error: 'TOO_LONG' } });
  });

  it('says so when it heard no words', async () => {
    hears(part('.', 0.26, -0.25, 0.2));
    expect(await speak({ Cookie: await visitor() })).toMatchObject({ status: 422, body: { error: 'NO_WORDS' } });
  });

  it('limits each person, not everyone together', async () => {
    hears(part('Yes.'));
    const one = await visitor();
    const results = [];
    for (let i = 0; i < 7; i++) results.push((await speak({ Cookie: one })).status);
    expect(results).toEqual([200, 200, 200, 200, 200, 200, 429]);
    expect((await speak({ Cookie: await visitor() })).status).toBe(200);
  });

  it('says plainly that the free calls are gone, and keeps the details to itself', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Cookie = await visitor();
    answer = { status: 429, body: { error: { message: 'Rate limit reached in organization org_123' } } };
    const used = await speak({ Cookie });
    expect(used).toEqual({
      status: 503,
      body: { error: 'VOICE_USED_UP', message: 'Voice has used up its free calls for now. Please type instead.' },
    });
    answer = { status: 500, body: { error: { message: 'upstream org_123' } } };
    const broken = await speak({ Cookie });
    expect(broken).toMatchObject({ status: 502, body: { error: 'VOICE_FAILED' } });
    expect(JSON.stringify([used, broken])).not.toContain('org_123');
    expect(log.mock.calls.join()).toContain('org_123');
  });

  it('leaves typing alone when there is no key', async () => {
    const bare = await startServer();
    try {
      const token = await bare.evalToken();
      expect((await bare.call('GET', '/api/cart', { token })).status).toBe(200);
    } finally {
      await bare.close();
    }
  });
});

describe('what counts as spoken', () => {
  it('takes clear speech', () => {
    // The values Whisper gave for speech made on this computer.
    expect(clearWords({ segments: [part(' Yes.', 0.025, -0.6, 0.38)] })).toBe('Yes.');
    expect(clearWords({ segments: [part(' Hanh, order kadhu.', 0.071, -0.57, 0.7)] })).toBe('Hanh, order kadhu.');
    expect(
      clearWords({ segments: [part(' Mujhe moongfali se allergy hai.'), part(' Kuch meetha chahiye.')] }),
    ).toBe('Mujhe moongfali se allergy hai. Kuch meetha chahiye.');
  });

  it.each([
    ['silence, where it repeats our hint', part(HINT, 0.94, -0.16, 1.14)],
    ['a fan', part(' Paneer tikka, masala dosa, biryani under ₹300, no peanuts.', 0.88, -0.34, 0.91)],
    ['the hint again, even if it is sure', part(' Paneer tikka, masala dosa, biryani under ₹300, no peanuts.')],
    ['speech played backwards', part(' Smak ne redolfi psu ahad pi rishiwus.', 0.15, -0.98, 0.89)],
    ['one keyboard', part('.', 0.32, -0.57, 0.2)],
    ['the same words over and over', part(' yes yes yes yes yes yes yes yes', 0.1, -0.2, 3.1)],
    ['a yes it only guesses at', part(' Okay.', 0.2, -1.1, 0.4)],
    ['a yes in what is likely silence', part(' Yes.', 0.6, -0.3, 0.4)],
  ])('does not take %s', (_what, heard) => {
    expect(clearWords({ segments: [heard] })).toBeNull();
  });

  it('takes nothing when one part is unclear, because that part may be the allergy', () => {
    const unclear = part(' no pea nuts', 0.1, -1.2);
    expect(clearWords({ segments: [part(' A brownie please,'), unclear] })).toBeNull();
  });

  it('never gives Whisper a yes to repeat', () => {
    const hint = words(HINT).split(' ');
    const phrases = hint.flatMap((_word, at) => [1, 2, 3, 4].map((length) => hint.slice(at, at + length).join(' ')));
    expect(phrases.filter(isClearYes)).toEqual([]);
  });
});

describe('listening on the page', () => {
  /** One loudness for every 50 ms. */
  const lasting = (ms: number, level: number) => Array<number>(ms / 50).fill(level);
  const speech = (ms: number) => lasting(ms, 0).map((_, at) => (at % 8 < 6 ? 0.08 : 0.012));

  it('hears a quick yes, and ends once the speaker is quiet', () => {
    const yes = [...lasting(500, 0.002), ...lasting(300, 0.07)];
    expect(saidSomething(yes)).toBe(true);
    expect(isOver([...yes, ...lasting(1_000, 0.002)])).toBe(false);
    expect(isOver([...yes, ...lasting(1_500, 0.002)])).toBe(true);
  });

  it('hears speech over a noisy room, and in a long sentence without a pause', () => {
    expect(saidSomething([...lasting(1_000, 0.02), ...lasting(600, 0.12), ...lasting(1_000, 0.02)])).toBe(true);
    expect(saidSomething(speech(4_000))).toBe(true);
    expect(isOver(speech(4_000))).toBe(false);
  });

  it.each([
    ['a silent room', lasting(7_000, 0.001)],
    ['a loud fan', lasting(7_000, 0.2)],
    ['someone typing', lasting(7_000, 0).map((_, at) => (at % 4 === 0 ? 0.3 : 0.001))],
    ['one knock on the table', [...lasting(3_000, 0.001), 0.5, 0.2, ...lasting(7_000, 0.001)]],
  ])('sends nothing for %s, and gives up by itself', (_what, levels) => {
    expect(saidSomething(levels)).toBe(false);
    expect(isOver(levels)).toBe(true);
  });

  it('stops after 30 seconds', () => {
    expect(isOver(speech(29_600))).toBe(false);
    expect(isOver(speech(30_000))).toBe(true);
  });

  it('sends the format too, although the recorder in Firefox has forgotten it at the end', async () => {
    let looks = 0;
    const meter = { fftSize: 1, getFloatTimeDomainData: (to: Float32Array) => to.fill(++looks > 3 ? 0.5 : 0) };
    class Sound {
      createAnalyser = () => meter;
      createMediaStreamSource = () => ({ connect() {} });
      resume() {}
      close() {}
    }
    class Firefox {
      mimeType = 'audio/ogg; codecs=opus';
      ondataavailable!: (event: { data: Blob }) => void;
      onstop!: () => void;
      start() {}
      stop() {
        this.ondataavailable({ data: new Blob(['sound'], { type: this.mimeType }) });
        this.mimeType = '';
        this.onstop();
      }
    }
    vi.stubGlobal('AudioContext', Sound);
    vi.stubGlobal('MediaRecorder', Firefox);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } });
    onTestFinished(() => void vi.unstubAllGlobals());

    const tap = new AbortController();
    const onLevel = () => looks === 10 && tap.abort();
    const recording = await record({ finish: tap.signal, onStart() {}, onLevel });
    expect(recording?.type).toBe('audio/ogg; codecs=opus');
  });
});

describe('reading a reply aloud', () => {
  it('says it the way a person would', () => {
    const reply =
      '**Mysore Masala Dosa** – ₹1,272, rated 4.9, ready in ~20 min.\n- 2 × Lassi 🎉\nShall I place this order?';
    expect(speakable(reply)).toEqual([
      'Mysore Masala Dosa – 1,272 rupees, rated 4.9, ready in about 20 minutes.',
      '2 Lassi',
      'Shall I place this order?',
    ]);
  });

  it('leaves out the order number', () => {
    expect(speakable('Your order is placed! Order ID ORD-ZSVPCKNY, total ₹272, from Sweet Corner 85.')).toEqual([
      'Your order is placed!',
      'total 272 rupees, from Sweet Corner 85.',
    ]);
    expect(speakable('Done! Your order number is ORD\u2011RBQGQ6U4. Enjoy!')).toEqual(['Done!', 'Enjoy!']);
    expect(speakable('Your order (ORD-RBQGQ6U4) is on the way.')).toEqual(['Your order is on the way.']);
  });
});
