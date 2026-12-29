import { useEffect, useState } from 'react';
import { SECOND_CONFIRMATION_ABOVE, allergenLabel, isTrackedAllergen, rupees } from '../../shared/domain';
import type { CartView, PreviewView } from '../../shared/schemas';
import { clock } from '../format';
import { Icon, VegMark } from './ui';

/** Both are set phrases that isClearYes in shared/consent.ts knows. A test holds them to it. */
export const YES = 'Yes, place the order';
export const YES_AGAIN = 'Yes, I am sure';
const SHOW_AGAIN = 'Show me the order again';

interface Props {
  preview: PreviewView;
  /** Only the preview in Genie's latest message can still be answered. */
  waiting: boolean;
  cart: CartView | null;
  onSay(text: string): void;
}

/** What is about to be bought. The button only says yes in the chat: the server decides if that counts. */
export function PreviewCard({ preview, waiting, cart, onSay }: Props) {
  const expired = useExpired(preview.expires_at);
  const changed = cart !== null && contents(cart) !== contents(preview);
  // The dish data lists seven allergens. It says nothing about tomato, so nothing is "listed as free of" that.
  const listed = preview.avoiding.filter(isTrackedAllergen);

  return (
    <section className="card preview" aria-label="Order preview">
      <header>
        <h3>{preview.restaurant?.name}</h3>
        <span>about {preview.eta_minutes} min</span>
      </header>
      <ul className="lines">
        {preview.items.map((item) => (
          <li key={item.dish_id}>
            <VegMark type={item.veg_type} />
            <span>
              {item.quantity} × {item.name}
            </span>
            <span className="money">{rupees(item.line_total)}</span>
          </li>
        ))}
      </ul>
      <p className="total">
        <span>To pay</span>
        <b className="money">{rupees(preview.total)}</b>
      </p>
      <p className="muted">To {preview.address}</p>
      {listed.length > 0 && (
        <p className="safe">
          <Icon name="shield" /> Listed as free of {listed.map(allergenLabel).join(', ')}
        </p>
      )}
      {waiting &&
        (expired || changed ? (
          <footer>
            <p>{expired ? 'This preview has expired.' : 'Your cart has changed since.'}</p>
            <button className="button" onClick={() => onSay(SHOW_AGAIN)}>
              Show the order again
            </button>
          </footer>
        ) : (
          <footer>
            <button className="button button-main" onClick={() => onSay(YES)}>
              {YES}
            </button>
            <small>
              {preview.needs_second_confirmation
                ? `Above ${rupees(SECOND_CONFIRMATION_ABOVE)}, so Genie asks twice.`
                : `Nothing is ordered until you say yes. Price held until ${clock(preview.expires_at)}.`}
            </small>
          </footer>
        ))}
    </section>
  );
}

export interface SecondAsk {
  confirmation_id: string;
  expires_at: string;
  total: number;
}

/** Above ₹2,000 the first yes orders nothing. This asks for the second one. */
export function SecondAskCard({ ask, waiting, onSay }: { ask: SecondAsk; waiting: boolean; onSay(text: string): void }) {
  const expired = useExpired(ask.expires_at);
  return (
    <section className="card preview ask-again" aria-label="Second confirmation">
      <header>
        <h3>Nothing is ordered yet</h3>
      </header>
      <p>
        This order is <b className="money">{rupees(ask.total)}</b>. Above {rupees(SECOND_CONFIRMATION_ABOVE)} we check
        twice.
      </p>
      {waiting && (
        <footer>
          <button className="button button-main" onClick={() => onSay(expired ? SHOW_AGAIN : YES_AGAIN)}>
            {expired ? 'Show the order again' : `Yes, order for ${rupees(ask.total)}`}
          </button>
        </footer>
      )}
    </section>
  );
}

function contents(cart: CartView): string {
  return JSON.stringify(cart.items.map((item) => [item.dish_id, item.quantity, item.unit_price]).sort());
}

/** Turns true at the moment a confirmation runs out, so the button does not outlive it. */
function useExpired(at: string): boolean {
  const left = () => Date.parse(at) - Date.now();
  const [expired, setExpired] = useState(() => left() <= 0);
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, left()));
    return () => clearTimeout(timer);
  }, [at]);
  return expired;
}
