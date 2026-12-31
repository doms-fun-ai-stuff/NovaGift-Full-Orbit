// The audit offline: both archived Testnet sessions replayed through the real
// auditSession with no network, the two wrong-payer scenarios (C3), and the
// controls that prove, on every audit run, that the audit refuses them.
//
// The in-memory Horizon is built only from what docs/evidence/archive/<date>/
// holds: Horizon's transaction and operation records, plus the final audit
// report's account balances and sequences (account states are not archived).
// This re-checks the audit's logic on the same inputs; it does not authenticate
// them against Horizon. Every read is answered from memory; an unknown hash is a 404.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { ROOT } from '../rig/lib/config.mjs';
import * as audit from './audit.mjs';

const HORIZON = 'https://horizon-testnet.stellar.org';
const fmt = (s) => {
  s = BigInt(s);
  const neg = s < 0n;
  if (neg) s = -s;
  return (neg ? '-' : '') + (s / 10000000n) + '.' + String(s % 10000000n).padStart(7, '0');
};

/** A Horizon client answering from { txs: [{ record, operations }], accounts: Map, startLedger }; fail(path) may throw. */
function memoryHorizon({ txs, accounts, startLedger, fail = null }) {
  const byHash = new Map(txs.map((t) => [t.record.hash, t]));
  const parts = (t) => new Set([t.record.source_account, t.record.fee_account, ...t.operations.flatMap((o) => [o.source_account, o.from, o.to, o.funder, o.account, o.trustor])].filter(Boolean));
  let used = 0;
  return {
    baseUrl: HORIZON,
    cached: true,
    get used() {
      return used;
    },
    async get(path) {
      used += 1;
      if (fail) fail(path);
      let m;
      if ((m = /^\/transactions\/([0-9a-f]{64})\/operations/.exec(path))) {
        const t = byHash.get(m[1]);
        return t ? { status: 200, body: { _embedded: { records: t.operations } } } : { status: 404, body: {} };
      }
      if ((m = /^\/transactions\/([0-9a-f]{64})$/.exec(path))) {
        const t = byHash.get(m[1]);
        return t ? { status: 200, body: t.record } : { status: 404, body: {} };
      }
      if ((m = /^\/accounts\/(G[A-Z2-7]{55})\/transactions/.exec(path))) {
        if (/cursor=/.test(path)) return { status: 200, body: { _embedded: { records: [] } } };
        const id = m[1];
        const a = accounts.get(id);
        const records = txs.filter((t) => Number(t.record.ledger) > startLedger && parts(t).has(id)).map((t) => t.record)
          .sort((x, y) => (BigInt(y.paging_token) > BigInt(x.paging_token) ? 1 : -1));
        if (a?.older) records.push({ hash: 'older', ledger: a.older, paging_token: String(BigInt(a.older) << 32n) });
        if (!records.length && !a) return { status: 404, body: {} };
        return { status: 200, body: { _embedded: { records } } };
      }
      if ((m = /^\/accounts\/(G[A-Z2-7]{55})$/.exec(path))) {
        const a = accounts.get(m[1]);
        if (!a || a.balance === null) return { status: 404, body: {} };
        return { status: 200, body: { balances: [{ asset_type: 'native', balance: fmt(a.balance) }, ...(a.lines ?? [])], sequence: a.sequence, subentry_count: a.subentries ?? 0 } };
      }
      if (path.startsWith('/ledgers')) return { status: 200, body: { _embedded: { records: [{ sequence: startLedger + 5000, closed_at: 'x', base_reserve_in_stroops: 5000000 }] } } };
      throw new Error('the replay has no answer for ' + path);
    },
  };
}

/** One archived session: snapshot, evidence (loaded as the audit loads it) and an in-memory Horizon factory. */
function archivedSession({ date, evidenceNames, report }) {
  const dir = join(ROOT, 'docs', 'evidence', 'archive', date);
  const runsDir = join(dir, 'runs');
  const final = JSON.parse(readFileSync(join(dir, report), 'utf8'));
  const snapshot = JSON.parse(readFileSync(join(runsDir, 'snapshot.json'), 'utf8'));
  const startLedger = snapshot.ledger.sequence;
  const hdir = join(dir, 'horizon');
  const txs = readdirSync(hdir).filter((f) => f.endsWith('.transaction.json')).map((f) => ({
    record: JSON.parse(readFileSync(join(hdir, f), 'utf8')),
    operations: JSON.parse(readFileSync(join(hdir, f.replace('.transaction.', '.operations.')), 'utf8'))._embedded.records,
  }));
  const existedAtStart = new Set(Object.values(snapshot.accounts).filter((a) => a.exists).map((a) => a.publicKey));
  const accounts = new Map();
  for (const a of final.accounts) {
    const entries = a.reserve ? BigInt(a.reserve) / 5000000n : 2n;
    accounts.set(a.publicKey, {
      balance: a.actual === null ? null : BigInt(a.actual),
      sequence: a.sequence,
      subentries: Number(entries - 2n),
      older: existedAtStart.has(a.publicKey) ? startLedger - 1 : undefined,
      lines: a.trustlines.map((l) => ({ asset_type: 'credit_alphanum4', asset_code: l.asset.split(':')[0], asset_issuer: l.asset.split(':')[1], balance: fmt(l.actual) })),
    });
  }
  return {
    date,
    snapshot,
    evidences: () => evidenceNames.map((n) => audit.loadEvidence(join(runsDir, n))),
    client: (fail) => memoryHorizon({ txs, accounts, startLedger, fail }),
  };
}

const SESSIONS = [
  archivedSession({
    date: '2026-12-20',
    evidenceNames: ['extension-testnet.json', 'open-and-track-testnet.json', 'persona-testnet.json', 'rig-testnet-front-door.json', 'rig-testnet-standard.json', 'rig-testnet.json', 'round-trip-testnet.json'],
    report: 'corrections/audit-report-2026-12-20T18-52-37-683Z.json',
  }),
  archivedSession({
    date: '2026-12-21',
    evidenceNames: ['open-and-track-testnet.json', 'persona-testnet.json', 'rig-testnet-front-door.json', 'rig-testnet-standard.json', 'rig-testnet.json', 'round-trip-testnet.json'],
    report: 'runs/audit-report-2026-12-21T03-52-16-144Z.json',
  }),
];
const EXPECTED = { '2026-12-20': 97, '2026-12-21': 91 };
const failures = (report) => report.checks.filter((c) => c.status === 'FAIL').map((c) => c.id + ': ' + c.detail);
const failsWith = (report, id, pattern) => report.checks.some((c) => c.status === 'FAIL' && c.id === id && pattern.test(c.detail));
const run = (s, evidences, snapshot = s.snapshot) => audit.auditSession({ snapshot, evidences }, { client: s.client() });
const named = (s) => Object.entries(s.snapshot.accounts).find(([n]) => n === 'distribution')[1].publicKey;
const isTransfer = (t) => t.status === 'confirmed' && t.kind === 'transfer' && t.operation === 'payment';

// ---------------------------------------------------------------------------
// The two archived sessions, replayed with no network
// ---------------------------------------------------------------------------

for (const s of SESSIONS) {
  test(s.date + ': the archived session replays offline with every check passing', async () => {
    const report = await run(s, s.evidences());
    assert.deepEqual(failures(report), []);
    assert.equal(report.checks.length, EXPECTED[s.date], 'the same checks as the archived final report');
  });

  test(s.date + ': every existing session control still fails against the archive', async () => {
    const existing = audit.sessionControls({ snapshot: s.snapshot, evidences: s.evidences() }).filter((c) => !['payer-hidden', 'role-from-rejected'].includes(c.which));
    assert.equal(existing.length, 9);
    for (const c of existing) assert.equal((await run(s, c.evidences)).ok, false, c.which + ': ' + c.what);
  });
}

// ---------------------------------------------------------------------------
// C3. The two wrong-payer scenarios, on synthetic ledger data
// ---------------------------------------------------------------------------

const H = Keypair.random().publicKey();
const GUEST = Keypair.random().publicKey();
const D = Keypair.random().publicKey();
const Y = Keypair.random().publicKey();
const hx = (n) => n.toString(16).padStart(64, 'a');
const PAYMENT = {
  record: { hash: hx(1), ledger: 101, successful: true, source_account: H, fee_account: H, fee_charged: '100', memo_type: 'none', paging_token: String(101n << 32n) },
  operations: [{ type: 'payment', source_account: H, from: H, to: GUEST, asset_type: 'native', amount: '3.0000000' }],
};
const startBalance = { [H]: 1000000000n, [GUEST]: 500000000n, [D]: 2000000000n };
const synthetic = () => memoryHorizon({
  txs: [PAYMENT],
  startLedger: 100,
  accounts: new Map([
    [H, { balance: startBalance[H] - 30000000n - 100n, sequence: '4294967297', older: 50 }],
    [GUEST, { balance: startBalance[GUEST] + 30000000n, sequence: '4294967300', older: 50 }],
    [D, { balance: startBalance[D], sequence: '4294967400', older: 50 }],
  ]),
});
const file = (accounts, transactions) => ({
  name: 'synthetic.json',
  record: {
    version: 1, kind: 'novagift-rehearsal-run', mode: 'testnet', horizonUrl: HORIZON, startLedger: 100, accounts,
    balancesStart: Object.fromEntries(Object.values(accounts).map((k) => [k, String(startBalance[k])])),
    transactions, gifts: [{ id: 'g1', amountStroops: '30000000', recipient: GUEST }],
  },
});
// The host's own payment to the guest, labelled as NovaGift paying a gift.
const payout = { label: 'host pays guest, labelled a gift payout', kind: 'gift-payout', giftId: 'g1', hash: hx(1), ledger: 101, source: H, destination: GUEST, operation: 'payment', amountStroops: '30000000', status: 'confirmed' };
const rejected = { label: 'rejected deposit aimed at the host', kind: 'gift-funding', hash: hx(99), source: Y, destination: H, operation: 'payment', amountStroops: '10000000', status: 'rejected' };
const { source: _source, ...noSender } = payout;
const auditOf = (evidences) => audit.auditSession({ evidences }, { client: synthetic() });

test('case 1: without a rejected deposit, the host paying a guest is not taken for the distribution account', async () => {
  const report = await auditOf([file({ host: H, guest: GUEST }, [payout])]);
  assert.ok(failsWith(report, 'tx', /a gift payout must be paid by the account that receives deposits \(none known/), failures(report).join('\n'));
});

test('case 1: a deposit recorded as rejected and aimed at the host does not make the host the distribution account', async () => {
  const report = await auditOf([file({ host: H, guest: GUEST }, [payout, rejected])]);
  assert.equal(report.ok, false, 'the audit passed: the rejected deposit made the host count as the account that receives deposits');
  assert.ok(failsWith(report, 'tx', /a gift payout must be paid by the account that receives deposits \(none known/), failures(report).join('\n'));
});

test('case 2: with the sender given, the host paying a guest is refused when another account is named distribution', async () => {
  const report = await auditOf([file({ host: H, guest: GUEST, distribution: D }, [payout])]);
  assert.ok(failsWith(report, 'tx', /a gift payout must be paid by the account that receives deposits/), failures(report).join('\n'));
});

test('case 2: leaving the sender out and naming the distribution account as operation source does not hide the real payer', async () => {
  const report = await auditOf([file({ host: H, guest: GUEST, distribution: D }, [{ ...noSender, opSource: D }])]);
  assert.equal(report.ok, false, 'the audit passed: the ledger\'s sender was never compared with the operation source the evidence names');
  assert.ok(failsWith(report, 'tx', new RegExp('sender is ' + H + ' on the ledger, ' + D + ' in the evidence')), failures(report).join('\n'));
});

test('case 2: a payment whose evidence names no sender at all is refused, and says so', async () => {
  const report = await auditOf([file({ host: H, guest: GUEST, distribution: D }, [noSender])]);
  assert.equal(report.ok, false);
  assert.ok(failsWith(report, 'tx', /the evidence names no sender/), failures(report).join('\n'));
});

// ---------------------------------------------------------------------------
// C3 on the real archives: each tamper is refused for the right reason
// ---------------------------------------------------------------------------

/** A confirmed transfer relabelled as a gift payout with a made-up gift, its sender removed, the operation source naming the distribution account. */
function hidePayer(s) {
  const evidences = structuredClone(s.evidences());
  const record = evidences.find((e) => e.record.transactions.some(isTransfer)).record;
  const t = record.transactions.find(isTransfer);
  const realPayer = t.source;
  delete t.source;
  delete t.transactionSource;
  delete t.feePayer;
  Object.assign(t, { kind: 'gift-payout', giftId: 'test-payer-hidden', opSource: named(s) });
  record.gifts = [...(record.gifts ?? []), { id: 'test-payer-hidden', amountStroops: t.amountStroops, recipient: t.destination }];
  return { evidences, realPayer };
}

/** Every name that makes an account the distribution account renamed, so the role must be inferred. */
function renameDistribution(s) {
  const snapshot = structuredClone(s.snapshot);
  snapshot.accounts.operator = snapshot.accounts.distribution;
  delete snapshot.accounts.distribution;
  const evidences = structuredClone(s.evidences());
  for (const e of evidences) {
    for (const [n, k] of Object.entries(e.record.accounts ?? {})) {
      if (n.split('.').pop() !== 'distribution') continue;
      delete e.record.accounts[n];
      e.record.accounts[n.replace(/distribution$/, 'operator')] = k;
    }
  }
  return { snapshot, evidences };
}

for (const s of SESSIONS) {
  test(s.date + ': a payer hidden behind the distribution account as operation source is refused with the sender mismatch', async () => {
    const { evidences, realPayer } = hidePayer(s);
    const report = await run(s, evidences);
    assert.equal(report.ok, false, 'the audit passed a transfer relabelled as a gift payout paid by the distribution account');
    assert.ok(failsWith(report, 'tx', new RegExp('sender is ' + realPayer + ' on the ledger, ' + named(s) + ' in the evidence')), failures(report).join('\n'));
  });

  test(s.date + ': a distribution role guessed from a rejected deposit is refused with the distribution-role message', async () => {
    const { snapshot, evidences } = renameDistribution(s);
    assert.deepEqual(failures(await run(s, evidences, snapshot)), [], 'with only the names removed, the role is inferred and the session still passes');
    const record = evidences.find((e) => e.record.transactions.some(isTransfer)).record;
    const t = record.transactions.find(isTransfer);
    Object.assign(t, { kind: 'gift-payout', giftId: 'test-inferred' });
    record.gifts = [...(record.gifts ?? []), { id: 'test-inferred', amountStroops: t.amountStroops, recipient: t.destination }];
    record.transactions.push({ label: 'rejected deposit aimed at the payer', kind: 'gift-funding', hash: 'deadbeef'.repeat(8), source: t.destination, destination: t.source, operation: 'payment', amountStroops: '10000000', status: 'rejected' });
    const report = await run(s, evidences, snapshot);
    assert.equal(report.ok, false, 'the audit passed: the rejected deposit made the transfer\'s payer count as the account that receives deposits');
    // The audit names accounts by label: the renamed distribution account is "operator", the transfer's payer "roundTripA".
    assert.ok(failsWith(report, 'tx', /a gift payout must be paid by the account that receives deposits \(operator\), not by roundTripA/), failures(report).join('\n'));
  });
}

// ---------------------------------------------------------------------------
// The two scenarios as controls the audit itself runs
// ---------------------------------------------------------------------------

for (const s of SESSIONS) {
  test(s.date + ': the audit builds both wrong-payer controls, and each fails for its own reason', async () => {
    assert.equal(typeof audit.runSessionControl, 'function', 'the audit has no way to run a control that may be reported as not run');
    const controls = audit.sessionControls({ snapshot: s.snapshot, evidences: s.evidences() });
    for (const [which, pattern] of [['payer-hidden', /sender is G[A-Z2-7]{55} on the ledger, G[A-Z2-7]{55} in the evidence/], ['role-from-rejected', /a gift payout must be paid by the account that receives deposits \(operator\), not by roundTripA/]]) {
      const c = controls.find((x) => x.which === which);
      assert.ok(c, 'the audit does not build the ' + which + ' control');
      const outcome = await audit.runSessionControl(c, { snapshot: s.snapshot, client: s.client() });
      assert.equal(outcome.result, 'fails', which + ': ' + JSON.stringify(outcome.reason ?? ''));
      assert.ok(outcome.failures.some((f) => f.id === 'tx' && pattern.test(f.detail)), which + ':\n' + outcome.failures.map((f) => f.detail).join('\n'));
    }
  });
}

test('a wrong-payer control that cannot be built, or meets a rate-limit answer, is "not run", never a pass or a failure', async () => {
  assert.equal(typeof audit.runSessionControl, 'function', 'the audit has no way to run a control that may be reported as not run');
  const s = SESSIONS[1];
  // No confirmed transfer in the evidence: nothing to relabel.
  const noTransfer = s.evidences().filter((e) => !e.record.transactions.some(isTransfer));
  for (const which of ['payer-hidden', 'role-from-rejected']) {
    const c = audit.sessionControls({ snapshot: s.snapshot, evidences: noTransfer }).find((x) => x.which === which);
    assert.ok(c, which + ' is still listed');
    const outcome = await audit.runSessionControl(c, { snapshot: s.snapshot, client: s.client() });
    assert.equal(outcome.result, 'not run', which);
    assert.match(outcome.reason, /no confirmed transfer/);
  }
  // A rate-limit answer on the made-up hash of the rejected deposit.
  const limited = s.client((path) => {
    if (path === '/transactions/' + 'deadbeef'.repeat(8)) throw Object.assign(new Error('Horizon answered HTTP 429 3 times in a row; stopping (unknown, not a failure)'), { name: 'RateLimited' });
  });
  const c = audit.sessionControls({ snapshot: s.snapshot, evidences: s.evidences() }).find((x) => x.which === 'role-from-rejected');
  const outcome = await audit.runSessionControl(c, { snapshot: s.snapshot, client: limited });
  assert.equal(outcome.result, 'not run');
  assert.match(outcome.reason, /429/);
});

// ---------------------------------------------------------------------------
// Review follow-ups (2026-12-21): H1, H2, M2, L4, and guards for the reviewer's deliberate breaks
// ---------------------------------------------------------------------------

const X = Keypair.random().publicKey();
const G2 = Keypair.random().publicKey();
const NEWG = Keypair.random().publicKey();
const ISSUER = Keypair.random().publicKey();
const rec = (n, source, operations, { successful = true, ledger = 102 } = {}) => ({
  record: { hash: hx(n), ledger, successful, source_account: source, fee_account: source, fee_charged: '100', memo_type: 'none', paging_token: String((BigInt(ledger) << 32n) + BigInt(n)) },
  operations: operations.map((o) => ({ source_account: source, ...o })),
});
/** A synthetic session: ledger records, account states (start balances and the ledger now), and one evidence file. */
function scene({ txs, accounts, start, transactions, gifts }) {
  const client = () => memoryHorizon({ txs, startLedger: 100, accounts: new Map(Object.entries(accounts).map(([k, a]) => [k, { sequence: '4294967300', older: 50, ...a }])) });
  const evidence = {
    name: 'synthetic.json',
    record: { version: 1, kind: 'novagift-rehearsal-run', mode: 'testnet', horizonUrl: HORIZON, startLedger: 100, accounts: start.accounts, balancesStart: start.balances, transactions, gifts },
  };
  return { client, evidence, run: () => audit.auditSession({ evidences: [evidence] }, { client: client() }) };
}
const namedD = { accounts: { distribution: D }, balances: { [D]: String(startBalance[D]) } };
const quietD = { [D]: { balance: startBalance[D], sequence: '4294967400' } };
const gift = (id, recipient, extra = {}) => ({ id, amountStroops: '30000000', recipient, ...extra });

// H1. A money entry whose operation the audit does not decode is refused, whoever paid.
for (const [type, op] of [
  ['account_merge', { type: 'account_merge', account: X, into: G2 }],
  ['path_payment_strict_receive', { type: 'path_payment_strict_receive', from: X, to: G2, asset_type: 'native', amount: '3.0000000', source_asset_type: 'native', source_amount: '3.0000000', source_max: '3.0000000' }],
]) {
  test('H1: an outsider\'s ' + type + ' listed as a gift payout is refused: the audit does not decode it', async () => {
    const s = scene({
      txs: [rec(20, X, [op])], accounts: quietD, start: namedD, gifts: [gift('g', G2)],
      transactions: [{ label: 'an outsider pays the guest, listed as a gift payout', kind: 'gift-payout', giftId: 'g', hash: hx(20), ledger: 102, source: X, destination: G2, operation: type, amountStroops: '30000000', status: 'confirmed' }],
    });
    const report = await s.run();
    assert.equal(report.ok, false, 'the audit passed a ' + type + ' it never decoded as a gift payout');
    assert.ok(failsWith(report, 'tx', new RegExp('the audit does not decode operations of type ' + type + ', so it cannot check who paid whom')), failures(report).join('\n'));
  });
}

// H2. Only one account may be named distribution across the snapshot and every file.
for (const s of SESSIONS) {
  test(s.date + ': H2: a second account named distribution in an evidence file is refused', async () => {
    const evidences = structuredClone(s.evidences());
    const record = evidences.find((e) => e.record.transactions.some(isTransfer)).record;
    const t = record.transactions.find(isTransfer);
    record.accounts['payouts.distribution'] = t.source;
    Object.assign(t, { kind: 'gift-payout', giftId: 'test-second-distribution' });
    record.gifts = [...(record.gifts ?? []), { id: 'test-second-distribution', amountStroops: t.amountStroops, recipient: t.destination }];
    const report = await run(s, evidences);
    assert.equal(report.ok, false, 'the audit accepted a gift payout from a second account named distribution');
    assert.ok(failsWith(report, 'distribution', /2 accounts are named distribution/), failures(report).join('\n'));
  });
}

// B3, B4. The ledger's sender is compared for an account creation and for a path payment too.
test('B3: a hidden payer on an account creation is refused with the funder mismatch', async () => {
  const s = scene({
    txs: [rec(30, H, [{ type: 'create_account', funder: H, account: NEWG, starting_balance: '3.0000000' }])], accounts: quietD, start: namedD, gifts: [gift('g', NEWG)],
    transactions: [{ label: 'the host creates a wallet, listed as a payout by distribution', kind: 'gift-payout', giftId: 'g', hash: hx(30), ledger: 102, opSource: D, destination: NEWG, operation: 'create_account', amountStroops: '30000000', status: 'confirmed' }],
  });
  const report = await s.run();
  assert.equal(report.ok, false, 'the audit passed an account creation by the host listed as paid by the distribution account');
  assert.ok(failsWith(report, 'tx', new RegExp('funder is ' + H + ' on the ledger, ' + D + ' in the evidence')), failures(report).join('\n'));
});

test('B4: a hidden payer on a USDC path payment is refused with the sender mismatch', async () => {
  const s = scene({
    txs: [rec(31, H, [{ type: 'path_payment_strict_send', from: H, to: NEWG, source_asset_type: 'native', source_amount: '3.0000000', asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER, amount: '0.7500000', destination_min: '0.7000000' }])],
    accounts: quietD, start: namedD, gifts: [gift('g', NEWG)],
    transactions: [{ label: 'the host path-pays a guest, listed as a USDC payout by distribution', kind: 'gift-payout', giftId: 'g', hash: hx(31), ledger: 102, opSource: D, destination: NEWG, operation: 'path_payment_strict_send', asset: 'USDC:' + ISSUER, destMinStroops: '7000000', amountStroops: '30000000', status: 'confirmed' }],
  });
  const report = await s.run();
  assert.equal(report.ok, false, 'the audit passed a path payment by the host listed as paid by the distribution account');
  assert.ok(failsWith(report, 'tx', new RegExp('sender is ' + H + ' on the ledger, ' + D + ' in the evidence')), failures(report).join('\n'));
});

// B1, B11. Only confirmed entries supply either side of an inferred distribution role.
test('B1: a rejected payout does not give the host the paying side, so a payment to the host is not a deposit', async () => {
  const s = scene({
    txs: [rec(40, Y, [{ type: 'payment', from: Y, to: H, asset_type: 'native', amount: '1.0000000' }])],
    accounts: { [H]: { balance: startBalance[H] + 10000000n } }, start: { accounts: { host: H }, balances: { [H]: String(startBalance[H]) } },
    gifts: [gift('g2', GUEST, { expectedPayouts: 0 })],
    transactions: [
      { label: 'someone pays the host, listed as a deposit', kind: 'gift-funding', hash: hx(40), ledger: 102, source: Y, destination: H, operation: 'payment', amountStroops: '10000000', status: 'confirmed' },
      { label: 'a payout from the host, recorded as rejected', kind: 'gift-payout', giftId: 'g2', hash: hx(98), source: H, destination: GUEST, operation: 'payment', amountStroops: '30000000', status: 'rejected' },
    ],
  });
  const report = await s.run();
  assert.equal(report.ok, false, 'the rejected payout made the host count as the account that receives deposits');
  assert.ok(failsWith(report, 'tx', /a deposit must be paid into the account that receives deposits \(none known/), failures(report).join('\n'));
});

for (const status of ['not-applied', 'failed']) {
  test('B11: a deposit recorded as ' + status + ' and aimed at the host does not make the host the distribution account', async () => {
    const failedDeposit = rec(41, Y, [{ type: 'payment', from: Y, to: H, asset_type: 'native', amount: '1.0000000' }], { successful: false, ledger: 103 });
    const deposit = { label: 'a deposit aimed at the host, recorded as ' + status, kind: 'gift-funding', hash: status === 'failed' ? hx(41) : hx(97), source: Y, destination: H, operation: 'payment', amountStroops: '10000000', status, ...(status === 'failed' ? { ledger: 103 } : {}) };
    const s = scene({
      txs: [PAYMENT, ...(status === 'failed' ? [failedDeposit] : [])],
      accounts: { [H]: { balance: startBalance[H] - 30000000n - 100n, sequence: '4294967297' }, [GUEST]: { balance: startBalance[GUEST] + 30000000n } },
      start: { accounts: { host: H, guest: GUEST }, balances: { [H]: String(startBalance[H]), [GUEST]: String(startBalance[GUEST]) } },
      gifts: [gift('g1', GUEST)], transactions: [payout, deposit],
    });
    const report = await s.run();
    assert.equal(report.ok, false, 'the ' + status + ' deposit made the host count as the account that receives deposits');
    assert.ok(failsWith(report, 'tx', /a gift payout must be paid by the account that receives deposits \(none known/), failures(report).join('\n'));
  });
}

// B9. role-from-rejected runs only when its untampered starting point passes.
test('B9: role-from-rejected is "not run" when its untampered starting point does not pass', async () => {
  const s = SESSIONS[1];
  // Without the deposits, the distribution role cannot be inferred once the names are removed.
  const evidences = s.evidences().map((e) => ({ name: e.name, record: { ...e.record, transactions: e.record.transactions.filter((t) => t.kind !== 'gift-funding') } }));
  const c = audit.sessionControls({ snapshot: s.snapshot, evidences }).find((x) => x.which === 'role-from-rejected');
  const outcome = await audit.runSessionControl(c, { snapshot: s.snapshot, client: s.client() });
  assert.equal(outcome.result, 'not run', 'the control ran although its starting point fails');
  assert.match(outcome.reason, /its untampered starting point does not pass/);
});

// L4. A control that stops on a programming error says so; only ledger read errors are reported as the ledger.
test('L4: a control that stops on a programming error reports that error, not an unreadable ledger', async () => {
  const s = SESSIONS[1];
  const c = audit.sessionControls({ snapshot: s.snapshot, evidences: s.evidences() }).find((x) => x.which === 'role-from-rejected');
  const broken = s.client((path) => {
    if (path === '/transactions/' + 'deadbeef'.repeat(8)) throw new TypeError('record.operations is not iterable');
  });
  const outcome = await audit.runSessionControl(c, { snapshot: s.snapshot, client: broken });
  assert.equal(outcome.result, 'not run');
  assert.doesNotMatch(outcome.reason, /the ledger could not be read/, 'a programming error was reported as an unreadable ledger');
  assert.match(outcome.reason, /TypeError: record\.operations is not iterable/);
});

// B7, M2. A control that passes fails the run; the closing line counts what failed as it must and what did not run.
test('B7: a control that passes makes the run fail', async () => {
  assert.equal(typeof audit.runControls, 'function', 'the controls are run only inside main(), so nothing can check what it does with a control that passed');
  const s = SESSIONS[1];
  const evidences = s.evidences();
  const passing = { which: 'test-untampered', what: 'the untampered evidence, as if it were a tampered copy', evidences, alone: null };
  const result = await audit.runControls({ snapshot: s.snapshot, evidences, client: s.client(), controls: [passing] });
  assert.equal(result.ok, false, 'a control that passed was ignored');
  assert.equal(result.counts.passed, 1);
  assert.match(audit.closingLine({ ok: result.ok, controls: result.counts }), /^\[audit\] FAIL/);
});

test('M2: the closing line counts the controls that failed as they must and those not run, and never claims all failed when one did not run', async () => {
  assert.equal(typeof audit.closingLine, 'function', 'the closing line is built only inside main(), where it always claims every control copy fails');
  const s = SESSIONS[1];
  const all = await audit.runControls({ snapshot: s.snapshot, evidences: s.evidences(), client: s.client() });
  assert.deepEqual(all.counts, { failed: 14, notRun: 0, passed: 0 });
  assert.equal(audit.closingLine({ ok: all.ok, controls: all.counts }), '[audit] PASS every transaction, balance and gift matches the ledger; all 14 control copies failed as they must');
  // No confirmed transfer: the two wrong-payer controls cannot be built.
  const noTransfer = s.evidences().map((e) => ({ name: e.name, record: { ...e.record, transactions: e.record.transactions.filter((t) => !isTransfer(t) && t.kind !== 'return') } }));
  const some = await audit.runControls({ snapshot: s.snapshot, evidences: noTransfer, client: s.client() });
  assert.equal(some.counts.notRun, 2);
  const line = audit.closingLine({ ok: true, controls: some.counts });
  assert.doesNotMatch(line, /every control copy fails|all \d+ control copies failed/);
  assert.match(line, new RegExp('; ' + some.counts.failed + ' control copies failed as they must, 2 not run \\(neither a pass nor a failure\\)$'));
  assert.equal(audit.closingLine({ ok: true, controls: null }), '[audit] PASS every transaction, balance and gift matches the ledger');
});
