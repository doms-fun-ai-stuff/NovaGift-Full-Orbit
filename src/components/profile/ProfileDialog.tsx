import { useId, useRef, useState } from 'react';
import { ChevronRight, UserRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AppearanceChoices } from '@/components/settings/AppearanceChoices';
import { Modal } from '@/components/ui/Modal';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useLocalProfile } from '@/lib/localProfile';
import { shortAddress } from '@/lib/stellarAddress';
import { Face } from './Face';
import './profile.css';

/**
 * A photo and a name for the connected wallet, on this device only, and Settings' own theme and motion. Everything
 * takes effect as it is chosen. The username is another thing, which other people see: that one is in Settings.
 */
export function ProfileDialog({ wallet, onClose, onLeave }: { wallet: string; onClose: () => void; onLeave: () => void }) {
  const id = useId();
  const { profile, setName, setPhoto, mayKeep, lasting } = useLocalProfile(wallet);
  const { verifiedNames } = useAppSettings();
  const picker = useRef<HTMLInputElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const [refused, setRefused] = useState('');

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setRefused('');
    try {
      await setPhoto(file);
    } catch (error) {
      setRefused((error as Error).message);
    }
  };

  return (
    <Modal title="My profile" description={shortAddress(wallet)} icon={UserRound} onClose={onClose}>
      <div className="ns-dialog nh-profile">
        <div className="nh-photo">
          <Face profile={profile} />
          <button ref={add} type="button" onClick={() => picker.current?.click()}>
            {profile.photo ? 'Change photo' : 'Add a photo'}
          </button>
          {profile.photo && (
            <button
              type="button"
              onClick={() => {
                setRefused('');
                void setPhoto();
                add.current?.focus();
              }}
            >
              Remove photo
            </button>
          )}
          <input
            ref={picker}
            type="file"
            hidden
            accept="image/jpeg,image/png,image/webp"
            onChange={(event) => {
              void choose(event.target.files?.[0]);
              event.target.value = ''; // the same file can be chosen again
            }}
          />
        </div>
        {refused && (
          <p className="st-form-error" role="alert">
            {refused}
          </p>
        )}
        <div className="u-field">
          <label htmlFor={id}>Display name</label>
          <div className="u-control">
            <input
              id={id}
              aria-describedby={id + 'where'}
              maxLength={40}
              autoComplete="off"
              value={profile.name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
        </div>
        <p id={id + 'where'}>
          Your photo and this name stay in this browser, for this wallet only. They are never sent to the server.
          {!lasting &&
            ` They go when you close or reload NovaGift, because this browser ${mayKeep ? 'refuses to store them' : 'may not keep your choices'}.`}
        </p>
        <div>
          <AppearanceChoices />
          <Link className="ns-row" to="/settings" onClick={onLeave}>
            <strong>{verifiedNames ? 'Username and all settings' : 'All settings'}</strong>
            <ChevronRight size={17} aria-hidden="true" />
          </Link>
        </div>
      </div>
    </Modal>
  );
}
