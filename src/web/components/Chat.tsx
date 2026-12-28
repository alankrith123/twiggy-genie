import { useEffect, useRef, useState } from 'react';
import type { GenieMessage } from '../../shared/chat';
import { pendingConfirmation } from '../../shared/consent';
import type { ProfileView, UsualOrder } from '../../shared/schemas';
import { api } from '../api';
import { usualIdea } from '../format';
import type { Shop } from '../useShop';
import { Message } from './Message';
import { Icon } from './ui';

interface Props {
  me: ProfileView;
  shop: Shop;
  messages: GenieMessage[];
  busy: boolean;
  error: string | null;
  onSay(text: string): void;
  onRetry(): void;
}

export function Chat({ me, shop, messages, busy, error, onSay, onRetry }: Props) {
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
        onSend={(text) => {
          atEnd.current = true;
          onSay(text);
        }}
      />
    </section>
  );
}

/** Words are coming in, so nothing else needs to show that Genie is at work. */
function isSpeaking(message: GenieMessage | undefined): boolean {
  return message?.role === 'assistant' && message.parts.at(-1)?.type === 'text';
}

function Composer({ busy, onSend }: { busy: boolean; onSend(text: string): void }) {
  const [text, setText] = useState('');
  const ready = !busy && text.trim() !== '';

  function send() {
    if (!ready) return;
    onSend(text.trim());
    setText('');
  }

  return (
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
      <button className="send" aria-label="Send" disabled={!ready}>
        <Icon name="send" />
      </button>
    </form>
  );
}

function Welcome({ name, onSay }: { name: string; onSay(text: string): void }) {
  const [usual, setUsual] = useState<UsualOrder>();
  useEffect(() => {
    // Only a shortcut: if it cannot be loaded, the page does without it.
    api.usual().then(
      ([first]) => setUsual(first),
      () => {},
    );
  }, []);
  const ideas = [...(usual ? [usualIdea(usual)] : []), ...ideasFor(new Date().getHours())];

  return (
    <div className="welcome">
      <h1>Hi {name.split(' ')[0]}, what do you feel like?</h1>
      <p className="muted">
        Say it any way you like, in English or Hinglish. Genie shows you the order first and buys nothing until you say
        yes.
      </p>
      <div className="suggestions">
        {ideas.map((idea) => (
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
