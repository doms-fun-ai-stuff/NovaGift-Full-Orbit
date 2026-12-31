import type { Presentation, SkinId } from '@/lib/presentation';
import type { AuraView } from '@/hooks/useAura';
import { lockLabel } from '@/utils/rewards';
import { label } from '../gift/editions';

/** What a design's card is called aloud. Some original designs have the name of a kind or of a newer design. */
export function cardName(design: Pick<Presentation, 'skin' | 'assetVersion' | 'wrap'>, locked: boolean): string {
  return label(design).name + (design.assetVersion === 1 ? ', original design' : '') + (locked ? ', locked' : '');
}

/** Why a skin is locked for this host, in the words a card or the preview shows. */
export function lockReason(aura: AuraView, id: SkinId): string {
  const lock = aura.lockOf(id);
  if (lock && aura.aura) return lockLabel(lock.minAuraPoints, aura.aura.auraPoints);
  if (aura.status === 'loading') return 'Checking your Aura Points…';
  if (aura.status === 'error') return 'Aura Points are unavailable right now';
  // A connected wallet without a session only needs to sign in; the chip in the header says the same.
  return aura.wallet ? 'Sign in to unlock with Aura Points' : 'Connect your wallet to unlock with Aura Points';
}
