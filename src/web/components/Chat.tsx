import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { GenieMessage } from '../../shared/chat';
import { pendingConfirmation } from '../../shared/consent';
import type { ProfileView, UsualOrder } from '../../shared/schemas';
import { api } from '../api';
import { usualIdea } from '../format';
import type { Shop } from '../useShop';
import { useListening } from '../useVoice';
import { Message } from './Message';
import { Icon } from './ui';

interface Props {
  me: ProfileView;
  shop: Shop;
  messages: GenieMessage[];
  busy: boolean;
  error: string | null;
  /** Genie's reply is being read aloud. */
  reading: boolean;
  onStopReading(): void;
  onSay(text: string, spoken?: boolean): void;
  onRetry(): void;
}

export function Chat({ me, shop, messages, busy, error, reading, onStopReading, onSay, onRetry }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  // The same rule the server applies, so the button is only there when a yes would count.
  const pending = busy ? undefined : pendingConfirmation(messages);

  // Follow the conversation, unless the user has scrolled up to read something.
  useEffect(() => {
    if (atEnd.current) list.current?.scrollTo({ top: list.current.scrollHeight });
  });

  return (
    <section className="chat" aria-label="Chat with Genie">
      <div
        className="messages"
        ref={list}
        onScroll={({ currentTarget: box }) => {
          atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
        }}
      >
        {messages.length === 0 && <Welcome name={me.name} onSay={onSay} />}
        <ol role="log" aria-label="Messages" aria-busy={busy}>
          {messages.map((message) => (
            <Message
              key={message.id}
              message={message}
              pending={message === messages.at(-1) ? pending : undefined}
              cart={shop.cart}
              orders={shop.orders}
              onSay={onSay}
            />
          ))}
          {busy && !isSpeaking(messages.at(-1)) && (
            <li className="message from-genie thinking" aria-label="Genie is thinking">
              <i />
              <i />
              <i />
            </li>
          )}
        </ol>
        {error && (
          <p className="error" role="alert">
            {error}{' '}
            <button className="link" onClick={onRetry}>
              Try again
            </button>
          </p>
        )}
      </div>
      <Composer
        busy={busy}
        asked={pending !== undefined}
        reading={reading}
        onStopReading={onStopReading}
        onSend={(text, spoken) => {
          atEnd.current = true;
          onSay(text, spoken);
        }}
      />
    </section>
  );
}

/** Words are coming in, so nothing else needs to show that Genie is at work. */
function isSpeaking(message: GenieMessage | undefined): boolean {
  return message?.role === 'assistant' && message.parts.at(-1)?.type === 'text';
}

interface ComposerProps {
  busy: boolean;
  /** Genie has shown an order and waits for a yes. */
  asked: boolean;
  reading: boolean;
  onStopReading(): void;
  onSend(text: string, spoken?: boolean): void;
}

function Composer({ busy, asked, reading, onStopReading, onSend }: ComposerProps) {
  const [text, setText] = useState('');
  const ready = !busy && text.trim() !== '';
  const { state, level, problem, tap, cancel } = useListening((words) => onSend(words, true));
  // Something was sent in another way, such as with the yes button, so what is being said comes too late.
  useEffect(() => {
    if (busy) cancel();
  }, [busy, cancel]);

  function send() {
    if (!ready) return;
    onSend(text.trim());
    setText('');
  }

  return (
    <>
      <p className="voice-line" role="status">
        {state === 'listening' && (
          // Shown, but not announced: a screen reader would talk into the recording, and say this very yes.
          <span aria-hidden="true">
            {asked ? 'Listening. Say “yes, place the order”, or what to change.' : 'Listening. Tap again when you are done.'}
          </span>
        )}
        {state === 'writing' && 'Writing down what you said…'}
        {state === 'off' && problem}
        {reading && (
          <>
            Reading the reply aloud.{' '}
            <button className="link" onClick={onStopReading}>
              Stop
            </button>
          </>
        )}
      </p>
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <textarea
          rows={1}
          maxLength={1000}
          autoFocus
          aria-label="Message to Genie"
          placeholder="What do you feel like eating?"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // While typing in an Indian language, Enter may only be picking a word.
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send();
          }}
        />
        <button
          type="button"
          className={`mic ${state}`}
          style={{ '--level': Math.min(1, level * 6) } as CSSProperties}
          aria-label={state === 'listening' ? 'Stop and send' : 'Speak to Genie'}
          disabled={busy || state === 'writing'}
          onClick={() => {
            onStopReading();
            tap();
          }}
        >
          <Icon name={state === 'listening' ? 'stop' : 'mic'} />
        </button>
        <button className="send" aria-label="Send" disabled={!ready}>
          <Icon name="send" />
        </button>
      </form>
    </>
  );
}

function Welcome({ name, onSay }: { name: string; onSay(text: string): void }) {
  /** Undefined while loading. The ideas wait for it, so that no button moves away under a finger. */
  const [usual, setUsual] = useState<UsualOrder | null>();
  useEffect(() => {
    // Only a shortcut: if it cannot be loaded, the page does without it.
    api.usual().then(
      ([first]) => setUsual(first ?? null),
      () => setUsual(null),
    );
  }, []);
  const ideas = [...(usual ? [usualIdea(usual)] : []), ...ideasFor(new Date().getHours())];

  return (
    <div className="welcome">
      <h1>Hi {name.split(' ')[0]}, what do you feel like?</h1>
      <p className="muted">
        Type it or say it, in English or Hinglish. Genie shows you the order first and buys nothing until you say yes.
      </p>
      <div className="suggestions">
        {usual !== undefined &&
          ideas.map((idea) => (
            <button key={idea} onClick={() => onSay(idea)}>
              {idea}
            </button>
          ))}
      </div>
    </div>
  );
}

function ideasFor(hour: number): string[] {
  const always = 'Something spicy under ₹300 in 30 minutes';
  if (hour >= 5 && hour < 11) return ['A light breakfast, not spicy', 'Masala dosa from somewhere good', always];
  if (hour >= 11 && hour < 16) return ['A filling lunch under ₹250', 'Kuch halka aur healthy chahiye', always];
  if (hour >= 16 && hour < 19) return ['A quick evening snack', 'Chaat under ₹200', always];
  if (hour >= 19 && hour < 23) return ['Dinner for two under ₹800', 'Biryani from a place rated above 4', always];
  return ['Something small, as fast as possible', 'A dessert under ₹200', always];
}
