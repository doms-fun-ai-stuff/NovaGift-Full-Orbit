import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRunEvidence, readRunEvidence, updateRunEvidence } from '../../../scripts/rehearsal/lib/run-evidence.mjs';
import type { Rig } from './rig';
import { horizonRead, latestLedger, readTx, settledView } from './rehearsal-kit';

/**
 * The run-evidence file the wallet tester's audit reads (scripts/rehearsal/audit.mjs),
 * written through scripts/rehearsal/lib/run-evidence.mjs. REHEARSAL_EVIDENCE names
 * one file per run: the first spec creates it, the next ones add to it (on Testnet
 * the specs share the host, and the audit fails on any transaction of a run-owned
 * account it does not find listed). Unset: nothing is written. Public data only:
 * public keys, hashes, ledgers, amounts and fees in stroops, event memos.
 * Run-owned accounts are the people's wallets; the shared distribution account is
 * not run-owned (other events use it), so its own history is not audited here.
 */

type Kind = 'gift-funding' | 'gift-payout' | 'friendbot' | 'refund';
interface Gift {
  id: string;
  label: string;
  amountStroops: bigint;
  /** The one wallet that may be paid; the audit fails a payout to anyone else. */
  recipient?: string;
  /** 0 for a gift that must never be paid (a refused attempt, a ticket left unclaimed on purpose); the audit's default is 1. */
  expectedPayouts?: 0 | 1;
  /** People whose attempts on this gift must have been refused (they never appear as a payout). */
  refusedClaimants?: string[];
}

export interface Recorder {
  /** The ledger this spec started from (also the floor for its own ledger reads). */
  readonly sinceLedger: number;
  tx(hash: string, entry: { label: string; kind: Kind; giftId?: string }): Promise<void>;
  gift(gift: Gift): void;
  /** Extra public facts, for example a ticket that is opened but deliberately never claimed. */
  fact(field: string, value: unknown): void;
  finish(): Promise<void>;
}

const MINUTE = 60_000;
/** "3.0000000" XLM as a stroop string, without floating point. */
const stroops = (amount: string | undefined) => {
  const [whole, fraction = ''] = String(amount ?? '0').split('.');
  return (BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, '0'))).toString();
};

async function onLedger(rig: Rig, hash: string) {
  const deadline = Date.now() + 2 * MINUTE;
  for (;;) {
    const read = await readTx(rig, hash);
    if (read && (read.ops.length || !read.tx.successful)) return read; // its operations may be shown a moment later
    if (Date.now() > deadline) throw new Error(`${hash} is not on the ledger with its operations after 2 minutes`);
    await new Promise((done) => setTimeout(done, 2000));
  }
}

/** Transactions of `account` after `sinceLedger`, oldest first (hash and ledger). */
async function historySince(rig: Rig, account: string, sinceLedger: number) {
  const page = await horizonRead<{ _embedded: { records: Array<{ hash: string; ledger: number }> } }>(rig, `/accounts/${account}/transactions?order=desc&limit=200`);
  return (page?._embedded.records ?? []).filter((r) => Number(r.ledger) > sinceLedger).reverse();
}

export async function openRunEvidence(rig: Rig, spec: string, accounts: Record<string, string>): Promise<Recorder> {
  const raw = process.env.REHEARSAL_EVIDENCE;
  if (!raw) {
    return { sinceLedger: await latestLedger(rig), tx: async () => {}, gift: () => {}, fact: () => {}, finish: async () => {} };
  }
  // The start of this spec: what its accounts hold once whatever an earlier spec paid them has arrived.
  const { ledger: sinceLedger, balances: atStart } = await settledView(rig, Object.values(accounts));
  const path = resolve(raw);
  const pending: Array<(record: Record<string, any>) => void> = [];
  if (!existsSync(path)) {
    createRunEvidence(path, {
      runId: `rehearsal-browser-${new Date().toISOString().replace(/[:.]/g, '-')}`,
      label: `browser persona rehearsal (${rig.mode})`,
      mode: rig.mode,
      network: rig.networkPassphrase,
      horizonUrl: rig.horizon,
      startLedger: sinceLedger,
      specs: [],
    });
  }
  const startLedger = Number(readRunEvidence(path).startLedger);
  // Each account's starting balance, unless an earlier spec of this run already recorded it.
  const starts: Record<string, string | null> = {};
  const friendbotEntries: Array<Record<string, unknown>> = [];
  const known = readRunEvidence(path).balancesStart as Record<string, string | null>;
  for (const key of new Set(Object.values(accounts))) {
    if (key in known) continue;
    const earlier = await historySince(rig, key, startLedger);
    if (!earlier.length) {
      starts[key] = atStart[key] === null ? null : String(atStart[key]);
      continue;
    }
    // Created after the run began (a simulated Friendbot account for a later spec): list its creation.
    starts[key] = null;
    for (const { hash } of earlier) {
      const { tx, ops } = await onLedger(rig, hash);
      const index = ops.findIndex((op) => op.type === 'create_account' && op.account === key);
      if (index < 0) continue; // anything else is left for the audit to flag
      const op = ops[index];
      friendbotEntries.push({
        label: `${spec}: Friendbot creates ${Object.entries(accounts).find(([, k]) => k === key)![0]}`,
        kind: 'friendbot', hash: tx.hash, status: tx.successful ? 'confirmed' : 'failed', ledger: Number(tx.ledger),
        source: op.funder, destination: key, operation: op.type, amountStroops: stroops(op.starting_balance),
        feeCharged: String(tx.fee_charged), opIndex: index, signedByRunner: false, spec,
      });
    }
  }
  updateRunEvidence(path, (record: Record<string, any>) => {
    record.specs.push(spec);
    for (const [role, key] of Object.entries(accounts)) record.accounts[`${spec}.${role}`] = key;
    Object.assign(record.balancesStart, starts);
    for (const entry of friendbotEntries) if (!record.transactions.some((t: { hash: string }) => t.hash === entry.hash)) record.transactions.push(entry);
  });

  return {
    sinceLedger,
    async tx(hash, { label, kind, giftId }) {
      const { tx, ops } = await onLedger(rig, hash);
      // A second operation could be a second payment, which one line of this file would hide.
      if (ops.length !== 1) throw new Error(`${hash} holds ${ops.length} operations; every transaction of this run holds exactly one`);
      const index = 0;
      const [op] = ops;
      const payer = op.from ?? op.funder ?? op.source_account;
      updateRunEvidence(path, (record: Record<string, any>) => {
        if (record.transactions.some((t: { hash: string }) => t.hash === hash)) return;
        record.transactions.push({
          label: `${spec}: ${label}`, kind, hash, status: tx.successful ? 'confirmed' : 'failed', ledger: Number(tx.ledger),
          source: tx.source_account, destination: op.to ?? op.account, operation: op.type,
          amountStroops: stroops(op.type === 'create_account' ? op.starting_balance : op.amount),
          feeCharged: String(tx.fee_charged), opIndex: index, ...(payer !== tx.source_account ? { opSource: payer } : {}),
          ...(tx.memo_type === 'text' ? { memo: tx.memo } : {}), ...(giftId ? { giftId } : {}), signedByRunner: false, spec,
        });
      });
    },
    gift(gift) {
      updateRunEvidence(path, (record: Record<string, any>) => {
        if (record.gifts.some((g: { id: string }) => g.id === gift.id)) return;
        record.gifts.push({ ...gift, amountStroops: gift.amountStroops.toString(), spec });
      });
    },
    fact(field, value) {
      pending.push((record) => {
        record.facts = record.facts ?? {};
        record.facts[`${spec}.${field}`] = value;
      });
      updateRunEvidence(path, (record: Record<string, any>) => pending.splice(0).forEach((apply) => apply(record)));
    },
    async finish() {
      const { balances } = await settledView(rig, Object.values(accounts));
      const ends = Object.fromEntries(Object.entries(balances).map(([key, now]) => [key, now === null ? null : String(now)]));
      updateRunEvidence(path, (record: Record<string, any>) => {
        record.balancesEnd = { ...(record.balancesEnd ?? {}), ...ends };
        record.finishedAt = new Date().toISOString();
      });
    },
  };
}
