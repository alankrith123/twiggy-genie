import { useState, type FormEvent } from 'react';
import type { ProfileInput, ProfileView } from '../../shared/schemas';
import { api, messageOf } from '../api';
import { ProfileFields } from './ProfileFields';
import { Dialog } from './ui';

interface Props {
  me: ProfileView;
  onSaved(me: ProfileView): void;
  onClose(): void;
  onLogOut(): void;
}

export function ProfileDialog({ me, onSaved, onClose, onLogOut }: Props) {
  const { diet, allergens, budget, city, area, address } = me;
  const [value, setValue] = useState<ProfileInput>({ diet, allergens, budget, city, area, address });
  const [error, setError] = useState('');

  async function save(event: FormEvent) {
    event.preventDefault();
    try {
      onSaved(await api.saveProfile(value));
      onClose();
    } catch (failure) {
      setError(messageOf(failure));
    }
  }

  return (
    <Dialog title="Your profile" onClose={onClose}>
      <p className="muted">
        {[me.name, me.email].filter(Boolean).join(', ')}
      </p>
      <form onSubmit={save}>
        <ProfileFields value={value} onChange={setValue} />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button className="button button-main">Save</button>
          <button type="button" className="link" onClick={onLogOut}>
            Log out
          </button>
        </div>
      </form>
    </Dialog>
  );
}
