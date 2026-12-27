import { useCallback, useEffect, useState } from 'react';
import { UserEvent, type CartView, type OrderView } from '../shared/schemas';
import { api } from './api';

export interface Shop {
  cart: CartView | null;
  orders: OrderView[];
  setCart(cart: CartView): void;
  refreshOrders(): Promise<void>;
}

/**
 * The live cart and orders. The server says when something changed, whoever changed it: this page,
 * Genie, or an assistant connected from somewhere else.
 */
export function useShop(): Shop {
  const [cart, setCart] = useState<CartView | null>(null);
  const [orders, setOrders] = useState<OrderView[]>([]);

  const refreshCart = useCallback(async () => setCart(await api.cart()), []);
  const refreshOrders = useCallback(async () => setOrders(await api.orders()), []);

  useEffect(() => {
    // A failed refresh leaves the last known state in place. The next event tries again.
    const quietly = (work: Promise<void>) => void work.catch(() => {});
    const events = new EventSource('/api/events');
    // Also runs after a dropped connection comes back, to catch up on what was missed.
    events.onopen = () => {
      quietly(refreshCart());
      quietly(refreshOrders());
    };
    events.onmessage = ({ data }) => {
      const event = UserEvent.parse(JSON.parse(data));
      quietly(event.type === 'cart' ? refreshCart() : refreshOrders());
    };
    return () => events.close();
  }, [refreshCart, refreshOrders]);

  return { cart, orders, setCart, refreshOrders };
}
