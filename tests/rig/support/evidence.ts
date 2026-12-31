import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { publishEvidence, publishRequested } from '../../../scripts/rig/lib/evidence.mjs';
import type { LedgerTx } from './ledger';

export const EVIDENCE_PATH = resolve('test-results/rig-testnet.json');
export const STANDARD_EVIDENCE_PATH = resolve('test-results/rig-testnet-standard.json');
export const FRONT_DOOR_EVIDENCE_PATH = resolve('test-results/rig-testnet-front-door.json');
const explorerTx = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
const xlmText = (stroops: bigint) => `${Number(stroops) / 1e7} XLM`;

/** One transaction as recorded in the evidence file: public facts only. */
export function evidenceTx(label: string, tx: LedgerTx) {
  // One line holds one operation: a second one could be a second payment that nobody sees here.
  if (tx.operations.length !== 1) throw new Error(`${tx.hash} holds ${tx.operations.length} operations; every transaction listed as evidence holds exactly one`);
  const [op] = tx.operations;
  return {
    label,
    hash: tx.hash,
    ledger: tx.ledger,
    source: tx.source,
    operation: op.type,
    destination: op.destination,
    amount: xlmText(op.amount),
    memo: tx.memo,
    explorer: explorerTx(tx.hash),
  };
}

/**
 * Writes a Testnet evidence file (test-results/rig-testnet.json by default) for
 * the README and reviewers. It holds public keys, hashes, ledgers, amounts and
 * timings only: never a secret, a mail body or a claim link.
 */
export function writeTestnetEvidence(record: Record<string, unknown>, path = EVIDENCE_PATH): void {
  mkdirSync(dirname(path), { recursive: true });
  const json = JSON.stringify(record, (_, value) => (typeof value === 'bigint' ? String(value) : value), 2) + '\n';
  // RIG_PUBLISH_EVIDENCE=1: also a sanitized copy under docs/evidence/, which is committed.
  if (publishRequested()) publishEvidence(basename(path), JSON.parse(json));
  writeFileSync(path, json);
}
