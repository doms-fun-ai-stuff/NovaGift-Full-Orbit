// The live session as a whole: a snapshot of every run-owned account taken
// before the first transaction, and the merge of several evidence files (the
// runner's runs, the judged journeys, the persona run) into one list the audit
// reconciles against that snapshot.
import { StrKey } from '@stellar/stellar-sdk';
import { toStroops } from '../../rig/lib/horizon.mjs';
import { labelAccounts } from './account-labels.mjs';
import { latestLedger } from './ledger-read.mjs';

/** "name=G..." values from --account. */
export function parseAccountArgs(values = []) {
  const out = {};
  for (const value of values) {
    const at = value.indexOf('=');
    const name = value.slice(0, at);
    const key = value.slice(at + 1);
    if (at < 1 || !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(name) || !StrKey.isValidEd25519PublicKey(key)) throw new Error(`--account ${value}: use NAME=G... with a public key`);
    if (out[name] && out[name] !== key) throw new Error(`--account ${name} given twice with different keys`);
    out[name] = key;
  }
  return out;
}

function accountFacts(publicKey, body) {
  const trustlines = {};
  for (const b of body.balances ?? []) if (b.asset_type !== 'native') trustlines[`${b.asset_code}:${b.asset_issuer}`] = toStroops(b.balance).toString();
  return {
    publicKey,
    exists: true,
    balanceStroops: toStroops(body.balances.find((b) => b.asset_type === 'native').balance).toString(),
    sequence: String(body.sequence),
    subentries: body.subentry_count ?? 0,
    lastModifiedLedger: body.last_modified_ledger,
    trustlines,
  };
}

/**
 * Reads every account once at the current ledger. Refuses if any account changed
 * after that ledger while it was being read (something is already running).
 */
export async function takeSnapshot(client, accounts, { mode, networkPassphrase }) {
  const ledger = await latestLedger(client);
  const out = {};
  for (const [name, publicKey] of Object.entries(accounts)) {
    const { status, body } = await client.get(`/accounts/${publicKey}`);
    if (status === 404) out[name] = { publicKey, exists: false };
    else if (status === 200) out[name] = accountFacts(publicKey, body);
    else throw new Error(`account ${name} could not be read (HTTP ${status})`);
    if (out[name].exists && Number(out[name].lastModifiedLedger) > ledger.sequence) {
      throw new Error(`${name} changed in ledger ${out[name].lastModifiedLedger}, after the snapshot ledger ${ledger.sequence}: something is already moving money; take the snapshot again when it is quiet`);
    }
  }
  return {
    version: 1,
    kind: 'novagift-rehearsal-snapshot',
    takenAt: new Date().toISOString(),
    mode,
    networkPassphrase,
    horizonUrl: client.baseUrl,
    ledger: { sequence: ledger.sequence, closedAt: ledger.closedAt, baseReserveStroops: ledger.baseReserveStroops.toString() },
    accounts: out,
  };
}

/**
 * Every fact an entry can record about its transaction. Two records of one hash
 * must agree on every fact both give; a fact only one of them gives is kept, so
 * the audit checks it against the ledger whichever file is read first.
 */
export const ENTRY_FACTS = Object.freeze(['kind', 'giftId', 'source', 'destination', 'operation', 'asset', 'amountStroops', 'destMinStroops', 'deliveredStroops', 'memo', 'status', 'ledger', 'feeCharged', 'opIndex', 'opSource', 'transactionSource', 'feePayer', 'signedByRunner', 'maxFee']);

const COUNTS = new Set(['ledger', 'amountStroops', 'destMinStroops', 'deliveredStroops', 'feeCharged', 'opIndex', 'maxFee']);

/**
 * Whether two given values of one fact are the same, by type: null (memo: null,
 * no memo) equals only null, never the text "null"; a count equals its decimal
 * text (ledger 6344237 and "6344237"); anything else must match in type and value.
 */
export function sameFact(fact, a, b) {
  if (a === null || b === null) return a === b;
  if (COUNTS.has(fact)) return /^\d+$/.test(String(a)) && String(a) === String(b);
  return typeof a === typeof b && a === b;
}

/** The facts on which two records of one transaction disagree: [{ fact, a, b }]. null counts as given (memo: null means no memo). */
export function conflictingFacts(a, b) {
  return ENTRY_FACTS.filter((k) => a[k] !== undefined && b[k] !== undefined && !sameFact(k, a[k], b[k])).map((fact) => ({ fact, a: a[fact], b: b[fact] }));
}

/**
 * Merges evidence records ([{ name, record }], run-evidence shape) with an
 * optional snapshot. Starting balances come from the snapshot; without one, from
 * the evidence. With a snapshot, an account it does not list is taken as new in
 * this session (the audit checks it had no activity before the snapshot); a
 * starting balance an evidence file records for it is a later reading, taken
 * after the account was created, so it is not used as the session's start (it
 * would count the creation twice).
 */
export function mergeSession({ snapshot = null, evidences }) {
  const problems = [];
  const names = new Map();
  const addName = (key, name) => {
    if (!names.has(key)) names.set(key, []);
    if (!names.get(key).includes(name)) names.get(key).push(name);
  };
  if (snapshot) for (const [name, a] of Object.entries(snapshot.accounts)) addName(a.publicKey, name);
  for (const { record } of evidences) for (const [role, key] of Object.entries(record.accounts ?? {})) addName(key, role);

  const start = new Map();
  const trustStart = new Map();
  const startSequence = new Map();
  const assumedNew = new Set();
  const notInSnapshot = new Set();
  const snapByKey = new Map(Object.values(snapshot?.accounts ?? {}).map((a) => [a.publicKey, a]));
  for (const key of names.keys()) {
    const snap = snapByKey.get(key);
    if (snap) {
      start.set(key, snap.exists ? snap.balanceStroops : null);
      trustStart.set(key, snap.trustlines ?? {});
      if (snap.exists) startSequence.set(key, snap.sequence);
      continue;
    }
    if (snapshot) {
      notInSnapshot.add(key);
      start.set(key, null);
      assumedNew.add(key);
      continue;
    }
    const fromEvidence = evidences.map((e) => e.record.balancesStart?.[key]).find((v) => v !== undefined);
    if (fromEvidence !== undefined) start.set(key, fromEvidence);
  }

  const starts = evidences.map((e) => e.record.startLedger).filter((v) => v !== undefined);
  const startLedger = snapshot ? snapshot.ledger.sequence : starts.length ? Math.min(...starts) : 0;

  const transactions = [];
  const byHash = new Map();
  for (const { name, record } of evidences) {
    for (const t of record.transactions ?? []) {
      const known = byHash.get(t.hash);
      if (!known) {
        const entry = { ...t, file: name };
        byHash.set(t.hash, entry);
        transactions.push(entry);
      } else {
        const conflicts = conflictingFacts(known, t);
        if (conflicts.length) problems.push(`${t.hash.slice(0, 12)}... is listed in ${known.file} and ${name} with different facts: ${conflicts.map((c) => `${c.fact} ${c.a} / ${c.b}`).join(', ')}`);
        for (const k of ENTRY_FACTS) if (known[k] === undefined && t[k] !== undefined) known[k] = t[k];
        known.file = `${known.file}, ${name}`;
      }
    }
  }
  const gifts = [];
  const giftById = new Map();
  for (const { name, record } of evidences) {
    for (const g of record.gifts ?? []) {
      const known = giftById.get(g.id);
      if (!known) {
        giftById.set(g.id, { ...g, file: name });
        gifts.push(giftById.get(g.id));
      } else {
        const differs = [];
        if (String(known.amountStroops) !== String(g.amountStroops)) differs.push(`amount ${known.amountStroops} / ${g.amountStroops}`);
        if ((known.recipient ?? null) !== (g.recipient ?? null)) differs.push(`recipient ${known.recipient ?? 'none'} / ${g.recipient ?? 'none'}`);
        // A gift with no expectedPayouts must be paid once (the audit's default).
        if ((known.expectedPayouts ?? 1) !== (g.expectedPayouts ?? 1)) differs.push(`expected payouts ${known.expectedPayouts ?? 1} / ${g.expectedPayouts ?? 1}`);
        if (differs.length) problems.push(`gift ${g.id} is listed in ${known.file} and ${name} with different facts: ${differs.join(', ')}`);
      }
    }
  }
  // USDC only, and only as a recorded USDC payout or usdcAssets list names it: a listed trustline never makes its own asset acceptable.
  const isUsdc = (asset) => /^USDC:G[A-Z2-7]{55}$/.test(asset ?? '');
  const usdcAssets = new Set(evidences.flatMap((e) => e.record.usdcAssets ?? []).filter(isUsdc));
  for (const t of transactions) if (t.operation === 'path_payment_strict_send' && isUsdc(t.asset)) usdcAssets.add(t.asset);

  return {
    accounts: names,
    // One unambiguous label per account, and every other name each file gives it.
    labels: labelAccounts({ snapshot, evidences }),
    notInSnapshot,
    start,
    trustStart,
    startSequence,
    assumedNew,
    startLedger,
    transactions,
    gifts,
    usdcAssets,
    horizonUrls: new Set([snapshot?.horizonUrl, ...evidences.map((e) => e.record.horizonUrl)].filter(Boolean)),
    modes: new Set([snapshot?.mode, ...evidences.map((e) => e.record.mode)].filter(Boolean)),
    problems,
    single: !snapshot && evidences.length === 1 ? evidences[0].record : null,
  };
}
