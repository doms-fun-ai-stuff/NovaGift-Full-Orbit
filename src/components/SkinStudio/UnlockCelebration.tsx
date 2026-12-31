import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { Aura } from '@/api/aura.api';
import { rememberCelebrated, uncelebratedUnlocks } from '@/store/rewards';
import { skinName } from '@/store/skins';

/**
 * Celebrates, once per wallet on this device, every skin the server newly
 * reports unlocked. A host who first visits after crossing a threshold still
 * sees it once.
 */
export function UnlockCelebration({ aura }: { aura: Aura | null }) {
  const [fresh, setFresh] = useState<string[]>([]);
  useEffect(() => {
    if (!aura) return setFresh([]); // the session ended: signing in again does not bring the notice back
    const ids = uncelebratedUnlocks(aura.wallet, aura.skins);
    if (!ids.length) return;
    rememberCelebrated(aura.wallet, ids);
    setFresh(ids);
  }, [aura]);
  if (!aura || !fresh.length) return null; // signed out: no unlock is anyone's to announce
  const names = fresh.map(skinName);
  return (
    <div className="nv-unlocked" role="status" data-testid="skin-newly-unlocked">
      <Sparkles size={18} aria-hidden="true" />
      <p>
        <b>{names.length === 1 ? names[0] + ' unlocked' : names.length + ' new skins unlocked'}</b>{' '}
        {names.length > 1 && names.join(', ') + '. '}
        Your Aura Points crossed a new threshold.
      </p>
      <button type="button" className="nv-link" onClick={() => setFresh([])}>
        Dismiss
      </button>
    </div>
  );
}
