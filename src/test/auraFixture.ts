import { SKIN_IDS, SKIN_THRESHOLDS } from '../../server/src/config/skins';
import type { Aura } from '@/api/aura.api';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { useWalletStore } from '@/stores/useWalletStore';
import { HOST } from './apiMocks';

// The server's rate (server/src/lib/aura.ts, which cannot load in the browser test environment).
const POINTS_PER_GIFT = 10;

/** GET /api/aura for a host with this many delivered gifts, built from the server's own threshold table. */
export function makeAura(giftsDelivered: number, wallet = HOST): Aura {
  const auraPoints = giftsDelivered * POINTS_PER_GIFT;
  const skins = SKIN_IDS.map((id) => ({
    id,
    minAuraPoints: SKIN_THRESHOLDS[id],
    unlocked: auraPoints >= SKIN_THRESHOLDS[id],
  }));
  // Like the server: the locked skin with the lowest threshold, the first one on a tie.
  const next = skins
    .filter((skin) => !skin.unlocked)
    .reduce<(typeof skins)[number] | null>((best, skin) => (!best || skin.minAuraPoints < best.minAuraPoints ? skin : best), null);
  return {
    wallet,
    auraPoints,
    giftsDelivered,
    pointsPerGift: POINTS_PER_GIFT,
    skins,
    nextUnlock: next ? { skinId: next.id, minAuraPoints: next.minAuraPoints, pointsToGo: next.minAuraPoints - auraPoints } : null,
  };
}

/** A token the session module accepts (no expiry claim); the API itself is mocked in tests. */
export const fakeSessionToken = (wallet = HOST) => `e30.${btoa(JSON.stringify({ sub: wallet }))}.sig`;

/** A connected wallet that is signed in. */
export function signInHost(wallet = HOST) {
  useWalletStore.setState({ connected: true, publicKey: wallet });
  setSessionToken(fakeSessionToken(wallet));
}

export function signOutHost() {
  useWalletStore.setState({ connected: false, publicKey: '' });
  clearSessionToken();
}
