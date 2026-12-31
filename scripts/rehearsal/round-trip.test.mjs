import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { join } from 'node:path';
import { Networks } from '@stellar/stellar-sdk';
import { TESTNET_HORIZON } from '../rig/lib/config.mjs';
import { auditRun, tamperedCopies } from './audit.mjs';
import { createHorizonClient } from './lib/horizon-client.mjs';
import { createRunEvidence, readRunEvidence } from './lib/run-evidence.mjs';
import { entriesOf, keypairs, startFixture } from './lib/sim-fixture.mjs';
import { walletSetFrom } from './lib/wallet-set.mjs';
import { ROUND_TRIP_LABEL, runRoundTrip } from './round-trip.mjs';

let fx;
let record;
let keys;
before(async () => {
  fx = await startFixture();
  keys = keypairs('roundTripA', 'roundTripB');
  const target = { mode: 'sim', client: fx.client(), networkPassphrase: Networks.TESTNET };
  record = await runRoundTrip({ target, wallets: walletSetFrom(entriesOf(keys)), evidencePath: join(fx.dir, 'round-trip.json') });
});
after(() => fx.close());

const fails = (report, id, pattern) => report.checks.some((c) => c.status === 'FAIL' && c.id === id && pattern.test(c.detail));

test('the round trip creates both sim accounts, then sends 1 XLM each way, each confirmed', () => {
  assert.equal(record.label, ROUND_TRIP_LABEL);
  const kinds = record.transactions.map((t) => `${t.kind}:${t.status}`);
  assert.deepEqual(kinds, ['friendbot:confirmed', 'friendbot:confirmed', 'transfer:confirmed', 'return:confirmed']);
  const A = keys.roundTripA.publicKey();
  const B = keys.roundTripB.publicKey();
  assert.equal(record.balancesStart[A], null);
  assert.equal(record.balancesEnd[A], String(10_000n * 10_000_000n - 100n));
  assert.equal(record.balancesEnd[B], String(10_000n * 10_000_000n - 100n));
});

test('the audit passes the real evidence, gift total 0 and setup kept apart', async () => {
  const report = await auditRun(record, { client: fx.client() });
  assert.equal(report.ok, true, report.checks.filter((c) => c.status === 'FAIL').map((c) => c.detail).join('\n'));
  assert.equal(report.totals['gift-payout'].stroops, 0n);
  assert.equal(report.totals.friendbot.stroops, 2n * 10_000n * 10_000_000n);
  assert.equal(report.totals.transfer.stroops, 10_000_000n);
  assert.equal(report.totals.return.stroops, 10_000_000n);
});

test('control: one tampered amount fails the audit', async () => {
  const report = await auditRun(tamperedCopies(record).amount, { client: fx.client() });
  assert.equal(report.ok, false);
  assert.ok(fails(report, 'tx', /amount/));
});

test('control: one tampered hash fails the audit', async () => {
  const report = await auditRun(tamperedCopies(record).hash, { client: fx.client() });
  assert.equal(report.ok, false);
  assert.ok(fails(report, 'tx', /not on the ledger/));
  assert.ok(fails(report, 'history', /no evidence lists/));
});

test('a swapped sender and recipient fails the audit', async () => {
  const copy = structuredClone(record);
  const t = copy.transactions[2];
  [t.source, t.destination] = [t.destination, t.source];
  const report = await auditRun(copy, { client: fx.client() });
  assert.ok(fails(report, 'tx', /source account|sender/));
});

test('a wrong fee or ledger fails the audit', async () => {
  const copy = structuredClone(record);
  copy.transactions[2].feeCharged = '50';
  copy.transactions[3].ledger += 1;
  const report = await auditRun(copy, { client: fx.client() });
  assert.ok(fails(report, 'tx', /fee charged/));
  assert.ok(fails(report, 'tx', /ledger/));
});

test('a tampered starting balance fails the reconciliation', async () => {
  const copy = structuredClone(record);
  copy.balancesStart[keys.roundTripB.publicKey()] = '10000000';
  const report = await auditRun(copy, { client: fx.client() });
  assert.ok(fails(report, 'balance', /roundTripB/));
});

test('an unsettled entry cannot pass', async () => {
  const copy = structuredClone(record);
  copy.transactions[3].status = 'unknown';
  assert.ok(fails(await auditRun(copy, { client: fx.client() }), 'tx', /still unknown/));
});

test('a transaction the evidence does not list fails the audit (balance and history)', async () => {
  fx.pay(keys.roundTripA, keys.roundTripB.publicKey(), '1');
  const report = await auditRun(record, { client: fx.client() });
  assert.ok(fails(report, 'history', /1 transaction\(s\)/));
  assert.ok(fails(report, 'balance', /expected/));
});

test('gifts: exactly one confirmed payout per gift; a second payout, or a payout with no gift, fails', async () => {
  const k = keypairs('distribution', 'guestA', 'guestC');
  for (const pair of Object.values(k)) await fx.fund(pair.publicKey());
  const client = fx.client();
  const start = (await (await fetch(`${fx.url}/ledgers?order=desc&limit=1`)).json())._embedded.records[0].sequence;
  const accounts = Object.fromEntries(Object.entries(k).map(([role, pair]) => [role, pair.publicKey()]));
  const balancesStart = Object.fromEntries(Object.values(accounts).map((key) => [key, String(fx.balance(key))]));
  const payout = (to, giftId, label) => {
    const { record: r } = fx.pay(k.distribution, to, '3');
    return { label, kind: 'gift-payout', giftId, hash: r.hash, source: accounts.distribution, destination: to, operation: 'payment', asset: 'native', amountStroops: '30000000', status: 'confirmed', ledger: r.ledger, feeCharged: r.feeCharged };
  };
  const p1 = payout(accounts.guestA, 'gift-1', 'gift 1 to guest A');
  const base = { runId: 'gifts', mode: 'sim', networkPassphrase: Networks.TESTNET, horizonUrl: fx.url, startLedger: start, accounts, balancesStart };
  const one = createRunEvidence(join(fx.dir, 'gifts-1.json'), { ...base, transactions: [p1], gifts: [{ id: 'gift-1', amountStroops: '30000000', recipient: accounts.guestA }] });
  const good = await auditRun(one, { client });
  assert.equal(good.ok, true, good.checks.filter((c) => c.status === 'FAIL').map((c) => c.detail).join('\n'));
  assert.equal(good.totals['gift-payout'].stroops, 30_000_000n);

  const p2 = payout(accounts.guestC, 'gift-1', 'gift 1 paid again, to guest C');
  const twice = { ...one, transactions: [p1, p2] };
  assert.ok(fails(await auditRun(twice, { client }), 'gift', /2 confirmed payouts/));
  const orphan = { ...one, transactions: [p1, { ...p2, giftId: 'gift-9' }] };
  assert.ok(fails(await auditRun(orphan, { client }), 'gift', /which no evidence lists/));
  // The second payout really happened; leaving it out of the evidence must fail too.
  assert.ok(fails(await auditRun(one, { client }), 'history', /distribution/));
});

/** A round trip whose first payment never reaches the ledger. In testnet mode every request meant for Testnet goes to the simulator: no network. */
async function firstPaymentLost(mode) {
  const pair = keypairs('roundTripA', 'roundTripB');
  for (const key of Object.values(pair)) await fx.fund(key.publicKey());
  let posts = 0;
  const client = createHorizonClient({
    baseUrl: mode === 'testnet' ? TESTNET_HORIZON : fx.url,
    ratePerSecond: 1000,
    budget: 10_000,
    fetchImpl: (url, init) => {
      if (init.method === 'POST') posts += 1;
      return fetch(String(url).replace(TESTNET_HORIZON, fx.url), init);
    },
  });
  await fx.fault('drop-before-apply');
  const evidencePath = join(fx.dir, `lost-${mode}.json`);
  const runnerOptions = { validitySeconds: 1, timeSource: 'local', reconcileOptions: { pollMs: 100, graceSeconds: 0, maxPolls: 100 } };
  const outcome = await runRoundTrip({ target: { mode, client, networkPassphrase: Networks.TESTNET }, wallets: walletSetFrom(entriesOf(pair)), evidencePath, runnerOptions })
    .then(() => 'passed', (error) => error.message);
  return { outcome, posts, statuses: readRunEvidence(evidencePath).transactions.map((t) => `${t.kind}:${t.status}`) };
}

test('on Testnet a payment proven not applied ends the run: nothing is sent again', async () => {
  assert.deepEqual(await firstPaymentLost('testnet'), { outcome: 'round trip 1: A sends 1 XLM to B: not-applied', posts: 1, statuses: ['transfer:not-applied'] });
});

test('on the simulator one new transaction follows it, as before', async () => {
  assert.deepEqual(await firstPaymentLost('sim'), { outcome: 'passed', posts: 3, statuses: ['transfer:not-applied', 'transfer:confirmed', 'return:confirmed'] });
});

/** A round trip on the simulator whose answers pass through `view(path, body, afterPayments)`: the status and body a reader gets. */
async function seenThrough(name, view, settleOptions = {}) {
  const pair = keypairs('roundTripA', 'roundTripB');
  for (const key of Object.values(pair)) await fx.fund(key.publicKey());
  const seen = { posts: 0, reads: 0 };
  const client = createHorizonClient({
    baseUrl: fx.url, ratePerSecond: 1000, budget: 10_000,
    fetchImpl: async (url, init) => {
      const answer = await fetch(url, init);
      if (init.method === 'POST') {
        seen.posts += 1;
        seen.reads = 0;
        return answer;
      }
      seen.reads += 1;
      const text = await answer.text();
      const { status, body } = view(new URL(url).pathname, text ? JSON.parse(text) : null, seen) ?? { status: answer.status, body: text ? JSON.parse(text) : null };
      return new Response(JSON.stringify(body), { status });
    },
  });
  const evidencePath = join(fx.dir, `seen-${name}.json`);
  const outcome = await runRoundTrip({ target: { mode: 'sim', client, networkPassphrase: Networks.TESTNET }, wallets: walletSetFrom(entriesOf(pair)), evidencePath, settleOptions: { pollMs: 1, ...settleOptions } })
    .then(() => 'passed', (error) => error.message);
  return { outcome, ...seen, record: readRunEvidence(evidencePath), pair };
}
const isTransaction = (path) => /^\/transactions\/[0-9a-f]{64}$/.test(path);
const isOperations = (path) => path.endsWith('/operations');

test('a confirmed payment that the ledger shows piece by piece is read again until all of it is there, and nothing is paid again', async () => {
  const old = new Map(); // the balances as they were before the last payment
  const late = { transaction: 0, operations: 0, accounts: new Map() };
  let paid = 0;
  const { outcome, posts, record: seen, pair } = await seenThrough('late', (path, body, { posts: now }) => {
    if (now !== paid) {
      paid = now;
      Object.assign(late, { transaction: 2, operations: 2, accounts: new Map([...old.keys()].map((key) => [key, 5])) });
    }
    if (isTransaction(path) && late.transaction > 0) {
      late.transaction -= 1;
      return { status: 404, body: { status: 404 } };
    }
    if (isOperations(path) && late.operations > 0) {
      late.operations -= 1;
      return { status: 200, body: { _embedded: { records: [] } } };
    }
    if (!path.startsWith('/accounts/')) return null;
    if ((late.accounts.get(path) ?? 0) > 0) {
      late.accounts.set(path, late.accounts.get(path) - 1);
      return { status: 200, body: old.get(path) };
    }
    old.set(path, body);
    return null;
  });
  assert.deepEqual([outcome, posts], ['passed', 2]);
  assert.deepEqual(seen.transactions.map((t) => `${t.kind}:${t.status}`), ['transfer:confirmed', 'return:confirmed']);
  assert.equal(seen.balancesEnd[pair.roundTripA.publicKey()], String(10_000n * 10_000_000n - 100n));
});

test('a conflict or an excess fails at once, and a view that stays incomplete fails after its time; neither is repaired by a payment', async () => {
  const more = (path, body, { posts }) => {
    if (posts !== 1 || !path.startsWith('/accounts/')) return null;
    const native = body.balances.find((b) => b.asset_type === 'native');
    const [whole, rest] = native.balance.split('.');
    return whole === '10001' ? { status: 200, body: { ...body, balances: [{ ...native, balance: `10002.${rest}` }] } } : null;
  };
  const excess = await seenThrough('excess', more);
  assert.match(excess.outcome, /roundTripB moved by 20000000 stroops, not 10000000/);
  const other = await seenThrough('conflict', (path, body, { posts }) => (posts === 1 && isOperations(path) ? { status: 200, body: { _embedded: { records: body._embedded.records.map((op) => ({ ...op, amount: '2.0000000' })) } } } : null));
  assert.match(other.outcome, /amount \(stroops\) is 20000000 on the ledger/);
  // At once: one look at the payment and the two balances, then the two balances of the end.
  assert.deepEqual([excess.posts, excess.reads, other.posts, other.reads], [1, 6, 1, 6]);
  const never = await seenThrough('never', (path, _body, { posts }) => (posts === 1 && isTransaction(path) ? { status: 404, body: null } : null), { limitMs: 60 });
  assert.match(never.outcome, /is confirmed and still not all to be seen after 0\.06 s of reading: the transaction is not on the ledger/);
  assert.equal(never.posts, 1);
});

test('a refusal while the payment is looked at ends it, and the ledger is not even asked for the last balances', async () => {
  const pair = keypairs('roundTripA', 'roundTripB');
  for (const key of Object.values(pair)) await fx.fund(key.publicKey());
  let after = -1;
  const client = createHorizonClient({
    baseUrl: fx.url, ratePerSecond: 1000, budget: 10_000, max429: 1,
    fetchImpl: async (url, init) => {
      if (after >= 0) after += 1;
      if (init.method === 'POST') after = 0;
      return after > 0 ? new Response('', { status: 429 }) : fetch(url, init);
    },
  });
  await assert.rejects(runRoundTrip({ target: { mode: 'sim', client, networkPassphrase: Networks.TESTNET }, wallets: walletSetFrom(entriesOf(pair)), evidencePath: join(fx.dir, 'refused.json') }), /HTTP 429/);
  assert.equal(after, 1, 'one refused question, and no other after it');
});
