// Supplements: documents an audit writes after the run, from the ledger, to
// fill what the run's own evidence did not record. Each is marked
// `writtenAfterRun` (when, by what, from which reads), so nobody mistakes it
// for evidence the run wrote. Two kinds:
//   setup       the setup the audit found on the ledger (an account created by
//               Friendbot, its own USDC trustline) that no evidence file lists,
//               with the accounts it belongs to and their balances. Run-evidence
//               shape, so the audit can read it back as evidence.
//   snapshot    every account of the session the snapshot does not hold, with
//               the ledger proof that it had no account at the snapshot ledger.
// Built only from an audit report (audit.mjs), so they say nothing the audit's
// own Horizon reads did not show. No secrets: assertPublishable refuses anything
// that looks like one.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { assertPublishable } from './run-evidence.mjs';
import { mergeSession } from './session.mjs';

const SETUP_NOTE = 'Written after the run from the ledger. The run\'s own evidence files did not list these transactions; the audit found them in the accounts\' ledger history and accepted them only as setup (an account created by an outside funder, Friendbot; an account adding its own USDC trustline). Nothing here changes an amount, a hash or a result.';
const SNAPSHOT_NOTE = 'Written after the run from the ledger. The snapshot was taken before the first transaction and holds only the accounts named then; these accounts were created during the session, or never. Each proof comes from the account\'s whole ledger history as Horizon returned it to the audit.';
export const PROOF_RULE = 'An account that existed at the snapshot ledger was created at or before that ledger, and its creation is in its ledger history. Each account here has either no history at all (Horizon answers 404) or a whole history whose first successful transaction is its own creation, in a ledger after the snapshot ledger; when it exists now, its sequence number starts at that creation ledger (Stellar sets it to the creation ledger times 2^32).';

const rowOf = (report, key) => report.accounts.find((a) => a.publicKey === key);

/** The supplement of setup found on the ledger, or null when the audit found none. */
export function buildSetupSupplement({ report, snapshot = null, evidences = [], auditReport, writtenAt = new Date().toISOString() }) {
  const found = report.discovered ?? [];
  if (!found.length) return null;
  const session = mergeSession({ snapshot, evidences });
  const keys = [...new Set(found.map((e) => e.account))];
  const label = (key) => rowOf(report, key)?.name ?? key;
  const pick = (fn) => Object.fromEntries(keys.filter((k) => rowOf(report, k)).map((k) => [k, fn(rowOf(report, k))]));
  return {
    version: 1,
    kind: 'novagift-rehearsal-run',
    supplement: 'setup found on the ledger',
    writtenAfterRun: { at: writtenAt, by: 'scripts/rehearsal/audit.mjs --setup-supplement', from: `the audit's read-only Horizon reads (${report.horizon})`, auditReport, note: SETUP_NOTE },
    runId: `supplement-setup-${writtenAt.slice(0, 10)}`,
    label: 'setup found on the ledger by the audit (written after the run, from the ledger)',
    mode: [...session.modes][0] ?? null,
    networkPassphrase: snapshot?.networkPassphrase ?? evidences.map((e) => e.record.networkPassphrase).find(Boolean) ?? null,
    horizonUrl: report.horizon,
    startLedger: report.startLedger,
    accounts: Object.fromEntries(keys.map((k) => [label(k), k])),
    balancesStart: pick((a) => a.start),
    balancesEnd: pick((a) => a.actual),
    trustlinesStart: pick((a) => Object.fromEntries(a.trustlines.map((l) => [l.asset, l.start]))),
    trustlinesEnd: pick((a) => Object.fromEntries(a.trustlines.map((l) => [l.asset, l.actual]))),
    startProofs: pick((a) => a.startProof ?? null),
    transactions: found.map((e) => ({
      label: e.label,
      kind: e.kind,
      hash: e.hash,
      status: e.status,
      ledger: e.ledger,
      source: e.source,
      destination: e.destination,
      operation: e.operation,
      asset: e.asset,
      amountStroops: e.amountStroops,
      memo: e.memo ?? null,
      feeCharged: e.feeCharged,
      opIndex: 0,
      transactionSource: e.transactionSource,
      feePayer: e.feePayer,
    })),
    gifts: [],
    alsoListedElsewhere: session.transactions
      .filter((t) => keys.includes(t.source) || keys.includes(t.destination))
      .map((t) => ({ label: t.label, hash: t.hash, file: t.file, account: label(keys.includes(t.destination) ? t.destination : t.source) })),
  };
}

/** Every account the snapshot does not hold, with the proof it had no account at the snapshot ledger. */
export function buildSnapshotSupplement({ report, snapshot, snapshotName = 'snapshot.json', auditReport, writtenAt = new Date().toISOString() }) {
  if (!snapshot) throw new Error('a snapshot supplement needs the snapshot');
  const inSnapshot = new Set(Object.values(snapshot.accounts).map((a) => a.publicKey));
  const accounts = {};
  for (const a of report.accounts.filter((row) => !inSnapshot.has(row.publicKey))) {
    const proof = a.startProof;
    accounts[a.name] = {
      publicKey: a.publicKey,
      alsoCalled: (a.alsoCalled ?? []).filter((alias) => alias.name !== a.name),
      atSnapshotLedger: a.start === null ? 'no account' : `${a.start} stroops (from the evidence; not proved here)`,
      proof: proof
        ? {
            kind: proof.kind,
            text: proof.text,
            ...(proof.kind === 'created-in-session'
              ? { creationHash: proof.creationHash, creationLedger: proof.creationLedger, createdBy: proof.funderText ?? proof.funder, startingBalanceStroops: proof.startingBalanceStroops, sequenceNow: proof.sequenceNow, sequenceStartsAtLedger: proof.sequenceLedger }
              : { horizonHistoryStatus: proof.historyStatus }),
          }
        : null,
      now: { exists: a.actual !== null, balanceStroops: a.actual, sequence: a.sequence ?? null, trustlines: Object.fromEntries(a.trustlines.map((l) => [l.asset, l.actual])) },
    };
  }
  return {
    version: 1,
    kind: 'novagift-rehearsal-snapshot-supplement',
    supplements: snapshotName,
    writtenAfterRun: { at: writtenAt, by: 'scripts/rehearsal/audit.mjs --snapshot-supplement', from: `the audit's read-only Horizon reads (${report.horizon})`, auditReport, note: SNAPSHOT_NOTE },
    mode: snapshot.mode,
    networkPassphrase: snapshot.networkPassphrase,
    horizonUrl: report.horizon,
    snapshotLedger: snapshot.ledger.sequence,
    inSnapshot: Object.keys(snapshot.accounts),
    proofRule: PROOF_RULE,
    accounts,
  };
}

/** Writes a supplement once (never over a file), publishable and readable by all. */
export function writeSupplement(path, record) {
  if (existsSync(path)) throw new Error(`${path} already exists; a supplement is never overwritten`);
  assertPublishable(record);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o644 });
  return path;
}
