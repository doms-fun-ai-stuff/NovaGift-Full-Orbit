#!/usr/bin/env node
// Run before deploying the unique payout hash index to an existing simulation database.
// node scripts/rehearsal/payout-hash-preflight.mjs --mode sim --settings rig
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { StrKey } from '@stellar/stellar-sdk';
import { withPrisma } from '../rig/lib/db.mjs';
import { settingsForAudit } from './beneficiary-audit.mjs';

const field = (value, pattern) => typeof value === 'string' && pattern.test(value) ? value : null;

/** Mirror the partial index exactly, including empty strings, failed and confirmed rows. */
export function duplicatePayouts(rows) {
  const groups = new Map();
  for (const { id, type, txHash, confirmedAt, failedAt, submittedAt, payload } of rows) {
    if (type !== 'QR_PAYOUT' || txHash == null) continue;
    if (!groups.has(txHash)) groups.set(txHash, []);
    const recipient = payload?.recipient;
    groups.get(txHash).push({
      id: field(id, /^[a-zA-Z0-9_-]{1,48}$/),
      state: confirmedAt ? (failedAt ? 'confirmed-and-failed' : 'confirmed') : failedAt ? 'failed' : submittedAt ? 'submitted' : 'queued',
      amount: field(payload?.amount, /^\d+(\.\d{1,7})?$/),
      amountAtomic: field(payload?.amountAtomic, /^\d+$/),
      recipient: typeof recipient === 'string' && StrKey.isValidEd25519PublicKey(recipient) ? recipient : null,
    });
  }
  // Only the group membership is needed. A damaged hash column can contain arbitrary text.
  return [...groups.values()].filter(group => group.length > 1);
}

export async function runPreflight({ databaseUrl }, connect = withPrisma) {
  return connect(databaseUrl, db => db.$transaction(async tx => {
    const [mode] = await tx.$queryRaw`SHOW transaction_read_only`;
    if (mode?.transaction_read_only !== 'on') throw new Error('read-only-required');
    const groups = duplicatePayouts(await tx.outbox.findMany({
      where: { type: 'QR_PAYOUT', txHash: { not: null } },
      select: { id: true, type: true, txHash: true, confirmedAt: true, failedAt: true, submittedAt: true, payload: true },
      orderBy: { id: 'asc' },
    }));
    return { exitCode: groups.length ? 1 : 0, groups };
  }, { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 30_000 }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const string = { type: 'string' };
    const { values } = parseArgs({ options: { mode: string, settings: string, 'db-host': string } });
    const { groups, exitCode } = await runPreflight(settingsForAudit(values));
    console.log((exitCode ? 'FAIL' : 'PASS') + '  duplicate-payout-hashes  ' + groups.length);
    for (const group of groups) console.log(JSON.stringify(group));
    process.exitCode = exitCode;
  } catch {
    console.error('FAIL  preflight-unavailable');
    process.exitCode = 1;
  }
}
