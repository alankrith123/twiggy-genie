import { useEffect, useState } from 'react';
import type { CartView, OwnGroup } from '../../shared/schemas';
import { api, messageOf } from '../api';
import { clock } from '../format';
import { Copyable } from './ui';

const LINK = 'group-link';

/** Who asked for what, and until when the link works. Read again whenever the cart changes. */
export function useOwnGroup(cart: CartView) {
  const [group, setGroup] = useState<OwnGroup>({ until: null, asked: {} });
  useEffect(() => {
    let isLatest = true;
    api.group().then(
      (answer) => isLatest && setGroup(answer),
      // Without this, the cart works as usual. It only lacks the names.
      () => {},
    );
    return () => void (isLatest = false);
  }, [cart]);
  return [group, setGroup] as const;
}

/** Gives the owner a link with which friends can add dishes. */
export function InviteFriends({ group, onGroup }: { group: OwnGroup; onGroup(group: OwnGroup): void }) {
  const [made, setMade] = useState(lastLink);
  const [error, setError] = useState('');

  async function attempt(work: () => Promise<void>) {
    setError('');
    await work().catch((failure: unknown) => setError(messageOf(failure)));
  }
  const share = () =>
    attempt(async () => {
      const { link, until } = await api.shareCart();
      // After the #, a browser keeps it to itself. The server only ever stores a hash, so the page remembers it.
      const next = { url: `${location.origin}/join#${link}`, until };
      sessionStorage.setItem(LINK, JSON.stringify(next));
      setMade(next);
      onGroup({ ...group, until });
    });

  const url = made && made.until === group.until ? made.url : null;
  return (
    <>
      {group.until ? (
        <div className="notice invite">
          <p>
            Friends with this link can add dishes until {clock(group.until)}. They see only what fits your diet and
            allergies, and only you can order.
          </p>
          {url && <Copyable text={url} />}
          <div>
            {url && 'share' in navigator && (
              <button
                className="link"
                // Closing the phone's own menu counts as a failure. It is not one.
                onClick={() => navigator.share({ title: 'Order with me on Twiggy', url }).catch(() => {})}
              >
                Send it
              </button>
            )}
            {!url && (
              <button className="link" onClick={share}>
                Make a new link
              </button>
            )}
            <button className="link danger" onClick={() => attempt(async () => onGroup(await api.stopSharing()))}>
              Stop sharing
            </button>
          </div>
        </div>
      ) : (
        <button className="button" onClick={share}>
          Invite friends to add dishes
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function lastLink(): { url: string; until: string } | null {
  return JSON.parse(sessionStorage.getItem(LINK) ?? 'null');
}
