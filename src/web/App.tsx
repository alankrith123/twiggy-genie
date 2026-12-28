import { useEffect, useState } from 'react';
import type { ProfileView } from '../shared/schemas';
import { ApiError, api, messageOf } from './api';
import { AuthScreen } from './components/AuthScreen';
import { GroupPage } from './components/GroupPage';
import { Home } from './components/Home';
import { Logo } from './components/ui';

type Session = { state: 'loading' } | { state: 'out' } | { state: 'in'; me: ProfileView } | { state: 'failed'; why: string };

export function App() {
  return location.pathname === '/join' ? <GroupPage link={location.hash.slice(1)} /> : <Site />;
}

function Site() {
  const [session, setSession] = useState<Session>({ state: 'loading' });

  useEffect(() => {
    api.me().then(
      (me) => setSession({ state: 'in', me }),
      (error: unknown) =>
        setSession(
          error instanceof ApiError && error.status === 401
            ? { state: 'out' }
            : { state: 'failed', why: messageOf(error) },
        ),
    );
  }, []);

  switch (session.state) {
    case 'loading':
      return (
        <main className="splash" aria-busy="true">
          <Logo />
        </main>
      );
    case 'failed':
      return (
        <main className="splash">
          <Logo />
          <p>{session.why}</p>
          <button className="button" onClick={() => location.reload()}>
            Try again
          </button>
        </main>
      );
    case 'out':
      return <AuthScreen onDone={(me) => setSession({ state: 'in', me })} />;
    case 'in':
      return (
        <Home
          me={session.me}
          onProfile={(me) => setSession({ state: 'in', me })}
          onLogOut={async () => {
            await api.logOut().catch(() => {});
            setSession({ state: 'out' });
          }}
        />
      );
  }
}
