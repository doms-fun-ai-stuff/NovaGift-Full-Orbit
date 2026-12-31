import { useSyncExternalStore } from 'react';
import { useAppSettings } from '@/hooks/useAppSettings';
import { xlmToStroops } from './stellarAmount';

/**
 * The smallest payment that can open a brand-new Stellar wallet, in stroops,
 * as the API reports it: GET /api/qr/settings first, otherwise the value seen
 * on the projects list, a project or prepared funding. Unknown until one of
 * those answers; nothing is warned about before then rather than guessing.
 */
let minimum: string | null = null;
const listeners = new Set<() => void>();

export function rememberNewWalletMinimum(atomic: unknown): void {
  if (typeof atomic !== 'string' || !/^\d+$/.test(atomic) || atomic === minimum) return;
  minimum = atomic;
  listeners.forEach((listener) => listener());
}

export function newWalletMinimum(): string | null {
  return minimum;
}

/** The minimum in stroops, or null while no response has reported it. */
export function useNewWalletMinimum(): string | null {
  const settings = useAppSettings();
  const seen = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => minimum,
  );
  return settings.newWalletMinAtomic ?? seen;
}

/** True when an amount in XLM is below the minimum (false while the minimum or the amount is unknown). */
export function belowNewWalletMinimum(amountXlm: string, minAtomic: string | null | undefined): boolean {
  if (!minAtomic) return false;
  try {
    return xlmToStroops(amountXlm.trim()) < BigInt(minAtomic);
  } catch {
    return false;
  }
}

/** For tests only. */
export function resetNewWalletMinimum(): void {
  minimum = null;
  listeners.forEach((listener) => listener());
}
