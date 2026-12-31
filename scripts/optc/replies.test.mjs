import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { collectRun } from './export-evidence.mjs';
import { NOT_OBSERVED, readThanks, thanksVersions } from './replies.mjs';
import { build, scenario, walletScenario } from './test-fixture.mjs';
import { reverse } from './wallet-reverse.mjs';

const counts = (row) => [row.replies, row.notifications, row.unread];

/** An event of two gifts of 3 XLM, funded and active, with the first guest paid. */
async function paid(options) {
  const s = await scenario(options);
  s.deposit();
  s.mark('funded');
  s.activate();
  s.payout(1);
  s.mark('paid');
  return s;
}

test('a thank-you is counted from its row, its payout, its credit and its alert, and as unread until the host opened it', async () => {
  const s = await paid();
  assert.deepEqual(counts(s.row()), [0, 0, 0]);
  const row = s.thank();
  assert.deepEqual(counts(s.row()), [1, 1, 1]);
  s.openThanks(row);
  const { row: out, provenance } = s.result();
  assert.deepEqual(counts(out), [1, 1, 0]);
  assert.deepEqual(out.trace.slice(-3), ['paid', 'replied', 'read']);
  assert.deepEqual(provenance.thanks, [
    {
      from: 'maya',
      ticket: 1,
      paidBy: out.credits[0].tx,
      at: row.at.toISOString(),
      readAt: row.readAt.toISOString(),
    },
  ]);
  // Neither the ids of the records nor a wallet leave the exporter.
  for (const id of [row.ticket, row.payout, row.alert, row.wallet])
    assert.ok(!JSON.stringify([out, provenance]).includes(id));
});

test('a guest who came back for a saved spot is counted the same way', async () => {
  const s = await scenario();
  s.deposit();
  s.mark('funded');
  s.activate();
  s.save(2);
  s.payout(2);
  s.mark('paid');
  s.thank(2);
  const { row, provenance } = s.result();
  assert.deepEqual(counts(row), [1, 1, 1]);
  assert.equal(provenance.thanks[0].from, 'guest-2');
});

test('a thank-you with a missing or contradictory record is refused', async () => {
  const other = Keypair.random().publicKey();
  const wrong = {
    'the ticket is not of this event': [(row) => (row.ticket = 'elsewhere'), /unknown ticket/],
    'the ticket is another one than was paid': [(row, s) => (row.ticket = s.f.tickets[2]), /no confirmed payout/],
    'the payout does not exist': [(row) => (row.payout = 'gone'), /no confirmed payout/],
    'no payout is named': [(row) => (row.payout = null), /payout missing/],
    'the alert does not exist': [(row) => Object.assign(row, { type: null, wallet: null, read: null }), /alert is missing/],
    'the alert is of another kind': [(row) => (row.type = 'SYSTEM'), /alert is missing/],
    'the alert is for another wallet': [(row) => (row.wallet = other), /not for the host/],
    'opened, without a time': [(row) => (row.read = true), /when it was read/],
    'a time, but not opened': [(row) => (row.readAt = new Date(+row.at + 1)), /when it was read/],
    'opened before it was written': [
      (row) => Object.assign(row, { read: true, readAt: new Date(+row.at - 1) }),
      /when it was read/,
    ],
    'no time of its own': [(row) => (row.at = null), /without its time/],
    'the same alert twice': [
      (row, s) => {
        s.payout(2);
        s.mark('paid');
        s.thank(2).alert = row.alert;
      },
      /alert missing or repeated/,
    ],
    'the same payout twice': [
      (row, s) => {
        s.payout(2);
        s.mark('paid');
        s.thank(2).payout = row.payout;
      },
      /payout missing or repeated/,
    ],
    'more in the bell than this event explains': [(_, s) => s.snap.thanks.visible++, /does not explain/],
    'fewer in the bell than rows': [(_, s) => s.snap.thanks.visible--, /does not explain/],
    'the reading was left out': [(_, s) => delete s.snap.thanks, /reading of the thank-yous/],
    'the table is gone at the close': [(_, s) => (s.snap.thanks = null), /reading of the thank-yous/],
  };
  for (const [name, [change, reason]] of Object.entries(wrong)) {
    const s = await paid();
    const row = s.thank();
    s.row();
    change(row, s);
    assert.throws(s.row, reason, name);
  }
  const late = await paid({ hostThanks: null });
  late.snap.thanks = { rows: [], visible: 0 };
  assert.throws(late.row, /not counted at the opening/);
});

test('a thank-you for a payment that is not confirmed is refused', async () => {
  const s = await paid();
  s.thank();
  const [job] = s.snap.jobs;
  Object.assign(job, { confirmedAt: null });
  assert.throws(s.row); // the payout itself already contradicts the ledger
  // A second guest whose payment is still waiting: ticket used, nothing on the ledger.
  const t = await paid();
  Object.assign(t.event.codes[1], { status: 'USED' });
  t.event.redeemed++;
  t.event.spentAtomic += t.event.amountAtomic;
  t.snap.jobs.push({
    ...t.snap.jobs[0],
    id: 'waiting',
    dedupeKey: 'qr_payout:' + t.f.tickets[2],
    txHash: null,
    submittedAt: null,
    confirmedAt: null,
    processedAt: null,
    payload: {
      ...t.snap.jobs[0].payload,
      claimId: t.f.tickets[2],
      recipient: t.f.identities['guest-2'],
      deliveredAsset: undefined,
      deliveredAmountAtomic: undefined,
    },
  });
  assert.deepEqual(counts(t.row()), [0, 0, 0]);
  t.thank(2);
  assert.throws(t.row, /no confirmed payout/);
});

test('the steps replied and read stand only on the rows, in their order, and none may be left out', async () => {
  const claimed = await paid();
  claimed.mark('replied');
  assert.throws(claimed.row, /replied contradicts/); // the screen said so, nothing was stored
  const unread = await paid();
  unread.thank();
  unread.mark('read');
  assert.throws(unread.row, /read contradicts/);
  const silent = await paid();
  silent.thank();
  silent.trace.pop();
  assert.throws(silent.row, /absent from the trace/);
  const unseen = await paid();
  unseen.openThanks(unseen.thank());
  unseen.trace.pop();
  assert.throws(unseen.row, /absent from the trace/);
  const early = await paid();
  early.openThanks(early.thank());
  const last = early.trace.length;
  [early.trace[last - 2].name, early.trace[last - 1].name] = ['read', 'replied'];
  assert.throws(early.row, /read contradicts/);
  const twice = await paid();
  twice.thank();
  twice.mark('replied');
  assert.throws(twice.row, /replied contradicts/);
  const unpaid = await paid();
  unpaid.thank();
  [unpaid.trace.at(-2).name, unpaid.trace.at(-1).name] = ['replied', 'paid'];
  assert.throws(unpaid.row, /replied contradicts/);
});

test('thank-yous the host had before the case are left alone, one that came with it is not', async () => {
  const s = await paid({ hostThanks: 2 });
  assert.deepEqual(counts(s.row()), [0, 0, 0]);
  s.thank();
  assert.deepEqual(counts(s.row()), [1, 1, 1]);
  s.snap.thanks.visible++;
  assert.throws(s.row, /does not explain/);
});

test('a build without the table reports the three figures as not observed, never as 0', async () => {
  const s = await scenario({ id: 'direct', hostThanks: null });
  s.deposit();
  s.mark('funded');
  s.activate();
  const { row, provenance } = s.result();
  assert.deepEqual(counts(row), [null, null, null]);
  for (const field of ['replies', 'notifications', 'unread'])
    assert.equal(provenance[field], NOT_OBSERVED, field);
  const { observed } = await collectRun(build, (id) => (id === 'direct' ? s.result() : null));
  assert.equal(JSON.parse(JSON.stringify(observed)).cases[0].replies, null);
  s.payout(1);
  s.mark('paid');
  s.mark('replied');
  assert.throws(s.row, /replied not observed/);
});

test('a changed thank-you after the final checkpoint is noticed', async () => {
  const s = await paid();
  const row = s.thank();
  const saved = s.result();
  assert.deepEqual(counts(s.result(JSON.parse(JSON.stringify(saved))).row), [1, 1, 1]);
  Object.assign(row, { read: true, readAt: new Date(+row.at + 5) });
  assert.throws(() => s.result(saved), /absent from the trace|changed/);
});

test('the wallet-only case finds no thank-you because no row of the table changed, and nothing at all without the table', async () => {
  const s = await walletScenario();
  assert.deepEqual(counts((await reverse(s.rig, s.host, build, s.sink)).row), [0, 0, 0]);
  const bare = await walletScenario();
  delete bare.db.EventThankYou;
  const { row } = await reverse(bare.rig, bare.host, build, bare.sink);
  assert.deepEqual(counts(row), [null, null, null]);
  const changed = await walletScenario();
  changed.rig.request = async (path, init) => {
    if (init?.method === 'POST') changed.db.EventThankYou.push({ id: 'new', version: '2' });
    return changed.request(path, init);
  };
  await assert.rejects(reverse(changed.rig, changed.host, build, changed.sink), /records changed/);
});

test('neither the words of a thank-you nor a key is ever selected', async () => {
  const s = await scenario();
  const asked = [];
  const db = (present) => ({
    $queryRawUnsafe: async (sql, ...values) => {
      asked.push([sql, values]);
      if (sql.includes('to_regclass')) return [{ present }];
      return sql.includes('count(*)') ? [{ n: 0 }] : [];
    },
  });
  assert.deepEqual(await readThanks(db(true), s.f), { rows: [], visible: 0 });
  assert.deepEqual(await thanksVersions(db(true)), []);
  assert.equal(asked.length, 5);
  assert.deepEqual(asked[1][1], [s.f.eventId]);
  assert.deepEqual(asked[2][1], [s.f.identities.host]);
  for (const [sql] of asked) {
    assert.match(sql, /^SELECT /);
    assert.doesNotMatch(sql, /"text"|message|title|key|token|\bt\.\*|SELECT \*|n\.\*/i);
  }
  asked.length = 0;
  assert.equal(await readThanks(db(false), s.f), null);
  assert.equal(await thanksVersions(db(false)), null);
  assert.equal(asked.length, 2); // without the table nothing else is asked
  await assert.rejects(readThanks({ $queryRawUnsafe: async () => [] }, s.f), /cannot tell/);
});

test('the columns read are those of the schema this copy was generated from, where it has the table', async (t) => {
  const { Prisma } = await import('@prisma/client');
  const model = Prisma.dmmf.datamodel.models.find((m) => m.name === 'EventThankYou');
  if (!model) return t.skip('this build has no table EventThankYou');
  const fields = new Map(model.fields.map((f) => [f.name, f]));
  assert.ok(fields.get('qrCodeId').isId);
  for (const name of ['payoutId', 'notificationId']) assert.ok(fields.get(name).isUnique, name);
  assert.equal(fields.get('createdAt').type, 'DateTime');
});
