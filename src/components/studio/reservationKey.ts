import { onWalletScopeReset } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';

/**
 * The window's key for the server's deposit reservation (the Idempotency-Key of POST /deposits/prepare and
 * /deposits/reconcile), kept for the tab: one per project and paying wallet, in sessionStorage.
 *
 * Why it is kept. The server hands a reservation's transaction only to the key that prepared it; to every other key
 * the project reads "a payment is in progress" until that reservation is over, which takes about two minutes. A key
 * that lived in the mounted page only was lost by a reload, by leaving the panel and coming back, and by opening
 * the gift on the other surface: the organizer's own reservation then looked like someone else's (review S1).
 *
 * Why keeping it is safe. The server releases the identical stored bytes to a key, so whoever holds it (a reloaded
 * tab, even a duplicated tab that copied sessionStorage) can only ever sign the same transaction, which the ledger
 * applies at most once. Another browser or device never has it. sessionStorage, not localStorage: other tabs keep
 * keys of their own, as before.
 *
 * It never crosses wallets or projects (the storage name carries both), it goes with the wallet's scope (sign-out,
 * another wallet or account: lib/walletScope), and the hook forgets it when its reservation is settled. When
 * storage cannot be used the functions say so and the hook keeps a key in memory, as it did before.
 */
const PREFIX = 'novagift.reservationKey.';
/** A sentence the funding panel could not show because its page was replaced; taken once by the next panel (review D2). */
const NOTE_PREFIX = 'novagift.reservationNote.';
/** The payment the server prepared under the key: the key is there also when nothing was prepared (a refusal, a look). */
const PAYMENT_PREFIX = 'novagift.reservationPayment.';
const EVERY_PREFIX = [PREFIX, NOTE_PREFIX, PAYMENT_PREFIX];
/** A note is about a sign-in that just ended: sign-ins last fifteen minutes, and after that it says nothing any more. */
const NOTE_LIFETIME_MS = 15 * 60_000;
const slot = (prefix: string, projectId: string, wallet: string) => `${prefix}${projectId}.${wallet}`;
/** What the server accepts as an Idempotency-Key: 8 to 128 safe characters. Anything else found in storage is not ours. */
const WELL_FORMED = /^[A-Za-z0-9._:-]{8,128}$/;

export const reservationKeyName = (projectId: string, wallet: string): string => `${PREFIX}${projectId}.${wallet}`;

/**
 * The key this tab keeps for the project and wallet: read back when one is stored and well formed, otherwise made
 * with `make` and stored (a malformed value is replaced). Null when nothing can be kept: no project, no wallet, or
 * a storage that refuses; the caller then holds its own key in memory.
 */
export function keptReservationKey(projectId: string, wallet: string, make: () => string): string | null {
  if (!projectId || !wallet) return null;
  const name = reservationKeyName(projectId, wallet);
  forgetOtherWallets(wallet);
  try {
    const stored = sessionStorage.getItem(name);
    if (stored !== null && WELL_FORMED.test(stored)) return stored;
    const key = make();
    sessionStorage.setItem(name, key);
    return sessionStorage.getItem(name) === key ? key : null;
  } catch {
    return null; // private mode, storage blocked or full
  }
}

/**
 * The reservation this key belonged to is settled (recorded, or nothing is due any more): the next one gets a new
 * key, and nothing prepared under it can still arrive.
 */
export function forgetReservationKey(projectId: string, wallet: string): void {
  try {
    sessionStorage.removeItem(reservationKeyName(projectId, wallet));
    sessionStorage.removeItem(slot(PAYMENT_PREFIX, projectId, wallet));
  } catch {
    // Storage unavailable: nothing was kept.
  }
}

/**
 * The payment the server released to this tab last. Kept until its reservation is settled, for the page that is loaded
 * again: it may still arrive then, and that page has nothing else to know it by. Neither the transaction nor the key.
 */
export type KeptPayment = { hash: string; amountAtomic: string; validUntil: string };

export function keepPreparedPayment(projectId: string, wallet: string, { hash, amountAtomic, validUntil }: KeptPayment): void {
  if (!projectId || !wallet) return;
  try {
    sessionStorage.setItem(slot(PAYMENT_PREFIX, projectId, wallet), JSON.stringify({ hash, amountAtomic, validUntil }));
  } catch {
    // Storage unavailable: the page that is loaded again knows nothing of it, as with the key.
  }
}

/** That payment, or null when there is none, or when what is stored is not one. */
export function keptPreparedPayment(projectId: string, wallet: string): KeptPayment | null {
  if (!projectId || !wallet) return null;
  try {
    const { hash, amountAtomic, validUntil } = JSON.parse(sessionStorage.getItem(slot(PAYMENT_PREFIX, projectId, wallet)) ?? '{}') as Record<string, unknown>;
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return null;
    if (typeof amountAtomic !== 'string' || !/^\d+$/.test(amountAtomic)) return null;
    if (typeof validUntil !== 'string' || Number.isNaN(Date.parse(validUntil))) return null;
    return { hash, amountAtomic, validUntil };
  } catch {
    return null;
  }
}

/** This very payment is over; its key stays. Another one that was prepared since stays as well. */
export function forgetPreparedPayment(projectId: string, wallet: string, hash: string): void {
  if (keptPreparedPayment(projectId, wallet)?.hash !== hash) return;
  try {
    sessionStorage.removeItem(slot(PAYMENT_PREFIX, projectId, wallet));
  } catch {
    // Storage unavailable: nothing was kept.
  }
}

/** Why the approved payment was not sent: the sign-in had ended, or the panel had been left. */
const NOTES = ['sign_in_ended', 'panel_left'] as const;
export type DepositNote = (typeof NOTES)[number];

/** Leaves one sentence for the next funding panel of this project and wallet (the page that would show it is going away). */
export function leaveDepositNote(projectId: string, wallet: string, note: DepositNote): void {
  if (!projectId || !wallet) return;
  try {
    sessionStorage.setItem(slot(NOTE_PREFIX, projectId, wallet), JSON.stringify({ note, at: Date.now() }));
  } catch {
    // Storage unavailable: the sentence was on screen while the panel was.
  }
}

/** A note is waiting for the next panel of this project and wallet. It is not taken: that panel does. */
export function depositNoteWaiting(projectId: string, wallet: string): boolean {
  if (!projectId || !wallet) return false;
  try {
    return sessionStorage.getItem(slot(NOTE_PREFIX, projectId, wallet)) !== null;
  } catch {
    return false;
  }
}

/** Takes the note, if there is one: it is removed whatever it says, and returned only while it is fresh. `only`: any other note is left where it is. */
export function takeDepositNote(projectId: string, wallet: string, only?: DepositNote): DepositNote | null {
  if (!projectId || !wallet) return null;
  const name = slot(NOTE_PREFIX, projectId, wallet);
  try {
    const raw = sessionStorage.getItem(name);
    if (raw === null) return null;
    if (only && (JSON.parse(raw) as { note?: unknown } | null)?.note !== only) return null;
    sessionStorage.removeItem(name);
    const kept = JSON.parse(raw) as { note?: unknown; at?: unknown } | null;
    const age = typeof kept?.at === 'number' ? Date.now() - kept.at : Infinity;
    return age >= 0 && age <= NOTE_LIFETIME_MS ? (NOTES.find((note) => note === kept?.note) ?? null) : null;
  } catch {
    return null;
  }
}

/** Every key this tab keeps, for every project and wallet: they go when the wallet's pages go. */
export function forgetReservationKeys(): void {
  try {
    const names: string[] = [];
    for (let at = 0; at < sessionStorage.length; at += 1) {
      const name = sessionStorage.key(at);
      if (name && EVERY_PREFIX.some((prefix) => name.startsWith(prefix))) names.push(name);
    }
    for (const name of names) sessionStorage.removeItem(name);
  } catch {
    // Storage unavailable: nothing was kept.
  }
}

/**
 * Whatever this tab keeps for another wallet than `wallet` (a key, a note). The other wallet
 * could never read them (every name carries its wallet), but they do not stay either: the wallet's scope is not
 * reset when a wallet connects in a tab that held no wallet and no session, such as after a reload once the session
 * had ended (review S3). Called when a wallet connects and whenever a wallet first needs its key.
 */
export function forgetOtherWallets(wallet: string): void {
  if (!wallet) return;
  try {
    const names: string[] = [];
    for (let at = 0; at < sessionStorage.length; at += 1) {
      const name = sessionStorage.key(at);
      if (name && EVERY_PREFIX.some((prefix) => name.startsWith(prefix)) && !name.endsWith(`.${wallet}`)) names.push(name);
    }
    for (const name of names) sessionStorage.removeItem(name);
  } catch {
    // Storage unavailable: nothing was kept.
  }
}

// Sign-out, another wallet or another account in this tab (or followed from another tab): the previous wallet's keys go.
onWalletScopeReset(forgetReservationKeys);
// A wallet connects, with or without a scope reset: nothing of another wallet stays in the tab.
if (typeof useWalletStore.subscribe === 'function') {
  useWalletStore.subscribe((state) => {
    if (state.connected && state.publicKey) forgetOtherWallets(state.publicKey);
  });
}
