import { useState } from 'react';
import { DIET_LABELS, allergenLabel, rupees } from '../../shared/domain';
import type { CartView, OrderView } from '../../shared/schemas';
import { api, messageOf } from '../api';
import { STATUS_LABELS, spiceLabel } from '../format';
import type { Shop } from '../useShop';
import { OrderCard } from './OrderCard';
import { Icon, VegMark } from './ui';

interface Props {
  shop: Shop;
  /** Genie is answering, so nothing new can be said yet. */
  busy: boolean;
  open: boolean;
  onClose(): void;
  onSay(text: string): void;
}

/** The live cart, orders on their way, and past orders. A sheet from the bottom on small screens. */
export function CartPanel({ shop, busy, open, onClose, onSay }: Props) {
  const { cart, failed } = shop;
  const orders = shop.orders ?? [];
  const active = orders.filter((order) => order.status !== 'DELIVERED' && order.status !== 'CANCELLED');
  const past = orders.filter((order) => !active.includes(order));

  return (
    <aside className={open ? 'panel open' : 'panel'} aria-label="Cart and orders">
      <button className="icon-button panel-close" aria-label="Close the cart" onClick={onClose}>
        <Icon name="close" />
      </button>
      {cart && <Cart cart={cart} busy={busy} onCart={shop.setCart} onSay={onSay} />}
      {failed && !(cart && shop.orders) && (
        <p className="error" role="alert">
          Could not load your cart and orders.{' '}
          <button className="link" onClick={shop.reload}>
            Try again
          </button>
        </p>
      )}
      {active.length > 0 && (
        <section>
          <h2>On its way</h2>
          {active.map((order) => (
            <OrderCard key={order.order_id} order={order} />
          ))}
        </section>
      )}
      {past.length > 0 && (
        <section>
          <h2>Earlier orders</h2>
          <ul className="past">
            {past.map((order) => (
              <li key={order.order_id}>
                <span>
                  <b>{order.restaurant.name}</b>
                  <small>
                    {dishList(order)}. {rupees(order.total)}. {STATUS_LABELS[order.status]}.
                  </small>
                </span>
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => onSay(`Order again from ${order.restaurant.name}: ${dishList(order)}`)}
                >
                  Order again
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}

function dishList(order: OrderView): string {
  return order.items.map((item) => `${item.quantity} × ${item.name}`).join(', ');
}

interface CartProps {
  cart: CartView;
  busy: boolean;
  onCart(cart: CartView): void;
  onSay(text: string): void;
}

function Cart({ cart, busy, onCart, onSay }: CartProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function change(work: Promise<CartView>) {
    setSaving(true);
    setError('');
    try {
      onCart(await work);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section>
      <header>
        <h2>Your cart</h2>
        {cart.items.length > 0 && (
          <button className="link" disabled={saving} onClick={() => change(api.clearCart())}>
            Empty it
          </button>
        )}
      </header>
      <p className="safe">
        <Icon name="shield" /> Only {DIET_LABELS[cart.diet]}
        {cart.avoiding.length > 0 && `, nothing listed with ${cart.avoiding.map(allergenLabel).join(' or ')}`}
      </p>

      {cart.items.length === 0 ? (
        <p className="empty">Nothing here yet. Tell Genie what you feel like.</p>
      ) : (
        <>
          <p className="from">
            {cart.restaurant?.name} <span className="muted">about {cart.eta_minutes} min</span>
          </p>
          <ul className="lines">
            {cart.items.map((item) => (
              <li key={item.dish_id}>
                <VegMark type={item.veg_type} />
                <span>
                  {item.name}
                  <small>{spiceLabel(item.spice_level)}</small>
                </span>
                <span className="stepper">
                  <button
                    aria-label={item.quantity === 1 ? `Remove ${item.name}` : `One less ${item.name}`}
                    disabled={saving}
                    onClick={() => change(api.setQuantity(item.dish_id, item.quantity - 1))}
                  >
                    <Icon name="minus" />
                  </button>
                  <output aria-label="Quantity">{item.quantity}</output>
                  <button
                    aria-label={`One more ${item.name}`}
                    disabled={saving}
                    onClick={() => change(api.setQuantity(item.dish_id, item.quantity + 1))}
                  >
                    <Icon name="plus" />
                  </button>
                </span>
                <span className="money">{rupees(item.line_total)}</span>
              </li>
            ))}
          </ul>
          <p className="total">
            <span>Total</span>
            <b className="money">{rupees(cart.total)}</b>
          </p>
          {cart.warnings.map((warning) => (
            <p key={warning} className="warning">
              {warning}
            </p>
          ))}
          <button className="button button-main" disabled={busy || saving} onClick={() => onSay('Show me the order')}>
            Review and order
          </button>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
