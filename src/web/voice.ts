import { plainMarks } from './format';

/** How the page hears someone, and how it reads a reply aloud. Only what the browser itself can do. */

// ---------------------------------------------------------------- hearing

const LOOK_EVERY_MS = 50;
/** Loudness from 0 to 1. Below this, a room counts as silent. */
const SILENT_ROOM = 0.01;
/** Speech rises this far above the room, again and again. A fan never does: it is the room. */
const TIMES_THE_ROOM = 3;
/** A key press or a knock is over in fewer looks than this. */
const LOOKS_IN_A_SOUND = 3;
/** Even a quick "yes" lasts longer. */
const ENOUGH_SPEECH_MS = 200;

const DONE_AFTER_MS = 1_500;
const NOBODY_THERE_AFTER_MS = 7_000;
const LONGEST_MS = 30_000;

/** How long someone has spoken, and how long it has been quiet since. One loudness for every look. */
export function speechIn(levels: number[]): { spokenMs: number; quietMs: number } {
  const room = [...levels].sort((a, b) => a - b)[Math.floor(levels.length / 10)] ?? 0;
  const loud = Math.max(SILENT_ROOM, room * TIMES_THE_ROOM);
  let spoken = 0;
  let inARow = 0;
  let lastHeard = -1;
  levels.forEach((level, look) => {
    inARow = level > loud ? inARow + 1 : 0;
    if (inARow < LOOKS_IN_A_SOUND) return;
    spoken += inARow === LOOKS_IN_A_SOUND ? LOOKS_IN_A_SOUND : 1;
    lastHeard = look;
  });
  return { spokenMs: spoken * LOOK_EVERY_MS, quietMs: (levels.length - 1 - lastHeard) * LOOK_EVERY_MS };
}

export const saidSomething = (levels: number[]) => speechIn(levels).spokenMs >= ENOUGH_SPEECH_MS;

/** The speaker has finished, nobody is there, or it has been long enough. */
export function isOver(levels: number[]): boolean {
  if (levels.length * LOOK_EVERY_MS >= LONGEST_MS) return true;
  return speechIn(levels).quietMs >= (saidSomething(levels) ? DONE_AFTER_MS : NOBODY_THERE_AFTER_MS);
}

interface RecordOptions {
  /** Ends the recording and keeps it, as a second tap does. */
  finish: AbortSignal;
  onStart(): void;
  onLevel(level: number): void;
}

/** Records until the speaker stops. Null means nobody spoke, so there is nothing worth sending. */
export async function record({ finish, onStart, onLevel }: RecordOptions): Promise<Blob | null> {
  // Made first, because Safari only lets a tap start one, and the next line can take a while.
  const audio = new AudioContext();
  let microphone: MediaStream | undefined;
  try {
    microphone = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (finish.aborted) return null;
    await audio.resume();
    const meter = audio.createAnalyser();
    audio.createMediaStreamSource(microphone).connect(meter);

    const recorder = new MediaRecorder(microphone, { audioBitsPerSecond: 32_000 });
    const pieces: Blob[] = [];
    recorder.ondataavailable = ({ data }) => pieces.push(data);
    const saved = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start();
    onStart();

    const samples = new Float32Array(meter.fftSize);
    const levels: number[] = [];
    while (!finish.aborted && !isOver(levels)) {
      await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
      meter.getFloatTimeDomainData(samples);
      levels.push(Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length));
      onLevel(levels.at(-1)!);
    }
    recorder.stop();
    await saved;
    // The recording knows its format. Firefox's recorder has forgotten it by now.
    return saidSomething(levels) ? new Blob(pieces, { type: pieces[0]?.type || recorder.mimeType }) : null;
  } finally {
    // The browser shows its recording sign until this is done, and phones play sound quietly.
    microphone?.getTracks().forEach((track) => track.stop());
    void audio.close();
  }
}

// ---------------------------------------------------------------- speaking

/** Genie's words as someone would say them, one sentence at a time: some browsers stop halfway in a long text. */
export function speakable(text: string): string[] {
  return plainMarks(text)
    .replace(/\*\*|`|\p{Extended_Pictographic}/gu, '')
    .replace(/^\s*(?:[-*•]|#+)\s+/gm, '')
    // An order number is on the screen. Read out, it is eight letters nobody can remember.
    .replace(/(?:\byour\s+)?(?:\border\s+)?\b(?:id|number)\b(?:\s+is)?[\s:#]*\bORD-\w+/gi, '')
    .replace(/[\s(]*\bORD-\w+\)?/g, '')
    .replace(/₹\s?([\d,]*\d)/g, '$1 rupees')
    .replace(/~\s?(?=\d)/g, 'about ')
    .replace(/(\d)\s?×\s?/g, '$1 ')
    .replace(/(\d)\s?mins?\b/g, '$1 minutes')
    .replace(/([.!?।])\s+/g, '$1\n')
    .split('\n')
    .map((sentence) => sentence.replace(/^[\s,;:–-]+/, '').trim())
    .filter((sentence) => /[\p{L}\p{N}]/u.test(sentence));
}

/** Counts up with every start and stop, so the end of an old reading cannot end a newer one. */
let readings = 0;

/** False when this browser cannot speak or there is nothing to say. */
export function readAloud(text: string, onEnd: () => void): boolean {
  hush();
  const sentences = speakable(text);
  if (!('speechSynthesis' in window) || sentences.length === 0) return false;
  const mine = readings;
  const end = () => {
    if (mine === readings) onEnd();
  };
  const language = /\p{Script=Devanagari}/u.test(text) ? 'hi' : 'en';
  const voice = voiceFor(language);
  sentences.forEach((sentence, index) => {
    const speech = new SpeechSynthesisUtterance(sentence);
    speech.lang = `${language}-IN`;
    if (voice) speech.voice = voice;
    speech.onerror = end;
    if (index === sentences.length - 1) speech.onend = end;
    speechSynthesis.speak(speech);
  });
  return true;
}

/** An Indian voice on this device if there is one. The others send the text to a server first. */
function voiceFor(language: string): SpeechSynthesisVoice | undefined {
  const all = speechSynthesis.getVoices().filter((voice) => voice.lang.startsWith(language));
  const indian = all.filter((voice) => /[-_]IN$/.test(voice.lang));
  return indian.find((voice) => voice.localService) ?? indian[0] ?? all.find((voice) => voice.localService);
}

export function hush() {
  readings++;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}

/** iPhones only speak later if a tap has already made them say something, even nothing. */
export function allowSpeaking() {
  if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(''));
}
