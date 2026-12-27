import { useState } from 'react';
import { ORDER_STATUSES, rupees } from '../../shared/domain';
import type { OrderView } from '../../shared/schemas';
import { api, messageOf } from '../api';
import { STATUS_LABELS, clock } from '../format';

const STAGES = ORDER_STATUSES.filter((status) => status !== 'CANCELLED');

/** One order and where it is. Shown in the chat and in the side panel, and updated live in both. */
export function OrderCard({ order }: { order: OrderView }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const reached = new Map(order.timeline.map((step) => [step.status, step.at]));
  const cancelled = order.status === 'CANCELLED';

  async function cancel() {
    setAsking(false);
    // The panel hears about the change from the server, like for any other order.
    await api.cancelOrder(order.order_id).catch((failure: unknown) => setError(messageOf(failure)));
  }

  return (
    <section className="card order" aria-label={`Order ${order.order_id}`}>
      <header>
        <h3>{order.restaurant.name}</h3>
        <span className={cancelled ? 'badge badge-off' : 'badge'} role="status">
          {STATUS_LABELS[order.status]}
        </span>
      </header>
      <p className="muted">
        {order.items.map((item) => `${item.quantity} × ${item.name}`).join(', ')}. <b>{rupees(order.total)}</b>
      </p>
      {!cancelled && (
        <ol className="stages">
          {STAGES.map((status) => {
            const at = reached.get(status);
            return (
              <li key={status} className={at ? 'reached' : ''} aria-current={order.status === status ? 'step' : undefined}>
                {STATUS_LABELS[status]}
                <small>{at ? clock(at) : ' '}</small>
              </li>
            );
          })}
        </ol>
      )}
      {/* Genie says "about 20 minutes", and the food is there after two. */}
      {!cancelled && order.status !== 'DELIVERED' && <small>Sped up for this demo: it arrives in a few minutes.</small>}
      <footer>
        <small>{order.order_id}</small>
        {order.can_cancel &&
          (asking ? (
            <>
              <button className="link danger" onClick={cancel}>
                Yes, cancel it
              </button>
              <button className="link" onClick={() => setAsking(false)}>
                Keep it
              </button>
            </>
          ) : (
            <button className="link" onClick={() => setAsking(true)}>
              Cancel order
            </button>
          ))}
      </footer>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
