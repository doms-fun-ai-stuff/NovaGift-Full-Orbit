// The whole live session, rehearsed on the in-process simulator: a snapshot,
// the three judged journeys' transactions written in their evidence shape
// (the specs write those files in Testnet mode only), a persona run written
// through run-evidence.mjs, and the round trip; then one audit over all of it.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Asset, Keypair, Networks, Operation } from '@stellar/stellar-sdk';
import { auditSession, earlierReports, loadEvidence, runSessionControl, sessionControls, tamperedCopies, writeReports } from './audit.mjs';
import { buildSetupSupplement, buildSnapshotSupplement, writeSupplement } from './lib/supplements.mjs';
import { addEntry, addGift, createRunEvidence } from './lib/run-evidence.mjs';
import { parseAccountArgs, takeSnapshot } from './lib/session.mjs';
import { entriesOf, keypairs, startFixture } from './lib/sim-fixture.mjs';
import { walletSetFrom } from './lib/wallet-set.mjs';
import { runRoundTrip } from './round-trip.mjs';
import { writeSnapshot } from './snapshot.mjs';

let fx;
let snapshot;
let usdc;
let files;
const k = keypairs('host', 'distribution', 'guestA', 'guestB', 'guestC', 'usdcGuest', 'newAccount', 'recipient', 'roundTripA', 'roundTripB', 'preexisting');
const pk = (role) => k[role].publicKey();
const xlmText = (stroops) => `${Number(stroops) / 1e7} XLM`; // as tests/rig/support/evidence.ts prints amounts

/** One evidence item exactly as the journeys' evidenceTx() writes it. */
function item(label, record, { source, destination, operation, amountStroops, memo = null }) {
  return { label, hash: record.hash, ledger: record.ledger, source, operation, destination, amount: xlmText(amountStroops), memo, explorer: `https://stellar.expert/explorer/testnet/tx/${record.hash}` };
}
const pay = (from, to, xlm, memo) => item(memo ? `deposit ${memo}` : `${from} pays ${to}`, fx.run(k[from], Operation.payment({ destination: pk(to), asset: Asset.native(), amount: String(xlm) }), memo), { source: pk(from), destination: pk(to), operation: 'payment', amountStroops: xlm * 1e7, memo: memo ?? null });
const create = (from, to, xlm) => item(`${to} created by the payout`, fx.run(k[from], Operation.createAccount({ destination: pk(to), startingBalance: String(xlm) })), { source: pk(from), destination: pk(to), operation: 'create_account', amountStroops: xlm * 1e7 });
const fails = (report, id, pattern) => report.checks.some((c) => c.status === 'FAIL' && c.id === id && pattern.test(c.detail));
const failures = (report) => report.checks.filter((c) => c.status === 'FAIL').map((c) => `${c.id}: ${c.detail}`).join('\n');

before(async () => {
  fx = await startFixture();
  for (const role of ['host', 'distribution', 'guestA', 'roundTripA', 'roundTripB', 'preexisting']) await fx.fund(pk(role));
  const client = fx.client();
  const accounts = parseAccountArgs(['host', 'distribution', 'guestA', 'guestB', 'roundTripA', 'roundTripB'].map((r) => `${r}=${pk(r)}`));
  snapshot = await takeSnapshot(client, accounts, { mode: 'sim', networkPassphrase: Networks.TESTNET });
  writeSnapshot(join(fx.dir, 'snapshot.json'), snapshot);
  usdc = await fx.usdc();
  const usdcAsset = new Asset('USDC', usdc.issuer);

  // After the snapshot: Friendbot funds guest C and the USDC guest, who adds a USDC trustline (setup found on the ledger).
  await fx.fund(pk('guestC'));
  await fx.fund(pk('usdcGuest'));
  fx.run(k.usdcGuest, Operation.changeTrust({ asset: usdcAsset }));

  // Volunteer Night, as rig-testnet.json records it.
  const partial = pay('host', 'distribution', 2, 'NG-VN');
  const other = pay('host', 'distribution', 4, 'NG-OTHER');
  const wallet = pay('host', 'distribution', 4, 'NG-VN');
  const payoutA = pay('distribution', 'guestA', 3);
  const usdcRecord = fx.run(k.distribution, Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '3', destination: pk('usdcGuest'), destAsset: usdcAsset, destMin: '0.7425', path: [] }));
  const payoutB = create('distribution', 'guestB', 3);
  const vn = {
    mode: 'sim', network: Networks.TESTNET, horizon: fx.url, startedAt: new Date().toISOString(),
    event: { name: 'Volunteer Night', memo: 'NG-VN' },
    accounts: { host: pk('host'), distribution: pk('distribution'), guestA: pk('guestA'), guestB: pk('guestB') },
    deposits: [{ ...partial, label: 'partial deposit, pasted hash' }, { ...wallet, label: 'Fund with wallet' }],
    refusedDeposit: { ...other, label: 'deposit made for another event, refused for Volunteer Night' },
    payouts: [{ ...payoutA, label: 'guest A, existing account' }, { ...payoutB, label: 'guest B, account created by the payout' }],
    usdcPayout: {
      label: "Other Night's ticket taken as USDC by a wallet with a USDC trustline", hash: usdcRecord.hash, ledger: usdcRecord.ledger,
      source: pk('distribution'), operation: 'path_payment_strict_send', destination: pk('usdcGuest'),
      sent: '3 XLM', delivered: '0.75 USDC', minimumPromised: '0.7425 USDC', usdcIssuer: usdc.issuer, explorer: 'x',
    },
    balances: {},
  };

  // Standard gifts, as rig-testnet-standard.json records it.
  const std = {
    mode: 'sim', journey: 'standard-gifts', network: Networks.TESTNET, horizon: fx.url,
    accounts: { host: pk('host'), distribution: pk('distribution'), existingAccount: pk('guestA'), newAccount: pk('newAccount') },
    deposits: [{ ...pay('host', 'distribution', 9, 'NG-STD'), label: 'Fund with wallet' }],
    payouts: [{ ...pay('distribution', 'guestA', 3), label: 'recipient 1, existing account' }, { ...create('distribution', 'newAccount', 3), label: 'recipient 2, account created by the payout' }],
    refund: { ...pay('distribution', 'host', 3), label: 'unspent 3 XLM of the expired gift, back to the host' },
  };

  // Front door, as rig-testnet-front-door.json records it.
  const first = pay('host', 'distribution', 5, 'NG-FD1');
  const fd = {
    mode: 'sim', journey: 'front-door-gift', network: Networks.TESTNET, horizon: fx.url,
    accounts: { sender: pk('host'), distribution: pk('distribution'), recipient: pk('recipient') },
    deposits: [{ ...first, label: 'first gift, 5 XLM' }],
    payout: { ...create('distribution', 'recipient', 5), label: 'first gift claimed to a new account' },
    notRun: 'expiry and take-back of the second gift',
  };
  fd.deposits.push({ ...pay('host', 'distribution', 3, 'NG-FD2'), label: 'second gift, 3 XLM' });

  files = { vn: join(fx.dir, 'rig-sim.json'), std: join(fx.dir, 'rig-sim-standard.json'), fd: join(fx.dir, 'rig-sim-front-door.json'), persona: join(fx.dir, 'persona.json'), rt: join(fx.dir, 'round-trip.json') };
  writeFileSync(files.vn, JSON.stringify(vn));
  writeFileSync(files.std, JSON.stringify(std));
  writeFileSync(files.fd, JSON.stringify(fd));

  // The persona run, written through run-evidence.mjs: guest A hosts a 1 XLM gift that guest C claims; one gift expires unpaid.
  createRunEvidence(files.persona, { runId: 'persona', label: 'persona run', mode: 'sim', networkPassphrase: Networks.TESTNET, horizonUrl: fx.url, accounts: { guestA: pk('guestA'), guestC: pk('guestC'), distribution: pk('distribution') } });
  const swapFund = fx.run(k.guestA, Operation.payment({ destination: pk('distribution'), asset: Asset.native(), amount: '1' }), 'NG-SWAP');
  const swapPay = fx.run(k.distribution, Operation.payment({ destination: pk('guestC'), asset: Asset.native(), amount: '1' }));
  addEntry(files.persona, { label: 'guest A funds the role-swap gift', kind: 'gift-funding', hash: swapFund.hash, source: pk('guestA'), destination: pk('distribution'), operation: 'payment', amountStroops: '10000000', memo: 'NG-SWAP', status: 'confirmed', ledger: swapFund.ledger });
  addEntry(files.persona, { label: 'guest C claims the role-swap gift', kind: 'gift-payout', giftId: 'swap-1', hash: swapPay.hash, source: pk('distribution'), destination: pk('guestC'), operation: 'payment', amountStroops: '10000000', status: 'confirmed', ledger: swapPay.ledger, feeCharged: swapPay.feeCharged });
  addGift(files.persona, { id: 'swap-1', amountStroops: '10000000', recipient: pk('guestC') });
  addGift(files.persona, { id: 'taken-back-1', amountStroops: '30000000', expectedPayouts: 0 });

  // The SDK control round trip through the runner.
  await runRoundTrip({ target: { mode: 'sim', client: fx.client(), networkPassphrase: Networks.TESTNET }, wallets: walletSetFrom(entriesOf({ roundTripA: k.roundTripA, roundTripB: k.roundTripB })), evidencePath: files.rt });
});
after(() => fx.close());

const session = (overrides = {}) => ({ snapshot, evidences: Object.values(files).map(loadEvidence), ...overrides });

test('one audit over the snapshot and all five evidence files passes, every account explained', async () => {
  const report = await auditSession(session(), { client: fx.client() });
  assert.equal(report.ok, true, failures(report));
  assert.equal(report.totals['gift-payout'].count, 7);
  assert.equal(report.totals['gift-payout'].stroops, 21n * 10_000_000n, 'gift total: 3+3+3 (Volunteer Night, USDC included) + 3+3 (Standard) + 5 (front door) + 1 (role swap)');
  assert.equal(report.totals.transfer.stroops, 10_000_000n, 'round trip kept apart');
  assert.equal(report.totals.return.stroops, 10_000_000n);
  assert.equal(report.totals.refund.stroops, 30_000_000n);
  assert.equal(report.totals['gift-funding'].count, 7, 'deposits: 3 Volunteer Night (one for Other Night) + 1 Standard + 2 front door + 1 role swap');
  assert.equal(report.totals.friendbot.count, 2, 'guest C and the USDC guest, found on the ledger');
  assert.equal(report.totals.setup.count, 1, 'the USDC trustline, found on the ledger');
  const usdcGuest = report.accounts.find((a) => a.publicKey === pk('usdcGuest'));
  assert.deepEqual(usdcGuest.trustlines, [{ asset: `USDC:${usdc.issuer}`, start: '0', expected: '7500000', actual: '7500000' }]);
  assert.equal(report.accounts.find((a) => a.publicKey === pk('guestB')).createdInSession, true);
  assert.equal(report.gifts.length, 8);
  assert.ok(report.gifts.every((g) => g.ok));
  assert.equal(report.transactions.length, 20, '17 listed + 3 setup found on the ledger');
  const paths = writeReports(report, fx.dir, { snapshotName: 'snapshot.json', evidenceNames: Object.keys(files), requests: 0, control: null });
  assert.match(JSON.stringify(report.transactions), /path_payment_strict_send/);
  assert.ok(paths.md.endsWith('.md'));
});

test('control: a tampered amount and a tampered hash each fail the session audit', async () => {
  const evidences = session().evidences;
  const copies = tamperedCopies(evidences[0].record);
  for (const which of ['amount', 'hash']) {
    const changed = evidences.map((e, i) => (i === 0 ? { name: e.name, record: copies[which] } : e));
    const report = await auditSession({ snapshot, evidences: changed }, { client: fx.client() });
    assert.equal(report.ok, false, which);
  }
});

test('a payment left out of the evidence fails the session audit (the unlisted control)', async () => {
  const evidences = session().evidences;
  const copies = tamperedCopies(evidences[0].record);
  assert.match(copies.unlistedLabel, /deposit|partial|Fund/, 'a deposit, not a gift payout, is the one left out');
  const report = await auditSession({ snapshot, evidences: evidences.map((e, i) => (i === 0 ? { name: e.name, record: copies.unlisted } : e)) }, { client: fx.client() });
  assert.equal(report.ok, false);
  assert.ok(fails(report, 'history', /distribution: 1 transaction\(s\).*no evidence lists/), failures(report));
});

test('labels, start proofs and supplements: one label per account, every account the snapshot lacks proved new, setup written back as evidence', async () => {
  const report = await auditSession(session(), { client: fx.client() });
  assert.equal(report.ok, true, failures(report));
  assert.equal(new Set(report.accounts.map((a) => a.name)).size, report.accounts.length, 'no label names two accounts');
  const start = report.checks.filter((c) => c.id === 'start');
  assert.deepEqual(start.map((c) => c.status), ['PASS', 'PASS', 'PASS', 'PASS'], 'guest C, the USDC guest, the new account and the front-door recipient');
  assert.ok(start.every((c) => /its whole history begins with its creation in ledger \d+/.test(c.detail)));
  assert.ok(report.accounts.filter((a) => a.startKnownFrom === 'ledger history').every((a) => a.startProof.sequenceLedger === a.startProof.creationLedger));
  const friendbot = report.transactions.find((r) => r.kind === 'friendbot');
  assert.match(friendbot.sender, /^Friendbot \(operation source G[A-Z2-7]{3}\.\.\.[A-Z2-7]{4}\)$/);
  assert.equal(report.fileBalances['rig-sim-standard.json'][pk('newAccount')].before, null, 'no account before its creation');

  const setup = buildSetupSupplement({ report, snapshot, evidences: session().evidences, auditReport: 'audit-report-test.json' });
  assert.equal(setup.transactions.length, 3, 'guest C and the USDC guest created by Friendbot, the USDC trustline');
  assert.ok(setup.writtenAfterRun.note.startsWith('Written after the run from the ledger'));
  const path = join(fx.dir, 'setup.supplement.json');
  writeSupplement(path, setup);
  assert.throws(() => writeSupplement(path, setup), /never overwritten/);
  const again = await auditSession({ snapshot, evidences: [...session().evidences, loadEvidence(path)] }, { client: fx.client() });
  assert.equal(again.ok, true, failures(again));
  assert.equal(again.discovered.length, 0, 'with the supplement, nothing is left to find on the ledger');

  const snap = buildSnapshotSupplement({ report, snapshot, auditReport: 'audit-report-test.json' });
  assert.equal(Object.keys(snap.accounts).length, 4);
  assert.ok(Object.values(snap.accounts).every((a) => a.atSnapshotLedger === 'no account' && a.proof.kind === 'created-in-session'));
  assert.ok(earlierReports([fx.dir], fx.dir).some((p) => p.startsWith('audit-report-')), 'the first test\'s report is found as an earlier one');
});

test('T2: a payout the distribution account made, relabelled as Friendbot (or setup) with its gift dropped, fails', async () => {
  for (const kind of ['friendbot', 'setup']) {
    const evidences = session().evidences;
    const std = evidences.find((e) => e.name === 'rig-sim-standard.json').record;
    const t = std.transactions.find((x) => x.operation === 'create_account');
    std.gifts = std.gifts.filter((g) => g.id !== t.giftId);
    delete t.giftId;
    t.kind = kind;
    const report = await auditSession({ snapshot, evidences }, { client: fx.client() });
    assert.equal(report.ok, false, kind);
    const pattern = kind === 'friendbot' ? /a Friendbot entry funded by distribution, a run-side account/ : /setup must be a trustline change, not create_account/;
    assert.ok(fails(report, 'tx', pattern), `${kind}: ${failures(report)}`);
  }
});

test('the session controls: a payout relabelled as Friendbot and a guest left out completely each fail', async () => {
  const controls = sessionControls({ snapshot, evidences: session().evidences });
  assert.deepEqual(controls.map((c) => c.which), ['relabelled', 'relabelled-transfer', 'relabelled-return', 'relabelled-refund', 'relabelled-gift-funding', 'deposit-as-payout', 'guest-removed', 'duplicate-after', 'duplicate-before', 'payer-hidden', 'role-from-rejected']);
  const by = (which) => controls.find((c) => c.which === which);
  for (const c of controls) {
    const outcome = await runSessionControl(c, { snapshot, client: fx.client() });
    assert.equal(outcome.result, 'fails', `${c.which}: ${c.what} ${outcome.reason ?? ''}`);
  }
  // The two wrong-payer controls, on the simulator: each fails for its own reason (C3).
  const hidden = await runSessionControl(by('payer-hidden'), { snapshot, client: fx.client() });
  assert.ok(hidden.failures.some((f) => f.id === 'tx' && new RegExp('sender is ' + pk('roundTripA') + ' on the ledger, ' + pk('distribution') + ' in the evidence').test(f.detail)), hidden.failures.map((f) => f.detail).join('\n'));
  const guessed = await runSessionControl(by('role-from-rejected'), { snapshot, client: fx.client() });
  assert.ok(guessed.failures.some((f) => f.id === 'tx' && /a gift payout must be paid by the account that receives deposits \(operator\), not by roundTripA/.test(f.detail)), guessed.failures.map((f) => f.detail).join('\n'));
  assert.ok(fails(await auditSession({ snapshot, evidences: controls[0].evidences }, { client: fx.client() }), 'tx', /Friendbot entry funded by/));
  assert.ok(fails(await auditSession({ snapshot, evidences: by('guest-removed').evidences }, { client: fx.client() }), 'history', /distribution: 1 transaction\(s\)/));
  assert.match(by('guest-removed').what, /left out completely/);
  assert.ok(fails(await auditSession({ snapshot, evidences: by('deposit-as-payout').evidences }, { client: fx.client() }), 'tx', /a gift payout must be paid by the account that receives deposits \(distribution\), not by host/));
  for (const c of [by('duplicate-after'), by('duplicate-before')]) assert.ok(fails(await auditSession({ snapshot, evidences: c.evidences }, { client: fx.client() }), 'tx', /fee payer is G[A-Z2-7]{55} on the ledger/), c.which);
});

test('a deposit relabelled as a gift payout to the distribution account, with a made-up gift, fails', async () => {
  const evidences = session().evidences;
  const persona = evidences.find((e) => e.name === 'persona.json').record;
  const t = persona.transactions.find((x) => x.kind === 'gift-funding');
  Object.assign(t, { kind: 'gift-payout', giftId: 'made-up' });
  persona.gifts.push({ id: 'made-up', amountStroops: t.amountStroops, recipient: t.destination });
  const report = await auditSession({ snapshot, evidences }, { client: fx.client() });
  assert.equal(report.ok, false);
  assert.ok(fails(report, 'tx', /a gift payout must be paid by the account that receives deposits \(distribution\), not by guestA/), failures(report));
  assert.ok(fails(report, 'tx', /a gift payout never goes to the account that receives deposits \(distribution\)/), failures(report));
});

test('kind rules: a payout relabelled as a transfer, a return, a refund or a deposit, its gift dropped, fails', async () => {
  const patterns = {
    transfer: /a transfer must be signed by a run-owned account other than the account that receives deposits, not by distribution/,
    return: /a return must be signed by a run-owned account other than the account that receives deposits/,
    refund: /a refund must go to a host that deposited; standard-gifts\.newAccount made no deposit/,
    'gift-funding': /a deposit must be paid into the account that receives deposits \(distribution\), not to standard-gifts\.newAccount/,
  };
  for (const [kind, pattern] of Object.entries(patterns)) {
    const evidences = session().evidences;
    const std = evidences.find((e) => e.name === 'rig-sim-standard.json').record;
    const t = std.transactions.find((x) => x.operation === 'create_account');
    std.gifts = std.gifts.filter((g) => g.id !== t.giftId);
    delete t.giftId;
    t.kind = kind;
    const report = await auditSession({ snapshot, evidences }, { client: fx.client() });
    assert.equal(report.ok, false, kind);
    assert.ok(fails(report, 'tx', pattern), `${kind}: ${failures(report)}`);
    if (kind !== 'refund') assert.ok(fails(report, 'tx', /pays only gift payouts \(with their gift listed\) and refunds/), kind);
  }
});

test('two records of one transaction must agree on every fact, whichever is read first', async () => {
  const evidences = session().evidences;
  const deposit = evidences[0].record.transactions[0];
  for (const [field, value] of [['feePayer', pk('distribution')], ['memo', 'NG-WRONG'], ['source', pk('guestA')], ['status', 'failed']]) {
    const duplicate = { name: 'duplicate.json', record: { kind: 'novagift-rehearsal-run', mode: 'sim', horizonUrl: fx.url, accounts: {}, gifts: [], transactions: [{ ...deposit, [field]: value }] } };
    for (const order of [[...evidences, duplicate], [duplicate, ...evidences]]) {
      const report = await auditSession({ snapshot, evidences: order }, { client: fx.client() });
      assert.equal(report.ok, false, `${field}, ${order[0].name} first`);
    }
  }
  const same = { name: 'same.json', record: { kind: 'novagift-rehearsal-run', mode: 'sim', horizonUrl: fx.url, accounts: {}, gifts: [], transactions: [{ ...deposit, feeCharged: '100' }] } };
  assert.equal((await auditSession({ snapshot, evidences: [...evidences, same] }, { client: fx.client() })).ok, true, 'an accurate duplicate still passes');
});

test('an account created after the snapshot keeps its creation counted once, even when a file records a later starting balance', async () => {
  const extra = { name: 'later-reading.json', record: { kind: 'novagift-rehearsal-run', mode: 'sim', horizonUrl: fx.url, accounts: { 'later.newAccount': pk('newAccount') }, balancesStart: { [pk('newAccount')]: '30000000' }, transactions: [], gifts: [] } };
  const report = await auditSession({ snapshot, evidences: [...session().evidences, extra] }, { client: fx.client() });
  assert.equal(report.ok, true, failures(report));
  const row = report.accounts.find((a) => a.publicKey === pk('newAccount'));
  assert.deepEqual([row.start, row.startKnownFrom, row.expected], [null, 'ledger history', '30000000']);
});

test('the USDC payout must send exactly the gift\'s XLM and deliver at least the promised USDC', async () => {
  for (const [field, value, pattern] of [['destMinStroops', '8000000', /promised minimum/], ['amountStroops', '20000000', /XLM sent/], ['asset', `USDC:${pk('host')}`, /delivered asset/]]) {
    const evidences = session().evidences;
    const t = evidences[0].record.transactions.find((x) => x.operation === 'path_payment_strict_send');
    t[field] = value;
    const report = await auditSession({ snapshot, evidences }, { client: fx.client() });
    assert.ok(fails(report, 'tx', pattern), `${field}: ${failures(report)}`);
  }
});

test('a wrong memo on a deposit fails (a deposit for another event is not this event\'s)', async () => {
  const evidences = session().evidences;
  evidences[0].record.transactions[0].memo = 'NG-OTHER';
  assert.ok(fails(await auditSession({ snapshot, evidences }, { client: fx.client() }), 'tx', /memo/));
});

test('an account the snapshot missed that was active before it fails', async () => {
  const evidences = [...session().evidences];
  evidences.push({ name: 'extra.json', record: { kind: 'novagift-rehearsal-run', mode: 'sim', horizonUrl: fx.url, accounts: { preexisting: pk('preexisting') }, transactions: [], gifts: [] } });
  assert.ok(fails(await auditSession({ snapshot, evidences }, { client: fx.client() }), 'history', /not in the snapshot, yet active before it/));
});

test('a trustline for anything but the recorded USDC fails, listed or not', async () => {
  const odd = new Asset('ABC', pk('host'));
  const record = fx.run(k.guestA, Operation.changeTrust({ asset: odd }));
  const unlisted = await auditSession(session(), { client: fx.client() });
  assert.ok(fails(unlisted, 'history', /not setup/), failures(unlisted));
  const evidences = [...session().evidences, { name: 'odd.json', record: { kind: 'novagift-rehearsal-run', mode: 'sim', horizonUrl: fx.url, accounts: {}, gifts: [], transactions: [{ label: 'odd trustline', kind: 'setup', hash: record.hash, source: pk('guestA'), destination: pk('host'), operation: 'change_trust', asset: `ABC:${pk('host')}`, amountStroops: '0', status: 'confirmed', ledger: record.ledger }] } }];
  const listed = await auditSession({ snapshot, evidences }, { client: fx.client() });
  assert.ok(fails(listed, 'balance', /change_trust operation touches a run-owned account/), failures(listed));
  // Remove the line again so later tests see only what they add.
  fx.run(k.guestA, Operation.changeTrust({ asset: odd, limit: '0' }));
});

test('a second payout of one gift fails across files, and an unlisted payment fails history, balance and sequence', async () => {
  const again = fx.run(k.distribution, Operation.payment({ destination: pk('guestA'), asset: Asset.native(), amount: '3' }));
  const unlisted = await auditSession(session(), { client: fx.client() });
  assert.ok(fails(unlisted, 'history', /distribution/));
  assert.ok(fails(unlisted, 'balance', /guestA/));
  assert.ok(fails(unlisted, 'sequence', /distribution: sequence moved by \d+, explained transactions sent \d+/));
  const duplicate = { name: 'duplicate.json', record: { kind: 'novagift-rehearsal-run', mode: 'sim', horizonUrl: fx.url, accounts: {}, gifts: [], transactions: [{ label: 'guest A paid again', kind: 'gift-payout', giftId: 'volunteer-night:guest A, existing account', hash: again.hash, source: pk('distribution'), destination: pk('guestA'), operation: 'payment', amountStroops: '30000000', status: 'confirmed', ledger: again.ledger }] } };
  const report = await auditSession({ snapshot, evidences: [...session().evidences, duplicate] }, { client: fx.client() });
  assert.ok(fails(report, 'gift', /2 confirmed payouts, exactly 1 required/), failures(report));
});

test('an unlisted account creation by distribution is a payment, never setup, even when the gift rule is satisfied', async () => {
  // A file that names only the guest (distribution is not in its accounts map), so distribution is not run-owned there.
  // The host's deposit that funds the gifts is listed: with no file naming the distribution account, the audit knows it
  // only as the account that both receives deposits and pays gifts.
  const guest = Keypair.random();
  const start = (await (await fetch(`${fx.url}/ledgers?order=desc&limit=1`)).json())._embedded.records[0].sequence;
  const deposit = fx.run(k.host, Operation.payment({ destination: pk('distribution'), asset: Asset.native(), amount: '4' }), 'NG-GX');
  const creation = fx.run(k.distribution, Operation.createAccount({ destination: guest.publicKey(), startingBalance: '3' }));
  const payout = fx.run(k.distribution, Operation.payment({ destination: guest.publicKey(), asset: Asset.native(), amount: '1' }));
  const record = {
    kind: 'novagift-rehearsal-run', mode: 'sim', horizonUrl: fx.url, startLedger: start,
    accounts: { guestX: guest.publicKey() }, balancesStart: { [guest.publicKey()]: null },
    transactions: [
      { label: 'host funds the gifts', kind: 'gift-funding', hash: deposit.hash, source: pk('host'), destination: pk('distribution'), operation: 'payment', amountStroops: '40000000', memo: 'NG-GX', status: 'confirmed', ledger: deposit.ledger },
      { label: 'gift g1 paid to guest X', kind: 'gift-payout', giftId: 'g1', hash: payout.hash, source: pk('distribution'), destination: guest.publicKey(), operation: 'payment', amountStroops: '10000000', status: 'confirmed', ledger: payout.ledger },
    ],
    gifts: [{ id: 'g1', amountStroops: '10000000', recipient: guest.publicKey() }],
  };
  const report = await auditSession({ evidences: [{ name: 'only-guest.json', record }] }, { client: fx.client() });
  assert.equal(report.ok, false, 'the unlisted 3 XLM creation by distribution must not pass');
  assert.ok(fails(report, 'history', /guestX: 1 transaction\(s\).*not setup/), failures(report));
  assert.ok(report.gifts.every((g) => g.ok), 'the gift rule alone is satisfied, so only the history rule catches it');
  assert.ok(!report.checks.some((c) => c.id === 'setup' && /guestX/.test(c.detail)), 'never reported as setup');

  // Listing the creation as the payout of a second gift makes the same file pass.
  record.transactions.push({ label: 'gift g2 paid to guest X by creating the account', kind: 'gift-payout', giftId: 'g2', hash: creation.hash, source: pk('distribution'), destination: guest.publicKey(), operation: 'create_account', amountStroops: '30000000', status: 'confirmed', ledger: creation.ledger });
  record.gifts.push({ id: 'g2', amountStroops: '30000000', recipient: guest.publicKey() });
  const listed = await auditSession({ evidences: [{ name: 'only-guest.json', record }] }, { client: fx.client() });
  assert.equal(listed.ok, true, failures(listed));

  // The reviewer's case: that creation's hash tampered. The history rule now fails it as well as the gift rule.
  const tampered = tamperedCopies({ ...record, transactions: [record.transactions[2], record.transactions[0], record.transactions[1]] }).hash;
  const caught = await auditSession({ evidences: [{ name: 'tampered.json', record: tampered }] }, { client: fx.client() });
  assert.ok(fails(caught, 'history', /guestX: 1 transaction\(s\).*not setup/), failures(caught));
  assert.ok(fails(caught, 'gift', /g2: 0 confirmed payouts/), failures(caught));
});

test('the persona helpers refuse malformed entries', () => {
  assert.throws(() => addEntry(files.persona, { label: 'x', kind: 'transfer', hash: 'a'.repeat(64), operation: 'payment', amountStroops: '1', status: 'confirmed' }), /not one a non-runner entry may use/);
  assert.throws(() => addEntry(files.persona, { label: 'x', kind: 'gift-payout', hash: 'a'.repeat(64), operation: 'payment', amountStroops: '1', status: 'confirmed' }), /needs a giftId/);
  assert.throws(() => addEntry(files.persona, { label: 'x', kind: 'gift-payout', giftId: 'g', hash: 'a'.repeat(64), operation: 'path_payment_strict_send', amountStroops: '1', status: 'confirmed' }), /USDC payout needs/);
  assert.throws(() => addEntry(files.persona, { label: 'x', kind: 'refund', hash: 'XYZ', operation: 'payment', amountStroops: '1', status: 'confirmed' }), /64 lowercase hex/);
  assert.throws(() => addGift(files.persona, { id: 'swap-1', amountStroops: '1' }), /already in this file/);
  assert.throws(() => writeSnapshot(join(fx.dir, 'snapshot.json'), snapshot), /never overwritten/);
  assert.throws(() => parseAccountArgs(['guestZ=not-a-key']), /NAME=G/);
  assert.equal(Keypair.random().publicKey().length, 56);
});

test('T3: a guest left out completely fails, even when no file names the distribution account', async () => {
  const start = (await (await fetch(`${fx.url}/ledgers?order=desc&limit=1`)).json())._embedded.records[0].sequence;
  const guest = Keypair.random();
  const hostBefore = fx.balance(pk('host')).toString();
  const deposit = fx.run(k.host, Operation.payment({ destination: pk('distribution'), asset: Asset.native(), amount: '2' }), 'NG-T3');
  const creation = fx.run(k.distribution, Operation.createAccount({ destination: guest.publicKey(), startingBalance: '1' }));
  const refund = fx.run(k.distribution, Operation.payment({ destination: pk('host'), asset: Asset.native(), amount: '1' }));
  // Shaped like open-and-track-testnet.json: the host and the guest are named, the distribution account is not.
  const record = {
    kind: 'novagift-rehearsal-run', mode: 'sim', horizonUrl: fx.url, startLedger: start,
    accounts: { 't3.host': pk('host'), 't3.guest': guest.publicKey() },
    balancesStart: { [pk('host')]: hostBefore, [guest.publicKey()]: null },
    transactions: [
      { label: 'host funds two 1 XLM gifts', kind: 'gift-funding', hash: deposit.hash, source: pk('host'), destination: pk('distribution'), operation: 'payment', amountStroops: '20000000', memo: 'NG-T3', status: 'confirmed', ledger: deposit.ledger },
      { label: 'payout creates the guest', kind: 'gift-payout', giftId: 't3-1', hash: creation.hash, source: pk('distribution'), destination: guest.publicKey(), operation: 'create_account', amountStroops: '10000000', status: 'confirmed', ledger: creation.ledger },
      { label: 'refund of the other gift', kind: 'refund', hash: refund.hash, source: pk('distribution'), destination: pk('host'), operation: 'payment', amountStroops: '10000000', status: 'confirmed', ledger: refund.ledger },
    ],
    gifts: [{ id: 't3-1', amountStroops: '10000000', recipient: guest.publicKey() }],
  };
  const whole = await auditSession({ evidences: [{ name: 't3.json', record }] }, { client: fx.client() });
  assert.equal(whole.ok, true, failures(whole));
  assert.ok(whole.checks.some((c) => c.status === 'PASS' && c.id === 'history' && /receives the deposits, named in no accounts map/.test(c.detail)), 'the distribution account is reconciled though no file names it');
  const removed = structuredClone(record);
  delete removed.accounts['t3.guest'];
  delete removed.balancesStart[guest.publicKey()];
  removed.transactions = removed.transactions.filter((t) => t.destination !== guest.publicKey());
  removed.gifts = [];
  const report = await auditSession({ evidences: [{ name: 't3.json', record: removed }] }, { client: fx.client() });
  assert.equal(report.ok, false, 'the guest left out must not pass');
  assert.ok(fails(report, 'history', /receives the deposits, named in no accounts map\): 1 transaction\(s\)/), failures(report));
  // Without a snapshot, the same payout relabelled under any other kind fails as well.
  for (const kind of ['transfer', 'return', 'refund', 'gift-funding']) {
    const other = structuredClone(record);
    Object.assign(other.transactions[1], { kind });
    delete other.transactions[1].giftId;
    other.gifts = [];
    const r = await auditSession({ evidences: [{ name: 't3.json', record: other }] }, { client: fx.client() });
    assert.ok(fails(r, 'tx', kind === 'refund' ? /a refund must go to a host that deposited/ : /pays only gift payouts/), `${kind}: ${failures(r)}`);
  }
  // The relabelled payout fails here too: the distribution account signs the refund and receives the deposit, so it is run-side.
  const relabelled = structuredClone(record);
  Object.assign(relabelled.transactions[1], { kind: 'friendbot' });
  delete relabelled.transactions[1].giftId;
  relabelled.gifts = [];
  assert.ok(fails(await auditSession({ evidences: [{ name: 't3.json', record: relabelled }] }, { client: fx.client() }), 'tx', /Friendbot entry funded by/));
});
