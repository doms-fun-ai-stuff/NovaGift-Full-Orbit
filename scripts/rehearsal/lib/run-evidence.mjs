// One rehearsal run's evidence file: public keys, hashes, ledgers, amounts and
// fees only. The transaction runner writes each entry before it submits
// (status "signed") and updates it once the ledger has answered, so a crash
// leaves a record to reconcile instead of a silent gap. Signed envelopes are
// never written. Every write is refused if anything in it looks like a secret.
// audit.mjs checks every entry against Horizon; the persona specs write their
// own file through this module (createRunEvidence, then addEntry / addGift).
//
// The file: { version: 1, kind: 'novagift-rehearsal-run', runId, label, mode
// ('sim' | 'testnet'), networkPassphrase, horizonUrl, startLedger?,
// accounts: { role: G... }, balancesStart?: { G...: stroops | null },
// transactions: [entry], gifts: [gift], usdcAssets?: ['USDC:G...'] }.
// With a session snapshot (snapshot.mjs) the audit takes starting balances from
// the snapshot, so a persona file needs no balancesStart.
//
// An entry (one ledger transaction):
//   label          what happened, in words ("guest A claims ticket 1")
//   kind           friendbot    an account created by Friendbot (setup)
//                  setup        other setup (a guest's USDC trustline: operation change_trust)
//                  transfer     a runner payment (the round trip's first leg)
//                  return       a runner payment back (the round trip's second leg)
//                  gift-funding a deposit from a host to the distribution account
//                  gift-payout  NovaGift paying a gift to a guest (needs giftId)
//                  refund       unspent money back to a host
//   giftId         gift-payout only: the gift it pays (see gifts)
//   hash           the transaction hash (64 hex characters)
//   source         the account that sent it (for friendbot: the funder)
//   destination    the account that received it (change_trust: the asset issuer)
//   operation      payment | create_account | path_payment_strict_send | change_trust
//   asset          'native', or 'USDC:G...' for a USDC payout or trustline
//   amountStroops  XLM moved, in stroops as a string ("30000000" = 3 XLM); a USDC
//                  payout: the XLM sent; change_trust: "0"
//   destMinStroops USDC payout only: the minimum USDC promised, in stroops
//   deliveredStroops  USDC payout, optional: the USDC delivered
//   memo           optional: checked against the ledger when present (null = no memo)
//   status         confirmed (succeeded on the ledger) | failed (on the ledger,
//                  unsuccessful: fee charged) | rejected | not-applied (never on
//                  the ledger); signed / unknown / conflict are runner states that
//                  cannot pass an audit
//   ledger         the ledger it closed in
//   feeCharged     optional: the fee in stroops; the audit uses the ledger's own
//   signedByRunner true only for entries tx-runner.mjs signed (never set it elsewhere)
// A gift: { id, amountStroops, recipient?, expectedPayouts? } — the audit
// requires exactly one confirmed gift-payout per gift (expectedPayouts: 0 for a
// gift that must stay unpaid, such as one taken back after expiry).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { sanitizeEvidence } from '../../rig/lib/evidence.mjs';

export const RUNNER_KINDS = Object.freeze(['setup', 'transfer', 'return']);
/** Kinds the audit understands; only the runner's own kinds are ever signed by it. */
export const EVIDENCE_KINDS = Object.freeze([...RUNNER_KINDS, 'friendbot', 'gift-funding', 'gift-payout', 'refund']);
/** Statuses that still hold money, or might: they count against the run's 40 XLM. */
export const COMMITTED_STATUSES = Object.freeze(['signed', 'confirmed', 'unknown', 'conflict']);
export const UNSETTLED_STATUSES = Object.freeze(['signed', 'unknown']);

const json = (value) => JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n';

/** Throws when a record would be changed by the evidence sanitizer (a secret, a link, an email) . */
export function assertPublishable(record) {
  const plain = JSON.parse(json(record));
  const clean = sanitizeEvidence(plain); // throws on anything shaped like a secret key
  if (JSON.stringify(clean) !== JSON.stringify(plain)) throw new Error('refusing to write evidence: it holds a field or value that must not be published');
}

function writeWhole(path, record) {
  assertPublishable(record);
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, json(record), { mode: 0o644 });
  renameSync(temp, path);
}

export function createRunEvidence(path, fields) {
  if (existsSync(path)) throw new Error(`${path} already exists; a run never overwrites another run's evidence`);
  const record = {
    version: 1,
    kind: 'novagift-rehearsal-run',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    accounts: {},
    balancesStart: {},
    balancesEnd: null,
    transactions: [],
    gifts: [],
    ...fields,
  };
  writeWhole(path, record);
  return record;
}

export const readRunEvidence = (path) => JSON.parse(readFileSync(path, 'utf8'));

/** Read, change, write back whole. The mutator may return a value. */
export function updateRunEvidence(path, mutate) {
  const record = readRunEvidence(path);
  const result = mutate(record);
  writeWhole(path, record);
  return result;
}

/** Stroops the run has committed through the runner (anything not proven unspent). */
export function committedStroops(record) {
  return record.transactions
    .filter((t) => RUNNER_KINDS.includes(t.kind) && t.signedByRunner && COMMITTED_STATUSES.includes(t.status))
    .reduce((sum, t) => sum + BigInt(t.amountStroops), 0n);
}

const HASH = /^[0-9a-f]{64}$/;
const OPERATIONS = ['payment', 'create_account', 'path_payment_strict_send', 'change_trust'];

/** Adds one ledger entry written by something other than the runner (the persona specs). Validates the fields above. */
export function addEntry(path, entry) {
  const problems = [];
  if (!EVIDENCE_KINDS.includes(entry.kind) || (RUNNER_KINDS.includes(entry.kind) && entry.kind !== 'setup')) problems.push(`kind ${entry.kind} is not one a non-runner entry may use`);
  if (!HASH.test(entry.hash ?? '')) problems.push('hash must be 64 lowercase hex characters');
  if (!OPERATIONS.includes(entry.operation)) problems.push(`operation must be one of ${OPERATIONS.join(', ')}`);
  if (!/^\d+$/.test(String(entry.amountStroops ?? ''))) problems.push('amountStroops must be a whole number of stroops as a string');
  if (entry.kind === 'gift-payout' && !entry.giftId) problems.push('a gift-payout needs a giftId');
  if (entry.operation === 'path_payment_strict_send' && (!/^USDC:G/.test(entry.asset ?? '') || !/^\d+$/.test(String(entry.destMinStroops ?? '')))) problems.push('a USDC payout needs asset USDC:G... and destMinStroops');
  if (!['confirmed', 'failed', 'rejected', 'not-applied'].includes(entry.status)) problems.push('status must be confirmed, failed, rejected or not-applied');
  if (entry.signedByRunner) problems.push('signedByRunner is for the runner only');
  if (problems.length) throw new Error(`refusing the entry "${entry.label}": ${problems.join('; ')}`);
  return updateRunEvidence(path, (record) => {
    if (record.transactions.some((t) => t.hash === entry.hash)) throw new Error(`${entry.hash.slice(0, 12)}... is already in this file`);
    record.transactions.push({ asset: 'native', ...entry, amountStroops: String(entry.amountStroops) });
  });
}

/** Adds one gift: { id, amountStroops, recipient?, expectedPayouts? }. */
export function addGift(path, gift) {
  if (!gift.id || !/^\d+$/.test(String(gift.amountStroops ?? ''))) throw new Error('a gift needs an id and amountStroops');
  return updateRunEvidence(path, (record) => {
    if (record.gifts.some((g) => g.id === gift.id)) throw new Error(`gift ${gift.id} is already in this file`);
    record.gifts.push({ ...gift, amountStroops: String(gift.amountStroops) });
  });
}

/** One runner per evidence file: a lock file created exclusively, removed by release(). */
export function lockRun(path) {
  const lock = `${path}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx' });
  } catch {
    throw new Error(`${lock} exists: another runner holds this run (or one crashed; check it, then remove the lock)`);
  }
  return { release: () => rmSync(lock, { force: true }) };
}
