import { useSyncExternalStore } from 'react';
import type { WalletScopeCause } from '@/lib/walletScope';

/**
 * "A thank-you was open when the wallet changed." Kept outside the pages, which are mounted afresh on a wallet
 * change, so that the person who was reading (or waiting for) a note is told why it went. It holds the cause and
 * nothing else: no item, no words, no wallet. It lives in this tab's memory only and is gone on a reload.
 */
let closedBy: WalletScopeCause | null = null;
const watchers = new Set<() => void>();
const tell = () => [...watchers].forEach((notify) => notify());

/** Called by the dialog as it is thrown away with its page, and only when an item was open in it. */
export function thankYouClosedBy(cause: WalletScopeCause): void {
  closedBy = cause;
  tell();
}

export function dismissThankYouClosed(): void {
  if (closedBy === null) return;
  closedBy = null;
  tell();
}

const watch = (notify: () => void) => {
  watchers.add(notify);
  return () => watchers.delete(notify);
};

/** The cause while the notice is due, otherwise null. */
export const useThankYouClosed = (): WalletScopeCause | null => useSyncExternalStore(watch, () => closedBy);
