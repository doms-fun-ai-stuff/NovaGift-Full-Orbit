// Small read helpers shared by the round trip and the audit. All reads go
// through the one rate-limited client.
import { toStroops } from '../../rig/lib/horizon.mjs';

/** { publicKey: stroops string, or null when the account does not exist }. */
export async function readBalances(client, publicKeys) {
  const out = {};
  for (const key of publicKeys) {
    const { status, body } = await client.get(`/accounts/${key}`);
    if (status === 404) out[key] = null;
    else if (status === 200) out[key] = toStroops(body.balances.find((b) => b.asset_type === 'native').balance).toString();
    else throw new Error(`account ${key} could not be read (HTTP ${status})`);
  }
  return out;
}

export async function latestLedger(client) {
  const { status, body } = await client.get('/ledgers?order=desc&limit=1');
  const record = body?._embedded?.records?.[0];
  if (status !== 200 || !record) throw new Error(`latest ledger could not be read (HTTP ${status})`);
  return { sequence: Number(record.sequence), closedAt: record.closed_at, baseReserveStroops: BigInt(record.base_reserve_in_stroops ?? 5_000_000) };
}

/** The transaction record and its operations, or { record: null } when Horizon does not have it. */
export async function readTransaction(client, hash) {
  const tx = await client.get(`/transactions/${hash}`);
  if (tx.status === 404) return { record: null, operations: [] };
  if (tx.status !== 200) throw new Error(`transaction ${hash} could not be read (HTTP ${tx.status})`);
  const ops = await client.get(`/transactions/${hash}/operations?limit=200`);
  if (ops.status !== 200) throw new Error(`operations of ${hash} could not be read (HTTP ${ops.status})`);
  return { record: tx.body, operations: ops.body?._embedded?.records ?? [] };
}

/**
 * A reader that asks Horizon once per path for the length of one audit command:
 * confirmed transactions never change, and the audit reads every account at one
 * moment, so the --control audits cost almost no extra requests.
 */
export function cachedClient(client) {
  const cache = new Map();
  return {
    baseUrl: client.baseUrl,
    get used() {
      return client.used;
    },
    async get(path) {
      if (!cache.has(path)) cache.set(path, await client.get(path));
      return cache.get(path);
    },
  };
}

/** "native", or "CODE:ISSUER" for the asset fields of a Horizon operation record (prefix "source_" for the sent asset). */
export const assetKeyOf = (op, prefix = '') => (op[prefix + 'asset_type'] === 'native' ? 'native' : `${op[prefix + 'asset_code']}:${op[prefix + 'asset_issuer']}`);

/**
 * Checks one ledger transaction against what the evidence says it did. Returns a
 * list of problems (empty when it matches). expected: { hash, ledger, source,
 * destination, operation, amountStroops, feeCharged, successful, maxFee?, memo?,
 * asset?, destMinStroops?, deliveredStroops? }. A path payment must send exactly
 * amountStroops of XLM and deliver at least destMinStroops of the recorded asset;
 * a trustline change must be the source's own, for the recorded asset.
 * transactionSource and feePayer, when recorded (a Friendbot creation's
 * channel account, say), must be the transaction's own source and fee payer.
 */
export function compareTransaction({ record, operations }, expected) {
  if (!record) return ['not on the ledger (Horizon answered 404)'];
  const problems = [];
  const want = (what, actual, wanted) => {
    if (String(actual) !== String(wanted)) problems.push(`${what} is ${actual} on the ledger, ${wanted} in the evidence`);
  };
  want('hash', record.hash, expected.hash);
  if (expected.ledger !== undefined) want('ledger', record.ledger, expected.ledger);
  want('successful', record.successful, expected.successful);
  if (expected.source) want('source account', record.source_account, expected.source);
  if (expected.transactionSource) want('transaction source', record.source_account, expected.transactionSource);
  if (expected.feePayer) want('fee payer', record.fee_account ?? record.source_account, expected.feePayer);
  if (expected.feeCharged !== undefined) want('fee charged', record.fee_charged, expected.feeCharged);
  if (expected.maxFee !== undefined && BigInt(record.fee_charged) > BigInt(expected.maxFee)) problems.push(`fee charged ${record.fee_charged} is above the signed maximum ${expected.maxFee}`);
  if (expected.singleOperation && operations.length !== 1) problems.push(`${operations.length} operations on the ledger, 1 expected`);
  if (expected.memo !== undefined) {
    const memo = record.memo_type === 'none' || record.memo === undefined ? null : record.memo;
    if ((expected.memo ?? null) !== memo) problems.push(`memo is ${memo ?? 'none'} on the ledger, ${expected.memo ?? 'none'} in the evidence`);
  }
  const op = operations[expected.opIndex ?? 0];
  if (!op) return [...problems, 'the operation is missing'];
  want('operation type', op.type, expected.operation);
  if (op.type === 'payment') {
    want('asset', op.asset_type, 'native');
    // Either sender field is checked against the ledger: leaving source out must not hide the real payer behind opSource.
    if (expected.opSource ?? expected.source) want('sender', op.from, expected.opSource ?? expected.source);
    want('recipient', op.to, expected.destination);
    want('amount (stroops)', toStroops(op.amount), expected.amountStroops);
  } else if (op.type === 'create_account') {
    if (expected.opSource ?? expected.source) want('funder', op.funder, expected.opSource ?? expected.source);
    want('new account', op.account, expected.destination);
    want('starting balance (stroops)', toStroops(op.starting_balance), expected.amountStroops);
  } else if (op.type === 'path_payment_strict_send') {
    want('sent asset', assetKeyOf(op, 'source_'), 'native');
    if (expected.opSource ?? expected.source) want('sender', op.from, expected.opSource ?? expected.source);
    want('recipient', op.to, expected.destination);
    want('XLM sent (stroops)', toStroops(op.source_amount), expected.amountStroops);
    want('delivered asset', assetKeyOf(op), expected.asset);
    if (expected.destMinStroops === undefined) problems.push('the evidence records no minimum to deliver');
    else {
      want('promised minimum (stroops)', toStroops(op.destination_min), expected.destMinStroops);
      if (toStroops(op.amount) < BigInt(expected.destMinStroops)) problems.push(`delivered ${toStroops(op.amount)} stroops, below the promised minimum ${expected.destMinStroops}`);
    }
    if (expected.deliveredStroops !== undefined) want('delivered (stroops)', toStroops(op.amount), expected.deliveredStroops);
  } else if (op.type === 'change_trust') {
    want('trustor', op.trustor ?? op.source_account, expected.opSource ?? expected.source);
    want('trustline asset', assetKeyOf(op), expected.asset);
  }
  return problems;
}

/**
 * What one operation does to balances: [[account, asset, delta stroops], ...]
 * (asset "native" or "CODE:ISSUER"), or null for an operation the audit cannot
 * reconcile. Understood: native payments, account creations, a path payment that
 * sends XLM and delivers XLM or one of `knownAssets`, and a trustline change for
 * one of `knownAssets` (no balance moves; its fee is counted separately).
 */
export function balanceEffects(op, knownAssets = new Set()) {
  if (op.type === 'payment') {
    if (op.asset_type !== 'native') return null;
    const amount = toStroops(op.amount);
    return [[op.from, 'native', -amount], [op.to, 'native', amount]];
  }
  if (op.type === 'create_account') {
    const amount = toStroops(op.starting_balance);
    return [[op.funder, 'native', -amount], [op.account, 'native', amount]];
  }
  if (op.type === 'path_payment_strict_send') {
    const delivered = assetKeyOf(op);
    if (assetKeyOf(op, 'source_') !== 'native' || (delivered !== 'native' && !knownAssets.has(delivered))) return null;
    return [[op.from, 'native', -toStroops(op.source_amount)], [op.to, delivered, toStroops(op.amount)]];
  }
  if (op.type === 'change_trust') return knownAssets.has(assetKeyOf(op)) ? [] : null;
  return null;
}

/** Native deltas only (kept for older callers). */
export function nativeDeltas(op) {
  const effects = balanceEffects(op);
  return effects && effects.filter(([, asset]) => asset === 'native').map(([account, , delta]) => [account, delta]);
}

/** Accounts an operation touches, for spotting operations the audit cannot reconcile. */
export const accountsOf = (op) => [op.source_account, op.from, op.to, op.funder, op.account, op.trustor].filter(Boolean);
