import { expect } from '@playwright/test';
import { Asset, Horizon, Keypair, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { stopLive, submitGuarded } from './ledger-guard';
import type { Rig } from './rig';

export const STROOPS_PER_XLM = 10_000_000n;
export const xlm = (whole: number) => BigInt(whole) * STROOPS_PER_XLM;

export function toStroops(amount: string): bigint {
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole) * STROOPS_PER_XLM + BigInt(fraction.padEnd(7, '0'));
}

let lastRead = 0;
/**
 * One Horizon read; 404 is null. Testnet: at most 2 a second from this process, and the first HTTP 429 ends the run: it
 * is not asked again, and the live session is stopped. An HTTP 5xx there is asked again twice, after 3 and 6 seconds: it is a
 * question, and a run that has paid already is not given up for one bad answer. Elsewhere HTTP 429 means "unknown", never a failure on its own:
 * wait (Retry-After, or longer each time) and read again. (The simulator refuses only submissions so.)
 */
export async function horizonJson<T>(rig: Rig, path: string): Promise<T | null> {
  for (let attempt = 1; ; attempt += 1) {
    if (rig.mode === 'testnet') {
      const turn = Math.max(Date.now(), lastRead + 500);
      lastRead = turn; // taken before the wait, so reads asked for together do not share a turn
      await new Promise((done) => setTimeout(done, turn - Date.now()));
    }
    const res = await fetch(`${rig.horizon}${path}`, { headers: { accept: 'application/json' } });
    if (res.status === 404) return null;
    if (res.ok) return (await res.json()) as T;
    if (res.status === 429 && rig.mode === 'testnet') stopLive(rig, `Horizon answered a test's read with HTTP 429 (${path.split('?')[0].split('/')[1]})`, { ledger: true });
    if (rig.mode === 'testnet' && res.status >= 500 && attempt < 3) {
      await new Promise((done) => setTimeout(done, attempt * 3000));
      continue;
    }
    if (res.status !== 429 || attempt === 8 || rig.mode === 'testnet') throw new Error(`Horizon answered HTTP ${res.status} for ${path.split('?')[0]}`);
    const after = Number(res.headers.get('retry-after')) || attempt * 3;
    console.log(`[horizon] HTTP 429 for ${path.split('?')[0]}: reading again in ${after} s`);
    await new Promise((done) => setTimeout(done, after * 1000));
  }
}

/** Creates an account with 10,000 test XLM on the simulated ledger (sim mode only). */
export async function friendbot(rig: Rig, accountId: string): Promise<void> {
  if (rig.mode !== 'sim') throw new Error('no test makes or funds a wallet on Testnet: sim mode only');
  const res = await fetch(`${rig.horizon}/friendbot?addr=${accountId}`);
  if (!res.ok) throw new Error(`simulated Friendbot answered HTTP ${res.status}`);
}

/** Native balance in stroops, or null when the account does not exist. */
export async function balance(rig: Rig, accountId: string): Promise<bigint | null> {
  const account = await horizonJson<{ balances: Array<{ asset_type: string; balance: string }> }>(rig, `/accounts/${accountId}`);
  if (!account) return null;
  const native = account.balances.find((b) => b.asset_type === 'native');
  return native ? toStroops(native.balance) : 0n;
}

/** Signs and submits one XLM payment with a text memo, the way a host funds an event from another app. */
export async function payWithMemo(rig: Rig, from: Keypair, destination: string, amountXlm: string, memo: string): Promise<string> {
  const server = new Horizon.Server(rig.horizon, { allowHttp: rig.mode === 'sim' });
  const account = await server.loadAccount(from.publicKey());
  const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: rig.networkPassphrase })
    .addOperation(Operation.payment({ destination, asset: Asset.native(), amount: amountXlm }))
    .addMemo(Memo.text(memo))
    .setTimeout(60)
    .build();
  tx.sign(from);
  return submitGuarded(rig, server, tx, { signer: from });
}

/** One operation as Horizon reports it; `amount` is the payment amount or the starting balance, in stroops. */
export interface LedgerOp {
  type: string;
  source: string;
  destination: string;
  amount: bigint;
  native: boolean;
}

export interface LedgerTx {
  hash: string;
  successful: boolean;
  ledger: number;
  source: string;
  memoType: string;
  memo: string | null;
  operations: LedgerOp[];
}

interface HorizonOp {
  type: string;
  source_account: string;
  to?: string;
  account?: string;
  amount?: string;
  starting_balance?: string;
  asset_type?: string;
}

/** A transaction and its operations from Horizon, or null while Horizon does not know it. */
export async function readTransaction(rig: Rig, hash: string): Promise<LedgerTx | null> {
  const tx = await horizonJson<{ successful: boolean; ledger: number; source_account: string; memo_type: string; memo?: string }>(rig, `/transactions/${hash}`);
  if (!tx) return null;
  const ops = await horizonJson<{ _embedded: { records: HorizonOp[] } }>(rig, `/transactions/${hash}/operations?limit=10`);
  return {
    hash,
    successful: tx.successful,
    ledger: Number(tx.ledger),
    source: tx.source_account,
    memoType: tx.memo_type,
    memo: tx.memo ?? null,
    operations: (ops?._embedded.records ?? []).map((op) => ({
      type: op.type,
      source: op.source_account,
      destination: op.to ?? op.account ?? '',
      amount: toStroops(op.amount ?? op.starting_balance ?? '0'),
      // create_account always moves native XLM; a payment says so in asset_type.
      native: op.type === 'create_account' || op.asset_type === 'native',
    })),
  };
}

/** Waits until Horizon has the transaction and its operations, which it may show a moment later (a deposit is checked only once it is on the ledger). */
export async function waitForTransaction(rig: Rig, hash: string, timeoutMs = 60_000): Promise<LedgerTx> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const tx = await readTransaction(rig, hash);
    if (tx && (tx.operations.length || !tx.successful)) return tx;
    if (Date.now() > deadline) throw new Error(`transaction ${hash} not on Horizon after ${timeoutMs / 1000}s`);
    await new Promise((done) => setTimeout(done, 1000));
  }
}

/** How long a view of the ledger that is not complete yet is read again. */
export const SETTLE_MS = process.env.RIG_MODE === 'testnet' ? 120_000 : 60_000;

/**
 * Waits until the account holds exactly this much. Less (or no account yet) may still be on its way and is read again
 * until the time is up; more is money that nobody sent on purpose, and fails at once.
 */
export async function expectArrived(rig: Rig, accountId: string, want: bigint, what = 'the wallet holds what it was sent'): Promise<void> {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const now = await balance(rig, accountId);
    if (now === want) return;
    if ((now ?? 0n) > want || Date.now() > deadline) expect(now, what).toBe(want);
    await new Promise((done) => setTimeout(done, 1500));
  }
}

/**
 * Waits until the account is down by this payment and its fee, and returns what it spent. Nothing or too little spent
 * may be a view from before the payment and is read again; a second payment's worth fails at once.
 */
export async function expectSpent(rig: Rig, accountId: string, before: bigint, amount: bigint, what = 'one payment and its fee'): Promise<bigint> {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const now = await balance(rig, accountId);
    const spent = before - (now ?? before);
    if (spent >= amount && spent < amount + STROOPS_PER_XLM) return spent;
    if (spent >= amount || Date.now() > deadline) expect(spent, what).toBe(amount);
    await new Promise((done) => setTimeout(done, 1500));
  }
}

/** A successful transaction from `source` with exactly one native operation of `type` paying `amount` to `destination`. */
export async function expectOnLedger(
  rig: Rig,
  hash: string,
  want: { type: 'payment' | 'create_account'; source: string; destination: string; amount: bigint; memo?: string },
): Promise<LedgerTx> {
  const tx = await waitForTransaction(rig, hash);
  expect(tx.successful, `${hash} successful`).toBe(true);
  expect(tx.source).toBe(want.source);
  if (want.memo !== undefined) expect([tx.memoType, tx.memo]).toEqual(['text', want.memo]);
  expect(tx.operations).toEqual([{ type: want.type, source: want.source, destination: want.destination, amount: want.amount, native: true }]);
  return tx;
}
