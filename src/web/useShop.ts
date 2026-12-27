import { useCallback, useEffect, useState } from 'react';
import { UserEvent, type CartView, type OrderView } from '../shared/schemas';
import { api } from './api';
import { whileInUse } from './whileInUse';

const RETRY_MS = 5_000;

export interface Shop {
  cart: CartView | null;
  /** Null until they are loaded. Until then a status in an old message may be out of date. */
  orders: OrderView[] | null;
  /** The last try to load both failed. What was there before stays. */
  failed: boolean;
  setCart(cart: CartView): void;
  reload(): void;
}

/**
 * The live cart and orders. The server says when something changed, whoever changed it: this page,
 * Genie, or an assistant connected from somewhere else.
 */
export function useShop(): Shop {
  const [cart, setCart] = useState<CartView | null>(null);
  const [orders, setOrders] = useState<OrderView[] | null>(null);
  const [failed, setFailed] = useState(false);

  const refreshCart = useCallback(async () => setCart(await api.cart()), []);
  const refreshOrders = useCallback(async () => setOrders(await api.orders()), []);
  const reload = useCallback(() => {
    setFailed(false);
    Promise.all([refreshCart(), refreshOrders()]).catch(() => setFailed(true));
  }, [refreshCart, refreshOrders]);

  useEffect(() => {
    // A failed refresh leaves the last known state in place. The next event tries again.
    const quietly = (work: Promise<void>) => void work.catch(() => {});
    let events: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      const stream = (events = new EventSource('/api/events'));
      // Also runs when a connection comes back, to catch up on what was missed.
      stream.onopen = reload;
      stream.onmessage = ({ data }) => {
        const event = UserEvent.parse(JSON.parse(data));
        quietly(event.type === 'cart' ? refreshCart() : refreshOrders());
      };
      // The browser reopens a dropped connection by itself, but it gives up after an error page.
      stream.onerror = () => {
        if (stream.readyState !== EventSource.CLOSED) return;
        setFailed(true);
        retry = setTimeout(connect, RETRY_MS);
      };
    };
    return whileInUse(connect, () => {
      clearTimeout(retry);
      events?.close();
    });
  }, [refreshCart, refreshOrders, reload]);

  return { cart, orders, failed, setCart, reload };
}
