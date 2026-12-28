import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { allergenLabel, rupees } from '../../shared/domain';
import { GroupDishInput, type GroupMenu, type GroupView } from '../../shared/schemas';
import { ApiError, friendApi, messageOf } from '../api';
import { STATUS_LABELS, namesOf, spiceLabel } from '../format';
import { whileInUse } from '../whileInUse';
import { Logo, Stepper, VegMark } from './ui';

const LOOK_EVERY_MS = 4_000;
const NAME = 'group-name';

/** What a friend sees after opening the link to a group order. No account, no Genie: only the cart and the menu. */
export function GroupPage({ link }: { link: string }) {
  const [friend] = useState(() => friendApi(link, browserId()));
  const [name, setName] = useState(() => localStorage.getItem(NAME) ?? '');
  const [group, setGroup] = useState<GroupView | null>(null);
  const [menu, setMenu] = useState<GroupMenu | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  /** Why the link no longer works. Then there is nothing left to look for. */
  const [over, setOver] = useState('');

  /** Only the newest answer counts: an older one can arrive later, and would undo a change on the screen. */
  const newest = useRef(0);
  const show = useCallback(async (answer: Promise<GroupView>) => {
    const mine = ++newest.current;
    try {
      const next = await answer;
      if (mine !== newest.current) return;
      setGroup(next);
      setProblem('');
    } catch (error) {
      if (error instanceof ApiError && error.code === 'GROUP_NOT_FOUND') setOver(error.message);
      else if (mine === newest.current) setProblem(messageOf(error));
    }
  }, []);

  useEffect(() => {
    if (over) return;
    let round = 0;
    let timer: ReturnType<typeof setTimeout>;
    const look = async (mine: number) => {
      await show(friend.view());
      if (mine === round) timer = setTimeout(look, LOOK_EVERY_MS, mine);
    };
    return whileInUse(
      () => void look(++round),
      () => {
        round++;
        clearTimeout(timer);
      },
    );
  }, [friend, over, show]);

  const place = group?.status === null ? group.restaurant?.restaurant_id : undefined;
  useEffect(() => {
    setMenu(null);
    if (place) friend.menu().then(setMenu, (error: unknown) => setProblem(messageOf(error)));
  }, [friend, place]);

  // Pasting a new link into the same tab changes only what is after the #, and that loads nothing.
  useEffect(() => {
    const again = () => location.reload();
    addEventListener('hashchange', again);
    return () => removeEventListener('hashchange', again);
  }, []);

  if (over || !group) {
    return (
      <main className="splash" aria-busy={!over}>
        <Logo />
        <p role={over || problem ? 'alert' : undefined}>{over || problem}</p>
        {over && (
          <a className="button" href="/">
            Order something yourself
          </a>
        )}
      </main>
    );
  }

  const { owner, restaurant, status, items, total, eta_minutes } = group;
  const mine = (dishId: string) => items.find((item) => item.dish_id === dishId)?.mine ?? 0;
  async function want(dishId: string, quantity: number) {
    setSaving(true);
    await show(friend.want(dishId, name, quantity));
    setSaving(false);
  }

  return (
    <main className="group">
      <header>
        <Logo />
        <h1>{status ? `${owner} has ordered` : `Order together with ${owner}`}</h1>
        {status ? (
          <p>
            From {restaurant?.name}. <b role="status">{STATUS_LABELS[status]}</b>
            {status !== 'DELIVERED' && status !== 'CANCELLED' && `, about ${eta_minutes} minutes in all`}.
          </p>
        ) : restaurant ? (
          <p className="muted">
            From {restaurant.name}. Add what you would like. {owner} checks the order and pays for everyone. Nothing is
            bought before that.
          </p>
        ) : (
          <p className="muted">The cart is empty. Wait until {owner} has chosen a restaurant.</p>
        )}
        {problem && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
      </header>

      {items.length > 0 && (
        <section className="group-cart">
          <h2>{status ? 'What was ordered' : 'In the cart'}</h2>
          <ul className="lines">
            {items.map((item) => (
              <li key={item.dish_id}>
                <span>{item.quantity} ×</span>
                <span>
                  {item.name}
                  {!status && <small>For {namesOf(everyone(item, owner))}</small>}
                </span>
                <span className="money">{rupees(item.unit_price * item.quantity)}</span>
              </li>
            ))}
          </ul>
          <p className="total">
            <span>Total</span>
            <b className="money">{rupees(total)}</b>
          </p>
        </section>
      )}

      {place && !name && <NameForm onName={setName} />}
      {place && name && menu && (
        <section>
          <h2>Menu</h2>
          <p className="muted">
            You are adding as {name}.{' '}
            <button className="link" onClick={() => setName('')}>
              Change
            </button>
          </p>
          <ul className="lines">
            {menu.map((dish) => (
              <li key={dish.dish_id}>
                <VegMark type={dish.veg_type} />
                <span>
                  {dish.name}
                  <small>
                    {spiceLabel(dish.spice_level)}
                    {dish.allergens.length > 0 && `, has ${dish.allergens.map(allergenLabel).join(', ')}`}
                  </small>
                </span>
                <Stepper
                  name={dish.name}
                  quantity={mine(dish.dish_id)}
                  disabled={saving}
                  onChange={(quantity) => void want(dish.dish_id, quantity)}
                />
                <span className="money">{rupees(dish.price)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

function NameForm({ onName }: { onName(name: string): void }) {
  const [error, setError] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = GroupDishInput.shape.name.safeParse(new FormData(event.currentTarget).get('name'));
    if (!name.success) return setError(name.error.issues[0]!.message);
    localStorage.setItem(NAME, name.data);
    onName(name.data);
  }
  return (
    <form onSubmit={submit}>
      <label className="field">
        <span>What is your name?</span>
        <input name="name" type="text" required maxLength={24} autoComplete="given-name" autoFocus />
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button className="button button-main">See the menu</button>
    </form>
  );
}

/** What nobody else asked for is the owner's own. */
function everyone(item: GroupView['items'][number], owner: string) {
  const own = item.quantity - item.asked.reduce((sum, { quantity }) => sum + quantity, 0);
  return [...(own > 0 ? [{ name: owner, quantity: own }] : []), ...item.asked];
}

/** Known only to this browser and the server, so nobody else can take back what was asked for here. */
function browserId(): string {
  const key = 'group-guest';
  const id = localStorage.getItem(key) ?? crypto.randomUUID();
  localStorage.setItem(key, id);
  return id;
}
