import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, messageOf } from './api';
import { allowSpeaking, hush, readAloud, record } from './voice';

/** Off, waiting for the microphone, listening, or waiting for the words. */
type Hearing = 'off' | 'starting' | 'listening' | 'writing';

/** Listens for one message at a time. What it hears goes to `onWords`, and nothing else happens with it. */
export function useListening(onWords: (text: string) => void) {
  const [state, setState] = useState<Hearing>('off');
  const [level, setLevel] = useState(0);
  const [problem, setProblem] = useState('');
  /** The recording under way. A cancelled one is no longer this one, so its end is ignored. */
  const current = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    current.current?.abort();
    current.current = null;
    setState('off');
    setProblem('');
  }, []);

  useEffect(() => {
    // Nobody expects to be recorded by a page they have left.
    const left = () => document.hidden && cancel();
    document.addEventListener('visibilitychange', left);
    return () => {
      document.removeEventListener('visibilitychange', left);
      cancel();
    };
  }, [cancel]);

  async function listen() {
    const mine = new AbortController();
    const isMine = () => current.current === mine;
    current.current = mine;
    hush();
    allowSpeaking();
    setProblem('');
    setState('starting');
    try {
      const recording = await record({
        finish: mine.signal,
        onStart: () => isMine() && setState('listening'),
        onLevel: setLevel,
      });
      if (!isMine()) return;
      if (!recording) return setProblem('I did not hear anything. Tap the microphone to try again.');
      setState('writing');
      const { text } = await api.voice(recording);
      if (isMine()) onWords(text);
    } catch (error) {
      if (isMine()) setProblem(reason(error));
    } finally {
      if (isMine()) {
        current.current = null;
        setState('off');
      }
    }
  }

  return {
    state,
    level,
    problem,
    cancel,
    /** Starts, or ends what is being said and sends it. */
    tap() {
      if (state === 'off') void listen();
      else if (state === 'listening') current.current?.abort();
      else if (state === 'starting') cancel();
    },
  };
}

function reason(error: unknown): string {
  if (error instanceof ApiError) return messageOf(error);
  switch ((error as Error).name) {
    case 'NotAllowedError':
      return 'The microphone is blocked for this site. Allow it in your browser, or type instead.';
    case 'NotFoundError':
      return 'No microphone was found. Please type instead.';
    case 'NotReadableError':
      return 'Another app is using the microphone. Close it, or type instead.';
    default:
      return 'This browser cannot record your voice. Please type instead.';
  }
}

/** Reads one reply at a time. */
export function useReading() {
  const [reading, setReading] = useState(false);
  const stop = useCallback(() => {
    hush();
    setReading(false);
  }, []);
  const read = useCallback((text: string) => setReading(readAloud(text, () => setReading(false))), []);
  useEffect(() => hush, []);
  return { reading, read, stop };
}
