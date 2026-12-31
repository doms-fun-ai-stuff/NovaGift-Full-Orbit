import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StrKey } from '@stellar/stellar-sdk';
import { auditBeneficiaries, formatCheck, readAuditRows, readHistory, runAudit, settingsForAudit } from './beneficiary-audit.mjs';
import { rigPorts, TESTNET_PASSPHRASE } from '../rig/lib/config.mjs';

const [A, B, C, D, X, issuer] = [1, 2, 3, 4, 5, 6].map((n) => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, n)));
const hash = (n) => n.toString(16).padStart(64, '0');
const at = new Date('2030-01-01T12:00:00Z');
const unit = 10_000_000n;

function movement(n, source, destination, amount) {
  return {
    hash: hash(n), source_account: source, successful: true, operation_count: 1,
    operations: [{
      transaction_hash: hash(n), transaction_successful: true, source_account: source,
      type: 'payment', from: source, to: destination, asset_type: 'native', amount,
    }],
  };
}

// ledger-probes.test.mjs fixture, with L3's second payout settled. The DIRECT
// total is 8, but B's gift is 3 and C's is 1. One XLM goes back to owner A.
function fixture() {
  const event = { id: 'e', projectId: 'p', eventType: 'DIRECT', project: { ownerWallet: A }, amountAtomic: 8n * unit, refundedAtomic: unit };
  const passes = [B, C].map((walletAddress, i) => ({
    id: i ? 'c' : 'b', projectId: 'p', qrCodeId: null, claimTxHash: hash(i + 1), walletAddress,
    reservedAmount: i ? '1' : '3', recipient: { id: 'r' + i, projectId: 'p', amount: i ? '1' : '3', status: 'OPENED' },
  }));
  const jobs = [...passes, { id: 'e', walletAddress: A, reservedAmount: '1' }].map((pass, i) => ({
    id: 'j' + i, dedupeKey: i === 2 ? 'refund:e:one' : 'qr_payout:' + pass.id,
    txHash: hash(i + 1), confirmedAt: at, failedAt: null,
    payload: {
      sponsorType: i === 2 ? 'REFUND' : 'GIFT', recipient: pass.walletAddress, recipientId: pass.recipient?.id,
      projectId: 'p', eventId: 'e', claimId: pass.id, assetCode: 'XLM',
      amount: pass.reservedAmount, amountAtomic: String(BigInt(pass.reservedAmount) * unit),
    },
  }));
  return {
    distribution: D, usdcIssuer: issuer, events: [event], jobs, passes, tickets: [], thanks: [], unlinkedNotices: 0,
    transactions: [movement(1, D, B, '3.0000000'), movement(2, D, C, '1'), movement(3, D, A, '1'), movement(4, A, D, '10')],
  };
}

function rejected(input, id) {
  const result = auditBeneficiaries(input);
  assert.equal(result.ok, false);
  assert.ok(result.checks.some((c) => c.id === id && c.status === 'FAIL'), id);
}

test('settled control, including a new wallet, passes without mutating the evidence', () => {
  const s = fixture();
  Object.assign(s.transactions[1].operations[0], { type: 'create_account', funder: D, account: C, starting_balance: '1' });
  const before = structuredClone(s);
  const report = auditBeneficiaries(s);
  assert.equal(report.ok, true);
  assert.equal(report.giftDebits, 4n * unit);
  assert.equal(report.refunds, unit);
  assert.ok(report.checks.length > 0 && report.checks.every((c) => c.status === 'PASS'));
  assert.deepEqual(s, before);
});

test('L2 refund job and actual payment agree on a different wallet', () => {
  const s = fixture();
  s.jobs[2].payload.recipient = s.transactions[2].operations[0].to = X;
  rejected(s, 'refund-owner');
});

test('L3 swapped jobs and transfers still balance but both miss their beneficiaries', () => {
  const s = fixture();
  s.jobs[0].payload.recipient = s.transactions[0].operations[0].to = C;
  s.jobs[1].payload.recipient = s.transactions[1].operations[0].to = B;
  rejected(s, 'job-wallet');
  rejected(s, 'ledger-credit');
});

test('L5 an orphan redeemed pass cannot vanish when grouped by event', () => {
  const s = fixture();
  s.passes.push({ ...s.passes[0], id: 'lost', projectId: 'no-event' });
  rejected(s, 'pass-event');
  rejected(s, 'one-job');
});

for (const [name, id, change] of [
  ['one stroop too much in both job and ledger', 'job-amount', (s) => {
    s.jobs[0].payload.amountAtomic = '30000001';
    s.jobs[0].payload.amount = s.transactions[0].operations[0].amount = '3.0000001';
  }],
  ['recipient amount changed', 'gift-amount', (s) => { s.passes[0].recipient.amount = '2'; }],
  ['sub-stroop damage', 'gift-amount', (s) => { s.passes[0].reservedAmount = '3.00000001'; }],
  ['payout display disagrees with debit', 'job-amount', (s) => { s.jobs[0].payload.amount = '4'; }],
  ['wrong JSON type for a debit', 'job-amount', (s) => { s.jobs[0].payload.amountAtomic = ['30000000']; }],
  ['thank-you notification without a reply or a pass', 'notice-pass', (s) => { s.unlinkedNotices = 1; }],
  ['missing wallet', 'job-wallet', (s) => { s.passes[0].walletAddress = null; }],
  ['missing receipt', 'receipt', (s) => { s.passes[0].claimTxHash = null; }],
  ['pending job', 'confirmed', (s) => { s.jobs[1].confirmedAt = null; }],
  ['failure after confirmation', 'confirmed', (s) => { s.jobs[0].failedAt = at; }],
  ['second job for one gift', 'one-job', (s) => { s.jobs.push({ ...s.jobs[0], id: 'extra' }); }],
  ['job for a different project', 'job-binding', (s) => { s.jobs[0].payload.projectId = 'other'; }],
  ['job for a different recipient row', 'job-binding', (s) => { s.jobs[0].payload.recipientId = 'r1'; }],
  ['wrong job key', 'job-binding', (s) => { s.jobs[0].dedupeKey = 'qr_payout:c'; }],
  ['orphan job', 'job-claim', (s) => { s.jobs[0].payload.claimId = 'gone'; }],
  ['one transaction used for two jobs', 'one-transaction', (s) => { s.jobs[1].txHash = hash(1); }],
  ['lost response and a second credit', 'outflow', (s) => { s.transactions.push(movement(9, D, B, '3')); }],
  ['repeated history record', 'one-transaction', (s) => { s.transactions.push(s.transactions[0]); }],
  ['two operations', 'ledger-credit', (s) => { s.transactions[0].operations.push(s.transactions[0].operations[0]); }],
  ['missing transaction', 'one-transaction', (s) => { s.transactions.shift(); }],
  ['failed transaction', 'ledger-credit', (s) => { s.transactions[0].successful = false; }],
  ['wrong operation source', 'ledger-credit', (s) => { s.transactions[0].operations[0].from = X; }],
  ['wrong ledger payee only', 'ledger-credit', (s) => { s.transactions[0].operations[0].to = C; }],
  ['wrong ledger amount only', 'ledger-credit', (s) => { s.transactions[0].operations[0].amount = '2.9999999'; }],
  ['wrong refund operation', 'ledger-credit', (s) => { s.transactions[2].operations[0].to = C; }],
  ['refund to a new account', 'ledger-credit', (s) => {
    Object.assign(s.transactions[2].operations[0], { type: 'create_account', funder: D, account: A, starting_balance: '1' });
  }],
  ['unowned refund', 'refund-owner', (s) => { s.events[0].project.ownerWallet = null; }],
  ['wrong asset', 'ledger-credit', (s) => { s.transactions[0].operations[0].asset_type = 'credit_alphanum4'; }],
  ['unrelated operation record', 'ledger-credit', (s) => { s.transactions[0].operations[0].transaction_hash = hash(2); }],
]) {
  test(name, () => { const s = fixture(); change(s); rejected(s, id); });
}

function spot() {
  const s = fixture();
  s.events.push({ id: 'qr', projectId: 'pool', eventType: 'POOL', project: { ownerWallet: A }, amountAtomic: 3n * unit, refundedAtomic: 0n });
  Object.assign(s.passes[0], { projectId: 'pool', recipient: null, qrCodeId: 'ticket' });
  Object.assign(s.jobs[0].payload, { projectId: 'pool', eventId: 'qr', sponsorType: 'CLAIM_PASS', codeId: 'ticket', recipientId: undefined });
  s.tickets.push({ id: 'ticket', eventId: 'qr', claimPass: { id: 'b' }, claimTxHash: hash(1) });
  return s;
}

test('one saved spot and its used ticket share exactly one payout and two receipts', () => {
  const s = spot();
  assert.equal(auditBeneficiaries(s).ok, true);
  s.tickets[0].claimTxHash = hash(2);
  rejected(s, 'ticket-pass');
  s.tickets[0].eventId = 'missing';
  rejected(s, 'ticket-event');
  s.tickets.length = 0;
  rejected(s, 'pass-ticket');
});

function directScan() {
  const s = spot();
  s.passes.shift();
  s.tickets[0].claimPass = null;
  s.jobs[0].dedupeKey = 'qr_payout:ticket';
  Object.assign(s.jobs[0].payload, { claimId: 'ticket', sponsorType: 'QR_EVENT', codeId: null });
  return s;
}

test('direct scans without a ticket wallet warn by default but must still settle exactly once', async () => {
  const s = directScan();
  const settings = settingsForAudit({}, { ...offset, ...simSettings });
  const result = await runAudit(settings, memoryRig(s));
  assert.equal(result.ok, true);
  assert.equal(result.giftDebits, 4n * unit);
  assert.deepEqual(result.checks.filter((line) => line.status !== 'PASS'), [
    { id: 'unverified-direct-scans', status: 'WARN', checked: 1, failed: 0 },
  ]);
  assert.ok(result.checks.some((c) => c.id === 'ledger-credit' && c.checked === 3));
  assert.ok(result.checks.some((c) => c.id === 'job-wallet' && c.checked === 1));
  assert.ok(!result.checks.some((c) => c.id === 'ticket-wallet'));
  const strict = settingsForAudit({ strict: true }, { ...offset, ...simSettings });
  const failure = await runAudit(strict, memoryRig(s));
  assert.equal(failure.ok, false);
  assert.ok(failure.checks.some((c) => c.id === 'unverified-direct-scans' && c.status === 'FAIL' && c.failed === 1));
  assert.equal((await runAudit(strict, memoryRig(fixture()))).ok, true);
});

test('four unverified direct scans share one warning, with each ledger credit accounted for', async () => {
  const s = directScan();
  for (let n = 5; n <= 7; n++) {
    const id = 'scan' + n;
    s.tickets.push({ ...s.tickets[0], id, walletAddress: null, claimTxHash: hash(n) });
    s.jobs.push({ ...s.jobs[0], id: 'j' + n, txHash: hash(n), dedupeKey: 'qr_payout:' + id,
      payload: { ...s.jobs[0].payload, claimId: id } });
    s.transactions.push(movement(n, D, B, '3'));
  }
  const report = await runAudit(settingsForAudit({}, { ...offset, ...simSettings }), memoryRig(s));
  assert.equal(report.ok, true);
  assert.equal(report.giftDebits, 13n * unit);
  const warnings = report.checks.filter((line) => line.status === 'WARN');
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].checked, 4);
  assert.ok(report.checks.some((c) => c.id === 'ledger-credit' && c.checked === 6));
  assert.match(formatCheck(warnings[0]), /^WARN  unverified-direct-scans  4  .*wallet.*ticket/);
});

test('an unverified scan compares the job with both the event and the actual credit', () => {
  const s = directScan();
  s.jobs[0].payload.amountAtomic = '30000001';
  s.jobs[0].payload.amount = '3.0000001';
  rejected(s, 'job-amount');
  rejected(s, 'ledger-credit');
});

for (const [name, id, change] of [
  ['wrong destination', 'ledger-credit', (s) => { s.transactions[0].operations[0].to = X; }],
  ['wrong amount', 'ledger-credit', (s) => { s.transactions[0].operations[0].amount = '3.0000001'; }],
  ['missing job wallet', 'ledger-credit', (s) => { s.jobs[0].payload.recipient = null; }],
  ['missing payment', 'one-transaction', (s) => { s.transactions.shift(); }],
  ['second payment', 'outflow', (s) => { s.transactions.push(movement(9, D, B, '3')); }],
  ['invalid stored wallet', 'ticket-wallet', (s) => { s.tickets[0].walletAddress = ''; }],
  ['wrong debit on both records', 'job-amount', (s) => {
    s.jobs[0].payload.amountAtomic = '40000000';
    s.jobs[0].payload.amount = s.transactions[0].operations[0].amount = '4';
  }],
]) {
  test('direct scan rejects ' + name, () => { const s = directScan(); change(s); rejected(s, id); });
}

test('a direct ticket without independent wallet evidence cannot pass on the job alone in strict mode', () => {
  const s = directScan();
  rejected({ ...s, strict: true }, 'unverified-direct-scans');
  s.tickets[0].walletAddress = B;
  assert.equal(auditBeneficiaries(s).ok, true);
  s.tickets[0].walletAddress = C;
  rejected(s, 'job-wallet');
  s.events[1].amountAtomic++;
  rejected(s, 'job-amount');
});

test('only the project owner can be addressed, for a confirmed gift on that pass', () => {
  const s = fixture();
  const notification = { type: 'THANK_YOU', walletAddress: A };
  s.thanks.push({ claimPassId: 'b', notification });
  assert.equal(auditBeneficiaries(s).ok, true);
  notification.walletAddress = X;
  rejected(s, 'thank-you');
  notification.walletAddress = A;
  s.jobs[0].confirmedAt = null;
  rejected(s, 'thank-you');
  s.jobs[0].confirmedAt = at;
  s.thanks[0].claimPassId = 'absent';
  rejected(s, 'thank-you');
});

for (const [name, made] of [['a scanned ticket', directScan], ['a collected saved spot', spot]]) {
  test('a thank-you for ' + name + ' belongs to its confirmed payment and is addressed to the host of the event', () => {
    const s = made();
    const notification = { type: 'THANK_YOU', walletAddress: A };
    s.eventThanks = [{ qrCodeId: 'ticket', payoutId: 'j0', notification }];
    const report = auditBeneficiaries(s);
    assert.equal(report.ok, true);
    assert.ok(report.checks.some((line) => line.id === 'event-thank-you' && line.checked === 1));
    notification.walletAddress = X;
    rejected(s, 'event-thank-you');
    notification.walletAddress = A;
    s.eventThanks[0].payoutId = 'j1';
    rejected(s, 'event-thank-you');
    s.eventThanks[0].payoutId = 'j0';
    s.jobs[0].confirmedAt = null;
    rejected(s, 'event-thank-you');
    s.jobs[0].confirmedAt = at;
    s.eventThanks[0].qrCodeId = 'absent';
    rejected(s, 'event-thank-you');
  });
}

test('USDC checks the XLM sent, sim issuer, promised minimum and credited USDC separately', () => {
  const s = fixture();
  const payout = s.jobs[0].payload;
  const op = s.transactions[0].operations[0];
  Object.assign(payout, { requestedAsset: 'USDC', minReceiveAtomic: '7000000', deliveredAsset: 'USDC', deliveredAmountAtomic: '7500000' });
  Object.assign(op, { type: 'path_payment_strict_send', source_asset_type: 'native', source_amount: '3',
    asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, destination_min: '0.7', amount: '0.75' });
  assert.equal(auditBeneficiaries(s).ok, true);
  for (const [field, value] of Object.entries({ source_amount: '2', to: X, asset_issuer: X, amount: '0.74', destination_min: '0.6' })) {
    const prior = op[field];
    op[field] = value;
    rejected(s, 'ledger-credit');
    op[field] = prior;
  }
  payout.deliveredAmountAtomic = '6900000';
  op.amount = '0.69';
  rejected(s, 'ledger-credit');
});

test('an explicitly recorded fallback delivers the entire gift in XLM', () => {
  const s = fixture();
  Object.assign(s.jobs[0].payload, { requestedAsset: 'USDC', fallbackReason: 'no_path', deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000' });
  assert.equal(auditBeneficiaries(s).ok, true);
  s.jobs[0].payload.deliveredAmountAtomic = '29999999';
  rejected(s, 'ledger-credit');
});

function memoryDb(s, mode = 'on') {
  const table = (rows, filter) => ({
    async findMany({ where, select }) {
      assert.deepEqual(where, filter);
      assert.doesNotMatch(JSON.stringify(select), /"(code|email|text|tokenHash|txXdr|message)"/);
      return rows.map((row) => Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])));
    },
  });
  return {
    async $queryRaw(strings) {
      assert.equal(strings.join(''), 'SHOW transaction_read_only');
      return [{ transaction_read_only: mode }];
    },
    qrEvent: table(s.events), claimPass: table(s.passes, { status: 'REDEEMED' }),
    qrCode: table(s.tickets, { status: 'USED' }), outbox: table(s.jobs, { type: 'QR_PAYOUT' }),
    giftThankYou: table(s.thanks),
    eventThankYou: table(s.eventThanks ?? []),
    notification: { async count({ where }) {
      assert.deepEqual(where, { type: 'THANK_YOU', thankYou: null, eventThankYou: null });
      return s.unlinkedNotices;
    } },
  };
}

const ports = rigPorts(5000);
const simSettings = {
  NETWORK_PASSPHRASE: TESTNET_PASSPHRASE, DISTRIBUTION_ACCOUNT: D, RIG_MODE: 'sim',
  DATABASE_URL: 'postgresql://127.0.0.1:' + ports.db + '/novagift_sim',
  HORIZON_URL: 'http://127.0.0.1:' + ports.sim,
};
const offset = { RIG_PORT_OFFSET: '5000' };

test('settings pick the shifted sim and fail closed on mixed copies, remote endpoints and wrong modes', () => {
  const env = { ...simSettings, ...offset };
  const rig = settingsForAudit({ settings: 'rig' }, offset, (mode, shift) => {
    assert.equal(mode, 'sim');
    assert.equal(shift, 5000);
    return simSettings;
  });
  assert.deepEqual(settingsForAudit({ settings: 'env' }, env), rig);
  assert.equal(rig.distribution, D);
  assert.equal(new URL(rig.baseUrl).port, String(ports.sim));
  assert.match(new URL(rig.databaseUrl).searchParams.get('options'), /default_transaction_read_only=on/);
  for (const change of [
    { RIG_PORT_OFFSET: '1' }, { RIG_PORT_OFFSET: '-1' }, { RIG_MODE: 'unknown' }, { NODE_ENV: 'production' },
    { HORIZON_URL: 'https://outside.invalid' }, { NETWORK_PASSPHRASE: 'unknown' },
    { DATABASE_URL: 'postgresql://outside.invalid/other' }, { DISTRIBUTION_ACCOUNT: 'invalid' },
  ]) assert.throws(() => settingsForAudit({ settings: 'env' }, { ...env, ...change }));
  assert.throws(() => settingsForAudit({ mode: 'unsupported' }, env));
});

test('refuses a writable session before reading tables', async () => {
  await assert.rejects(readAuditRows(memoryDb(fixture(), 'off')), /read-only-required/);
});

function memoryRig(s, { moved = false, wrongServer = false, wrongHealth = null } = {}) {
  // The ledger number moves at every read, as it does while empty ledgers close on their own. Only a
  // transaction that lands moves the simulator's count of them and the newest ledger that holds one.
  let ledger = 10;
  let landed = 3;
  return {
    connect: async (_url, run) => run({
      async $transaction(callback, options) {
        assert.equal(options.isolationLevel, 'RepeatableRead');
        return callback(memoryDb(s));
      },
    }),
    client: {
      async get(path) {
        if (path === '/') return { status: 200, body: {
          network_passphrase: TESTNET_PASSPHRASE, horizon_version: wrongServer ? 'unknown' : 'novagift-sim-1',
          history_latest_ledger: ledger++,
        } };
        if (path === '/health') {
          const answer = { status: 200, body: { ok: true, role: 'sim-horizon', ledger: 4 + landed, latestLedger: ledger, transactions: landed, ...wrongHealth } };
          if (moved) landed += 1;
          return answer;
        }
        if (path === '/__sim/assets') return { status: 200, body: { usdc: { code: 'USDC', issuer } } };
        const page = (records) => ({ status: 200, body: { _embedded: { records } } });
        if (path.startsWith('/accounts/' + D + '/transactions?')) {
          const cursor = Number(new URLSearchParams(path.split('?')[1]).get('cursor'));
          return page(s.transactions.slice(cursor, cursor + 200).map((tx, i) => ({
            hash: tx.hash, source_account: tx.source_account, successful: tx.successful,
            operation_count: tx.operation_count, paging_token: String(cursor + i + 1),
          })));
        }
        const found = s.transactions.find((tx) => path === '/transactions/' + tx.hash + '/operations?limit=200');
        if (found) return page(found.operations);
        throw new Error('unexpected read');
      },
    },
  };
}

test('reads all consumed rows, paged operations and the owner notice through a read-only in-memory session', async () => {
  const s = spot();
  s.thanks.push({ claimPassId: 'c', notification: { type: 'THANK_YOU', walletAddress: A } });
  s.transactions.push({ ...movement(7, D, B, '3'), successful: false });
  for (let i = 10; i < 210; i++) s.transactions.unshift(movement(i, A, D, '2'));
  const settings = settingsForAudit({}, { ...offset, ...simSettings });
  const report = await runAudit(settings, memoryRig(s));
  assert.equal(report.ok, true);
  assert.ok(report.checks.some((line) => line.id === 'thank-you' && line.checked === 1));
  assert.ok(report.checks.some((line) => line.id === 'ticket-pass' && line.checked === 1));
  s.passes[0].walletAddress = X;
  assert.equal((await runAudit(settings, memoryRig(s))).ok, false);
  s.passes[0].walletAddress = B;
  s.transactions.push(movement(8, D, B, '3'));
  assert.equal((await runAudit(settings, memoryRig(s))).ok, false);
});

test('a changing ledger, a wrong simulator, a broken page or a missing operation cannot give a pass', async () => {
  const s = fixture();
  const settings = settingsForAudit({}, { ...offset, ...simSettings });
  await assert.rejects(runAudit(settings, memoryRig(s, { moved: true })), /ledger-moved/);
  // Empty ledgers that close during the reading are not movement: the ledger number alone decides nothing.
  assert.equal((await runAudit(settings, memoryRig(s))).ok, true);
  const fake = memoryRig(s, { wrongServer: true });
  fake.connect = () => assert.fail('must not connect');
  await assert.rejects(runAudit(settings, fake), /sim-required/);
  for (const wrongHealth of [{ role: 'mail-sink' }, { transactions: undefined }, { ledger: '7' }]) {
    const unreadable = memoryRig(s, { wrongHealth });
    unreadable.connect = () => assert.fail('must not connect');
    await assert.rejects(runAudit(settings, unreadable), /sim-required/);
  }
  for (const status of [200, 404, 429]) {
    await assert.rejects(readHistory({ get: async () => ({ status, body: {} }) }, D), /incomplete/);
  }
  s.transactions[0].operations = [];
  await assert.rejects(runAudit(settings, memoryRig(s)), /incomplete-operations/);
});

test('empty and malformed evidence cannot pass or disclose the input in the report', () => {
  const s = fixture();
  s.jobs[0].payload.recipient = s.passes[0].walletAddress = 'private input';
  s.transactions[0].operations[0].to = 'private input';
  const report = auditBeneficiaries(s);
  assert.equal(report.ok, false);
  assert.doesNotMatch(JSON.stringify(report), /private input/);
  s.jobs[0].payload = null;
  rejected(s, 'job-claim');
  for (const key of ['passes', 'tickets', 'jobs', 'transactions', 'events']) s[key] = [];
  rejected(s, 'run');
});

test('a matching refund job and transfer leave a second reserved refund missing', () => {
  const s = fixture();
  s.events[0].refundedAtomic = 2n * unit;
  rejected(s, 'refund-reservation');
});

test('a reservation without any refund job or transfer fails even by one stroop', () => {
  const s = fixture();
  s.jobs.splice(2, 1);
  s.transactions.splice(2, 1);
  s.events[0].refundedAtomic = 1n;
  rejected(s, 'refund-reservation');
  s.events[0].refundedAtomic = 0n;
  assert.equal(auditBeneficiaries(s).refunds, 0n);
});

test('two individually matching refund transfers exceed the independently reserved refund total', () => {
  const s = spot();
  s.jobs.push({ ...s.jobs[2], id: 'extra', dedupeKey: 'refund:e:two', txHash: hash(5) });
  s.transactions.push(movement(5, D, A, '1'));
  // Another event's reservation must never offset the extra payment.
  s.events[1].refundedAtomic = unit;
  rejected(s, 'refund-reservation');
  s.events[0].refundedAtomic = 2n * unit;
  s.events[1].refundedAtomic = 0n;
  assert.equal(auditBeneficiaries(s).refunds, 2n * unit);
});

test('the read-only audit loads exact reservation stroops and rejects even a one-stroop overrun', async () => {
  const s = fixture();
  s.events[0].refundedAtomic -= 1n;
  const rows = await readAuditRows(memoryDb(s));
  assert.equal(rows.events[0].refundedAtomic, unit - 1n);
  rejected({ ...s, ...rows }, 'refund-reservation');
});
