import { describe, expect, it } from 'vitest';
import { MINUTE, SECOND, XLM, landedConversion, noTransaction, preparedConversion, refused, usdcAcceptance, type UsdcWorld } from './helpers/usdc-acceptance.js';

// Acceptance check C-10, the server's half with USDC: what becomes of an approval once it is signed. A
// signed transaction is valid until its own time limit, whatever happens to the page or to the project,
// so each of these is submitted outside the page. Nothing is lost, nothing is counted twice, and while a
// result is not known nobody is given a second transaction.

/** The conversion, as an answer shows it. */
const shown = (answer: { body: Record<string, any> }) => answer.body.attempt as Record<string, any>;

/** Every way to ask for a transaction for this project: from the window that prepared the conversion, and from others. */
async function nothingSecond(w: UsdcWorld, conversionId: string, n: string) {
  refused(await w.prepare(conversionId, 'window-B-key'), 409, 'conversion_pending');
  const quote = await w.quote('quote-key-second-' + n);
  refused(quote, 409, 'conversion_pending');
  expect(shown(quote)).toMatchObject({ id: conversionId, state: 'PREPARED' });
  for (const key of ['window-A-key', 'window-B-key']) {
    const deposit = await w.depositPrepare(key);
    refused(deposit, 409, 'funding_in_progress');
    expect(deposit.body.attempt).toMatchObject({ kind: 'CONVERSION', state: 'PREPARED' });
  }
}

describe('C-10 the outcomes of a conversion', () => {
  it('C-10 (a): included and failed: its fee and its result code are kept, nothing is credited, and a new quote is given and can be used', async () => {
    const w = usdcAcceptance();
    const failed = await preparedConversion(w);
    await w.f.control('market', { usdcPerXlm: '0.3' }); // the price rose above the most it may spend
    const landed = w.submit(failed.xdr).record!;
    expect(landed.successful).toBe(false);

    const kept = { id: failed.id, state: 'FAILED', failureCode: 'op_over_source_max', feeChargedAtomic: '100', actualSourceAtomic: null, ledger: landed.ledger, txHash: failed.txHash };
    expect(shown(await w.confirm(failed.id, 'window-A-key'))).toMatchObject(kept);
    expect(w.memory.attempts(w.project.eventId).map((a) => [a.kind, a.state, a.feeChargedAtomic, a.resultCode])).toEqual([['CONVERSION', 'FAILED', 100n, 'op_over_source_max']]);
    expect(w.credited()).toEqual([[], 0n]);

    // A new quote, at the new price, needs no acknowledgement: nothing was converted. It is used to the end.
    const second = await preparedConversion(w, 'quote-key-0002');
    expect(w.submit(second.xdr).record?.successful).toBe(true);
    expect(shown(await w.confirm(second.id, 'window-A-key'))).toMatchObject({ state: 'CONVERTED', actualSourceAtomic: '18000000', previous: null });
    const deposit = await w.depositPrepare('window-A-key');
    expect(w.submit(deposit.body.xdr).record?.successful).toBe(true);
    expect((await w.check()).body.recorded).toBe(1);
    expect(w.credited()).toEqual([[XLM(6)], XLM(6)]);
    // What the first one cost is still there to be read, whoever asks.
    expect(shown(await w.confirm(failed.id))).toMatchObject(kept);
    expect(w.states()).toEqual(['FAILED', 'COMPLETE']);
  });

  it.each([['lands', true], ['fails', false]])('C-10 (b): unresolved: for the same key, another key, no key and a new server process it stays being checked, and nothing second is released, until it %s', async (_what, successful) => {
    const w = usdcAcceptance();
    const conversion = await preparedConversion(w);
    // Signed and handed to Stellar, and in no ledger yet: nobody can say what will become of it.
    for (const process of ['the same process', 'a new process']) {
      if (process === 'a new process') w.restart();
      await w.closeLedger();
      w.wait(5 * SECOND);
      for (const key of ['window-A-key', 'window-B-key', undefined]) {
        const answer = await w.confirm(conversion.id, key);
        noTransaction(answer);
        expect([process, key, answer.status, shown(answer).state, shown(answer).resolvedAt]).toEqual([process, key, 200, 'PREPARED', null]);
      }
      expect((await w.funding()).conversion).toMatchObject({ eligible: false, reason: 'unresolved_attempt', attempt: { id: conversion.id, state: 'PREPARED' } });
      await nothingSecond(w, conversion.id, process === 'a new process' ? 'new' : 'same');
      // The window that prepared it may have its own transaction again: the same one, which can run only once.
      const again = await w.prepare(conversion.id, 'window-A-key');
      expect([again.status, again.body.xdr]).toEqual([200, conversion.xdr]);
      expect([w.attempts(), w.states(), w.credited()]).toEqual([[['CONVERSION', 'PREPARED']], ['PREPARED'], [[], 0n]]);
    }

    // The ledger settles it, and now everybody is told, a third process too.
    if (!successful) await w.f.control('market', { usdcPerXlm: '0.3' });
    expect(w.submit(conversion.xdr).record?.successful).toBe(successful);
    w.restart();
    expect(shown(await w.confirm(conversion.id, 'window-B-key')).state).toBe(successful ? 'CONVERTED' : 'FAILED');
    for (const key of ['window-A-key', 'window-B-key']) {
      const again = await w.prepare(conversion.id, key);
      refused(again, 409, 'conversion_settled');
      expect([shown(again).state, again.body.funding.shortfallAtomic]).toEqual([successful ? 'CONVERTED' : 'FAILED', '60000000']);
    }
    expect([await w.submissions(), w.credited()]).toEqual([[1], [[], 0n]]);
  });

  it('C-10 (c): signed, then the project is edited, then submitted outside the page inside its limit: it lands and shows as converted, credits nothing, and no second conversion is offered without the acknowledgement', async () => {
    const w = usdcAcceptance();
    const conversion = await preparedConversion(w);
    // The edit, as POST /api/qr/events writes it over an event that has no money: one more gift (the 6 XLM due become 9), a later end.
    Object.assign(w.memory.event(w.project.eventId), { poolSize: 3, endAt: new Date(w.now() + 120 * MINUTE), redemptionEndsAt: new Date(w.now() + 180 * MINUTE) });
    refused(await w.prepare(conversion.id, 'window-A-key'), 409, 'funding_changed'); // the page would stop here

    w.wait(10 * SECOND);
    expect(w.now()).toBeLessThan(conversion.validUntil);
    const landed = w.submit(conversion.xdr).record!;
    expect(landed.successful).toBe(true);
    const converted = { id: conversion.id, state: 'CONVERTED', destAtomic: '60000000', actualSourceAtomic: '12000000', feeChargedAtomic: '100', ledger: landed.ledger };
    expect(shown(await w.confirm(conversion.id))).toMatchObject(converted);
    expect(w.credited()).toEqual([[], 0n]);
    expect(await w.funding()).toMatchObject({ fundedAtomic: '0', shortfallAtomic: '90000000', conversion: { eligible: false, reason: 'awaiting_deposit', attempt: converted } });

    const quote = await w.quote('quote-key-0002', { expectedDueAtomic: XLM(9) });
    refused(quote, 409, 'conversion_awaiting_deposit');
    expect(shown(quote)).toMatchObject(converted);
    refused(await w.quote('quote-key-0003', { expectedDueAtomic: XLM(9), acknowledgeConversionId: 'not-that-one' }), 409, 'conversion_awaiting_deposit');
    expect(await w.prices()).toBe(1);
    // Named, it is: the organizer has seen what they already bought.
    const named = await w.quote('quote-key-0004', { expectedDueAtomic: XLM(9), acknowledgeConversionId: conversion.id });
    expect([named.status, shown(named).previous]).toEqual([201, { id: conversion.id, state: 'CONVERTED', destAtomic: '60000000', actualSourceAtomic: '12000000' }]);
    expect(w.attempts()).toEqual([['CONVERSION', 'VERIFIED']]);
  });

  it('C-10 (c): signed, then the event is ended, then submitted outside the page inside its limit: it lands and shows what was converted, credits nothing, and nothing more is offered', async () => {
    const w = usdcAcceptance();
    const conversion = await preparedConversion(w);
    expect((await w.end()).status).toBe(200);
    refused(await w.prepare(conversion.id, 'window-A-key'), 409, 'not_eligible'); // the page would stop here

    w.wait(10 * SECOND);
    expect(w.now()).toBeLessThan(conversion.validUntil);
    const landed = w.submit(conversion.xdr).record!;
    expect(landed.successful).toBe(true);
    // Until somebody asks what became of it, a reloaded page is told that it is still being checked.
    expect((await w.funding()).conversion.attempt).toMatchObject({ id: conversion.id, state: 'PREPARED' });
    // CLOSED: converted, and nothing can be paid from it any more. The XLM is in the organizer's own wallet.
    const closed = { id: conversion.id, state: 'CLOSED', destAtomic: '60000000', actualSourceAtomic: '12000000', feeChargedAtomic: '100', ledger: landed.ledger, failureCode: null };
    for (const key of ['window-A-key', 'window-B-key', undefined]) expect(shown(await w.confirm(conversion.id, key))).toMatchObject(closed);
    expect([w.attempts(), w.credited()]).toEqual([[['CONVERSION', 'VERIFIED']], [[], 0n]]);
    expect((await w.check()).body.recorded).toBe(0);

    for (const acknowledgeConversionId of [undefined, conversion.id]) refused(await w.quote('quote-key-000' + (acknowledgeConversionId ? 2 : 3), { acknowledgeConversionId }), 409, 'not_eligible');
    refused(await w.depositPrepare('window-A-key'), 409, 'not_eligible');
    expect(await w.prices()).toBe(1);
    // It put nothing into the project, so there is nothing to take back out of it.
    refused(await w.refund(), 409, 'nothing_to_refund');
  });

  it("C-10 (d): the deposit after a conversion, submitted outside the page after the End: counted once, and the organizer's refund gives it back once", async () => {
    const w = usdcAcceptance();
    const conversion = await landedConversion(w);
    const deposit = await w.depositPrepare('window-A-key');
    expect([deposit.status, deposit.body.attempt.route]).toEqual([200, 'USDC']);
    expect((await w.end()).status).toBe(200);
    refused(await w.depositPrepare('window-A-key'), 409, 'not_eligible'); // the page would stop here
    refused(await w.refund(), 409, 'nothing_to_refund'); // nothing has arrived yet
    // The conversion is not put away while a payment from it may still land.
    expect(shown(await w.confirm(conversion.id))).toMatchObject({ state: 'CONVERTED', deposit: { state: 'PREPARED', amountAtomic: '60000000' } });

    w.wait(10 * SECOND);
    expect(w.now()).toBeLessThan(Date.parse(deposit.body.attempt.validUntil));
    const landed = w.submit(deposit.body.xdr).record!;
    expect(landed.successful).toBe(true);
    const counted: number[] = [];
    for (const key of ['window-B-key', 'window-A-key', undefined]) counted.push((await w.check(key)).body.recorded);
    expect(counted).toEqual([1, 0, 0]);
    const posted = await w.postHash(landed.hash);
    expect([posted.status, posted.body.alreadyRecorded]).toEqual([200, true]);
    expect(w.credited()).toEqual([[XLM(6)], XLM(6)]);
    expect([w.attempts(), w.states()]).toEqual([[['CONVERSION', 'VERIFIED'], ['DEPOSIT', 'VERIFIED']], ['COMPLETE']]);

    // The organizer takes it back: all of it, to their own wallet, once.
    const refund = await w.refund();
    expect([refund.status, refund.body.refundAtomic]).toEqual([200, '60000000']);
    expect(w.memory.raw().jobs.map((job) => [job.payload.recipient, job.payload.amountAtomic, job.payload.sponsorType])).toEqual([[w.owner, '60000000', 'REFUND']]);
    refused(await w.refund(), 409, 'nothing_to_refund');
    expect((await w.check()).body.recorded).toBe(0);
    expect(await w.funding()).toMatchObject({ fundedAtomic: '60000000', refundedAtomic: '60000000', availableAtomic: '0', excessAtomic: '0' });
  });

  // The conversion has landed inside its limit. One instance behind the ledger service's address stands still
  // since before that, and answers "not found"; the others have moved past the limit.
  const hash = (path: string) => path.startsWith('/transactions/');
  const account = (path: string) => /^\/accounts\/[A-Z0-9]+$/.test(path);
  const history = (path: string) => /^\/accounts\/[A-Z0-9]+\/transactions/.test(path);
  it.each([
    ['its hash and the account', (path: string) => hash(path) || account(path)],
    ['its hash and the history', (path: string) => hash(path) || history(path)],
    ['its hash, the account and the history', (path: string) => hash(path) || account(path) || history(path)],
  ])("C-10 (e): a stale 'not found' while another view has passed the time limit (stale: %s): it stays being checked, nothing second is released, and the project ends funded once", async (_which, stale) => {
    const w = usdcAcceptance();
    const conversion = await preparedConversion(w);
    w.wait(2 * SECOND);
    w.lag(stale);
    w.wait(3 * SECOND);
    expect(w.submit(conversion.xdr).record?.successful).toBe(true);
    w.wait(conversion.validUntil - w.now() + 60 * SECOND);
    await w.closeLedger(); // the present instances: a ledger a minute past the limit

    for (const process of ['the same process', 'a new process']) {
      if (process === 'a new process') w.restart();
      w.reads();
      for (const key of ['window-A-key', 'window-B-key', undefined]) {
        const answer = await w.confirm(conversion.id, key);
        expect([process, key, answer.status, shown(answer).state]).toEqual([process, key, 200, 'PREPARED']);
      }
      expect(w.reads().filter((path) => path === '/transactions/' + conversion.txHash).length).toBeGreaterThan(0); // it was asked for, and "not found"
      refused(await w.prepare(conversion.id, 'window-A-key'), 409, 'quote_expired'); // past the limit its own window gets nothing either
      await nothingSecond(w, conversion.id, process === 'a new process' ? 'new' : 'same');
      expect([w.attempts(), w.states()]).toEqual([[['CONVERSION', 'PREPARED']], ['PREPARED']]);
    }

    // The instance catches up: converted after all, and the project is funded once.
    w.horizon.stale = null;
    expect(shown(await w.confirm(conversion.id)).state).toBe('CONVERTED');
    refused(await w.quote('quote-key-0002'), 409, 'conversion_awaiting_deposit');
    const deposit = await w.depositPrepare('window-A-key');
    expect(w.submit(deposit.body.xdr).record?.successful).toBe(true);
    expect([(await w.check()).body.recorded, (await w.check()).body.recorded]).toEqual([1, 0]);
    expect([w.credited(), w.states(), await w.submissions()]).toEqual([[[XLM(6)], XLM(6)], ['COMPLETE'], [1, 1]]);
  });
});
