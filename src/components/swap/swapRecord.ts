/**
 * What each account last did on the Swap page: in flight, not known yet, done or failed. It is kept here and not in the
 * page, which starts afresh whenever someone leaves it and comes back or the wallet changes. A swap goes on meanwhile,
 * and a page that forgot it would offer the same swap a second time.
 *
 * A reload empties this. So from just before a transaction can be sent until its outcome is known, this tab also keeps
 * a note of it in sessionStorage: its number, its time limit and what it was for. Never the transaction, signed or not,
 * and never a key.
 */
import { useSyncExternalStore } from 'react';
import { SwapError, swapConfig, swapTokens, type Submitted, type SwapToken } from '@/lib/soroswap';

/** adding: building the new line; preparing: simulating the swap; approve: the wallet is asking; confirming: the network is deciding. */
export type SwapStage = 'idle' | 'adding' | 'preparing' | 'approve' | 'confirming';

/** What a transaction is for. */
export type SwapPurpose =
  | { kind: 'line'; token: SwapToken }
  /** amountOut and path: the estimate and the route it was asked for with. The note that a reload finds has neither. */
  | { kind: 'swap'; from: SwapToken; to: SwapToken; amountIn: bigint; amountOutMin: bigint; amountOut?: bigint; path?: string[] };

export type SwapRecord = {
  purpose: SwapPurpose;
  /** While it is on its way in this tab. */
  stage?: Exclude<SwapStage, 'idle'>;
  /** Confirmed by the network. */
  result?: Submitted;
  /** Why it failed, or `pending` while its outcome is not known. */
  error?: SwapError;
};

type AccountState = {
  last?: SwapRecord;
  /** The ledger that confirmed this account's last swap or new line: balances from an earlier one do not include it. */
  changedAt: number;
};

const accounts = new Map<string, AccountState>();
const listeners = new Set<() => void>();
const NOTHING: AccountState = { changedAt: 0 };

const slot = (owner: string) => `novagift.swap.${owner}`;

/** Writes the note that a reload finds: this transaction may be sent from now on. */
export function noteRequest(owner: string, { hash, validUntil }: { hash: string; validUntil?: number }, purpose: SwapPurpose): void {
  const what =
    purpose.kind === 'line'
      ? { kind: 'line', token: purpose.token.id }
      : { kind: 'swap', from: purpose.from.id, to: purpose.to.id, amountIn: String(purpose.amountIn), amountOutMin: String(purpose.amountOutMin) };
  try {
    sessionStorage.setItem(slot(owner), JSON.stringify({ hash, validUntil, ...what }));
  } catch {
    // No storage: this page still knows, only a reload would not.
  }
}

function forgetNote(owner: string): void {
  try {
    sessionStorage.removeItem(slot(owner));
  } catch {
    // No storage: nothing was kept.
  }
}

/** The transaction this tab noted before it was loaded again: its outcome is not known. Nothing when the note is none of ours. */
function fromNote(owner: string): SwapRecord | undefined {
  try {
    const note = JSON.parse(sessionStorage.getItem(slot(owner)) ?? 'null') as Record<string, unknown> | null;
    if (!note || typeof note.hash !== 'string' || !/^[0-9a-f]{64}$/.test(note.hash)) return undefined;
    const tokens = swapTokens(swapConfig().networkPassphrase);
    const token = (id: unknown) => tokens.find((t) => t.id === id);
    const [line, from, to] = [token(note.token), token(note.from), token(note.to)];
    const error = new SwapError('pending', note.hash, undefined, typeof note.validUntil === 'number' ? note.validUntil : undefined);
    if (note.kind === 'line' && line) return { purpose: { kind: 'line', token: line }, error };
    if (note.kind !== 'swap' || !from || !to) return undefined;
    return { purpose: { kind: 'swap', from, to, amountIn: BigInt(String(note.amountIn)), amountOutMin: BigInt(String(note.amountOutMin)) }, error };
  } catch {
    return undefined;
  }
}

export function accountState(owner: string): AccountState {
  if (!owner) return NOTHING;
  let state = accounts.get(owner);
  if (!state) {
    state = { last: fromNote(owner), changedAt: 0 };
    accounts.set(owner, state);
  }
  return state;
}

/** True from the press until the outcome is known: nothing else may be signed for this account meanwhile. */
export const isOpen = (last: SwapRecord | undefined): boolean => !!last?.stage || last?.error?.kind === 'pending';

/** Replaces what is known of the account's last action; undefined forgets it. */
export function setLast(owner: string, last: SwapRecord | undefined): void {
  const { changedAt } = accountState(owner);
  accounts.set(owner, { last, changedAt: Math.max(changedAt, last?.result?.ledger ?? 0) });
  if (!isOpen(last)) forgetNote(owner);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useAccountState = (owner: string): AccountState => useSyncExternalStore(subscribe, () => accountState(owner));

/** What a reload does to this module: only the notes in sessionStorage are left. For tests. */
export function dropMemory(): void {
  accounts.clear();
}
