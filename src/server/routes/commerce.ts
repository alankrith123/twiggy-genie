import { Router } from 'express';
import {
  AddToCartInput,
  MenuInput,
  PlaceOrderInput,
  PreviewInput,
  SearchInput,
  type UserEvent,
} from '../../shared/schemas';
import { authOf, requireSession, requireUser } from '../http';
import { addToCart, clearCart, viewCart } from '../services/cart';
import { getMenu, search } from '../services/catalog';
import type { Ctx } from '../services/context';
import { ownGroup, shareCart, stopSharing } from '../services/group';
import { cancelOrder, listOrders, placeOrder, previewOrder, trackOrder } from '../services/orders';
import { usualOrders } from '../services/usual';
import { watchUser } from '../services/watch';

/** Vercel cuts a response off after five minutes. Ended before that, the page connects again by itself. */
const STREAM_LASTS_MS = 4 * 60 * 1000;

/** Restaurants, menus, the cart and orders. Every route acts only on the caller's own data. */
export function commerceRoutes(ctx: Ctx): Router {
  const router = Router();
  router.use(['/restaurants', '/cart', '/orders', '/events'], requireUser(ctx));

  router.get('/restaurants', async (req, res) => {
    res.json(await search(ctx, authOf(res).user, SearchInput.parse(req.query)));
  });
  router.get('/restaurants/:id', async (req, res) => {
    const input = MenuInput.parse({ ...req.query, restaurant_id: req.params.id });
    res.json(await getMenu(ctx, authOf(res).user, input));
  });

  router.get('/cart', async (_req, res) => {
    res.json(await viewCart(ctx, authOf(res).user));
  });
  router.post('/cart/items', async (req, res) => {
    res.json(await addToCart(ctx, authOf(res).user, AddToCartInput.parse(req.body)));
  });
  router.delete('/cart', async (_req, res) => {
    res.json(await clearCart(ctx, authOf(res).user));
  });

  // Only the person on our page shares a cart. What friends call themselves should not reach a model either.
  router.get('/cart/group', requireSession, async (_req, res) => {
    res.json(await ownGroup(ctx, authOf(res).user));
  });
  router.post('/cart/group', requireSession, async (_req, res) => {
    res.json(await shareCart(ctx, authOf(res).user));
  });
  router.delete('/cart/group', requireSession, async (_req, res) => {
    res.json(await stopSharing(ctx, authOf(res).user));
  });

  router.post('/orders/preview', async (req, res) => {
    res.json(await previewOrder(ctx, authOf(res).user, PreviewInput.parse(req.body)));
  });
  router.post('/orders', async (req, res) => {
    const { confirmation_id } = PlaceOrderInput.parse(req.body);
    res.json(await placeOrder(ctx, authOf(res).user, confirmation_id));
  });
  router.get('/orders', async (_req, res) => {
    res.json(await listOrders(ctx, authOf(res).user));
  });
  router.get('/orders/usual', async (_req, res) => {
    res.json(await usualOrders(ctx, authOf(res).user));
  });
  router.get('/orders/:id', async (req, res) => {
    res.json(await trackOrder(ctx, authOf(res).user, req.params.id));
  });
  router.post('/orders/:id/cancel', async (req, res) => {
    res.json(await cancelOrder(ctx, authOf(res).user, req.params.id));
  });

  /** Server-sent events: tells the page when its cart or an order changed, whoever changed it. */
  router.get('/events', async (_req, res) => {
    const closed = new AbortController();
    res.on('close', () => closed.abort());
    // Starts watching before it answers: the page loads its cart as soon as it is connected.
    const tell = (event: UserEvent) => res.write(`data: ${JSON.stringify(event)}\n\n`);
    await watchUser(ctx, authOf(res).user.id, tell, closed.signal);
    if (closed.signal.aborted) return;

    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      // Asks proxies not to hold events back.
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 1000\n\n');
    const heartbeat = setInterval(() => res.write(': still here\n\n'), 25_000);
    const goodbye = setTimeout(() => {
      closed.abort();
      res.end();
    }, STREAM_LASTS_MS);
    closed.signal.addEventListener('abort', () => {
      clearInterval(heartbeat);
      clearTimeout(goodbye);
    });
  });

  return router;
}
