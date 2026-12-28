import { useEffect, useState } from 'react';
import { ConnectInput, type ConnectAsk, type ProfileView } from '../../shared/schemas';
import { api, messageOf } from '../api';
import { Logo } from './ui';

interface Props {
  me: ProfileView;
  onLogOut(): void;
}

/**
 * What the assistant put into the address of our page. The page shows and answers this one reading of it.
 * Before, the server read the address to show who asks, and the browser read it again for the answer. With
 * everything in it twice, the page could name claude.ai and the yes could go to another site.
 */
export function questionIn(address: string): Record<string, string> {
  const given = new URLSearchParams(address);
  const names = Object.keys(ConnectInput.shape).filter((name) => given.has(name));
  return Object.fromEntries(names.map((name) => [name, given.get(name)!]));
}

/** Where Claude, ChatGPT and other assistants send their user, who decides here if they may order. */
export function ConnectPage({ me, onLogOut }: Props) {
  const [question] = useState(() => questionIn(location.search));
  const [asks, setAsks] = useState<ConnectAsk | null>(null);
  const [problem, setProblem] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    api.whoAsks(question).then(setAsks, (error: unknown) => setProblem(messageOf(error)));
  }, [question]);

  async function answer(allow: boolean, { name, known }: ConnectAsk) {
    // Someone who says no to a site that we do not know should not end up there.
    if (!allow && !known) return setStatus('Nothing is connected. You can close this page.');
    setStatus(`Going back to ${name}. You can close this page.`);
    try {
      const { go_to } = await api.answerAssistant(question, allow);
      location.assign(go_to);
    } catch (error) {
      setProblem(messageOf(error));
    }
  }

  if (problem || !asks) {
    return (
      <main className="splash" aria-busy={!problem}>
        <Logo />
        {problem && <p role="alert">{problem}</p>}
        {problem && (
          <a className="button" href="/">
            Go to Twiggy Genie
          </a>
        )}
      </main>
    );
  }

  return (
    <main className="splash">
      <Logo />
      <section className="card connect">
        <h1>Let {asks.name} order for you?</h1>
        <p>{asks.site ? <>It asks from <b>{asks.site}</b>.</> : 'It asks from an app on this device.'}</p>
        {!asks.known && (
          <p className="warning">
            We don’t know this site, and it chose the name “{asks.name}” itself. Say yes only if you trust it.
          </p>
        )}
        <ul>
          <li>It sees your diet, allergies, address and orders.</li>
          <li>It fills your cart and places orders. We tell it to show you the total and wait for your yes.</li>
          <li>It can’t change your address, diet or allergies.</li>
        </ul>
        <footer>
          <button className="button button-main" disabled={status !== ''} onClick={() => answer(true, asks)}>
            Yes, connect it
          </button>
          <button className="button" disabled={status !== ''} onClick={() => answer(false, asks)}>
            No
          </button>
        </footer>
        <small role="status">
          {status || (
            <>
              Signed in as {me.email ?? me.name}.{' '}
              <button className="link" onClick={onLogOut}>
                Use another account
              </button>
            </>
          )}
        </small>
      </section>
      <small>You can end this at any time: open Twiggy Genie and press Connect.</small>
    </main>
  );
}
