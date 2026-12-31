import { ApiError } from '@/lib/api/errors';
import { requestJson } from './http';

/** One skin's lock state for the signed-in host, as the server decides it. */
export type SkinLock = { id: string; minAuraPoints: number; unlocked: boolean };

export type NextUnlock = { skinId: string; minAuraPoints: number; pointsToGo: number };

/** GET /api/aura (server/src/routes/aura.ts). The server is the only authority on unlocks. */
export type Aura = {
  wallet: string;
  auraPoints: number;
  /** Payouts confirmed on Stellar across this wallet's Studio projects. */
  giftsDelivered: number;
  pointsPerGift: number;
  /** Every skin the server knows, with its threshold. */
  skins: SkinLock[];
  nextUnlock: NextUnlock | null;
};

/** Throws the AUTH_REQUIRED error of authenticatedFetch when there is no valid session. */
export function fetchAura(): Promise<Aura> {
  return requestJson<Aura>('/api/aura', { auth: true });
}

/** What a 403 skin_locked refusal carries besides its code. */
export type SkinLocked = { skinId: string; minAuraPoints: number; auraPoints: number };

/** The details of a skin_locked refusal, or null for any other error. */
export function skinLockedDetails(error: unknown): SkinLocked | null {
  if (!(error instanceof ApiError) || error.code !== 'skin_locked') return null;
  const body = error.details as Partial<SkinLocked> | undefined;
  return typeof body?.skinId === 'string' &&
    typeof body.minAuraPoints === 'number' &&
    typeof body.auraPoints === 'number'
    ? { skinId: body.skinId, minAuraPoints: body.minAuraPoints, auraPoints: body.auraPoints }
    : null;
}
