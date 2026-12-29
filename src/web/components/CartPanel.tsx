import { useState } from 'react';
import { DIET_LABELS, allergenLabel, rupees } from '../../shared/domain';
import type { CartView, ProfileView } from '../../shared/schemas';
import { api, messageOf } from '../api';
import { STATUS_LABELS, dishList, namesOf, spiceLabel } from '../format';
import type { Shop } from '../useShop';
import { InviteFriends, useOwnGroup } from './InviteFriends';
import { OrderCard } from './OrderCard';
import { Icon, Stepper, VegMark } from './ui';

interface Props {
  shop: Shop;
  /** What the profile asks for, to tell it from a limit that came with one order. */
  me: Pick<ProfileView, 'diet' | 'allergens'>;
  /** Genie is answering, so nothing new can be said yet. */
  busy: boolean;
  open: boolean;
  onClose(): void;
  onSay(text: string): void;
}

/** The live cart, orders on their way, and past orders. A sheet from the bottom on small screens. */
export function CartPanel({ shop, me, busy, open, onClose, onSay }: Props) {
  const { cart, failed } = shop;
  const orders = shop.orders ?? [];
  const active = orders.filter((order) => order.status !== 'DELIVERED' && order.status !== 'CANCELLED');
  const past = orders.filter((order) => !active.includes(order));

  return (
    <aside className={open ? 'panel open' : 'panel'} aria-label="Cart and orders">
      <button className="icon-button panel-close" aria-label="Close the cart" onClick={onClose}>
        <Icon name="close" />
      </button>
      {cart && <Cart cart={cart} me={me} busy={busy} onCart={shop.setCart} onSay={onSay} />}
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

interface CartProps {
  cart: CartView;
  me: Props['me'];
  busy: boolean;
  onCart(cart: CartView): void;
  onSay(text: string): void;
}

function Cart({ cart, me, busy, onCart, onSay }: CartProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [group, setGroup] = useOwnGroup(cart);
  const askedFor = (dishId: string) => group.asked[dishId];
  // A limit that came with one order. No assistant can lift it, so that none can be talked into it. The user can.
  const stricter = cart.diet !== me.diet || cart.avoiding.some((name) => !me.allergens.includes(name));
  // Someone who eats everything has no diet to keep to. "Only non-vegetarian" would be wrong.
  const keepsTo = [
    cart.diet !== 'nonveg' && `only ${DIET_LABELS[cart.diet]}`,
    cart.avoiding.length > 0 && `nothing listed with ${cart.avoiding.map(allergenLabel).join(' or ')}`,
  ]
    .filter(Boolean)
    .join(', ');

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
      {keepsTo && (
        <p className="safe">
          <Icon name="shield" /> {keepsTo[0]!.toUpperCase() + keepsTo.slice(1)}
        </p>
      )}
      {stricter && (
        <p className="stricter">
          Stricter than your profile, for this order only.{' '}
          <button className="link" disabled={saving} onClick={() => change(api.clearCart())}>
            {cart.items.length > 0 ? 'Empty the cart to lift it' : 'Lift it'}
          </button>
        </p>
      )}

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
                  {askedFor(item.dish_id) && <small>For {namesOf(askedFor(item.dish_id)!)}</small>}
                </span>
                <Stepper
                  name={item.name}
                  quantity={item.quantity}
                  disabled={saving}
                  onChange={(quantity) => void change(api.setQuantity(item.dish_id, quantity))}
                />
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
      {(cart.items.length > 0 || group.until) && <InviteFriends group={group} onGroup={setGroup} />}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
