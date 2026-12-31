// The audit's corrected labels, checked offline against the archived Horizon
// records and evidence of the live session of 2026-12-20 (read only): Friendbot
// rows, the unlisted-payment control, which report supersedes which, notes on
// labels, balances around each file, and the proof that an account is new.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../rig/lib/config.mjs';
import {
  applyRelabel, balancesAroundFiles, earlierReports, loadEvidence, proveNew, readLabelNotes, renderMarkdown, rowOf, runAccounts, sessionControls, setupProblems, sourceAndFeeText, tamperedCopies,
} from './audit.mjs';
import { compareTransaction } from './lib/ledger-read.mjs';
import { EVIDENCE_KINDS } from './lib/run-evidence.mjs';
import { buildSetupSupplement, buildSnapshotSupplement } from './lib/supplements.mjs';

const ARCHIVE = join(ROOT, 'docs', 'evidence', 'archive', '2026-12-20');
const read = (...parts) => JSON.parse(readFileSync(join(ARCHIVE, ...parts), 'utf8'));
const ledger = (hash) => ({ record: read('horizon', `${hash}.transaction.json`), operations: read('horizon', `${hash}.operations.json`)._embedded.records });
const short = (key) => key.slice(0, 4) + '...' + key.slice(-4);
const FRIENDBOT_EXT = 'a4747c59203cca97af4ed18c00ee7db043bdc58117b3287d18ce70eecb2fc206';
const DEPOSIT_EXT = '4ed48b56ff362cdb7773d4faed22dc672cd0928e75d597b563c5bce877794cae';
const OPEN_AND_TRACK = ['c00c1f2fd16f0d8fe2773532c517be41eea9ba1a81851cc469232abe9cc48ddf', 'bab54d745f5b77e4bfefad85daf46d173930d52c3bc8a8c1b7427f0cfe2c26e7', '02f1558bc4c3cb0ca4a5f097fc8662a6ee227eefc579ca1bbdb56c8330f3fd4b'];
const extension = () => loadEvidence(join(ARCHIVE, 'runs', 'extension-testnet.json'));

test('a Friendbot row names Friendbot and the operation source as sender, and the channel account as transaction source and fee payer', () => {
  const entry = extension().record.transactions.find((t) => t.hash === FRIENDBOT_EXT);
  const row = rowOf(entry, ledger(FRIENDBOT_EXT), true, short);
  assert.equal(row.sender, 'Friendbot (operation source GAIH...ZNSR)');
  assert.equal(row.operationSource, 'GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR');
  assert.equal(row.transactionSource, 'GB3CAX5KO25IJGCCRZFBT5ETPXM353QM7ACZIONMBZCCRP7BNAJI2YDK');
  assert.equal(row.feePayer, row.transactionSource);
  assert.equal(sourceAndFeeText(row, short), 'GB3C...2YDK (transaction source and fee payer, a Friendbot channel account, not the operation source)');
  const deposit = rowOf(extension().record.transactions.find((t) => t.hash === DEPOSIT_EXT), ledger(DEPOSIT_EXT), true, short);
  assert.equal(sourceAndFeeText(deposit, short), 'same as sender', 'an ordinary payment is sent and paid for by its sender');
});

test('a recorded transaction source or fee payer is checked against the ledger', () => {
  const found = ledger('e0c65c81f9f45a1f925ee174a41c4747272437a6c9e2f0a8a2126a78b2c14414');
  const base = { hash: found.record.hash, ledger: found.record.ledger, successful: true, destination: found.operations[0].account, operation: 'create_account', amountStroops: '100000000000', asset: 'native' };
  assert.deepEqual(compareTransaction(found, { ...base, transactionSource: found.record.source_account, feePayer: found.record.fee_account }), []);
  const wrong = compareTransaction(found, { ...base, transactionSource: found.operations[0].funder, feePayer: found.operations[0].funder });
  assert.ok(wrong.some((p) => /transaction source/.test(p)) && wrong.some((p) => /fee payer/.test(p)), wrong.join('; '));
});

test('the unlisted control leaves out a payment that is not a gift payout, never a Friendbot entry', () => {
  const copies = tamperedCopies(extension().record);
  assert.equal(copies.unlisted.transactions.length, 2);
  assert.ok(!copies.unlisted.transactions.some((t) => t.hash === DEPOSIT_EXT), 'the 1 XLM deposit is the one left out');
  assert.ok(copies.unlisted.transactions.some((t) => t.hash === FRIENDBOT_EXT));
  const onlySetup = { ...extension().record, transactions: extension().record.transactions.filter((t) => t.kind === 'friendbot') };
  assert.throws(() => tamperedCopies({ ...onlySetup, transactions: [] }), /no confirmed transaction/);
  assert.equal(tamperedCopies(onlySetup).unlisted, null, 'nothing the ledger alone cannot explain, so no unlisted control');
});

test('a report written beside earlier ones names every one it supersedes', () => {
  assert.deepEqual(earlierReports([join(ARCHIVE, 'runs')], join(ARCHIVE, 'corrections')), [
    '../runs/audit-report-2026-12-20T05-33-12-432Z.json',
    '../runs/audit-report-2026-12-20T05-45-49-334Z.json',
    '../runs/audit-report-2026-12-20T06-03-58-047Z.json',
  ]);
});

test('label notes: a plain label replaces internal wording in memory only, and notes mark whole terms in the report', () => {
  const { notes, relabel } = readLabelNotes(join(ARCHIVE, 'corrections', 'label-notes.json'));
  const evidence = applyRelabel([extension()], relabel);
  const entry = evidence[0].record.transactions.find((t) => t.hash === FRIENDBOT_EXT);
  assert.equal(entry.label, 'extension: Friendbot creates the extension wallet');
  assert.match(readFileSync(join(ARCHIVE, 'runs', 'extension-testnet.json'), 'utf8'), /funded by the lead/, 'the evidence file itself is untouched');
  assert.throws(() => applyRelabel([extension()], [{ ...relabel[0], original: 'not in the label' }]), /does not contain/);
  const totals = Object.fromEntries(EVIDENCE_KINDS.map((k) => [k, { count: 0, stroops: 0n }]));
  const rows = [
    { ...rowOf(entry, ledger(FRIENDBOT_EXT), true, short) },
    { label: 'setup: Friendbot (an outside funder) creates volunteer-night.usdcGuest with 10000 XLM', kind: 'friendbot', hash: 'e'.repeat(64), operation: 'create_account', amount: '10000 XLM', sender: 'Friendbot', recipient: 'x', verified: true, file: 'found on the ledger' },
    { label: 'extension: NovaGift pays ticket QR-001 to guest C', kind: 'gift-payout', hash: 'a'.repeat(64), operation: 'payment', amount: '1 XLM', sender: 'distribution', recipient: 'guestC (...ASGJ)', verified: true, file: 'extension-testnet.json' },
  ];
  const md = renderMarkdown({ ok: true, checks: [], transactions: rows, accounts: [], gifts: [{ id: 'extension-test.QR-001', amountStroops: '10000000', recipient: null, expectedPayouts: 1, confirmedPayouts: 1, ok: true }], totals, fileBalances: {}, horizon: 'h', startLedger: 1 }, { evidenceNames: ['x'], requests: 0, labelNotes: notes, relabelled: relabel });
  assert.match(md, /\| extension: NovaGift pays ticket QR-001 to guest C \[note 1\] \[note 3\] \|/);
  assert.match(md, /\| extension-test\.QR-001 \[note 1\] \|/);
  assert.match(md, /usdcGuest with 10000 XLM \| friendbot/, 'no "guest C" mark inside "usdcGuest"');
  assert.match(md, /R1\. `a4747c59203c\.\.\.`: the evidence file's label says "Friendbot creates the extension wallet \(funded by the lead\)"/);
  assert.doesNotMatch(md.split('## Notes on labels')[0], /funded by the lead/, 'the internal wording appears only in the note that quotes it');
});

test('balances around a file come from the ledger: open-and-track recorded none for distribution', () => {
  const host = 'GDPFEKGEQLDUKSREAFJGVJ4KS2BW2TSPAHPBWJHZK3CCWXB5NRTFSJFI';
  const distribution = 'GD247GT4AXBZMOSTT75TM6QAIZNGBYY2UMSPEVEYLKTLQZZ66GMKE4QR';
  const recipient1 = 'GAZ536DL5Q7XY7H6X357WYQ7SF6XB4HZYLPW7WWAAZAPUCSI4MX3DU3W';
  const included = new Map(OPEN_AND_TRACK.map((hash) => [hash, { entry: { file: 'open-and-track-testnet.json' }, ...ledger(hash) }]));
  // Starting balances just before these three: the first independent review's figures.
  const start = new Map([[host, '99689999200'], [distribution, '100049998700'], [recipient1, null]]);
  const out = balancesAroundFiles({ included, owned: new Set(start.keys()), start })['open-and-track-testnet.json'];
  assert.deepEqual(out[distribution], { before: '100049998700', after: '100049998500', first: OPEN_AND_TRACK[0], last: OPEN_AND_TRACK[2], transactions: 3 });
  assert.equal(out[host].after, '99659999100');
  assert.deepEqual([out[recipient1].before, out[recipient1].after], [null, '30000000']);
});

test('an account missing from the snapshot is proved new only by its whole history', async () => {
  const key = 'GAPU5VZGL5Q2URROUC6IJNVYLCPWGLV4MSZ36TWXP42OSDTKXY4SNII7';
  const creation = ledger('e0c65c81f9f45a1f925ee174a41c4747272437a6c9e2f0a8a2126a78b2c14414');
  const trustline = ledger('f1061bef68893c869b3ec30ef86b34ca3d2a1ed498a71eec3f1dae5a233441f4');
  const clientWith = (sequence) => ({ async get(path) { return path === `/accounts/${key}` ? { status: 200, body: { sequence } } : { status: 404, body: null }; } });
  const included = new Map([[creation.record.hash, creation], [trustline.record.hash, trustline]]);
  const history = { hashes: [trustline.record.hash, creation.record.hash], olderActivity: false };
  const ok = await proveNew(clientWith(String((6344147n << 32n) + 1n)), key, history, 6344044, included);
  assert.equal(ok.ok, true);
  assert.deepEqual([ok.kind, ok.creationLedger, ok.sequenceLedger], ['created-in-session', 6344147, 6344147]);
  const badSequence = await proveNew(clientWith(String(6000000n << 32n)), key, history, 6344044, included);
  assert.match(badSequence.text, /sequence number starts at ledger 6000000/);
  const notCreation = await proveNew(clientWith('1'), key, { hashes: [trustline.record.hash], olderActivity: false }, 6344044, included);
  assert.equal(notCreation.ok, false);
  const never = await proveNew(clientWith('1'), 'GBAXQHVNSHRFGHYAB4JYOAEPSGKZVHLQB44VP6GXSQF7ERQBCA5SFFVQ', { hashes: [], olderActivity: false, notFound: true }, 6344044);
  assert.deepEqual([never.ok, never.kind, never.historyStatus], [true, 'never-created', 404]);
});

test('the supplements rebuild from the corrected audit report exactly as archived, marked written after the run', async () => {
  const { readdirSync } = await import('node:fs');
  const final = readdirSync(join(ARCHIVE, 'corrections')).filter((n) => /^audit-report-.*\.json$/.test(n));
  assert.equal(final.length, 1, 'exactly one audit report in corrections/, the final one');
  const report = read('corrections', final[0]);
  const snapshot = read('runs', 'snapshot.json');
  const names = ['extension-testnet.json', 'open-and-track-testnet.json', 'persona-testnet.json', 'rig-testnet-front-door.json', 'rig-testnet-standard.json', 'rig-testnet.json', 'round-trip-testnet.json'];
  const evidences = names.map((n) => loadEvidence(join(ARCHIVE, 'runs', n)));
  const setup = buildSetupSupplement({ report, snapshot, evidences, auditReport: 'r.json' });
  const archived = read('corrections', 'usdc-guest-setup.supplement.json');
  assert.deepEqual(setup.transactions, archived.transactions);
  assert.deepEqual(setup.accounts, { 'volunteer-night.usdcGuest': 'GAPU5VZGL5Q2URROUC6IJNVYLCPWGLV4MSZ36TWXP42OSDTKXY4SNII7' });
  assert.match(archived.writtenAfterRun.note, /Written after the run from the ledger/);
  for (const t of archived.transactions) assert.deepEqual(compareTransaction(ledger(t.hash), { ...t, successful: true, source: t.kind === 'friendbot' ? undefined : t.source }), [], `${t.label} matches the archived Horizon record, transaction source and fee payer included`);
  const snap = buildSnapshotSupplement({ report, snapshot, auditReport: 'r.json' });
  assert.deepEqual(Object.keys(snap.accounts).sort(), Object.keys(read('corrections', 'snapshot.supplement.json').accounts).sort());
  assert.equal(Object.keys(snap.accounts).length, 7);
  assert.ok(Object.values(snap.accounts).every((a) => a.atSnapshotLedger === 'no account' && a.proof));
});

test('T2 on the real open-and-track payout: relabelled as Friendbot or setup, it is refused because the distribution account funded it', () => {
  const evidence = loadEvidence(join(ARCHIVE, 'runs', 'open-and-track-testnet.json')).record;
  const payout = evidence.transactions.find((t) => t.hash === OPEN_AND_TRACK[1]);
  const { signers, fundingTargets } = runAccounts(evidence.transactions);
  const distribution = payout.source;
  assert.ok(signers.has(distribution) && fundingTargets.has(distribution), 'named in no accounts map, yet it signs the payout and the refund and receives the deposit');
  const runSide = new Set([...signers, ...fundingTargets]);
  assert.match(setupProblems({ ...payout, kind: 'friendbot' }, ledger(OPEN_AND_TRACK[1]), runSide, short)[0], /a Friendbot entry funded by GD24\.\.\.E4QR, a run-side account/);
  assert.match(setupProblems({ ...payout, kind: 'setup' }, ledger(OPEN_AND_TRACK[1]), runSide, short)[0], /setup must be a trustline change, not create_account/);
  assert.deepEqual(setupProblems(extension().record.transactions.find((t) => t.hash === FRIENDBOT_EXT), ledger(FRIENDBOT_EXT), runSide, short), [], 'the real Friendbot creation stays setup');
  const trustline = 'f1061bef68893c869b3ec30ef86b34ca3d2a1ed498a71eec3f1dae5a233441f4';
  assert.deepEqual(setupProblems({ kind: 'setup', opIndex: 0 }, ledger(trustline), runSide, short), [], 'a trustline change stays setup');
});

test('the session controls pick the real cases: the open-and-track payout relabelled, and its recipient left out', () => {
  const names = ['extension-testnet.json', 'open-and-track-testnet.json', 'persona-testnet.json', 'rig-testnet-front-door.json', 'rig-testnet-standard.json', 'rig-testnet.json', 'round-trip-testnet.json'];
  const evidences = names.map((n) => loadEvidence(join(ARCHIVE, 'runs', n)));
  const controls = sessionControls({ snapshot: read('runs', 'snapshot.json'), evidences });
  const relabelled = controls.find((c) => c.which === 'relabelled');
  const removed = controls.find((c) => c.which === 'guest-removed');
  assert.deepEqual(controls.filter((c) => c.which.startsWith('relabelled-')).map((c) => c.alone.original.name), Array(4).fill('open-and-track-testnet.json'));
  const duplicate = controls.find((c) => c.which === 'duplicate-before');
  assert.equal(duplicate.evidences[0].name, 'extension-testnet.duplicate.json');
  assert.notEqual(duplicate.written.record.transactions[0].feePayer, ledger(duplicate.written.record.transactions[0].hash).record.fee_account, 'the duplicate names the wrong fee payer');
  assert.equal(relabelled.alone.original.name, 'open-and-track-testnet.json');
  const t = relabelled.alone.changed.record.transactions.find((x) => x.hash === OPEN_AND_TRACK[1]);
  assert.deepEqual([t.kind, t.giftId, relabelled.alone.changed.record.gifts.length], ['friendbot', undefined, 1]);
  const key = 'GAZ536DL5Q7XY7H6X357WYQ7SF6XB4HZYLPW7WWAAZAPUCSI4MX3DU3W';
  assert.match(removed.what, /GAZ5\.\.\.DU3W left out completely \(account, balances, 1 transaction\(s\), gifts\)/);
  assert.ok(!JSON.stringify(removed.evidences.map((e) => e.record)).includes(key), 'no file mentions the guest any more');
  assert.equal(evidences[1].record.transactions.length, 3, 'the evidence itself is not changed');
});

test('a report holding a home folder in any spelling is refused before anything is written', async () => {
  const { mkdtempSync, readdirSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { writeReports } = await import('./audit.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'ng-audit-home-'));
  try {
    const totals = Object.fromEntries(EVIDENCE_KINDS.map((k) => [k, { count: 0, stroops: 0n }]));
    const h = 'ho' + 'me';
    for (const label of ['~' + '/notes.json', `%2F${h}%2Fsomeone`, `wsl.localhost/Ubuntu/${h}/someone`]) {
      const report = { ok: true, checks: [], transactions: [{ label, kind: 'refund', hash: 'a'.repeat(64), operation: 'payment', amount: '1 XLM', sender: 'x', recipient: 'y', verified: true }], accounts: [], gifts: [], totals, fileBalances: {}, horizon: 'h', startLedger: 1 };
      assert.throws(() => writeReports(report, dir, { evidenceNames: [], requests: 0 }), /home-directory path/, label);
    }
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('duplicate records: every fact both give must agree, and a fact only one gives is kept for the ledger check', async () => {
  const { mergeSession, conflictingFacts } = await import('./lib/session.mjs');
  const t = extension().record.transactions.find((x) => x.hash === FRIENDBOT_EXT);
  const wrong = { ...t, feePayer: t.destination };
  const file = (name, entry) => ({ name, record: { accounts: {}, gifts: [], transactions: [entry] } });
  for (const order of [[file('a.json', t), file('b.json', wrong)], [file('b.json', wrong), file('a.json', t)]]) {
    const merged = mergeSession({ evidences: order });
    assert.equal(merged.transactions.length, 1);
    assert.equal(merged.transactions[0].feePayer, t.destination, 'the fee payer only one record gives is kept, so the audit checks it');
  }
  const conflict = mergeSession({ evidences: [file('a.json', { ...t, memo: null }), file('b.json', { ...t, memo: 'NG-X' })] });
  assert.match(conflict.problems[0], /with different facts: memo null \/ NG-X/);
  assert.deepEqual(conflictingFacts({ ...t, ledger: 6344237 }, { ...t, ledger: '6344237' }), [], 'a number and its text are the same fact');
});

test('every report says what the audit establishes and what it does not', () => {
  const totals = Object.fromEntries(EVIDENCE_KINDS.map((k) => [k, { count: 0, stroops: 0n }]));
  const md = renderMarkdown({ ok: true, checks: [], transactions: [], accounts: [], gifts: [], totals, fileBalances: {}, horizon: 'h', startLedger: 1 }, { evidenceNames: [], requests: 0 });
  assert.match(md, /## What this audit establishes, and what it does not/);
  assert.match(md, /a promised-gift list for the judged journeys\.\*\* For rig-testnet\.json, rig-testnet-standard\.json and rig-testnet-front-door\.json the gifts are built from the payouts the journey recorded/);
  assert.match(md, /which event or project a deposit belongs to/);
});

test('the distribution account comes from a recorded role; a relabelled entry cannot make the role it is judged by', async () => {
  const { kindContext, kindProblems } = await import('./audit.mjs');
  const [D, HOST, GUEST] = ['GD247GT4AXBZMOSTT75TM6QAIZNGBYY2UMSPEVEYLKTLQZZ66GMKE4QR', 'GDPFEKGEQLDUKSREAFJGVJ4KS2BW2TSPAHPBWJHZK3CCWXB5NRTFSJFI', 'GCLUB3H45ESEKNET2ZT2WRDVPVWBLMGZUUFCJKOQ4VQWSF4C2ASLI7FF'];
  const tx = (kind, source, destination, extra = {}) => ({ kind, source, destination, operation: 'payment', amountStroops: '10000000', status: 'confirmed', ...extra });
  const hostToGuest = tx('gift-payout', HOST, GUEST, { giftId: 'g' });
  // A different account is named distribution: the host's payment labelled as a gift payout is refused.
  const named = kindContext({ accounts: new Map([[D, ['distribution']], [HOST, ['host']], [GUEST, ['guestA']]]), transactions: [hostToGuest] });
  assert.deepEqual([...named.distribution], [D]);
  assert.match(kindProblems(hostToGuest, { ...named, owned: new Set([D, HOST, GUEST]) })[0], /a gift payout must be paid by the account that receives deposits/);
  // Nobody named: only an account that both receives deposits and pays gifts or refunds counts.
  const deposit = tx('gift-funding', HOST, D);
  const payout = tx('gift-payout', D, GUEST, { giftId: 'g1' });
  const relabelled = tx('gift-payout', HOST, D, { giftId: 'made-up' });
  const inferred = kindContext({ accounts: new Map(), transactions: [deposit, payout, relabelled] });
  assert.deepEqual([...inferred.distribution], [D]);
  assert.equal(kindProblems(payout, { ...inferred, owned: new Set() }).length, 0, 'the real payout passes');
  assert.equal(kindProblems(relabelled, { ...inferred, owned: new Set() }).length, 2, 'not paid by the distribution account, and paid to it');
  const alone = kindContext({ accounts: new Map(), transactions: [relabelled] });
  assert.equal(alone.distribution.size, 0, 'one relabelled entry alone defines no distribution account');
  assert.match(kindProblems(relabelled, { ...alone, owned: new Set() })[0], /none known/);
});

test('duplicate records compare typed values, and duplicate gifts compare their expected payouts', async () => {
  const { mergeSession, sameFact } = await import('./lib/session.mjs');
  assert.equal(sameFact('memo', null, 'null'), false, 'no memo is not the text "null"');
  assert.equal(sameFact('memo', null, null), true);
  assert.equal(sameFact('ledger', 6344237, '6344237'), true);
  assert.equal(sameFact('signedByRunner', false, 'false'), false);
  const t = { hash: 'a'.repeat(64), kind: 'gift-funding', memo: null, amountStroops: '1' };
  const file = (name, record) => ({ name, record: { accounts: {}, gifts: [], transactions: [], ...record } });
  assert.match(mergeSession({ evidences: [file('a', { transactions: [t] }), file('b', { transactions: [{ ...t, memo: 'null' }] })] }).problems[0], /memo null \/ null/);
  const g = { id: 'g1', amountStroops: '1', recipient: 'GX' };
  assert.match(mergeSession({ evidences: [file('a', { gifts: [g] }), file('b', { gifts: [{ ...g, expectedPayouts: 0 }] })] }).problems[0], /expected payouts 1 \/ 0/);
  assert.deepEqual(mergeSession({ evidences: [file('a', { gifts: [g] }), file('b', { gifts: [{ ...g, expectedPayouts: 1 }] })] }).problems, [], 'a stated 1 equals the default');
});
