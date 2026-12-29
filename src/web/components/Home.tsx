import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { useCallback, useEffect, useRef, useState } from 'react';
import { beforeRetry, textOf, type GenieMessage } from '../../shared/chat';
import { rupees } from '../../shared/domain';
import type { ProfileView } from '../../shared/schemas';
import { api, messageOf } from '../api';
import { awaitReply, endOf } from '../lateReply';
import { useShop, type Shop } from '../useShop';
import { useReading } from '../useVoice';
import { CartPanel } from './CartPanel';
import { Chat } from './Chat';
import { ConnectDialog } from './ConnectDialog';
import { ProfileDialog } from './ProfileDialog';
import { Icon, Logo } from './ui';

interface Props {
  me: ProfileView;
  onProfile(me: ProfileView): void;
  onLogOut(): void;
}

interface Conversation {
  id: string;
  messages: GenieMessage[];
}

const newConversation = (): Conversation => ({ id: crypto.randomUUID(), messages: [] });

export function Home({ me, onProfile, onLogOut }: Props) {
  const shop = useShop();
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [problem, setProblem] = useState('');
  const [dialog, setDialog] = useState<'profile' | 'connect' | null>(null);

  const loadChat = useCallback(() => {
    setProblem('');
    api.chat().then(
      ({ id, messages }) => setConversation(id ? { id, messages } : newConversation()),
      (error: unknown) => setProblem(messageOf(error)),
    );
  }, []);
  useEffect(loadChat, [loadChat]);

  return (
    <div className="home">
      <header className="top">
        <Logo />
        <button className="where" onClick={() => setDialog('profile')}>
          <small>Delivering to</small>
          {me.area}, {me.city}
        </button>
        <nav>
          <button className="link" onClick={() => setConversation(newConversation())}>
            New chat
          </button>
          <button className="link" onClick={() => setDialog('connect')}>
            Connect
          </button>
          <button className="avatar" aria-label="Your profile" onClick={() => setDialog('profile')}>
            {me.name.slice(0, 1).toUpperCase()}
          </button>
        </nav>
      </header>
      {conversation && <Conversation key={conversation.id} start={conversation} me={me} shop={shop} />}
      {!conversation && problem && (
        <main className="splash">
          <p role="alert">{problem}</p>
          <button className="button" onClick={loadChat}>
            Try again
          </button>
        </main>
      )}

      {dialog === 'profile' && (
        <ProfileDialog me={me} onSaved={onProfile} onClose={() => setDialog(null)} onLogOut={onLogOut} />
      )}
      {dialog === 'connect' && <ConnectDialog onClose={() => setDialog(null)} />}
    </div>
  );
}

/** Only the new text is sent. The server keeps the rest of the conversation. */
const transport = new DefaultChatTransport<GenieMessage>({
  api: '/api/chat',
  prepareSendMessagesRequest: ({ id, messages }) => ({ body: { chat_id: id, text: textOf(messages.at(-1)!) } }),
});

function Conversation({ start, me, shop }: { start: Conversation; me: ProfileView; shop: Shop }) {
  const [cartOpen, setCartOpen] = useState(false);
  const { reading, read, stop } = useReading();
  /** A spoken message gets a spoken answer. */
  const spoke = useRef(false);
  const { messages, setMessages, sendMessage, status, error } = useChat<GenieMessage>({
    id: start.id,
    messages: start.messages,
    transport,
    throttle: 40,
    onFinish: ({ message, isError }) => {
      if (!spoke.current || isError) return;
      read(message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('\n'));
    },
  });
  /** The last reply, when this page was not there to receive it. */
  const [missed, setMissed] = useState(() => endOf(start.messages));
  const busy = missed === 'coming' || status === 'submitted' || status === 'streaming';

  useEffect(() => {
    if (missed !== 'coming') return undefined;
    const load = () => api.chat().then(({ id, messages: saved }) => (id === start.id ? saved : []));
    return awaitReply(load, (saved) => {
      if (saved) setMessages(saved);
      setMissed(saved ? endOf(saved) : 'failed');
    });
  }, [missed, start.id, setMessages]);

  const say = useCallback(
    (text: string, spoken = false) => {
      setMissed('fine');
      spoke.current = spoken;
      stop();
      setCartOpen(false);
      setMessages((before) => beforeRetry(before, text));
      void sendMessage({ text });
    },
    [sendMessage, setMessages, stop],
  );
  const lastSaid = messages.findLast((message) => message.role === 'user');
  const count = shop.cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;

  return (
    <main className="workspace">
      <Chat
        me={me}
        shop={shop}
        messages={messages}
        busy={busy}
        error={error ? readable(error) : missed === 'failed' ? 'Genie did not answer that.' : null}
        reading={reading}
        onStopReading={stop}
        onSay={say}
        onRetry={() => lastSaid && say(textOf(lastSaid), spoke.current)}
      />
      <button className="cart-bar" onClick={() => setCartOpen(true)}>
        <Icon name="bag" />
        {count > 0 ? `${count} ${count === 1 ? 'item' : 'items'}, ${rupees(shop.cart!.total)}` : 'Cart and orders'}
      </button>
      {cartOpen && <div className="backdrop" onClick={() => setCartOpen(false)} />}
      <CartPanel shop={shop} me={me} busy={busy} open={cartOpen} onClose={() => setCartOpen(false)} onSay={say} />
    </main>
  );
}

/** The chat library passes on a failed response as its raw body. Ours is JSON with a message to show. */
function readable(error: Error): string {
  try {
    return (JSON.parse(error.message) as { message: string }).message;
  } catch {
    return /fetch|network/i.test(error.message) ? 'Could not reach Genie. Check your connection.' : error.message;
  }
}
