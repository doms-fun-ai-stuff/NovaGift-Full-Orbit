/**
 * A host payment that was signed and may have reached Stellar but is not yet
 * recorded by NovaGift. While one exists for a project, nothing may ask the
 * wallet to pay that project again, start the gift over or delete the draft.
 *
 * It is also made for a payment whose wallet request got no answer: a signature
 * may exist all the same, and the hash is known from the reservation.
 *
 * It is written to localStorage right after the wallet signs, before the server
 * is asked once more and before the transaction is submitted, so a crash, a
 * reload or another tab still sees it. When localStorage refuses it, this tab
 * keeps it in sessionStorage, where its reservation key is (reservationKey.ts):
 * the key alone, after a reload, would have the wallet asked for the same
 * payment again. It is cleared when:
 * - the deposit is recorded, or refused for good (by the deposit rules, or by
 *   the network at the submit);
 * - the signed payment was never sent: the press that made the record clears it
 *   when the server does not confirm the reservation, another wallet took over
 *   the tab, the tab lost its payment lock, or the sign-in or the panel is gone
 *   (useEventDeposit, payNow);
 * - Check again, for a record past its time limit, is told by the server's look
 *   that the payment is neither recorded nor reserved any more (a page loaded
 *   again between the approval and the sending leaves such a record);
 * - the sender chooses Pay again and the server releases a new transaction: the
 *   first payment is then kept as replaced, not forgotten.
 * A payment whose time bound passed without the ledger showing it is otherwise
 * NOT forgotten: it is kept as unresolved (not found is not proof that nothing
 * left the wallet), and this device's clock alone never drops it.
 */
export type PendingDeposit = {
  hash: string;
  /** The transaction's time bound (ms since epoch), after which the network can no longer apply it. */
  validUntil: number | null;
  amountAtomic?: string;
  memo?: string;
  /** Its time bound passed and it was not found: only a successful check or an explicit Pay again ends it. */
  unresolved?: boolean;
  /**
   * The network did not take its submit (tx_bad_seq, say), and it may have arrived before. The server gives up its
   * reservation only on proof from the ledger, so for this payment that is the end of it, also before its time bound.
   */
  notTaken?: boolean;
};

const PREFIX = 'novagift.pendingDeposit.';
const key = (projectId: string) => `${PREFIX}${projectId}`;
const SUPERSEDED_PREFIX = 'novagift.supersededDeposits.';
const supersededKey = (projectId: string) => `${SUPERSEDED_PREFIX}${projectId}`;
const HASH = /^[0-9a-f]{64}$/;
// Used only when storage is unavailable (private mode quirks): still guards this page. Never read while
// storage works: a record another tab removed on purpose (Forget, Pay again) must not come back from here.
const memory = new Map<string, PendingDeposit>();
// Projects whose last record could not be written to storage: only for these does memory stand in for it.
const unsaved = new Set<string>();
const listeners = new Map<string, Set<() => void>>();

function parse(raw: string | null): PendingDeposit | null {
  try {
    const saved = JSON.parse(raw ?? 'null') as Partial<PendingDeposit> | null;
    if (typeof saved?.hash !== 'string' || !HASH.test(saved.hash)) return null;
    return {
      hash: saved.hash,
      validUntil: typeof saved.validUntil === 'number' ? saved.validUntil : null,
      ...(typeof saved.amountAtomic === 'string' ? { amountAtomic: saved.amountAtomic } : {}),
      ...(typeof saved.memo === 'string' ? { memo: saved.memo } : {}),
      ...(saved.unresolved === true ? { unresolved: true } : {}),
      ...(saved.notTaken === true ? { notTaken: true } : {}),
    };
  } catch {
    return null;
  }
}

function notify(projectId: string): void {
  listeners.get(projectId)?.forEach((listener) => listener());
}

export function readPendingDeposit(projectId: string): PendingDeposit | null {
  try {
    const stored = parse(localStorage.getItem(key(projectId)));
    if (stored) return stored;
    // This tab's own copy, kept because localStorage refused it (a lock written by the earlier, per-tab version reads the same).
    const inTab = parse(sessionStorage.getItem(key(projectId)));
    if (inTab) return inTab;
    // Storage answered and holds nothing: that is the truth for every tab, unless this page could not write it.
    return unsaved.has(projectId) ? (memory.get(projectId) ?? null) : null;
  } catch {
    // Storage unavailable: fall back to this page's memory.
    return memory.get(projectId) ?? null;
  }
}

/** This tab's own copy of the record, for when localStorage refuses it; null removes it. */
function keepInTab(projectId: string, pending: PendingDeposit | null): void {
  try {
    if (pending) sessionStorage.setItem(key(projectId), JSON.stringify({ projectId, ...pending }));
    else sessionStorage.removeItem(key(projectId));
  } catch {
    // The in-memory copy still guards this page.
  }
}

export function storePendingDeposit(projectId: string, pending: PendingDeposit | null): void {
  if (pending) memory.set(projectId, pending);
  else memory.delete(projectId);
  try {
    if (pending) localStorage.setItem(key(projectId), JSON.stringify({ projectId, ...pending }));
    else localStorage.removeItem(key(projectId));
    unsaved.delete(projectId);
    keepInTab(projectId, null);
  } catch {
    if (pending) unsaved.add(projectId);
    else unsaved.delete(projectId);
    keepInTab(projectId, pending);
  }
  notify(projectId);
}

/**
 * A payment set aside by Pay again: not found when it was replaced, but not proof that nothing left the wallet.
 * Kept for its project until a record (by its hash or a memo scan) shows it, or the host dismisses it.
 */
export type SupersededDeposit = { hash: string; amountAtomic?: string; replacedAt: number };

export function readSupersededDeposits(projectId: string): SupersededDeposit[] {
  try {
    const saved = JSON.parse(localStorage.getItem(supersededKey(projectId)) ?? '[]') as Array<Partial<SupersededDeposit>>;
    if (!Array.isArray(saved)) return [];
    return saved
      .filter((s) => typeof s?.hash === 'string' && HASH.test(s.hash))
      .map((s) => ({
        hash: s.hash as string,
        replacedAt: typeof s.replacedAt === 'number' ? s.replacedAt : 0,
        ...(typeof s.amountAtomic === 'string' ? { amountAtomic: s.amountAtomic } : {}),
      }));
  } catch {
    return [];
  }
}

function storeSuperseded(projectId: string, list: SupersededDeposit[]): void {
  try {
    if (list.length) localStorage.setItem(supersededKey(projectId), JSON.stringify(list));
    else localStorage.removeItem(supersededKey(projectId));
  } catch {
    // Storage unavailable: nothing to keep across reloads.
  }
  notify(projectId);
}

/** Pay again replaced this payment: remember it (once). */
export function addSupersededDeposit(projectId: string, entry: SupersededDeposit): void {
  const list = readSupersededDeposits(projectId);
  if (!list.some((s) => s.hash === entry.hash)) storeSuperseded(projectId, [...list, entry]);
}

/** Forgets these replaced payments (recorded after all, or dismissed by the host). */
export function removeSupersededDeposits(projectId: string, hashes: string[]): void {
  const list = readSupersededDeposits(projectId);
  const kept = list.filter((s) => !hashes.includes(s.hash));
  if (kept.length !== list.length) storeSuperseded(projectId, kept);
}

/** Calls back whenever the lock (or a replaced payment) for this project changes, in this tab or in another one. */
export function subscribePendingDeposit(projectId: string, listener: () => void): () => void {
  const set = listeners.get(projectId) ?? new Set();
  set.add(listener);
  listeners.set(projectId, set);
  const onStorage = (event: StorageEvent) => {
    if (event.key === key(projectId) || event.key === null) {
      // Another tab changed this project's record: storage is the truth now, so this page's copies go.
      memory.delete(projectId);
      unsaved.delete(projectId);
      keepInTab(projectId, null);
    }
    if (event.key === key(projectId) || event.key === supersededKey(projectId) || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    set.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}
