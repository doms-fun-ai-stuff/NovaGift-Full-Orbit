import { useSyncExternalStore } from 'react';
import { onWalletScopeReset } from '@/lib/walletScope';

/**
 * Which gift a thank-you answers. The server says so only in the private answer to opening one (the bell and the
 * list are generic on purpose), so this is learned when the sender opens a thank-you in this tab, and kept for the
 * gift's own page in Studio: "a thank-you arrived, open it".
 *
 * It holds two ids and a date per gift, never a word of a note, for the wallet whose session opened it. It lives in
 * this tab's memory only and is emptied when the wallet changes.
 */
export type KnownThankYou = { notificationId: string; createdAt: string };

const byOwner = new Map<string, Map<string, KnownThankYou>>();
const watchers = new Set<() => void>();
const tell = () => [...watchers].forEach((notify) => notify());

/** Called by the private dialog when an opened thank-you names its gift. */
export function rememberThankYou(owner: string | null, projectId: string, known: KnownThankYou): void {
  if (!owner || !projectId) return;
  const mine = byOwner.get(owner) ?? new Map<string, KnownThankYou>();
  const before = mine.get(projectId);
  if (before?.notificationId === known.notificationId && before.createdAt === known.createdAt) return;
  mine.set(projectId, known);
  byOwner.set(owner, mine);
  tell();
}

export function forgetThankYous(): void {
  if (byOwner.size === 0) return;
  byOwner.clear();
  tell();
}
onWalletScopeReset(forgetThankYous);

const watch = (notify: () => void) => {
  watchers.add(notify);
  return () => watchers.delete(notify);
};

/** The thank-you this wallet opened for this gift in this tab, or null when none is known here. */
export const useKnownThankYou = (owner: string | null, projectId: string): KnownThankYou | null =>
  useSyncExternalStore(watch, () => (owner ? (byOwner.get(owner)?.get(projectId) ?? null) : null));
