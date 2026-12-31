/**
 * One payment at a time per project and paying wallet, in every tab and window of this browser (review P1, P2, P3).
 *
 * A press that pays takes this lock before it reads what is due and looks on Stellar for an earlier payment, and
 * keeps it until its wallet request has ended and the signed payment is recorded or durably remembered
 * (pendingDeposit). A second press, in this tab or another, is refused at once instead of waiting: a wallet must
 * never open minutes after the click. Its next press takes the lock itself and so reads what is due inside it.
 *
 * Where the browser has the Web Locks API (every current browser, on https and on localhost) the lock is the
 * browser's own: exact, and released by the browser when the tab closes or crashes. Where it has not (a page
 * served over plain http from another machine, or a very old browser) a lease in localStorage stands in. The
 * lease is best effort: two tabs pressing within the same few milliseconds can both take it (the check after
 * signing in useEventDeposit still stops the second payment from being submitted), and a tab that crashed holds
 * it until LEASE_STALE_MS has passed without a heartbeat. A tab that was only suspended that long can find its
 * lease taken over when it wakes: it renews the lease only while the stored one is still its own, and
 * paymentLockLost() tells the press that it lost it, so it neither asks the wallet nor submits (review R4F B1).
 * Reading and writing storage is not one step, so even that cannot exclude two tabs exactly.
 *
 * The lock lasts as long as the operation, not for a fixed time: the wallet's answer is bounded by the wallet
 * layer (two minutes); every answer the press waits for from NovaGift (what is due, the server preparing and
 * reserving the payment, its second asking after the wallet signed, the record call) is given up after 30 seconds
 * in useEventDeposit, with at most one wait of 20 seconds for the server's paced look; and the submit to Horizon,
 * which is not wrapped there, is ended by the Stellar SDK's own submit timeout (60 seconds). So every operation ends.
 */
const PREFIX = 'novagift.pay.';
const LEASE_BEAT_MS = 2_000;
// Timers of a hidden tab can be slowed to one a minute, and the wallet's own window may cover the tab meanwhile.
export const LEASE_STALE_MS = 90_000;

/** Returned instead of the task's result when another press holds the lock. */
export const PAYMENT_BUSY = Symbol('payment in progress');

export const PAYMENT_OPEN_HERE =
  'A payment for this project is already under way here: your wallet is being asked, or is about to be. Answer that request first; it will not be asked twice.';
export const PAYMENT_OPEN_ELSEWHERE =
  'A payment for this project is in progress in another tab or window of this browser, so your wallet was not asked here. Finish or cancel it there first; it will not be paid twice.';

const projectPrefix = (projectId: string) => `${PREFIX}${projectId}.`;
const lockName = (projectId: string, wallet: string) => `${projectPrefix(projectId)}${wallet}`;
// Held by this tab right now (a wallet request, or the checks around it, is outstanding).
const here = new Set<string>();
const tabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

type LockManagerLike = {
  request: <T>(name: string, options: { ifAvailable: boolean }, callback: (lock: unknown) => Promise<T>) => Promise<T>;
  query: () => Promise<{ held?: Array<{ name?: string }> }>;
};
const browserLocks = (): LockManagerLike | null => {
  const locks = typeof navigator === 'undefined' ? undefined : (navigator as { locks?: LockManagerLike }).locks;
  return locks && typeof locks.request === 'function' ? locks : null;
};

type Lease = { id: string; at: number };
function readLease(name: string): Lease | null {
  try {
    const lease = JSON.parse(localStorage.getItem(name) ?? 'null') as Partial<Lease> | null;
    if (typeof lease?.id !== 'string' || typeof lease.at !== 'number') return null;
    // A lease from the future (a clock set back) is as stale as an old one.
    return Math.abs(Date.now() - lease.at) < LEASE_STALE_MS ? { id: lease.id, at: lease.at } : null;
  } catch {
    return null;
  }
}
function writeLease(name: string): boolean {
  try {
    localStorage.setItem(name, JSON.stringify({ id: tabId, at: Date.now() }));
    return true;
  } catch {
    return false; // Storage unavailable: only this tab is guarded.
  }
}
// The leases this tab has written for a press that is still running: only those can be lost.
const leased = new Set<string>();
/**
 * This tab wrote the lease, and the stored one is now another tab's or gone: this tab looked dead long enough for
 * another to take over (and perhaps to pay and finish). Its age does not matter here: a lease nobody took is its own.
 */
function lostLease(name: string): boolean {
  if (!leased.has(name)) return false;
  let stored: string | null;
  try {
    stored = localStorage.getItem(name);
  } catch {
    return false; // Storage unavailable: other tabs cannot be seen.
  }
  try {
    return (JSON.parse(stored ?? 'null') as Partial<Lease> | null)?.id !== tabId;
  } catch {
    return true; // not a lease this tab wrote
  }
}
function dropLease(name: string): void {
  try {
    if (readLease(name)?.id === tabId) localStorage.removeItem(name);
  } catch {
    // nothing to remove
  }
}

async function withLease<T>(name: string, task: () => Promise<T>): Promise<T | typeof PAYMENT_BUSY> {
  const held = readLease(name);
  if (held && held.id !== tabId) return PAYMENT_BUSY;
  const renew = () => {
    // Never over a successor's lease, and never back once it is gone (review R4F B1).
    if (!lostLease(name) && writeLease(name)) leased.add(name);
  };
  renew();
  const beat = setInterval(renew, LEASE_BEAT_MS);
  const leaving = (event: PageTransitionEvent) => {
    if (!event.persisted) dropLease(name);
  };
  window.addEventListener('pagehide', leaving);
  try {
    return await task();
  } finally {
    clearInterval(beat);
    window.removeEventListener('pagehide', leaving);
    dropLease(name);
    leased.delete(name);
  }
}

/**
 * Runs `task` holding the lock for this project and wallet, or returns PAYMENT_BUSY (and runs nothing) when a
 * press in this tab or another already holds it. `busyHere()` tells the two apart for the message.
 */
export async function withPaymentLock<T>(projectId: string, wallet: string, task: () => Promise<T>): Promise<T | typeof PAYMENT_BUSY> {
  const name = lockName(projectId, wallet);
  if (here.has(name)) return PAYMENT_BUSY;
  const run = async () => {
    here.add(name);
    try {
      return await task();
    } finally {
      here.delete(name);
    }
  };
  const locks = browserLocks();
  // Taken before the first await, so two presses in one tab can never both get past the check above.
  here.add(name);
  try {
    if (!locks) return await withLease(name, run);
    return await locks.request(name, { ifAvailable: true }, async (lock) => (lock ? run() : PAYMENT_BUSY));
  } finally {
    here.delete(name);
  }
}

/** A payment for this project and wallet is in progress in this tab. */
export const paymentOpenHere = (projectId: string, wallet: string): boolean => here.has(lockName(projectId, wallet));

/**
 * True only where a lease stands in for the Web Locks API: the press running in this tab for this project and
 * wallet has lost its lease to another tab. Asked right before the wallet is asked and before a signed payment is
 * submitted; a press that lost its lease does neither. With the browser's own locks a lock cannot be lost.
 */
export const paymentLockLost = (projectId: string, wallet: string): boolean => lostLease(lockName(projectId, wallet));
/** For a holder that lost its lease after its wallet had signed: the signed payment is not submitted. */
export const PAYMENT_NOT_SENT_ELSEWHERE =
  'A payment for this project was started in another tab or window of this browser while your wallet was open here, so the payment you just approved was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). Finish or cancel the payment there first; it will not be paid twice.';

/** The words for a refused press: this tab's own request, or another tab's. */
export const paymentBusyText = (projectId: string, wallet: string): string =>
  paymentOpenHere(projectId, wallet) ? PAYMENT_OPEN_HERE : PAYMENT_OPEN_ELSEWHERE;

/**
 * Is a payment for this project in progress (any wallet), in this tab or another? For everything that must not
 * happen meanwhile: starting the gift over, deleting its draft. When the browser cannot say, the answer is yes.
 */
export async function paymentInProgress(projectId: string): Promise<boolean> {
  const prefix = projectPrefix(projectId);
  for (const name of here) if (name.startsWith(prefix)) return true;
  const locks = browserLocks();
  if (locks) {
    try {
      const { held = [] } = await locks.query();
      return held.some((lock) => lock.name?.startsWith(prefix));
    } catch {
      return true;
    }
  }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (name?.startsWith(prefix) && readLease(name)) return true;
    }
  } catch {
    // Storage unavailable: other tabs cannot be seen, and this tab holds nothing.
  }
  return false;
}

export const PAYMENT_IN_PROGRESS = {
  gift: 'Your wallet is being asked to approve a payment for this gift (here or in another tab), so it cannot be started over. Answer the wallet first.',
  project: 'Your wallet is being asked to approve a payment for this project (here or in another tab), so it cannot be deleted. Answer the wallet first.',
} as const;

/** For tests only: what this tab holds, and a clean slate between examples that leave a press unanswered on purpose. */
export const heldHereForTest = (): string[] => [...here];
export const forgetPaymentLocksForTest = (): void => {
  here.clear();
  leased.clear();
};
