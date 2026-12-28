import { useState, type FormEvent } from 'react';
import { DEFAULT_BUDGET, rupees } from '../../shared/domain';
import type { ProfileInput, ProfileView, SignUpInput } from '../../shared/schemas';
import { api, messageOf } from '../api';
import { EMPTY_PROFILE, ProfileFields } from './ProfileFields';
import { Logo } from './ui';

interface Props {
  onDone(me: ProfileView): void;
}

export function AuthScreen({ onDone, isConnecting }: Props & { isConnecting: boolean }) {
  const [isNew, setIsNew] = useState(!isConnecting);
  const [profile, setProfile] = useState<ProfileInput>(EMPTY_PROFILE);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email'));
    const password = String(form.get('password'));
    setBusy(true);
    setError('');
    try {
      onDone(
        isNew
          ? await api.signUp({ ...profile, name: String(form.get('name')), email, password })
          : await api.logIn({ email, password }),
      );
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
    }
  }

  return (
    <main className="auth">
      <section className="auth-pitch">
        <Logo />
        <h1>{isConnecting ? 'Sign in to connect your assistant.' : 'Say what you feel like. Genie orders it, safely.'}</h1>
        <p className="quote">“Something spicy under ₹300 in 30 minutes, no peanuts, I’m vegetarian.”</p>
        <ul>
          <li>Never adds a dish with your allergens or against your diet</li>
          <li>Nothing is bought until you say yes to the exact total</li>
          <li>Works here, or from Claude, Cursor and other assistants</li>
        </ul>
        <TryIt onDone={onDone} />
      </section>

      <form className="auth-form" onSubmit={submit}>
        <div className="tabs" role="group" aria-label="Account">
          <button type="button" aria-pressed={isNew} onClick={() => setIsNew(true)}>
            Create account
          </button>
          <button type="button" aria-pressed={!isNew} onClick={() => setIsNew(false)}>
            Log in
          </button>
        </div>

        {isNew && (
          <label className="field">
            <span>Name</span>
            <input name="name" type="text" autoComplete="name" required maxLength={60} />
          </label>
        )}
        <label className="field">
          <span>Email</span>
          <input name="email" type="email" autoComplete="email" required maxLength={254} />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            name="password"
            type="password"
            autoComplete={isNew ? 'new-password' : 'current-password'}
            required
            minLength={isNew ? 8 : 1}
            maxLength={200}
          />
          {isNew && <small>At least 8 characters.</small>}
        </label>
        {isNew && <ProfileFields value={profile} onChange={setProfile} />}

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="button button-main" disabled={busy}>
          {busy ? 'One moment…' : isNew ? 'Create account' : 'Log in'}
        </button>
      </form>
    </main>
  );
}

/** For someone who only wants to look. Each gets a new account, so nobody shares a cart with a stranger. */
export function newGuest(): SignUpInput {
  return {
    ...EMPTY_PROFILE,
    allergens: ['peanut'],
    name: 'Guest',
    email: `guest-${crypto.randomUUID().slice(0, 8)}@twiggy.example`,
    password: crypto.randomUUID(),
  };
}

function TryIt({ onDone }: Props) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true);
    setError('');
    try {
      onDone(await api.signUp(newGuest()));
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
    }
  }

  return (
    <div className="try">
      <button className="button" disabled={busy} onClick={start}>
        {busy ? 'One moment…' : 'Try it without signing up'}
      </button>
      <small>
        Your own test account, until you log out: vegetarian, allergic to peanuts, {rupees(DEFAULT_BUDGET)} budget, in
        Bengaluru. You can change all of that.
      </small>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
