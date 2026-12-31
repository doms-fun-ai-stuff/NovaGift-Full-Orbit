import { describe, expect, it } from 'vitest';
import { Networks, TransactionBuilder, type Operation, type Transaction } from '@stellar/stellar-sdk';
import { NETWORK, SIM, T0, USDC, XLM, clock, config, conversionWorld, distribution, issuer, type ConversionWorld } from './helpers/conversion-sim.js';
import { timeout } from './helpers/deposit-attempt-sim.js';
import { prepareConversion } from '../lib/studio-conversion.js';

// Funding a Studio event from USDC, on the deposit reservation. The library is called as the routes call
// it, on the in-memory database and the fake Horizon; the simulator's own answers (health, the price)
// come over fetch. Every released transaction, conversion or deposit, is a row of EventDepositAttempt.

const VALID = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const noTransaction = (body: Record<string, unknown>) => {
  expect(Object.keys(body)).not.toContain('xdr');
  expect(JSON.stringify(body)).not.toMatch(/AAAA[A-Za-z0-9+/=]{40,}/);
};
const refused = (answer: { status: number; body: Record<string, unknown> }, status: number, error: string) => {
  expect([answer.status, answer.body.error]).toEqual([status, error]);
  expect(typeof answer.body.message).toBe('string');
  expect(String(answer.body.serverTime)).toMatch(VALID);
  noTransaction(answer.body);
};

describe('from USDC to a funded event: two approvals, every transaction a row of the reservation', () => {
  it('converts exactly the XLM due into the owner\'s own wallet, funds the event with the ordinary deposit, and credits it once and only by the deposit', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    expect(attempt).toMatchObject({
      state: 'QUOTED', simulated: true, sourceAsset: { type: 'credit_alphanum4', code: 'USDC', issuer },
      destAtomic: '60000000', estimatedSourceAtomic: '15000000', sendMaxAtomic: '15075000', toleranceBps: 50,
      networkFeeAtomic: '100', depositNetworkFeeAtomic: '100', txHash: null, validUntil: null, deposit: null, depositFailures: [],
    });
    expect(w.reads()).toMatchObject({ health: 1, paths: 1 });
    expect(w.db.attempts().length).toBe(0); // a quote releases nothing

    // First approval: the conversion. Reserved as a row of kind CONVERSION before it is returned.
    const { body, tx } = await w.prepared(attempt.id);
    expect(Object.keys(body).sort()).toEqual(['attempt', 'horizonUrl', 'networkPassphrase', 'serverTime', 'xdr']);
    expect([body.networkPassphrase, body.horizonUrl]).toEqual([NETWORK, SIM]);
    const op = tx.operations[0] as Operation.PathPaymentStrictReceive;
    expect([tx.operations.length, op.type, tx.source, op.source, op.destination, op.sendAsset.code, op.sendAsset.issuer, op.sendMax, op.destAsset.isNative(), op.destAmount, op.path, tx.memo.type])
      .toEqual([1, 'pathPaymentStrictReceive', w.owner, w.owner, w.owner, 'USDC', issuer, '1.5075000', true, '6.0000000', [], 'none']);
    expect([tx.fee, tx.timeBounds?.minTime, tx.signatures.length]).toEqual([body.attempt.networkFeeAtomic, '0', 0]);
    expect(Number(tx.timeBounds?.maxTime) * 1000).toBe(Date.parse(body.attempt.validUntil));
    expect(tx.hash().toString('hex')).toBe(body.attempt.txHash);
    const [row] = w.db.attempts();
    expect(row).toMatchObject({
      kind: 'CONVERSION', route: 'USDC', conversionId: attempt.id, state: 'PREPARED', eventId: w.project.eventId, ownerWallet: w.owner,
      txHash: body.attempt.txHash, unsignedXdr: body.xdr, amountAtomic: XLM(6), feeAtomic: 100n, validUntil: new Date(body.attempt.validUntil),
    });
    expect(w.conversion().state).toBe('PREPARED');

    // It lands. The conversion is CONVERTED; the event is not credited by it.
    const landed = w.convert(tx);
    const confirmed = await w.confirm(attempt.id, 'window-A-key');
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.attempt).toMatchObject({ state: 'CONVERTED', actualSourceAtomic: '15000000', feeChargedAtomic: '100', ledger: landed.ledger, deposit: null });
    expect(w.db.attempts().map((a) => [a.kind, a.state, a.ledger])).toEqual([['CONVERSION', 'VERIFIED', landed.ledger]]);
    expect([w.db.deposits().length, w.db.event(w.project.eventId).fundedAtomic]).toEqual([0, 0n]);
    expect((confirmed.body.funding as Record<string, any>).shortfallAtomic).toBe('60000000');

    // Second approval: the ordinary deposit, and nothing else. It is linked to the conversion.
    w.time.now = T0 + 20_000;
    const deposit = await w.depositPrepare('window-A-key');
    expect(deposit.status).toBe(200);
    expect(deposit.body.attempt).toMatchObject({ kind: 'DEPOSIT', route: 'USDC', state: 'PREPARED', amountAtomic: '60000000' });
    expect(w.db.attempts().at(-1)).toMatchObject({ kind: 'DEPOSIT', route: 'USDC', conversionId: attempt.id, state: 'PREPARED' });
    const shown = (await w.funding()).conversion.attempt;
    expect(shown.deposit).toEqual({ state: 'PREPARED', amountAtomic: '60000000', validUntil: (deposit.body.attempt as Record<string, any>).validUntil });
    expect(JSON.stringify(shown.deposit)).not.toContain((deposit.body.attempt as Record<string, any>).txHash); // a deposit's hash goes only to its window
    const paid = w.pay(deposit.body.xdr as string);
    w.time.now = T0 + 40_000;
    const checked = await w.check('window-A-key');
    expect([checked.status, checked.body.recorded, checked.body.attempt]).toEqual([200, 1, null]);

    // Funded once, by the deposit; the conversion is COMPLETE.
    expect(w.db.deposits().map((d) => [d.txHash, d.amountAtomic])).toEqual([[paid.hash, XLM(6)]]);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
    expect(w.db.attempts().map((a) => [a.kind, a.state])).toEqual([['CONVERSION', 'VERIFIED'], ['DEPOSIT', 'VERIFIED']]);
    expect(w.conversion().state).toBe('COMPLETE');
    expect(w.market.paths).toBe(0); // one price request in all: the quote's
  });

  it('the conversion is completed by the library too when the deposit row was written where the trigger could not see its reservation', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const { tx } = await w.prepared(attempt.id);
    w.convert(tx);
    await w.confirm(attempt.id, 'window-A-key');
    w.time.now = T0 + 20_000;
    const deposit = await w.depositPrepare('window-A-key');
    w.pay(deposit.body.xdr as string);
    w.db.hooks.withoutTrigger = true; // only the library's own writes show
    w.time.now = T0 + 40_000;
    expect((await w.check()).body).toMatchObject({ recorded: 1, attempt: null });
    expect(w.db.attempts().map((a) => [a.kind, a.state])).toEqual([['CONVERSION', 'VERIFIED'], ['DEPOSIT', 'VERIFIED']]);
    expect([w.conversion().state, w.db.event(w.project.eventId).fundedAtomic]).toEqual(['COMPLETE', XLM(6)]);
  });

  it('a conversion that failed on the ledger is FAILED with its fee, and nothing is credited', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const { tx } = await w.prepared(attempt.id);
    const landed = w.convert(tx, 'over_sendmax');
    const confirmed = await w.confirm(attempt.id, 'window-A-key');
    expect(confirmed.body.attempt).toMatchObject({ state: 'FAILED', failureCode: 'op_over_source_max', feeChargedAtomic: '100', ledger: landed.ledger, actualSourceAtomic: null });
    expect(w.db.attempts().map((a) => [a.kind, a.state, a.feeChargedAtomic, a.resultCode])).toEqual([['CONVERSION', 'FAILED', 100n, 'op_over_source_max']]);
    expect([w.db.deposits().length, w.db.event(w.project.eventId).fundedAtomic]).toEqual([0, 0n]);
    // A new quote is possible: nothing is in the way.
    expect((await w.quote('quote-key-0002')).status).toBe(201);
  });
});

describe('a conversion that is on the ledger but does not add up', () => {
  it('is never settled and answers 502 attempt_unverifiable, which trying again will not change; an answer that could not be read is horizon_unavailable', async () => {
    // The ledger's record of what was spent is more than the conversion's maximum: this is not the conversion that was released.
    const wrong = conversionWorld();
    const a = await wrong.quoted();
    const p = await wrong.prepared(a.id);
    wrong.convert(p.tx, 'success', { spentAtomic: USDC(2) });
    for (const ask of [() => wrong.confirm(a.id, 'window-A-key'), () => wrong.prepare(a.id, 'window-A-key')]) {
      const answer = await ask();
      refused(answer, 502, 'attempt_unverifiable');
    }
    wrong.time.now = T0 + 20_000;
    refused(await wrong.depositPrepare('window-B-key'), 502, 'attempt_unverifiable');
    wrong.time.now = T0 + 126_000;
    refused(await wrong.check(), 502, 'attempt_unverifiable');
    expect([wrong.db.attempts().map((row) => row.state), wrong.conversion().state, wrong.db.deposits().length]).toEqual([['PREPARED'], 'PREPARED', 0]);

    // The record is there but its one operation is not listed as one: the same.
    const none = conversionWorld();
    const b = await none.quoted();
    const q = await none.prepared(b.id);
    const landed = none.convert(q.tx);
    (landed as { operations?: unknown[] }).operations = [];
    refused(await none.confirm(b.id, 'window-A-key'), 502, 'attempt_unverifiable');

    // Horizon gives no answer for the operations, or does not know the transaction there yet: that can get better.
    const slow = conversionWorld();
    const c = await slow.quoted();
    const r = await slow.prepared(c.id);
    slow.convert(r.tx);
    slow.horizon.faults.set('transactionOperations', timeout);
    refused(await slow.confirm(c.id, 'window-A-key'), 502, 'horizon_unavailable');
    slow.horizon.faults.set('transactionOperations', () => null);
    refused(await slow.confirm(c.id, 'window-A-key'), 502, 'horizon_unavailable');
    expect(slow.conversion().state).toBe('PREPARED');
    slow.horizon.faults.delete('transactionOperations');
    expect((await slow.confirm(c.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'CONVERTED' });
  });
});

describe('the preparing key', () => {
  it('another key gets no transaction; the same key gets the same bytes; once the hash is on the ledger nobody gets them', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const { body } = await w.prepared(attempt.id, 'window-A-key');
    w.reads();

    const other = await w.prepare(attempt.id, 'window-B-key');
    refused(other, 409, 'conversion_pending');
    expect(other.body.attempt).toMatchObject({ id: attempt.id, state: 'PREPARED' });
    expect(w.reads()).toEqual({ made: [], health: 0, paths: 0 }); // from the database alone

    const again = await w.prepare(attempt.id, 'window-A-key');
    expect([again.status, again.body.xdr, (again.body.attempt as Record<string, any>).txHash]).toEqual([200, body.xdr, body.attempt.txHash]);
    // One health read, one lookup of its own hash, one account read: never a look, never a price.
    expect(w.reads()).toEqual({ made: ['transaction', 'accountWithLedger'], health: 1, paths: 0 });
    expect(w.db.attempts().length).toBe(1);

    w.convert(TransactionBuilder.fromXDR(body.xdr, NETWORK) as Transaction);
    const settled = await w.prepare(attempt.id, 'window-A-key');
    refused(settled, 409, 'conversion_settled');
    expect(settled.body.attempt).toMatchObject({ state: 'CONVERTED', actualSourceAtomic: '15000000' });
    expect(settled.body.funding).toMatchObject({ shortfallAtomic: '60000000' });
    refused(await w.prepare(attempt.id, 'window-B-key'), 409, 'conversion_settled');
  });

  // Two devices hold the same live quote (a second quote joins the first). The second one's page may still show it when
  // the first has converted and the server knows it: it must be told what happened, not to press again.
  it('a device whose quote another device has converted meanwhile is told what became of it, with the current funding and no transaction: converted, failed, paid from, or put away; from the database alone', async () => {
    const outcomes: Array<[string, Record<string, unknown>, (w: ConversionWorld, id: string, tx: Transaction) => Promise<unknown>]> = [
      ['CONVERTED', { shortfallAtomic: '60000000' }, async (w, id, tx) => { w.convert(tx); await w.confirm(id, 'window-A-key'); }],
      ['FAILED', { shortfallAtomic: '60000000' }, async (w, id, tx) => { w.convert(tx, 'over_sendmax'); await w.confirm(id, 'window-A-key'); }],
      ['COMPLETE', { shortfallAtomic: '0', fundedAtomic: '60000000' }, async (w, id, tx) => {
        w.convert(tx);
        await w.confirm(id, 'window-A-key');
        w.pay((await w.depositPrepare('window-A-key')).body.xdr as string);
        await w.check('window-A-key');
      }],
      ['CLOSED', { shortfallAtomic: '60000000' }, async (w, id, tx) => {
        w.db.project(w.project.projectId).status = 'ENDED';
        w.convert(tx);
        await w.confirm(id, 'window-A-key');
      }],
    ];
    for (const [state, funding, settle] of outcomes) {
      const w = conversionWorld();
      const onA = await w.quoted('quote-key-of-A');
      const onB = await w.quoted('quote-key-of-B');
      expect(onB.id).toBe(onA.id);
      const { tx } = await w.prepared(onA.id, 'window-A-key');
      await settle(w, onA.id, tx);
      const confirmed = (await w.confirm(onA.id)).body;
      const before = structuredClone([w.db.attempts(), w.db.conversions()]);
      w.reads();
      for (const key of ['window-B-key', 'window-A-key', 'window-B-key']) {
        const answer = await w.prepare(onB.id, key);
        refused(answer, 409, 'conversion_settled');
        expect((answer.body.attempt as Record<string, any>).state).toBe(state);
        // Exactly what confirm says of it: the same attempt, the same funding.
        expect(answer.body.attempt).toEqual(confirmed.attempt);
        expect(answer.body.funding).toMatchObject(funding);
        expect(Object.keys(answer.body.funding as object).sort()).toEqual(Object.keys(confirmed.funding as object).sort());
      }
      expect([state, w.reads()]).toEqual([state, { made: [], health: 0, paths: 0 }]);
      expect([w.db.attempts(), w.db.conversions()]).toEqual(before); // and it changes nothing
    }
  });

  // As confirm and the funding answer do: "waits for its deposit" is not said of a project that takes none.
  it('that device asks after the amount was paid another way, or after the event was ended: the conversion is put away first, and the answer shows it so', async () => {
    const changes: Array<[string, (w: ConversionWorld) => Promise<unknown>, Record<string, unknown>]> = [
      ['paid by hand', async (w) => {
        w.payByHand(XLM(6), { closedAtMs: T0 });
        expect((await w.check('window-A-key')).body.recorded).toBe(1);
      }, { shortfallAtomic: '0', fundedAtomic: '60000000', conversion: { eligible: false, reason: 'nothing_due', attempt: null } }],
      ['ended', async (w) => { w.db.project(w.project.projectId).status = 'ENDED'; },
        { shortfallAtomic: '60000000', fundedAtomic: '0', conversion: { eligible: false, reason: 'project_closed', attempt: null } }],
    ];
    for (const [what, change, funding] of changes) {
      const w = conversionWorld();
      const attempt = await w.quoted('quote-key-of-A');
      expect((await w.quoted('quote-key-of-B')).id).toBe(attempt.id);
      w.convert((await w.prepared(attempt.id, 'window-A-key')).tx);
      expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'CONVERTED' });
      await change(w);
      expect([what, w.conversion().state]).toEqual([what, 'CONVERTED']);
      const money = structuredClone([w.db.attempts(), w.db.deposits()]);
      w.reads();
      for (const key of ['window-B-key', 'window-A-key']) {
        const answer = await w.prepare(attempt.id, key);
        refused(answer, 409, 'conversion_settled');
        expect([what, (answer.body.attempt as Record<string, any>).state]).toEqual([what, 'CLOSED']);
        expect(answer.body.attempt).toMatchObject({ id: attempt.id, destAtomic: '60000000', actualSourceAtomic: '15000000', deposit: null });
        expect(answer.body.funding).toMatchObject(funding);
        const { attempt: confirmed } = (await w.confirm(attempt.id)).body;
        expect(answer.body.attempt).toEqual(confirmed); // confirm says the same of it
      }
      expect([what, w.conversion().state, w.reads()]).toEqual([what, 'CLOSED', { made: [], health: 0, paths: 0 }]);
      expect([w.db.attempts(), w.db.deposits()]).toEqual(money); // no money is moved or counted by it
    }
  });

  it('the preparing window asks again for a conversion that landed after the amount was paid another way: put away in the same answer', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const { tx } = await w.prepared(attempt.id, 'window-A-key');
    w.convert(tx);
    w.db.event(w.project.eventId).fundedAtomic = XLM(6);
    const answer = await w.prepare(attempt.id, 'window-A-key');
    refused(answer, 409, 'conversion_settled');
    expect(answer.body).toMatchObject({ attempt: { state: 'CLOSED', actualSourceAtomic: '15000000' }, funding: { shortfallAtomic: '0', conversion: { reason: 'nothing_due', attempt: null } } });
  });

  it('a conversion whose deposit is still being checked is not put away by that answer, and the deposit completes it when it lands', async () => {
    for (const what of ['paid another way', 'ended']) {
      const w = conversionWorld();
      const attempt = await w.quoted();
      w.convert((await w.prepared(attempt.id, 'window-A-key')).tx);
      await w.confirm(attempt.id, 'window-A-key');
      const deposit = await w.depositPrepare('window-A-key');
      expect(deposit.status).toBe(200);
      if (what === 'ended') w.db.project(w.project.projectId).status = 'ENDED';
      else w.db.event(w.project.eventId).fundedAtomic = XLM(6);
      for (const key of ['window-B-key', 'window-A-key']) {
        const answer = await w.prepare(attempt.id, key);
        refused(answer, 409, 'conversion_settled');
        expect([what, answer.body.attempt]).toMatchObject([what, { state: 'CONVERTED', deposit: { state: 'PREPARED', amountAtomic: '60000000' } }]);
      }
      expect([what, w.conversion().state]).toEqual([what, 'CONVERTED']);
      w.pay(deposit.body.xdr as string);
      expect((await w.check('window-A-key')).body.recorded).toBe(1);
      expect([what, w.conversion().state]).toEqual([what, 'COMPLETE']);
      expect((await w.prepare(attempt.id, 'window-B-key')).body.attempt).toMatchObject({ state: 'COMPLETE' });
    }
  });

  it('nobody but the owner is told that, and not for another project of theirs', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    w.convert((await w.prepared(attempt.id, 'window-A-key')).tx);
    await w.confirm(attempt.id, 'window-A-key');
    const other = w.db.seedProject({ ownerWallet: w.owner });
    const elsewhere = await w.prepare(attempt.id, 'window-A-key', other);
    const stranger = await prepareConversion({ ...w.scope(w.project, distribution.publicKey()), attemptId: attempt.id, key: 'window-A-key', body: {} }, w.deps());
    for (const answer of [elsewhere, stranger]) {
      refused(answer, 403, 'forbidden');
      expect(Object.keys(answer.body).sort()).toEqual(['error', 'message', 'serverTime']);
    }
  });

  it('the other device\'s conversion even lands and fails while this one\'s prepare is under way: it is told that too', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    w.horizon.before.set('accountWithLedger', async () => {
      w.horizon.before.delete('accountWithLedger');
      w.convert((await w.prepared(attempt.id, 'window-A-key')).tx, 'over_sendmax');
      expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'FAILED' });
    });
    const answer = await w.prepare(attempt.id, 'window-B-key');
    refused(answer, 409, 'conversion_settled');
    expect(answer.body.attempt).toMatchObject({ id: attempt.id, state: 'FAILED', failureCode: 'op_over_source_max', feeChargedAtomic: '100' });
    expect(answer.body.funding).toMatchObject({ shortfallAtomic: '60000000' });
    expect(w.db.attempts().map((row) => [row.kind, row.state])).toEqual([['CONVERSION', 'FAILED']]);
  });

  // Where that meets the rule that an older request never ends a newer, correct quote.
  it('a device that still shows the first quote, when the organizer has gone on to a second conversion elsewhere: it is told what became of the first, the funding names the newer one, and the newer one is not touched', async () => {
    const w = conversionWorld();
    const first = await w.quoted('quote-key-0001');
    w.convert((await w.prepared(first.id, 'window-A-key')).tx);
    await w.confirm(first.id, 'window-A-key');
    w.time.now = T0 + 20_000;
    const second = await w.quoted('quote-key-0002', { acknowledgeConversionId: first.id });
    const states = () => [w.conversion(first.id).state, w.conversion(second.id).state];

    const whileQuoted = await w.prepare(first.id, 'window-B-key');
    refused(whileQuoted, 409, 'conversion_settled');
    expect(whileQuoted.body).toMatchObject({ attempt: { id: first.id, state: 'CONVERTED' }, funding: { conversion: { attempt: { id: first.id } } } });
    expect(states()).toEqual(['CONVERTED', 'QUOTED']);
    const { body } = await w.prepared(second.id, 'window-A-key'); // it can still be used
    const whilePrepared = await w.prepare(first.id, 'window-B-key');
    refused(whilePrepared, 409, 'conversion_settled');
    expect(whilePrepared.body).toMatchObject({ attempt: { id: first.id, state: 'CONVERTED' }, funding: { conversion: { attempt: { id: second.id, state: 'PREPARED' } } } });
    expect(JSON.stringify(whilePrepared.body)).not.toContain(body.xdr);
    expect(states()).toEqual(['CONVERTED', 'PREPARED']);
  });

  it('the same key is refused the bytes once the account has moved past their sequence number, the amount due changed, or the time limit passed', async () => {
    const moved = conversionWorld();
    const a = await moved.quoted();
    await moved.prepared(a.id);
    moved.horizon.chain.accounts.get(moved.owner)!.sequence = '4294967300';
    refused(await moved.prepare(a.id, 'window-A-key'), 409, 'conversion_pending');

    const due = conversionWorld();
    const b = await due.quoted();
    await due.prepared(b.id);
    due.db.event(due.project.eventId).poolSize = 3;
    refused(await due.prepare(b.id, 'window-A-key'), 409, 'funding_changed');
    expect(due.conversion().state).toBe('PREPARED'); // a released conversion is ended by the ledger only

    const late = conversionWorld();
    const c = await late.quoted();
    const { body } = await late.prepared(c.id);
    late.time.now = Date.parse(body.attempt.validUntil);
    refused(await late.prepare(c.id, 'window-A-key'), 409, 'quote_expired');
    expect(late.db.attempts().map((row) => row.state)).toEqual(['PREPARED']);
  });
});

describe('a prepared conversion ends only on the reservation\'s proof', () => {
  it('a lagging account answer keeps it PREPARED; a ledger closed exactly 5 seconds after the limit keeps it; a later one ends it, row and conversion together', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const { body } = await w.prepared(attempt.id);
    const limit = Date.parse(body.attempt.validUntil);
    const states = () => [w.db.attempts().map((row) => row.state), w.conversion().state];

    // The newest ledger is long past the limit, but the account answer comes from an instance that is behind:
    // it names an older ledger. Nothing is proven.
    const old = w.horizon.chain.ledger;
    w.horizon.closeLedger(limit + 60_000);
    w.horizon.chain.staleAccounts.set(w.owner, { sequence: w.horizon.chain.accounts.get(w.owner)!.sequence as string, ledger: old });
    w.time.now = limit + 61_000;
    expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'PREPARED' });
    expect(states()).toEqual([['PREPARED'], 'PREPARED']);
    w.horizon.chain.staleAccounts.clear();

    // Exactly the limit plus 5 seconds: not yet.
    const exact = conversionWorld();
    const second = await exact.quoted();
    const p = await exact.prepared(second.id);
    const edge = Date.parse(p.body.attempt.validUntil);
    exact.horizon.closeLedger(edge + 5_000);
    exact.time.now = edge + 600_000; // the server's own clock is no evidence
    expect((await exact.confirm(second.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'PREPARED' });
    expect([exact.db.attempts().map((row) => row.state), exact.conversion().state]).toEqual([['PREPARED'], 'PREPARED']);
    // One second later on the ledger: over.
    exact.horizon.closeLedger(edge + 6_000);
    const over = await exact.confirm(second.id, 'window-A-key');
    expect(over.body.attempt).toMatchObject({ state: 'EXPIRED', txHash: p.body.attempt.txHash });
    expect([exact.db.attempts().map((row) => [row.kind, row.state]), exact.conversion().state]).toEqual([[['CONVERSION', 'EXPIRED']], 'EXPIRED']);

    // The first world too, once its account answer is current.
    expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'EXPIRED' });
    expect(states()).toEqual([['EXPIRED'], 'EXPIRED']);
  });

  it('an account answer that contradicts itself (changed in a later ledger than the one it names) ends no conversion, and never lets the look be skipped', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const { body } = await w.prepared(attempt.id);
    const limit = Date.parse(body.attempt.validUntil);
    w.time.now = limit + 10_000;
    w.horizon.closeLedger(w.time.now);
    const account = w.horizon.chain.accounts.get(w.owner)!;
    account.last_modified_ledger = w.horizon.chain.ledger + 1;
    expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'PREPARED' });
    account.last_modified_ledger = w.horizon.chain.ledger;
    expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'EXPIRED' });

    const skipping = conversionWorld();
    const b = await skipping.quoted();
    skipping.horizon.chain.accounts.get(skipping.owner)!.last_modified_ledger = skipping.horizon.chain.ledger + 1;
    skipping.reads();
    await skipping.prepared(b.id);
    expect(skipping.reads().made.filter((method) => method === 'accountTransactions').length).toBeGreaterThan(0); // it looked again
  });

  it('inside its time limit a "not found" changes nothing, whoever asks and however often', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    await w.prepared(attempt.id);
    w.horizon.closeLedger(T0 + 600_000); // even with a ledger far ahead: the server's clock says the limit is ahead
    for (const key of ['window-A-key', 'window-B-key', undefined]) {
      expect((await w.confirm(attempt.id, key)).body.attempt).toMatchObject({ state: 'PREPARED' });
    }
    expect([w.db.attempts().map((row) => row.state), w.conversion().state]).toEqual([['PREPARED'], 'PREPARED']);
  });

  it('the deposit\'s own look ends a conversion past its limit by the same proof, and then prepares the deposit', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const { body } = await w.prepared(attempt.id);
    const limit = Date.parse(body.attempt.validUntil);
    w.horizon.closeLedger(limit + 6_000);
    w.time.now = limit + 7_000;
    const deposit = await w.depositPrepare('window-B-key');
    expect(deposit.status).toBe(200);
    expect(w.db.attempts().map((row) => [row.kind, row.state, row.route, row.conversionId])).toEqual([
      ['CONVERSION', 'EXPIRED', 'USDC', attempt.id], ['DEPOSIT', 'PREPARED', 'XLM', null], // nothing was converted: a plain XLM deposit
    ]);
    expect(w.conversion().state).toBe('EXPIRED');
  });
});

describe('the look before a quote (R-3) and the price request', () => {
  it('an earlier deposit that nobody reported is credited once by the quote, which then asks for no price', async () => {
    const whole = conversionWorld();
    const paid = whole.payByHand(XLM(6));
    const nothing = await whole.quote();
    refused(nothing, 409, 'nothing_due');
    expect([nothing.body.recorded, (nothing.body.funding as Record<string, any>).fundedAtomic]).toEqual([1, '60000000']);
    expect(whole.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
    expect(whole.reads().paths).toBe(0);
    expect(whole.db.conversions().length).toBe(0);

    const part = conversionWorld();
    part.payByHand(XLM(2));
    const changed = await part.quote();
    refused(changed, 409, 'funding_changed');
    expect([changed.body.recorded, (changed.body.funding as Record<string, any>).shortfallAtomic]).toEqual([1, '40000000']);
    expect(part.reads().paths).toBe(0);
    // Asked again for what is due now: nothing more is recorded, and the price is for 4 XLM.
    part.time.now = T0 + 1_000;
    const attempt = await part.quoted('quote-key-0002', { expectedDueAtomic: XLM(4) });
    expect(attempt.destAtomic).toBe('40000000');
    expect([part.db.deposits().length, part.db.event(part.project.eventId).fundedAtomic]).toEqual([1, XLM(2)]);
  });

  it('an incomplete or unreachable history costs zero price requests', async () => {
    const slow = conversionWorld();
    const friend = distribution.publicKey();
    for (let i = 0; i < 2001; i++) slow.payByHand(1n, { closedAtMs: T0 - 3_000_000 + i * 1_000, target: { ...slow.project, memo: 'lunch-' + (i % 7) } });
    void friend;
    refused(await slow.quote(), 409, 'history_incomplete');
    expect(slow.reads().paths).toBe(0);
    expect(slow.db.conversions().length).toBe(0);

    const trimmed = conversionWorld();
    trimmed.horizon.faults.set('accountTransactions', () => 'gone');
    refused(await trimmed.quote(), 409, 'history_unreachable');
    expect(trimmed.reads().paths).toBe(0);

    const down = conversionWorld();
    down.horizon.faults.set('accountTransactions', timeout);
    refused(await down.quote(), 502, 'horizon_unavailable');
    expect(down.reads().paths).toBe(0);
  });

  it('reads the account before the history, one fee answer for both fees, and one price', async () => {
    const w = conversionWorld();
    w.horizon.chain.baseFee = '250';
    const attempt = await w.quoted();
    expect([attempt.networkFeeAtomic, attempt.depositNetworkFeeAtomic]).toEqual(['250', '250']);
    const cost = w.reads();
    expect([cost.health, cost.paths]).toEqual([1, 1]);
    expect(cost.made[0]).toBe('accountWithLedger');
    expect(cost.made.filter((method) => method === 'accountWithLedger' || method === 'account').length).toBe(1);
    expect(cost.made.filter((method) => method === 'feeStats').length).toBe(1);
    expect(cost.made.indexOf('accountWithLedger')).toBeLessThan(cost.made.indexOf('accountTransactions'));
    expect(cost.made.indexOf('accountTransactions')).toBeLessThan(cost.made.indexOf('feeStats'));
    // The conversion pays exactly that fee, and the deposit after it the same.
    const { tx } = await w.prepared(attempt.id);
    expect(tx.fee).toBe('250');
  });

  it('the same quote key is answered again from the stored reply with no read; a refusal made after the price is stored too, one made before it is not', async () => {
    const w = conversionWorld();
    const first = await w.quote('quote-key-0001');
    expect(first.status).toBe(201);
    w.reads();
    const again = await w.quote('quote-key-0001');
    expect([again.status, again.body.attempt]).toEqual([201, JSON.parse(JSON.stringify(first.body.attempt))]);
    expect(w.reads()).toEqual({ made: [], health: 0, paths: 0 });
    refused(await w.quote('quote-key-0001', { expectedDueAtomic: XLM(5) }), 409, 'idempotency_conflict');
    clock.offset = 31_000;
    refused(await w.quote('quote-key-0001'), 409, 'quote_expired');

    // After the price: too little USDC for the cap. Stored, with the amount needed.
    const poor = conversionWorld({ usdc: '1.0000000' });
    const short = await poor.quote('quote-key-0001');
    refused(short, 422, 'insufficient_usdc');
    expect(short.body.neededAtomic).toBe('15075000');
    poor.reads();
    poor.fundOwner('100.0000000', '500.0000000'); // even though the wallet could pay now
    refused(await poor.quote('quote-key-0001'), 422, 'insufficient_usdc');
    expect(poor.reads()).toEqual({ made: [], health: 0, paths: 0 });

    // Before the price: a passing outage is not kept for the key.
    const outage = conversionWorld();
    outage.horizon.faults.set('feeStats', timeout);
    refused(await outage.quote('quote-key-0001'), 502, 'horizon_unavailable');
    outage.horizon.faults.delete('feeStats');
    outage.time.now = T0 + 1_000;
    expect((await outage.quote('quote-key-0001')).status).toBe(201);
  });

  it('refuses a wallet that cannot convert before any price is asked for', async () => {
    const none = conversionWorld({ usdc: null });
    refused(await none.quote(), 422, 'no_trustline');
    const empty = conversionWorld({ usdc: '0.0000000' });
    const short = await empty.quote();
    refused(short, 422, 'insufficient_usdc');
    expect(Object.keys(short.body)).not.toContain('neededAtomic'); // no price is known yet
    const wrong = conversionWorld();
    refused(await wrong.quote('quote-key-0001', { issuer: distribution.publicKey() }), 422, 'wrong_issuer');
    const route = conversionWorld();
    route.market.price = null;
    refused(await route.quote(), 422, 'no_route');
    for (const w of [none, empty, wrong]) expect(w.reads().paths).toBe(0);
    expect(route.reads().paths).toBe(1);
  });
});

describe('R-1: the look is skipped at prepare only on an equal sequence number, in an answer that is not behind', () => {
  const history = (made: string[]) => made.filter((method) => method === 'accountTransactions').length;

  it('equal sequence, an answer from the same or a later ledger: one health read, one account read, no look', async () => {
    const w = conversionWorld({ paced: true }); // with the paces of production: the quote's look was a moment ago
    const attempt = await w.quoted();
    expect([w.conversion().lookSequence, w.conversion().lookLedger]).toEqual([4294967296n, w.horizon.chain.ledger]);
    w.reads();
    w.time.now = T0 + 5_000;
    await w.prepared(attempt.id);
    expect(w.reads()).toEqual({ made: ['accountWithLedger'], health: 1, paths: 0 });
  });

  it('a higher sequence number: it looks, finds the deposit that landed after the quote, records it once, and prepares nothing', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const paid = w.payByHand(XLM(6), { closedAtMs: T0 + 2_000 });
    w.reads();
    const answer = await w.prepare(attempt.id);
    refused(answer, 409, 'nothing_due');
    expect(answer.body.recorded).toBe(1);
    expect(history(w.reads().made)).toBeGreaterThan(0);
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
    expect([w.db.attempts().length, w.conversion().state]).toEqual([0, 'EXPIRED']); // nothing released; the quote is over
  });

  it('a higher sequence number from a payment that is not a deposit: it looks, and then prepares', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    w.payByHand(XLM(1), { closedAtMs: T0 + 2_000, target: { ...w.project, memo: 'lunch' } });
    w.reads();
    await w.prepared(attempt.id);
    expect(history(w.reads().made)).toBeGreaterThan(0);
  });

  it('with the paces of production a prepare that must look has an allowance of its own: the quote\'s look a moment ago does not hold it back', async () => {
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    w.payByHand(XLM(1), { closedAtMs: T0 + 2_000, target: { ...w.project, memo: 'lunch' } });
    w.reads();
    w.time.now = T0 + 5_000;
    await w.prepared(attempt.id);
    expect(history(w.reads().made)).toBeGreaterThan(0);
    // Nor does its look use up the other one: Check again waits for the quote's look, 15 seconds, and no longer.
    w.time.now = T0 + 14_000;
    refused(await w.check(), 429, 'look_throttled');
    w.time.now = T0 + 15_000;
    expect((await w.check()).status).toBe(200);
  });

  it('an equal sequence number in an answer that names an older ledger, or names none: no skip', async () => {
    const behind = conversionWorld();
    const a = await behind.quoted();
    behind.horizon.closeLedger(T0 + 1_000);
    behind.horizon.chain.staleAccounts.set(behind.owner, { sequence: '4294967296', ledger: behind.conversion().lookLedger - 1 });
    behind.reads();
    await behind.prepared(a.id);
    expect(history(behind.reads().made)).toBeGreaterThan(0);

    const unnamed = conversionWorld();
    const b = await unnamed.quoted();
    unnamed.horizon.chain.namesItsLedger = false;
    unnamed.reads();
    await unnamed.prepared(b.id);
    const made = unnamed.reads().made;
    expect(made.slice(0, 2)).toEqual(['accountWithLedger', 'account']);
    expect(history(made)).toBeGreaterThan(0);

    // Nor when the quote's own account answer named no ledger: the pair is not stored for the skip.
    const quotedBlind = conversionWorld();
    quotedBlind.horizon.chain.namesItsLedger = false;
    const c = await quotedBlind.quoted();
    expect(quotedBlind.conversion().lookLedger).toBe(0);
    quotedBlind.horizon.chain.namesItsLedger = true;
    quotedBlind.reads();
    await quotedBlind.prepared(c.id);
    expect(history(quotedBlind.reads().made)).toBeGreaterThan(0);
  });

  it('the pair is stored for the skip only when the look read at least as far as the account answer reflects', async () => {
    // The account says it last changed in a ledger the history that was read does not reach: a stale history.
    const stale = conversionWorld({ lastModified: true });
    const hidden = stale.payByHand(XLM(1), { closedAtMs: T0 - 60_000, target: { ...stale.project, memo: 'lunch' } });
    stale.horizon.chain.unseen.add(hidden.hash);
    const old = stale.horizon.ledgerJson(hidden.ledger - 1, T0 - 120_000);
    stale.horizon.faults.set('newestLedger', () => ({ _embedded: { records: [old] } }));
    await stale.quoted();
    expect(stale.conversion().lookLedger).toBe(0);

    // The same account with a history that is current: stored.
    const current = conversionWorld({ lastModified: true });
    current.payByHand(XLM(1), { closedAtMs: T0 - 60_000, target: { ...current.project, memo: 'lunch' } });
    await current.quoted();
    expect(current.conversion().lookLedger).toBe(current.horizon.chain.ledger);
  });

  it('a stale look at the quote, an equal sequence at prepare: the conversion was not needed, and the deposit\'s own prepare finds the earlier deposit, records it once and releases nothing', async () => {
    const w = conversionWorld();
    // The organizer paid 6 XLM by hand, outside the app, before asking for a quote.
    const outside = w.payByHand(XLM(6), { closedAtMs: T0 - 60_000 });
    // The quote's look is served by an instance that is behind: it does not show that payment yet, and its
    // newest ledger is the one before it. (This account answer does not say when the account last changed.)
    w.horizon.chain.unseen.add(outside.hash);
    const old = w.horizon.ledgerJson(outside.ledger - 1, T0 - 120_000);
    w.horizon.faults.set('newestLedger', () => ({ _embedded: { records: [old] } }));
    const attempt = await w.quoted();
    expect(w.db.deposits().length).toBe(0); // missed
    w.horizon.faults.delete('newestLedger');
    w.horizon.chain.unseen.clear();

    // Prepare sees the sequence number of the quote's account answer: the look is skipped, the conversion released.
    w.reads();
    const { tx } = await w.prepared(attempt.id);
    expect(w.reads().made).toEqual(['accountWithLedger']);
    w.convert(tx);

    // The deposit's own prepare never skips. It settles the conversion, reads the history, finds the payment
    // by hand, records it once, works out what is due again, and releases nothing for an amount no longer due.
    w.time.now = T0 + 20_000;
    const deposit = await w.depositPrepare('window-A-key');
    refused(deposit, 409, 'nothing_due');
    expect(deposit.body.recorded).toBe(1);
    expect(w.db.deposits().map((d) => [d.txHash, d.amountAtomic])).toEqual([[outside.hash, XLM(6)]]);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
    expect(w.db.attempts().map((row) => [row.kind, row.state])).toEqual([['CONVERSION', 'VERIFIED']]); // no deposit was released
    // The cost: a conversion the organizer did not need, never a credit. It is closed, not completed.
    expect(w.conversion().state).toBe('CONVERTED');
    expect((await w.funding()).conversion).toMatchObject({ reason: 'nothing_due', attempt: null });
    expect(w.conversion().state).toBe('CLOSED');
  });
});

describe('one released transaction per project and per wallet, across both routes', () => {
  it('a prepared deposit refuses a quote and a prepare-conversion; a prepared conversion refuses the deposit; neither gets a transaction', async () => {
    const w = conversionWorld();
    const deposit = await w.depositPrepare('window-A-key');
    expect(deposit.status).toBe(200);
    w.reads();
    const quote = await w.quote();
    refused(quote, 409, 'funding_in_progress');
    expect(quote.body.attempt).toEqual({ kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: (deposit.body.attempt as Record<string, any>).validUntil });
    expect(w.reads()).toEqual({ made: [], health: 0, paths: 0 });

    const c = conversionWorld();
    const attempt = await c.quoted();
    const { body } = await c.prepared(attempt.id);
    for (const key of ['window-A-key', 'window-B-key']) {
      const refusedDeposit = await c.depositPrepare(key);
      refused(refusedDeposit, 409, 'funding_in_progress');
      expect(refusedDeposit.body.attempt).toEqual({ kind: 'CONVERSION', route: 'USDC', state: 'PREPARED', amountAtomic: '60000000', validUntil: body.attempt.validUntil });
      expect(JSON.stringify(refusedDeposit.body)).not.toContain(body.attempt.txHash);
    }
    refused(await c.quote('quote-key-0002'), 409, 'conversion_pending');
    expect(c.db.attempts().length).toBe(1);
  });

  it('the wallet\'s transaction for another project is in the way of both routes, and names that project', async () => {
    const w = conversionWorld();
    const other = w.db.seedProject({ ownerWallet: w.owner });
    const attempt = await w.quoted();
    await w.prepared(attempt.id);
    const deposit = await w.depositPrepare('window-A-key', XLM(6), other);
    refused(deposit, 409, 'funding_in_progress');
    expect(deposit.body.otherProjectId).toBe(w.project.projectId);
    const quote = await w.quote('quote-key-0002', { target: other });
    refused(quote, 409, 'conversion_pending');
    expect(quote.body.otherProjectId).toBe(w.project.projectId);
    expect(quote.body, 'a reserved conversion is no quote that runs out').not.toHaveProperty('quoteExpiresAt');
  });

  it('a deposit released for the project ends its unsigned quote, so no conversion can be prepared beside it', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    w.time.now = T0 + 20_000;
    expect((await w.depositPrepare('window-A-key')).status).toBe(200);
    expect(w.conversion().state).toBe('EXPIRED');
    refused(await w.prepare(attempt.id), 409, 'quote_expired');
    expect(w.db.attempts().map((row) => row.kind)).toEqual(['DEPOSIT']);
  });

  it('a converted attempt waits for its deposit: a new quote must name it', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const { tx } = await w.prepared(attempt.id);
    w.convert(tx);
    await w.confirm(attempt.id, 'window-A-key');
    const waiting = await w.quote('quote-key-0002');
    refused(waiting, 409, 'conversion_awaiting_deposit');
    expect(waiting.body.attempt).toMatchObject({ id: attempt.id, state: 'CONVERTED' });
    refused(await w.quote('quote-key-0003', { acknowledgeConversionId: 'not-that-one' }), 409, 'conversion_awaiting_deposit');
    w.time.now = T0 + 20_000;
    expect((await w.quote('quote-key-0004', { acknowledgeConversionId: attempt.id })).status).toBe(201);
  });

  // A reloaded page knows only what the server says: that this conversion is a second purchase must come with it.
  it('a conversion made although an earlier one was converted says so in every answer that names it (previous): which one, what became of it, what it bought and what it cost', async () => {
    const w = conversionWorld();
    const first = await w.quoted();
    expect(first.previous, 'a first conversion sets none aside').toBeNull();
    const a = await w.prepared(first.id);
    expect(a.body.attempt.previous).toBeNull();
    w.convert(a.tx);
    expect(((await w.confirm(first.id, 'window-A-key')).body.attempt as Record<string, any>).previous).toBeNull();

    w.time.now = T0 + 20_000;
    const previous = { id: first.id, state: 'CONVERTED', destAtomic: '60000000', actualSourceAtomic: '15000000' };
    const second = await w.quoted('quote-key-0002', { acknowledgeConversionId: first.id });
    expect(second.previous).toEqual(previous);
    expect((await w.quoted('quote-key-0002', { acknowledgeConversionId: first.id })).previous, 'replayed').toEqual(previous);
    const b = await w.prepared(second.id, 'window-B-key');
    expect(b.body.attempt.previous).toEqual(previous);
    expect((await w.prepared(second.id, 'window-B-key')).body.attempt.previous, 'asked for again').toEqual(previous);
    expect((await w.funding()).conversion.attempt, 'as a reloaded page reads it').toMatchObject({ id: second.id, state: 'PREPARED', previous });
    const elsewhere = await w.prepare(second.id, 'window-C-key');
    refused(elsewhere, 409, 'conversion_pending');
    expect((elsewhere.body.attempt as Record<string, any>).previous).toEqual(previous);
    w.convert(b.tx);
    expect(((await w.confirm(second.id, 'window-B-key')).body.attempt as Record<string, any>).previous).toEqual(previous);
  });
});

describe('an abandoned quote of one project', () => {
  it('does not stand in the way of the wallet\'s other projects once it has run out; while it is live it does, and it is named', async () => {
    const w = conversionWorld();
    const other = w.db.seedProject({ ownerWallet: w.owner });
    const abandoned = await w.quoted('quote-key-0001');
    const early = await w.quote('quote-key-0002', { target: other });
    refused(early, 409, 'conversion_pending');
    expect(early.body.otherProjectId).toBe(w.project.projectId);
    expect(early.body.quoteExpiresAt, 'a mere quote: nothing is reserved or being checked there, and it is over then').toBe(abandoned.expiresAt);
    expect(w.conversion(abandoned.id).state).toBe('QUOTED'); // a live quote is not ended by a request for another project

    clock.offset = 31_000; // nobody opens the first project again
    expect((await w.quote('quote-key-0003', { target: other })).status).toBe(201);
    expect(w.db.conversions().map((c) => [c.eventId, c.state])).toEqual([[w.project.eventId, 'EXPIRED'], [other.eventId, 'QUOTED']]);
  });

  it('of another wallet is left alone', async () => {
    const w = conversionWorld();
    await w.quoted('quote-key-0001');
    w.conversion().ownerWallet = distribution.publicKey();
    const other = w.db.seedProject({ ownerWallet: w.owner });
    clock.offset = 31_000;
    expect((await w.quote('quote-key-0002', { target: other })).status).toBe(201);
    expect(w.db.conversions()[0].state).toBe('QUOTED');
  });
});

describe('the conversion\'s reserve checks again under the event row lock', () => {
  /** A quote, and a write by another request that commits at the last moment: after every check of prepare, right before its lock. */
  const atTheLock = async (change: (w: ReturnType<typeof conversionWorld>) => void) => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    let reached = false;
    w.db.hooks.beforeTransaction = () => {
      w.db.hooks.beforeTransaction = null;
      reached = true;
      change(w);
    };
    w.reads();
    const answer = await w.prepare(attempt.id);
    expect(reached).toBe(true); // every check before the lock had passed
    expect(w.reads()).toEqual({ made: ['accountWithLedger'], health: 1, paths: 0 });
    noTransaction(answer.body);
    expect(w.db.attempts().length).toBe(0);
    return { w, attempt, answer };
  };

  it('the amount due: a deposit recorded at the last moment leaves nothing reserved', async () => {
    const { w, answer } = await atTheLock((world) => { world.db.event(world.project.eventId).fundedAtomic = XLM(2); });
    refused(answer, 409, 'funding_changed');
    expect(answer.body.funding).toMatchObject({ fundedAtomic: '20000000', shortfallAtomic: '40000000' });
    expect(w.conversion().state).toBe('EXPIRED'); // the quote was for an amount that is no longer due
  });

  it('the ended status: the host presses End at the last moment and nothing is reserved', async () => {
    const { w, answer } = await atTheLock((world) => { world.db.project(world.project.projectId).status = 'ENDED'; });
    expect(answer.status).toBe(409);
    expect(w.conversion().state).toBe('EXPIRED');
    // Asked again, the request is told why.
    const next = await w.quote('quote-key-0002');
    refused(next, 409, 'not_eligible');
    expect(next.body.reason).toBe('event_ended');
  });

  it('the project the quote was made for: a change of the schedule at the last moment leaves nothing reserved', async () => {
    const { w, answer } = await atTheLock((world) => { world.db.event(world.project.eventId).endAt = new Date(Date.now() + 9_000_000); });
    refused(answer, 409, 'funding_changed');
    expect(w.conversion().state).toBe('EXPIRED');
  });

  it('the time: a lock that was waited for past the quote\'s end, or past the time limit built from it, leaves nothing reserved and releases no bytes', async () => {
    const quoteOver = await atTheLock(() => { clock.offset += 31_000; }); // the business clock: the quote ran out
    refused(quoteOver.answer, 409, 'quote_expired');
    const limitOver = await atTheLock((world) => { world.time.now += 29_000; }); // the real clock: the transaction's own limit is reached
    refused(limitOver.answer, 409, 'quote_expired');
    for (const { w } of [quoteOver, limitOver]) expect(w.conversion().state).not.toBe('PREPARED');
  });

  it('a commit that took until the time limit: the reservation stands, for only the ledger ends it, and its bytes are not released', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    w.db.hooks.beforeCommit = async () => {
      w.db.hooks.beforeCommit = null;
      w.time.now += 29_000;
    };
    refused(await w.prepare(attempt.id), 409, 'quote_expired');
    expect(w.db.attempts().map((row) => [row.state, row.validUntil.getTime() <= w.time.now])).toEqual([['PREPARED', true]]);
  });

  it('the same when only the business clock passed the quote\'s end during the commit, with real time left on the transaction', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    w.db.hooks.beforeCommit = async () => {
      w.db.hooks.beforeCommit = null;
      clock.offset = 31_000;
    };
    refused(await w.prepare(attempt.id), 409, 'quote_expired');
    expect(w.db.attempts().map((row) => [row.state, row.validUntil.getTime() > w.time.now])).toEqual([['PREPARED', true]]);
  });

  it('the quote itself: one that was ended at the last moment (it ran out, or a deposit was released) is not prepared', async () => {
    const { w, answer } = await atTheLock((world) => { Object.assign(world.conversion(), { state: 'EXPIRED', resolvedAt: new Date() }); });
    refused(answer, 409, 'quote_expired');
    expect(w.conversion().state).toBe('EXPIRED');
    // And one that another request took at that moment is that request's to release.
    const taken = await atTheLock((world) => { world.conversion().state = 'PREPARED'; });
    refused(taken.answer, 409, 'conversion_pending');
  });
});

describe('two windows never convert twice for one amount due', () => {
  /** Runs once, right before the next read for a live quote: after the quote's checks for what is pending or converted, before its price. */
  const beforeTheLiveQuote = (w: ReturnType<typeof conversionWorld>, run: () => Promise<void>) => {
    const table = w.db.client.studioConversion as unknown as { findFirst: (args: { where: Record<string, unknown> }) => Promise<unknown> };
    const read = table.findFirst;
    table.findFirst = async (args) => {
      if (args.where.state === 'QUOTED') {
        table.findFirst = read;
        await run();
      }
      return read(args);
    };
  };

  it('window A prepares its conversion while window B is being quoted: B gets no quote beside it', async () => {
    const w = conversionWorld();
    const a = await w.quoted('quote-key-0001');
    let released = 0;
    beforeTheLiveQuote(w, async () => { await w.prepared(a.id, 'window-A-key'); released += 1; });
    const b = await w.quote('quote-key-0002');
    expect(released).toBe(1); // B had passed its own check for a pending conversion before that
    refused(b, 409, 'conversion_pending');
    expect(b.body.attempt).toMatchObject({ id: a.id, state: 'PREPARED' });
    expect(w.db.conversions().map((c) => [c.id, c.state])).toEqual([[a.id, 'PREPARED']]);
  });

  it('A\'s conversion even lands and is confirmed while B\'s price is read: B is told that it waits for its deposit', async () => {
    const w = conversionWorld();
    const a = await w.quoted('quote-key-0001');
    beforeTheLiveQuote(w, async () => { w.convert((await w.prepared(a.id, 'window-A-key')).tx); });
    w.market.beforePath = async () => {
      w.market.beforePath = null;
      expect((await w.confirm(a.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'CONVERTED' });
    };
    const b = await w.quote('quote-key-0002');
    refused(b, 409, 'conversion_awaiting_deposit');
    expect(b.body.attempt).toMatchObject({ id: a.id, state: 'CONVERTED' });
    expect(w.db.conversions().map((c) => c.state)).toEqual(['CONVERTED']);
    // The refusal was not this key's answer for good: naming the conversion, the organizer may still convert again.
    w.time.now = T0 + 20_000;
    expect((await w.quote('quote-key-0002', { acknowledgeConversionId: a.id })).status).toBe(201);
  });

  it('A\'s conversion settles between the two last checks of B\'s quote: the second of them sees it', async () => {
    const w = conversionWorld();
    const a = await w.quoted('quote-key-0001');
    beforeTheLiveQuote(w, async () => { w.convert((await w.prepared(a.id, 'window-A-key')).tx); });
    // From the moment B's storing transaction begins: the first read of either table is followed at once by A's confirmation.
    let settled = false;
    const after = <Args>(table: Record<string, (args: Args) => Promise<unknown>>, read: string) => {
      const original = table[read];
      table[read] = async (args) => {
        const rows = await original(args);
        if (!settled) {
          settled = true;
          expect((await w.confirm(a.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'CONVERTED' });
        }
        return rows;
      };
    };
    w.market.beforePath = () => {
      w.market.beforePath = null;
      w.db.hooks.beforeTransaction = () => {
        w.db.hooks.beforeTransaction = null;
        after(w.db.client.eventDepositAttempt as never, 'findMany');
        after(w.db.client.studioConversion as never, 'findFirst');
      };
    };
    const b = await w.quote('quote-key-0002');
    expect(settled).toBe(true);
    expect([b.status, b.body.error === 'conversion_pending' || b.body.error === 'conversion_awaiting_deposit']).toEqual([409, true]);
    expect(w.db.conversions().map((c) => c.id)).toEqual([a.id]);
  });

  it('a second quote that is there all the same (written by hand) prepares nothing once the look of its own prepare finds that the first conversion landed', async () => {
    const w = conversionWorld();
    const a = await w.quoted('quote-key-0001');
    const { tx } = await w.prepared(a.id, 'window-A-key');
    w.convert(tx, 'success', { closedAtMs: T0 + 20_000 }); // it landed, and window A was closed before it could say so
    const second = await w.db.client.studioConversion.create({
      data: { ...structuredClone(w.conversion(a.id)), id: 'the-second-quote', createdAt: new Date(), state: 'QUOTED', requestHash: 'by-hand', quotedAt: new Date(Date.now() - 1_000), expiresAt: new Date(Date.now() + 60_000) } as never,
    });
    w.time.now = T0 + 40_000; // past A's limit and its margin: A no longer stands in B's way inside its limit
    const b = await w.prepare(second.id, 'window-B-key');
    refused(b, 409, 'conversion_awaiting_deposit');
    expect(b.body.attempt).toMatchObject({ id: a.id, state: 'CONVERTED' });
    expect(w.db.attempts().map((row) => [row.kind, row.state])).toEqual([['CONVERSION', 'VERIFIED']]); // one conversion, ever
  });
});

describe('one key, one answer', () => {
  it('two requests with the same key at once: one conversion, one stored reply, and both are given it', async () => {
    const w = conversionWorld();
    let inner: Awaited<ReturnType<typeof w.quote>> | undefined;
    w.market.beforePath = async () => {
      w.market.beforePath = null;
      inner = await w.quote('quote-key-0001');
    };
    const outer = await w.quote('quote-key-0001');
    expect([inner?.status, outer.status]).toEqual([201, 201]);
    expect((outer.body.attempt as Record<string, any>).id).toBe((inner!.body.attempt as Record<string, any>).id);
    expect([w.db.conversions().length, w.db.quoteReplies().length]).toEqual([1, 1]);
  });

  it('the quote one of them was given is even prepared before the other stores its own: the other is still given that same answer', async () => {
    const w = conversionWorld();
    let id = '';
    w.market.beforePath = async () => {
      w.market.beforePath = null;
      id = (await w.quoted('quote-key-0001')).id;
      await w.prepared(id, 'window-A-key');
    };
    const outer = await w.quote('quote-key-0001');
    expect([outer.status, (outer.body.attempt as Record<string, any>)?.id]).toEqual([201, id]);
    expect([w.db.conversions().map((c) => c.state), w.db.quoteReplies().length]).toEqual([['PREPARED'], 1]);
  });

  it('a key that would join a quote which ran out, or was ended, at that very moment joins nothing', async () => {
    const w = conversionWorld();
    await w.quoted('quote-key-0001');
    w.db.hooks.beforeTransaction = () => {
      w.db.hooks.beforeTransaction = null;
      w.conversion().state = 'EXPIRED';
    };
    refused(await w.quote('quote-key-0002'), 409, 'quote_expired');
    const late = conversionWorld();
    await late.quoted('quote-key-0001');
    late.db.hooks.beforeTransaction = () => {
      late.db.hooks.beforeTransaction = null;
      clock.offset = 31_000;
    };
    refused(await late.quote('quote-key-0002'), 409, 'quote_expired');
    for (const world of [w, late]) expect([world.conversion().requestAliases, world.db.quoteReplies().length]).toEqual([[], 1]);
  });

  it('one of the two is refused a price: the answer stored first is both requests\' answer, and never a refusal beside a usable quote', async () => {
    // The refusal is stored first: the other request's quote is not stored beside it.
    const refusedFirst = conversionWorld();
    const price = refusedFirst.market.price;
    refusedFirst.market.beforePath = async () => {
      refusedFirst.market.beforePath = null;
      refusedFirst.market.price = null;
      refused(await refusedFirst.quote('quote-key-0001'), 422, 'no_route');
      refusedFirst.market.price = price;
    };
    refused(await refusedFirst.quote('quote-key-0001'), 422, 'no_route');
    expect([refusedFirst.db.conversions().length, refusedFirst.db.quoteReplies().map((r) => r.errorCode)]).toEqual([0, ['no_route']]);
    expect((await refusedFirst.quote('quote-key-0002')).status).toBe(201); // nothing is in the way of another key

    // The quote is stored first: the refused request is given that quote.
    const quotedFirst = conversionWorld();
    let id = '';
    quotedFirst.market.beforePath = async () => {
      quotedFirst.market.beforePath = null;
      id = (await quotedFirst.quoted('quote-key-0001')).id;
      quotedFirst.market.price = null;
    };
    const late = await quotedFirst.quote('quote-key-0001');
    expect([late.status, (late.body.attempt as Record<string, any>).id]).toEqual([201, id]);
    expect([quotedFirst.db.conversions().map((c) => c.state), quotedFirst.db.quoteReplies().map((r) => r.errorCode)]).toEqual([['QUOTED'], [null]]);
  });

  it('a quote is stored with its reply or not at all', async () => {
    const w = conversionWorld();
    const replies = w.db.client.studioQuoteReply as unknown as { create: (args: unknown) => Promise<unknown> };
    const create = replies.create;
    replies.create = async () => {
      replies.create = create;
      throw new Error('connection lost');
    };
    await expect(w.quote('quote-key-0001')).rejects.toThrow('connection lost');
    expect([w.db.conversions().length, w.db.quoteReplies().length]).toEqual([0, 0]);
  });

  it('a second window\'s key that joins a live quote is answered again from its own stored reply, with no read, until the quote ends', async () => {
    const w = conversionWorld({ paced: true });
    const first = await w.quoted('quote-key-0001');
    w.time.now = T0 + 16_000;
    const joined = await w.quote('quote-key-0002');
    expect([joined.status, (joined.body.attempt as Record<string, any>).id]).toEqual([201, first.id]);
    expect(w.conversion().requestAliases).toHaveLength(1);
    w.reads();
    const again = await w.quote('quote-key-0002');
    expect([again.status, again.body.attempt]).toEqual([201, JSON.parse(JSON.stringify(joined.body.attempt))]);
    expect(w.reads()).toEqual({ made: [], health: 0, paths: 0 });
    refused(await w.quote('quote-key-0002', { expectedDueAtomic: XLM(5) }), 409, 'idempotency_conflict');
    clock.offset = 31_000; // the quote's end, not 30 seconds after the second key asked
    refused(await w.quote('quote-key-0002'), 409, 'quote_expired');
  });

  it('a key that would join a quote which another window has just prepared joins nothing', async () => {
    const w = conversionWorld();
    const first = await w.quoted('quote-key-0001');
    let taken = false;
    w.db.hooks.beforeTransaction = async () => {
      if (taken) return;
      taken = true;
      w.db.hooks.beforeTransaction = null;
      await w.prepared(first.id, 'window-A-key');
    };
    const joined = await w.quote('quote-key-0002');
    expect(taken).toBe(true);
    refused(joined, 409, 'conversion_pending');
    expect([w.conversion().requestAliases, w.db.quoteReplies().length]).toEqual([[], 1]);
  });
});

describe('the smallest quote duration the settings allow (10 seconds: env.test.ts)', () => {
  it('works also after a conversion that failed on the ledger, when no quote may skip the look: each new quote can be prepared at once', async () => {
    config.STUDIO_USDC_QUOTE_SECONDS = 10;
    const w = conversionWorld({ paced: true });
    w.payByHand(1n, { target: { ...w.project, memo: 'lunch' } });
    const first = await w.quoted('quote-key-0001');
    w.time.now = T0 + 6_000;
    clock.offset = 6_000;
    const failed = w.convert((await w.prepared(first.id)).tx, 'over_sendmax');
    // The failure moved the account on; the history lists successful transactions only and stays behind it.
    w.horizon.chain.accounts.get(w.owner)!.last_modified_ledger = failed.ledger;
    expect((await w.confirm(first.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'FAILED' });
    // At once, too, when the failed one was prepared only seconds ago: a prepare that reserved is not held against the next.
    w.time.now = T0 + 15_000;
    clock.offset = 15_000;
    const next = await w.quoted('quote-key-0009');
    expect(w.conversion(next.id).lookLedger).toBe(0);
    const second = w.convert((await w.prepared(next.id)).tx, 'over_sendmax');
    w.horizon.chain.accounts.get(w.owner)!.last_modified_ledger = second.ledger;
    await w.confirm(next.id, 'window-A-key');
    for (const [round, seconds] of [[1, 40], [2, 60]] as const) {
      w.time.now = T0 + seconds * 1_000;
      clock.offset = seconds * 1_000;
      const attempt = await w.quoted('quote-key-000' + (round + 1));
      expect([round, w.conversion(attempt.id).lookLedger]).toEqual([round, 0]);
      if (round === 1) {
        clock.offset += 11_000; // not taken: it runs out, and the next one is asked for
        continue;
      }
      const { body } = await w.prepared(attempt.id);
      expect(Date.parse(body.attempt.validUntil) - w.time.now).toBeGreaterThanOrEqual(8_000);
    }
  });

  it('works: the conversion can be prepared five seconds later, and still has time to be signed', async () => {
    config.STUDIO_USDC_QUOTE_SECONDS = 10;
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    w.time.now = T0 + 5_000;
    clock.offset = 5_000;
    const { body } = await w.prepared(attempt.id);
    expect(Date.parse(body.attempt.validUntil) - w.time.now).toBeGreaterThanOrEqual(3_000);
  });
});

describe('a quote is stored, or joined, only on terms that still hold under the event row lock', () => {
  /** Something another request commits right before this one's storing transaction takes the lock. */
  const beforeItIsStored = (w: ReturnType<typeof conversionWorld>, change: () => unknown) => {
    w.db.hooks.beforeTransaction = () => {
      w.db.hooks.beforeTransaction = null;
      return change();
    };
  };

  it.each([['a new quote', false], ['joining a live one', true]])('%s: the project was paid meanwhile, wholly or in part, or its schedule was changed: nothing is stored, and the page is told what is due now', async (_what, joining) => {
    for (const [change, code, shortfall] of [['paid', 'nothing_due', '0'], ['part', 'funding_changed', '40000000'], ['schedule', 'funding_changed', '60000000']] as const) {
      const w = conversionWorld();
      const other = w.db.seedProject({ ownerWallet: w.owner });
      if (joining) await w.quoted('quote-key-0001');
      beforeItIsStored(w, async () => {
        if (change === 'schedule') {
          w.db.event(w.project.eventId).endAt = new Date(Date.now() + 7_200_000);
          return;
        }
        w.payByHand(change === 'paid' ? XLM(6) : XLM(2));
        expect((await w.check()).body.recorded).toBe(1);
      });
      const answer = await w.quote('quote-key-0002');
      refused(answer, 409, code);
      expect([change, (answer.body.funding as Record<string, any>).shortfallAtomic]).toEqual([change, shortfall]);
      expect([change, w.db.quoteReplies().length]).toEqual([change, joining ? 1 : 0]); // only the first key's own
      // A quote whose terms are gone stands in nobody's way.
      expect(w.db.conversions().map((c) => [c.state, c.requestAliases.length])).toEqual(joining ? [['EXPIRED', 0]] : []);
      w.time.now += 1_000;
      expect([change, (await w.quote('quote-key-0003', { target: other })).status]).toEqual([change, 201]);
    }
  });

  it('a new quote that ran out while it waited to be stored is not stored', async () => {
    const w = conversionWorld();
    beforeItIsStored(w, () => { clock.offset = 31_000; });
    refused(await w.quote('quote-key-0001'), 409, 'quote_expired');
    expect([w.db.conversions().length, w.db.quoteReplies().length]).toEqual([0, 0]);
    expect((await w.quote('quote-key-0001')).status).toBe(201); // the same key, asked again
  });

  it.each([['a new quote', false], ['joining a live one', true]])('%s: the quote runs out while it is being written: nothing is stored, and no quote is handed out', async (_what, joining) => {
    const w = conversionWorld();
    if (joining) await w.quoted('quote-key-0001');
    const table = w.db.client.studioConversion as unknown as Record<string, (args: unknown) => Promise<unknown>>;
    const method = joining ? 'update' : 'create';
    const written = table[method];
    table[method] = async (args) => { // the write waits for a lock, inside the event row lock
      clock.offset = 31_000;
      return written(args);
    };
    refused(await w.quote('quote-key-0002'), 409, 'quote_expired');
    expect(w.db.conversions().map((c) => c.requestAliases.length)).toEqual(joining ? [0] : []);
    expect(w.db.quoteReplies().length).toBe(joining ? 1 : 0); // only the first key's own
  });

  it.each([['a new quote', false], ['joining a live one', true]])('%s: the quote runs out while its commit waits: what is stored stays, over, and no quote is handed out', async (_what, joining) => {
    const w = conversionWorld();
    if (joining) await w.quoted('quote-key-0001');
    w.db.hooks.beforeCommit = async () => {
      w.db.hooks.beforeCommit = null;
      clock.offset = 31_000;
    };
    refused(await w.quote('quote-key-0002'), 409, 'quote_expired');
    refused(await w.quote('quote-key-0002'), 409, 'quote_expired'); // the same key again is told the same
    w.time.now += 1_000;
    expect((await w.quote('quote-key-0003')).status).toBe(201); // and it stands in nobody's way
  });

  it('the host ends the event while two requests with one key read their price: neither is given the quote that the first of them stored', async () => {
    const w = conversionWorld();
    w.market.beforePath = async () => {
      w.market.beforePath = null;
      await w.quoted('quote-key-0001');
      w.db.project(w.project.projectId).status = 'ENDED';
    };
    const late = await w.quote('quote-key-0001');
    refused(late, 409, 'not_eligible');
    expect(late.body.reason).toBe('event_ended');
  });
});

describe('another window\'s live quote', () => {
  it('stays when a window that shows an old amount asks: that one is told what is due, and the correct quote can still be prepared', async () => {
    const w = conversionWorld();
    w.payByHand(XLM(2));
    const live = await w.quoted('quote-key-0001', { expectedDueAtomic: XLM(4) });
    const stale = await w.quote('quote-key-0002'); // it still shows 6 XLM due
    refused(stale, 409, 'funding_changed');
    expect((stale.body.funding as Record<string, any>).shortfallAtomic).toBe('40000000');
    expect(w.conversion(live.id).state).toBe('QUOTED');
    expect((await w.prepare(live.id)).status).toBe(200);
  });

  it('is over when its own terms are: the amount due, or the schedule, is no longer what it was made for, whoever asks', async () => {
    for (const change of ['paid in part', 'paid', 'schedule'] as const) {
      const w = conversionWorld();
      const live = await w.quoted('quote-key-0001');
      if (change === 'schedule') w.db.event(w.project.eventId).endAt = new Date(Date.now() + 7_200_000);
      else w.payByHand(change === 'paid' ? XLM(6) : XLM(2), { closedAtMs: T0 + 2_000 });
      refused(await w.quote('quote-key-0002'), 409, change === 'paid' ? 'nothing_due' : 'funding_changed');
      expect([change, w.conversion(live.id).state]).toEqual([change, 'EXPIRED']);
    }
  });

  it('is over too when it was made for another issuer, on another network, or beside a converted attempt that is not there any more', async () => {
    for (const change of [{ issuer: distribution.publicKey() }, { network: Networks.PUBLIC }, { acknowledgeConversionId: 'closed-meanwhile' }]) {
      const w = conversionWorld();
      const live = await w.quoted('quote-key-0001');
      Object.assign(w.conversion(live.id), change);
      refused(await w.quote('quote-key-0002'), 409, 'funding_changed');
      expect([change, w.conversion(live.id).state]).toEqual([change, 'EXPIRED']);
    }
  });
});

describe('an older request never ends a newer, correct quote', () => {
  type Table = Record<string, (...args: any[]) => Promise<any>>;
  /** Runs something another request does right before the next of these statements on the conversions' table. */
  const beforeTheNext = (w: ReturnType<typeof conversionWorld>, wanted: (method: string, args: any) => boolean, step: () => Promise<unknown>) => {
    const table = w.db.client.studioConversion as unknown as Table;
    const original = { ...table };
    for (const method of ['findFirst', 'findMany', 'updateMany']) {
      table[method] = async (args) => {
        if (wanted(method, args)) {
          Object.assign(table, original);
          await step();
        }
        return original[method](args);
      };
    }
  };

  it('a request that read the funding before a payment finds the quote made after it: that quote stands, and the page is told what is due now', async () => {
    const w = conversionWorld();
    let fresh: Record<string, any> = {};
    beforeTheNext(w, (method, args) => method === 'findFirst' && args.where.state === 'QUOTED', async () => {
      w.payByHand(XLM(1), { closedAtMs: T0 });
      fresh = await w.quoted('quote-key-0002', { expectedDueAtomic: XLM(5) });
    });
    const old = await w.quote('quote-key-0001');
    refused(old, 409, 'funding_changed');
    expect((old.body.funding as Record<string, any>).shortfallAtomic).toBe('50000000');
    expect(w.conversion(fresh.id).state).toBe('QUOTED');
    expect((await w.prepare(fresh.id)).status).toBe(200);
  });

  it('the same for the converted attempt a quote was made beside: one that names it stands, though the older request knows of none', async () => {
    const w = conversionWorld();
    let fresh: Record<string, any> = {};
    beforeTheNext(w, (method, args) => method === 'findFirst' && args.where.state === 'QUOTED', async () => {
      const first = await w.quoted('quote-key-0002');
      w.convert((await w.prepared(first.id)).tx);
      await w.confirm(first.id);
      fresh = await w.quoted('quote-key-0003', { acknowledgeConversionId: first.id });
    });
    refused(await w.quote('quote-key-0001'), 409, 'funding_changed');
    expect(w.conversion(fresh.id).state).toBe('QUOTED');
  });

  it('a request that asked for the time before another project was quoted does not take that quote for one from the future', async () => {
    for (const ask of ['funding', 'quote'] as const) {
      const w = conversionWorld();
      const other = w.db.seedProject({ ownerWallet: w.owner });
      let fresh: Record<string, any> = {};
      beforeTheNext(w, () => true, async () => { // the first thing the request asks of that table is which quotes are over
        clock.offset += 100;
        fresh = await w.quoted('quote-key-0002', { target: other });
      });
      if (ask === 'funding') await w.funding();
      else refused(await w.quote('quote-key-0001'), 409, 'conversion_pending'); // the wallet's one live quote is the other project's
      expect([ask, w.conversion(fresh.id).state]).toEqual([ask, 'QUOTED']);
      expect([ask, (await w.prepare(fresh.id, 'window-A-key', other)).status]).toEqual([ask, 200]);
      clock.offset = 0;
    }
  });
});

describe('the quote\'s time and the project it was made for', () => {
  it('a quote that ran out is not prepared; a project that changed needs a new quote', async () => {
    const late = conversionWorld();
    const a = await late.quoted();
    clock.offset = 30_000;
    refused(await late.prepare(a.id), 409, 'quote_expired');
    expect([late.conversion().state, late.db.attempts().length]).toEqual(['EXPIRED', 0]);

    // The host moved the event's end: the schedule changed, the total did not.
    const edited = conversionWorld();
    const b = await edited.quoted();
    edited.db.event(edited.project.eventId).endAt = new Date(Date.now() + 7_200_000);
    const answer = await edited.prepare(b.id);
    refused(answer, 409, 'funding_changed');
    expect(answer.body.funding).toMatchObject({ shortfallAtomic: '60000000' });
    expect([edited.conversion().state, edited.db.attempts().length]).toEqual(['EXPIRED', 0]);
  });

  it('the revision covers what changes the money or the schedule: a cosmetic edit leaves the quote usable, each of the others needs a new one', async () => {
    const renamed = conversionWorld();
    const a = await renamed.quoted();
    Object.assign(renamed.db.project(renamed.project.projectId), { name: 'Another name', updatedAt: new Date(T0 + 1) }); // as Prisma stamps an edited row
    expect((await renamed.prepare(a.id)).status).toBe(200);

    const edits: Array<[string, (w: ReturnType<typeof conversionWorld>) => void]> = [
      ['the kind of event', (w) => { w.db.event(w.project.eventId).eventType = 'CHECKIN'; }],
      ['the gifts, for the same total', (w) => { Object.assign(w.db.event(w.project.eventId), { poolSize: 3, amountAtomic: XLM(2) }); }],
      ['the start', (w) => { w.db.event(w.project.eventId).startAt = new Date(Date.now() - 120_000); }],
      ['the collection deadline', (w) => { w.db.event(w.project.eventId).redemptionEndsAt = new Date(Date.now() + 9_000_000); }],
      ['the collection rule', (w) => { w.db.event(w.project.eventId).redemptionMode = 'DURING_EVENT_AND_AFTER'; }],
      ['the grace period', (w) => { w.db.event(w.project.eventId).graceMinutes = 15; }],
      ['the status', (w) => { w.db.project(w.project.projectId).status = 'ACTIVE'; }],
      ['the memo it is paid under', (w) => { w.db.event(w.project.eventId).depositMemo = 'NG-OTHERMEMO0'; }],
    ];
    for (const [what, edit] of edits) {
      const w = conversionWorld();
      const quoted = await w.quoted();
      edit(w);
      const answer = await w.prepare(quoted.id);
      expect([what, answer.status, answer.body.error]).toEqual([what, 409, 'funding_changed']);
      expect([what, w.db.attempts().length]).toEqual([what, 0]);
    }
  });

  it('the transaction\'s own maxTime is the guarantee, in ledger time: it is never later than the quote\'s expiry, however late in the quote it is prepared', async () => {
    for (const elapsed of [0, 10_000, 25_000, 27_900]) {
      const w = conversionWorld();
      const attempt = await w.quoted();
      // The quote runs on the business clock; the transaction's limit is real (ledger) time. Both move on together here.
      clock.offset = elapsed;
      w.time.now = T0 + elapsed;
      const { body, tx } = await w.prepared(attempt.id);
      const expiresInRealTime = T0 + elapsed + (Date.parse(attempt.expiresAt) - (Date.now() + elapsed));
      const limit = Number(tx.timeBounds?.maxTime) * 1000;
      expect(limit).toBe(Date.parse(body.attempt.validUntil));
      // Strictly inside the quote: the whole second that holds the quote's expiry is left out.
      expect([elapsed, limit < expiresInRealTime, expiresInRealTime - limit <= 2_100]).toEqual([elapsed, true, true]);
      expect(limit).toBeGreaterThan(w.time.now);
      clock.offset = 0;
    }
    // With less than a whole second of the quote left there is no limit that lies inside it: nothing is released.
    const last = conversionWorld();
    const attempt = await last.quoted();
    clock.offset = 29_500;
    last.time.now = T0 + 29_500;
    refused(await last.prepare(attempt.id), 409, 'quote_expired');
    expect(last.db.attempts().length).toBe(0);
  });

  it('once the quote has expired by the server\'s clock no bytes are released or released again, whatever real time is left on the transaction', async () => {
    // First release: the business clock was moved past the quote's expiry before the prepare.
    const never = conversionWorld();
    const a = await never.quoted();
    clock.offset = 31_000;
    refused(await never.prepare(a.id), 409, 'quote_expired');
    expect([never.db.attempts().length, never.conversion().state]).toEqual([0, 'EXPIRED']);
    clock.offset = 0;

    // Release again: prepared with 28 seconds of real time on the transaction; then the business clock is moved on.
    const again = conversionWorld();
    const b = await again.quoted();
    const { body, tx } = await again.prepared(b.id);
    expect(Date.parse(body.attempt.validUntil)).toBeGreaterThan(again.time.now + 20_000);
    clock.offset = 30_000; // the quote has expired by the server's clock; real time has not moved
    const refusedAgain = await again.prepare(b.id, 'window-A-key');
    refused(refusedAgain, 409, 'quote_expired');
    expect(JSON.stringify(refusedAgain.body)).not.toContain(body.attempt.txHash);
    // The reservation is not ended by that: the transaction that was released is valid until its own maxTime,
    // and only the ledger says what became of it. Here it lands inside that limit and is settled.
    expect([again.db.attempts().map((row) => row.state), again.conversion().state]).toEqual([['PREPARED'], 'PREPARED']);
    again.convert(tx);
    expect((await again.confirm(b.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'CONVERTED' });
  });
});

describe('an event its organizer has ended (the reservation\'s own check, the state from which the refund is allowed)', () => {
  it('gets no quote, no prepare and no bytes again: 409 not_eligible, and not one price request', async () => {
    const quoteOnly = conversionWorld();
    quoteOnly.db.project(quoteOnly.project.projectId).status = 'ENDED';
    const noQuote = await quoteOnly.quote();
    refused(noQuote, 409, 'not_eligible');
    // reason is the field, and event_ended the word, that deposits/prepare uses for the same state: one reader
    // works for both routes. eligibilityReason is the funding block's own word for it (conversion.reason).
    expect([noQuote.body.reason, noQuote.body.eligibilityReason]).toEqual(['event_ended', 'project_closed']);
    expect(quoteOnly.reads()).toEqual({ made: [], health: 0, paths: 0 });

    const quoted = conversionWorld();
    const a = await quoted.quoted();
    quoted.db.project(quoted.project.projectId).status = 'ENDED';
    quoted.reads();
    const noPrepare = await quoted.prepare(a.id);
    refused(noPrepare, 409, 'not_eligible');
    expect([noPrepare.body.reason, noPrepare.body.eligibilityReason, quoted.db.attempts().length, quoted.reads().made]).toEqual(['event_ended', 'project_closed', 0, []]);

    // The prompt was open when the host pressed End: the same window asks again and gets nothing.
    const open = conversionWorld();
    const b = await open.quoted();
    const { body, tx } = await open.prepared(b.id);
    open.db.project(open.project.projectId).status = 'ENDED';
    const noBytes = await open.prepare(b.id, 'window-A-key');
    refused(noBytes, 409, 'not_eligible');
    expect([noBytes.body.reason, noBytes.body.eligibilityReason]).toEqual(['event_ended', 'project_closed']);
    expect(JSON.stringify(noBytes.body)).not.toContain(body.attempt.txHash);
    // Ending the event ended no reservation; a conversion submitted anyway is still followed to its end.
    expect(open.db.attempts().map((row) => row.state)).toEqual(['PREPARED']);
    open.convert(tx);
    // It converted; and since nothing can be paid from it any more, it is closed at once: the XLM stays in the owner's wallet.
    expect((await open.confirm(b.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'CLOSED', actualSourceAtomic: '15000000', feeChargedAtomic: '100' });
    expect(open.db.attempts().map((row) => [row.kind, row.state])).toEqual([['CONVERSION', 'VERIFIED']]);
    // An ended event with nothing open has nothing of the conversion left to show: the plain funding answer.
    expect(Object.keys(await open.funding())).not.toContain('conversion');
    expect([open.db.deposits().length, open.db.event(open.project.eventId).fundedAtomic]).toEqual([0, 0n]);
  });

  it('is refused from the database, before any read and before a stored quote is replayed', async () => {
    const w = conversionWorld();
    const a = await w.quoted('quote-key-0001');
    await w.prepared(a.id, 'window-A-key');
    w.db.project(w.project.projectId).status = 'ENDED';
    w.reads();
    // A new quote; the very key that was given a quote before the end; the window that holds the prepared bytes.
    for (const [who, ask] of [
      ['a new key', () => w.quote('quote-key-0002')], ['the stored key', () => w.quote('quote-key-0001')], ['the preparing key', () => w.prepare(a.id, 'window-A-key')],
    ] as const) {
      const answer = await ask();
      refused(answer, 409, 'not_eligible');
      expect([who, answer.body.reason, w.reads()]).toEqual([who, 'event_ended', { made: [], health: 0, paths: 0 }]);
    }
    const quoted = conversionWorld();
    const b = await quoted.quoted();
    quoted.db.project(quoted.project.projectId).status = 'ENDED';
    quoted.reads();
    refused(await quoted.prepare(b.id), 409, 'not_eligible');
    expect(quoted.reads()).toEqual({ made: [], health: 0, paths: 0 });
  });

  it('the host presses End while the preparing key waits for any read of its asking again: no bytes; the same when the amount due changes in that wait', async () => {
    for (const read of ['accountWithLedger', 'transaction'] as const) {
      for (const [change, code] of [['end', 'not_eligible'], ['due', 'funding_changed']] as const) {
        const w = conversionWorld();
        const a = await w.quoted();
        const { body } = await w.prepared(a.id);
        w.reads();
        w.horizon.before.set(read, () => {
          w.horizon.before.delete(read);
          if (change === 'end') w.db.project(w.project.projectId).status = 'ENDED';
          else w.db.event(w.project.eventId).fundedAtomic = XLM(2);
        });
        const again = await w.prepare(a.id, 'window-A-key');
        expect([read, change, again.body.error]).toEqual([read, change, code]);
        refused(again, 409, code);
        expect(JSON.stringify(again.body)).not.toContain(body.xdr);
        expect(w.reads().made).toEqual(['transaction', 'accountWithLedger']); // the two reads an asking again makes
        expect(w.db.attempts().map((row) => row.state)).toEqual(['PREPARED']);
      }
    }
  });

  it('the host presses End while the price is read: no quote is stored for the ended event, neither a new one nor a second name for a live one', async () => {
    for (const joining of [false, true]) {
      const w = conversionWorld();
      if (joining) await w.quoted('quote-key-0001');
      const end = () => { w.db.project(w.project.projectId).status = 'ENDED'; };
      if (joining) w.db.hooks.beforeTransaction = () => { w.db.hooks.beforeTransaction = null; end(); };
      else w.market.beforePath = end;
      const answer = await w.quote('quote-key-0002');
      refused(answer, 409, 'not_eligible');
      expect([joining, answer.body.reason, w.db.conversions().length, w.db.quoteReplies().length]).toEqual([joining, 'event_ended', joining ? 1 : 0, joining ? 1 : 0]);
    }
  });

  it('past its end time with End not pressed it is still offered a quote, as the deposit is still offered and the refund still refused', async () => {
    const w = conversionWorld();
    Object.assign(w.db.event(w.project.eventId), { startAt: new Date(Date.now() - 7_200_000), endAt: new Date(Date.now() - 3_600_000) });
    w.db.project(w.project.projectId).status = 'ACTIVE';
    expect((await w.quote()).status).toBe(201);
  });
});

describe('a long history after a conversion does not strand it', () => {
  it('after 1,000 later transactions of the owner the deposit is still prepared; after 2,500 the look reads on across requests and then prepares it', async () => {
    const friend = distribution.publicKey();
    for (const later of [1_000, 2_500]) {
      const w = conversionWorld();
      const attempt = await w.quoted();
      const { tx } = await w.prepared(attempt.id);
      w.convert(tx);
      await w.confirm(attempt.id, 'window-A-key');
      for (let i = 0; i < later; i++) w.payByHand(1n, { closedAtMs: T0 + 10_000 + i * 10, target: { ...w.project, memo: 'later-' + (i % 5) } });
      void friend;
      w.reads();
      w.time.now = T0 + 60_000;
      let deposit = await w.depositPrepare('window-A-key');
      if (later > 2_000) {
        // More pages than one request reads: it says so, keeps its place, and the next request goes on.
        refused(deposit, 409, 'history_incomplete');
        expect(w.reads().made.filter((method) => method === 'accountTransactions').length).toBe(10);
        deposit = await w.depositPrepare('window-A-key');
      }
      expect([later, deposit.status]).toEqual([later, 200]);
      expect(deposit.body.attempt).toMatchObject({ kind: 'DEPOSIT', route: 'USDC', amountAtomic: '60000000' });
      expect(w.db.attempts().map((row) => [row.kind, row.state, row.conversionId])).toEqual([['CONVERSION', 'VERIFIED', attempt.id], ['DEPOSIT', 'PREPARED', attempt.id]]);
      expect(w.db.deposits().length).toBe(0); // none of those 1 stroop payments carries the project's memo
    }
  });
});

describe('R-10: with the flag off', () => {
  it('there is no quote and no prepare, also not again; confirm, the funding answer, the deposit\'s prepare and Check again work as with it on', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const { body, tx } = await w.prepared(attempt.id);
    config.STUDIO_USDC_FUNDING = 'false';
    w.reads();
    refused(await w.quote('quote-key-0002'), 403, 'conversion_disabled');
    refused(await w.prepare(attempt.id, 'window-A-key'), 403, 'conversion_disabled');
    refused(await w.prepare(attempt.id, 'window-B-key'), 403, 'conversion_disabled');
    expect(w.reads()).toEqual({ made: [], health: 0, paths: 0 });

    // A released conversion still blocks, is still shown, and is still followed to its end.
    const blocked = await w.depositPrepare('window-A-key');
    refused(blocked, 409, 'funding_in_progress');
    expect(blocked.body.attempt).toMatchObject({ kind: 'CONVERSION', validUntil: body.attempt.validUntil });
    const shown = await w.funding();
    expect(shown.conversion).toMatchObject({ enabled: false, eligible: false, reason: 'disabled', attempt: { id: attempt.id, state: 'PREPARED' } });
    w.convert(tx);
    const confirmed = await w.confirm(attempt.id, 'window-A-key');
    expect(confirmed.body.attempt).toMatchObject({ state: 'CONVERTED' });
    w.time.now = T0 + 20_000;
    const deposit = await w.depositPrepare('window-A-key');
    expect(deposit.status).toBe(200);
    w.pay(deposit.body.xdr as string);
    w.time.now = T0 + 40_000;
    expect((await w.check()).body).toMatchObject({ recorded: 1, attempt: null });
    expect([w.conversion().state, w.db.event(w.project.eventId).fundedAtomic]).toEqual(['COMPLETE', XLM(6)]);
    // Nothing is left to show: with the flag off and no open attempt the funding answer is the plain one.
    expect(Object.keys(await w.funding())).not.toContain('conversion');
  });

  it('a project that never had a conversion gets the plain funding answer, and its deposit works unchanged', async () => {
    config.STUDIO_USDC_FUNDING = 'false';
    const w = conversionWorld();
    expect(Object.keys(await w.funding())).not.toContain('conversion');
    const deposit = await w.depositPrepare('window-A-key');
    expect([deposit.status, (deposit.body.attempt as Record<string, any>).route, (deposit.body.attempt as Record<string, any>).kind]).toEqual([200, 'XLM', 'DEPOSIT']);
  });
});

describe('what stays on the project afterwards: the payments its owner made from USDC', () => {
  /** Quote, conversion, and the deposit that funds from it: the whole journey, to its end. */
  async function paidFromUsdc(w: ConversionWorld, options: { due?: bigint; spentAtomic?: bigint } = {}) {
    const attempt = await w.quoted();
    const { body, tx } = await w.prepared(attempt.id);
    w.convert(tx, 'success', { spentAtomic: options.spentAtomic });
    await w.confirm(attempt.id, 'window-A-key');
    if (options.due !== undefined) w.db.event(w.project.eventId).fundedAtomic = XLM(6) - options.due;
    w.time.now = T0 + 20_000;
    const deposit = await w.depositPrepare('window-A-key', options.due);
    expect(deposit.status).toBe(200);
    const landed = w.pay(deposit.body.xdr as string);
    w.time.now = T0 + 40_000;
    expect((await w.check('window-A-key')).body).toMatchObject({ recorded: 1, attempt: null });
    return { id: attempt.id as string, converted: body.attempt.txHash as string, deposited: landed.hash };
  }

  it('says what was spent, bought and deposited, when, and both transactions, from the database alone and to the owner only', async () => {
    const w = conversionWorld();
    expect(Object.keys(await w.funding())).not.toContain('usdcHistory'); // nothing paid from USDC, nothing said
    const { id, converted, deposited } = await paidFromUsdc(w, { spentAtomic: 14_999_999n });
    w.reads();
    const funding = await w.funding();
    expect(w.reads()).toEqual({ made: [], health: 0, paths: 0 });
    expect(funding.usdcHistory).toEqual([{
      id, simulated: true, actualSourceAtomic: '14999999', destAtomic: '60000000', txHash: converted,
      deposit: { amountAtomic: '60000000', txHash: deposited }, completedAt: w.conversion(id).resolvedAt.toISOString(),
    }]);
    expect([converted, deposited].every((hash) => /^[0-9a-f]{64}$/.test(hash)) && converted !== deposited).toBe(true);
    expect(funding.usdcHistory[0].completedAt).toMatch(VALID);
    // The block beside it is as before: what is over is not in it.
    expect(funding.conversion).toMatchObject({ enabled: true, reason: 'nothing_due', attempt: null });
    // Another wallet, and nobody: the plain funding summary.
    for (const someone of [distribution.publicKey(), '']) expect(Object.keys(await w.funding(someone))).not.toContain('usdcHistory');
  });

  it('stays after the event has ended, with the flag switched off again, and with both', async () => {
    for (const [ended, flag] of [[true, 'true'], [false, 'false'], [true, 'false']] as const) {
      const w = conversionWorld();
      config.STUDIO_USDC_FUNDING = 'true';
      const { id } = await paidFromUsdc(w);
      if (ended) w.db.project(w.project.projectId).status = 'ENDED';
      config.STUDIO_USDC_FUNDING = flag;
      const funding = await w.funding();
      expect([ended, flag, funding.usdcHistory?.map((paid: { id: string }) => paid.id), 'conversion' in funding]).toEqual([ended, flag, [id], false]);
    }
  });

  it('what was bought and what was deposited are each as stored: a smaller deposit from the conversion is not rounded up to it', async () => {
    const w = conversionWorld();
    await paidFromUsdc(w, { due: XLM(4) }); // 2 XLM arrived some other way after the 6 XLM were bought
    expect((await w.funding()).usdcHistory).toMatchObject([{ actualSourceAtomic: '15000000', destAtomic: '60000000', deposit: { amountAtomic: '40000000' } }]);
  });

  it('is not said of a conversion that funded nothing: converted only, closed, failed, or without its own verified deposit', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    const { tx } = await w.prepared(attempt.id);
    expect(Object.keys(await w.funding())).not.toContain('usdcHistory');
    w.convert(tx);
    await w.confirm(attempt.id, 'window-A-key');
    expect([w.conversion().state, 'usdcHistory' in (await w.funding())]).toEqual(['CONVERTED', false]);
    w.db.event(w.project.eventId).fundedAtomic = XLM(6); // funded another way: the converted attempt is closed
    expect('usdcHistory' in (await w.funding())).toBe(false);
    expect([w.conversion().state, 'usdcHistory' in (await w.funding())]).toEqual(['CLOSED', false]);

    const failed = conversionWorld();
    const b = await failed.quoted();
    failed.convert((await failed.prepared(b.id)).tx, 'over_sendmax');
    await failed.confirm(b.id, 'window-A-key');
    expect([failed.conversion().state, 'usdcHistory' in (await failed.funding())]).toEqual(['FAILED', false]);

    // COMPLETE is said together with the deposit that completed it, or not at all.
    const bare = conversionWorld();
    await paidFromUsdc(bare);
    const deposit = bare.db.attempts().find((row) => row.kind === 'DEPOSIT')!;
    for (const change of [{ state: 'EXPIRED' }, { state: 'VERIFIED', conversionId: null }]) {
      Object.assign(deposit, change);
      expect([bare.conversion().state, 'usdcHistory' in (await bare.funding())]).toEqual(['COMPLETE', false]);
    }
  });

  it('names the latest five, the newest first', async () => {
    const w = conversionWorld();
    const first = await paidFromUsdc(w);
    const tables = w.db.raw();
    const [done, rows] = [w.conversion(first.id), w.db.attempts()];
    for (let i = 1; i <= 6; i++) {
      tables.conversions.push({ ...done, id: 'later-' + i, requestHash: 'later-' + i, createdAt: new Date(done.createdAt.getTime() + i * 1_000) });
      for (const row of rows.slice(0, 2)) tables.attempts.push({ ...row, id: row.id + i, conversionId: 'later-' + i, txHash: String(i) + row.txHash.slice(1) });
    }
    expect((await w.funding()).usdcHistory.map((paid: { id: string }) => paid.id)).toEqual(['later-6', 'later-5', 'later-4', 'later-3', 'later-2']);
  });
});

describe('simulation only', () => {
  it('without every binding of the local rig, or with another server at the address, there is no quote and no prepare', async () => {
    const w = conversionWorld();
    const attempt = await w.quoted();
    w.market.healthy = false; // the address answers, but not as the simulator
    refused(await w.quote('quote-key-0002'), 403, 'conversion_disabled');
    refused(await w.prepare(attempt.id), 403, 'conversion_disabled');
    w.market.healthy = true;
    config.NETWORK_PASSPHRASE = Networks.PUBLIC;
    refused(await w.quote('quote-key-0003'), 403, 'conversion_disabled');
    config.NETWORK_PASSPHRASE = Networks.TESTNET;
    config.USDC_ISSUER = distribution.publicKey();
    refused(await w.prepare(attempt.id), 403, 'conversion_disabled');
    expect(w.db.attempts().length).toBe(0);
  });
});

describe('the owner\'s funding answer', () => {
  it('makes no ledger read of its own, shows the conversion block to the owner only, and closes a converted attempt nobody needs', async () => {
    const w = conversionWorld();
    w.reads();
    const plain = await w.funding();
    expect(plain.conversion).toMatchObject({
      enabled: true, eligible: true, reason: null, simulated: true, ownerWallet: w.owner, sourceAsset: { code: 'USDC', issuer },
      network: { label: 'Local simulation', passphrase: NETWORK, horizonUrl: SIM }, policy: { quoteSeconds: 30, toleranceBps: 50 }, attempt: null,
    });
    expect(Object.keys(plain.conversion.policy).sort()).toEqual(['quoteSeconds', 'toleranceBps']);
    expect(String(plain.conversion.serverNow)).toMatch(VALID);
    // Another wallet, and nobody: the plain funding summary.
    expect(Object.keys(await w.funding(distribution.publicKey()))).not.toContain('conversion');
    expect(w.reads()).toEqual({ made: [], health: 0, paths: 0 });

    const attempt = await w.quoted();
    const { tx } = await w.prepared(attempt.id);
    w.convert(tx);
    w.reads();
    // A prepared conversion whose payment has landed is still shown as PREPARED here: this read settles nothing.
    expect((await w.funding()).conversion).toMatchObject({ eligible: false, reason: 'unresolved_attempt', attempt: { state: 'PREPARED' } });
    expect(w.reads()).toEqual({ made: [], health: 0, paths: 0 });
    await w.confirm(attempt.id, 'window-A-key');
    expect((await w.funding()).conversion).toMatchObject({ reason: 'awaiting_deposit', attempt: { state: 'CONVERTED' } });
    // The project is funded another way: the converted attempt is closed.
    w.db.event(w.project.eventId).fundedAtomic = XLM(6);
    expect((await w.funding()).conversion).toMatchObject({ reason: 'nothing_due', attempt: null });
    expect(w.conversion().state).toBe('CLOSED');
  });

  it('does not close a converted attempt that a prepared deposit is paying from, also when that deposit is reserved at the last moment', async () => {
    for (const lastMoment of [false, true]) {
      const w = conversionWorld();
      const attempt = await w.quoted();
      w.convert((await w.prepared(attempt.id)).tx);
      await w.confirm(attempt.id, 'window-A-key');
      w.time.now = T0 + 20_000;
      const deposit = async () => expect((await w.depositPrepare('window-A-key')).status).toBe(200);
      if (!lastMoment) await deposit();
      if (lastMoment) {
        w.db.hooks.beforeTransaction = async () => {
          w.db.hooks.beforeTransaction = null;
          w.db.event(w.project.eventId).fundedAtomic = 0n;
          await deposit();
          w.db.event(w.project.eventId).fundedAtomic = XLM(6);
        };
      }
      // The project is funded another way meanwhile.
      w.db.event(w.project.eventId).fundedAtomic = XLM(6);
      await w.funding();
      expect([lastMoment, w.conversion().state]).toEqual([lastMoment, 'CONVERTED']);
      expect(w.db.attempts().map((row) => [row.kind, row.state, row.conversionId])).toEqual([['CONVERSION', 'VERIFIED', attempt.id], ['DEPOSIT', 'PREPARED', attempt.id]]);
      // The deposit lands: the conversion is COMPLETE, as its rows say.
      w.db.event(w.project.eventId).fundedAtomic = 0n;
      w.pay(w.db.attempts().at(-1)!.unsignedXdr as string);
      w.time.now = T0 + 40_000;
      await w.check();
      expect([lastMoment, w.conversion().state]).toEqual([lastMoment, 'COMPLETE']);
    }
  });

  it('a confirmation by anyone but the preparing window reads the ledger at most once in 15 seconds per project and wallet', async () => {
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    await w.prepared(attempt.id);
    w.reads();
    for (let i = 0; i < 5; i++) {
      w.time.now = T0 + 1_000 + i * 3_000;
      expect((await w.confirm(attempt.id, i % 2 ? 'window-B-key' : undefined)).body.attempt).toMatchObject({ state: 'PREPARED' });
    }
    expect(w.reads().made).toEqual(['transaction']);
    w.time.now = T0 + 16_000;
    await w.confirm(attempt.id);
    expect(w.reads().made).toEqual(['transaction']);
    // The preparing window is never held back.
    await w.confirm(attempt.id, 'window-A-key');
    await w.confirm(attempt.id, 'window-A-key');
    expect(w.reads().made).toEqual(['transaction', 'transaction']);
  });
});

describe('ledger reads under a pace: what ten requests in a row cost, with the paces of production', () => {
  const ten = async (ask: (i: number) => Promise<{ status: number; body: Record<string, unknown> }>) => {
    const codes: unknown[] = [];
    for (let i = 0; i < 10; i++) codes.push((await ask(i)).body.error);
    return codes;
  };
  const cost = (w: ReturnType<typeof conversionWorld>) => {
    const { made, health, paths } = w.reads();
    const count = (method: string) => made.filter((m) => m === method).length;
    return { health, paths, lookups: count('transaction'), accounts: count('accountWithLedger') + count('account'), pages: count('accountTransactions'), all: made.length };
  };

  it('a first prepare that is refused each time: one health read and one account read in 15 seconds, then again', async () => {
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    w.fundOwner('100.0000000', '0.5000000'); // too little USDC for the cap: known only from the account
    w.reads();
    expect(await ten((i) => w.prepare(attempt.id, 'window-key-' + i))).toEqual(['insufficient_usdc', ...Array(9).fill('look_throttled')]);
    expect(cost(w)).toEqual({ health: 1, paths: 0, lookups: 0, accounts: 1, pages: 0, all: 1 });
    w.time.now = T0 + 15_000;
    expect((await w.prepare(attempt.id)).body.error).toBe('insufficient_usdc');
    expect(cost(w)).toMatchObject({ health: 1, accounts: 1 });
  });

  it('a first prepare that must look and is then refused each time: one look in 15 seconds, under the same allowance as its health and account reads', async () => {
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    w.payByHand(XLM(1), { closedAtMs: T0 + 2_000, target: { ...w.project, memo: 'lunch' } }); // so it must look
    const { sequence } = w.horizon.chain.accounts.get(w.owner)!;
    w.fundOwner('100.0000000', '0.5000000'); // and is refused after it
    w.horizon.chain.accounts.get(w.owner)!.sequence = sequence;
    w.time.now = T0 + 5_000;
    w.reads();
    const first = await w.prepare(attempt.id);
    expect(first.body.error).toBe('insufficient_usdc');
    const once = cost(w);
    expect(once).toMatchObject({ health: 1, paths: 0, accounts: 1 });
    expect(once.pages).toBeGreaterThan(0);
    const held = await w.prepare(attempt.id);
    expect([held.body.error, held.body.retryAfterSeconds]).toEqual(['look_throttled', 15]);
    expect(await ten((i) => w.prepare(attempt.id, 'window-key-' + i))).toEqual(Array(10).fill('look_throttled'));
    expect(cost(w)).toEqual({ health: 0, paths: 0, lookups: 0, accounts: 0, pages: 0, all: 0 }); // the pace comes before every read
    w.time.now += 15_000; // exactly the seconds that answer named
    expect((await w.prepare(attempt.id)).body.error).toBe('insufficient_usdc');
  });

  it('a first prepare whose look needs more pages than one request reads goes on at once, as the look itself does', async () => {
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    for (let i = 0; i < 2_100; i++) w.payByHand(1n, { closedAtMs: T0 + 1_000 + i, target: { ...w.project, memo: 'later-' + (i % 5) } });
    w.time.now = T0 + 5_000;
    expect((await w.prepare(attempt.id)).body.error).toBe('history_incomplete');
    refused(await w.check(), 429, 'look_throttled'); // the quote's look, 5 seconds ago: that pace is not this one's to reset
    expect((await w.prepare(attempt.id)).status).toBe(200);
  });

  it('quotes under new keys: the health and the account are read only by the one the look\'s pace admits', async () => {
    const w = conversionWorld({ paced: true, usdc: null }); // refused after the account read, so no quote is ever stored
    expect(await ten((i) => w.quote('quote-key-000' + i))).toEqual(['no_trustline', ...Array(9).fill('look_throttled')]);
    expect(cost(w)).toMatchObject({ health: 1, paths: 0, accounts: 1 });
  });

  it('the preparing key asking again inside its limit is never held back: one health read, one lookup and one account read each time', async () => {
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    await w.prepared(attempt.id);
    w.reads();
    expect(await ten(() => w.prepare(attempt.id, 'window-A-key'))).toEqual(Array(10).fill(undefined));
    expect(cost(w)).toEqual({ health: 10, paths: 0, lookups: 10, accounts: 10, pages: 0, all: 20 });
  });

  it('the preparing key asking again past the transaction\'s limit, or past the quote\'s end by the business clock: nothing is read', async () => {
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    const { body } = await w.prepared(attempt.id);
    w.reads();
    w.time.now = Date.parse(body.attempt.validUntil);
    expect(await ten(() => w.prepare(attempt.id, 'window-A-key'))).toEqual(Array(10).fill('quote_expired'));
    w.time.now = T0;
    clock.offset = 31_000;
    expect(await ten(() => w.prepare(attempt.id, 'window-A-key'))).toEqual(Array(10).fill('quote_expired'));
    expect(cost(w)).toEqual({ health: 0, paths: 0, lookups: 0, accounts: 0, pages: 0, all: 0 });
    expect(w.db.attempts().map((row) => row.state)).toEqual(['PREPARED']); // nothing ends it but the proof
  });

  it('confirm past the limit with no later ledger to prove it over: one lookup and one proof in 15 seconds, whoever asks, the preparing key too', async () => {
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    const { body } = await w.prepared(attempt.id);
    const late = Date.parse(body.attempt.validUntil) + 60_000;
    w.time.now = late;
    w.reads();
    await ten(() => w.confirm(attempt.id, 'window-A-key'));
    expect(cost(w)).toEqual({ health: 0, paths: 0, lookups: 1, accounts: 1, pages: 0, all: 3 }); // the proof: the account with its ledger, and that ledger
    // Another caller inside those 15 seconds: nothing at all, from the same pace.
    await ten((i) => w.confirm(attempt.id, 'window-key-' + i));
    expect(cost(w).all).toBe(0);
    // After them the preparing window's request carries the proof, and a ledger past the limit ends the conversion.
    w.horizon.closeLedger(late);
    w.time.now = late + 15_000;
    expect((await w.confirm(attempt.id, 'window-A-key')).body.attempt).toMatchObject({ state: 'EXPIRED' });
  });

  it('the preparing key is never held back while its transaction may still land: until its limit and 5 seconds', async () => {
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    const { body } = await w.prepared(attempt.id);
    w.time.now = Date.parse(body.attempt.validUntil) + 5_000;
    w.reads();
    await w.confirm(attempt.id, 'window-B-key'); // another caller has just used up the pace
    await ten(() => w.confirm(attempt.id, 'window-A-key'));
    expect(cost(w)).toMatchObject({ lookups: 11, all: 11 });
    w.time.now += 1; // from here on it is anybody's pace, and that caller's lookup counts
    await ten(() => w.confirm(attempt.id, 'window-A-key'));
    expect(cost(w).all).toBe(0);
  });

  it('a confirmation by the preparing key inside the limit does not use up the other callers\' pace', async () => {
    const w = conversionWorld({ paced: true });
    const attempt = await w.quoted();
    await w.prepared(attempt.id);
    w.reads();
    await w.confirm(attempt.id, 'window-A-key');
    await w.confirm(attempt.id, 'window-B-key');
    expect(cost(w)).toMatchObject({ lookups: 2, all: 2 });
  });
});

describe('the amounts a quote may carry', () => {
  it('rounds the cap up once and takes a nine-XLM project too', async () => {
    const w = conversionWorld({ poolSize: 3 });
    w.market.price = (due) => due / 4n + 1n; // an estimate that does not divide evenly
    const attempt = await w.quoted('quote-key-0001', { expectedDueAtomic: XLM(9) });
    expect([attempt.destAtomic, attempt.estimatedSourceAtomic, attempt.sendMaxAtomic]).toEqual(['90000000', '22500001', '22612502']);
    expect(BigInt(attempt.sendMaxAtomic)).toBe((22500001n * 10050n + 9999n) / 10000n);
    void USDC;
  });
});
