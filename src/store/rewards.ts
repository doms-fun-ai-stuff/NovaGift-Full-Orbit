/**
 * Which skin unlocks this device has already celebrated, per wallet: announced by
 * the studio page, or opened from the bell's alert. Cosmetic only: Aura Points and
 * unlocks come from the server (GET /api/aura) and are never counted or decided here.
 */
import type { SkinLock } from '@/api/aura.api';

const keyFor = (wallet: string) => `nova.aura.celebrated.${wallet}`;

function celebrated(wallet: string): Set<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(keyFor(wallet)) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set(); // Storage disabled or corrupt: at worst a celebration repeats.
  }
}

/** Skins the server reports unlocked, beyond the free ones, that this device has not celebrated for this wallet. */
export function uncelebratedUnlocks(wallet: string, skins: SkinLock[]): string[] {
  const seen = celebrated(wallet);
  return skins.filter((s) => s.unlocked && s.minAuraPoints > 0 && !seen.has(s.id)).map((s) => s.id);
}

/** Whether this device has already told this wallet about this unlock. */
export const wasCelebrated = (wallet: string, id: string): boolean => celebrated(wallet).has(id);

let celebrations = 0;
const watchers = new Set<() => void>();
/** Calls back when this page celebrates an unlock; celebrationCount() has then gone up. */
export function onCelebrated(notify: () => void): () => void {
  watchers.add(notify);
  return () => {
    watchers.delete(notify);
  };
}
export const celebrationCount = (): number => celebrations;

export function rememberCelebrated(wallet: string, ids: string[]): void {
  try {
    localStorage.setItem(keyFor(wallet), JSON.stringify([...new Set([...celebrated(wallet), ...ids])]));
  } catch {
    // Storage disabled: the celebration may show again on a later visit.
  }
  celebrations += 1;
  watchers.forEach((notify) => notify());
}
