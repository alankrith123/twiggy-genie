import { Router, type Request } from 'express';
import { GroupDishInput } from '../../shared/schemas';
import { limitRequests } from '../http';
import type { Ctx } from '../services/context';
import { askForDish, groupMenu, viewGroup } from '../services/group';

/**
 * For friends in a group order. They have no account: the link is all they show. It comes in a header,
 * and in the page's address after the #, so it does not end up in anyone's log.
 */
export function groupRoutes(ctx: Ctx): Router {
  const router = Router();
  const link = (req: Request) => req.get('x-group-link') ?? '';
  // Friends often share one address, and every open page looks for news every few seconds.
  const reading = limitRequests({ perMinutes: 1, max: 300 });
  const changing = limitRequests({ perMinutes: 1, max: 90 });

  router.get('/group', reading, async (req, res) => {
    res.json(await viewGroup(ctx, link(req), req.get('x-group-guest') ?? ''));
  });
  router.get('/group/menu', reading, async (req, res) => {
    res.json(await groupMenu(ctx, link(req)));
  });
  router.put('/group/dishes/:id', changing, async (req, res) => {
    res.json(await askForDish(ctx, link(req), String(req.params.id), GroupDishInput.parse(req.body)));
  });
  return router;
}
