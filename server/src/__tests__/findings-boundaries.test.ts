import { describe, expect, it } from 'vitest';
import type { Operation } from '@stellar/stellar-sdk';
import { MINUTE, SECOND, XLM, landedConversion, preparedConversion, refused, usdcAcceptance, type UsdcWorld } from './helpers/usdc-acceptance.js';

// The numbers the prototype's third review named, one by one: an organizer's history of 200, 999, 1,000 and
// 1,001 transactions (200 is one full page of Horizon's; the prototype stopped reading at 1,000), and an
// approval whose answer comes back late, with the ledger closing on either side of the time limit. The real
// routes on the in-memory database, with the simulator's own engine behind them and one clock for both.

/** More than the longest history below needs, at the paces of production: the first request must be enough. */
const SIZES = [200, 999, 1_000, 1_001];
/** The organizer's own transactions that have nothing to do with the project. */
const busy = (w: UsdcWorld, count: number) => { for (let i = 0; i < count; i++) w.unrelated(w.owner, '0.0000001'); };
/** Pages of the organizer's own history asked for since the last call. */
const pages = (w: UsdcWorld) => w.reads().filter((path) => path.startsWith('/accounts/' + w.owner + '/transactions')).length;
/** The payment in a released deposit: to the distribution account, for this much. */
const pays = (w: UsdcWorld, xdr: string) => {
  const [op] = w.decode(xdr).operations as Operation.Payment[];
  return [op.type, op.destination, op.amount];
};

describe.each(SIZES)('an organizer with %i transactions of their own', (count) => {
  it('since the project began, none of them a payment for it: funded in XLM on the first press', async () => {
    const w = usdcAcceptance({ paced: true });
    busy(w, count);
    w.wait(SECOND);
    const deposit = await w.depositPrepare('window-A-key');
    expect([deposit.status, deposit.body.error]).toEqual([200, undefined]);
    expect(pays(w, deposit.body.xdr)).toEqual(['payment', w.distribution, '6.0000000']);
    // Read to its end within the one request (ten pages at most), not cut off.
    expect(pages(w)).toBe(Math.floor(count / 200) + 2);
    w.submit(deposit.body.xdr);
    w.wait(20 * SECOND);
    expect((await w.check()).body.recorded).toBe(1);
    expect(w.credited()).toEqual([[XLM(6)], XLM(6)]);
  }, 60_000);

  it('since the project began: funded from USDC on the first press of each approval, with one price and one conversion', async () => {
    const w = usdcAcceptance({ paced: true });
    busy(w, count);
    w.wait(SECOND);
    const quote = await w.quote('quote-key-0001');
    expect([quote.status, quote.body.error]).toEqual([201, undefined]);
    w.wait(3 * SECOND);
    const conversion = await w.prepare(quote.body.attempt.id, 'window-A-key');
    expect([conversion.status, conversion.body.error]).toEqual([200, undefined]);
    expect(w.submit(conversion.body.xdr).record?.successful).toBe(true);
    expect((await w.confirm(quote.body.attempt.id, 'window-A-key')).body.attempt.state).toBe('CONVERTED');
    w.wait(16 * SECOND);
    const deposit = await w.depositPrepare('window-A-key');
    expect([deposit.status, deposit.body.error, deposit.body.attempt.route]).toEqual([200, undefined, 'USDC']);
    w.submit(deposit.body.xdr);
    w.wait(16 * SECOND);
    expect((await w.check()).body.recorded).toBe(1);
    expect([w.credited(), w.states(), await w.prices(), await w.submissions()]).toEqual([[[XLM(6)], XLM(6)], ['COMPLETE'], 1, [1, 1]]);
  }, 60_000);

  it('after a payment nobody reported: it is counted once, by whichever way of paying is pressed first, and neither gives out a transaction or asks for a price', async () => {
    for (const first of ['XLM', 'USDC'] as const) {
      const w = usdcAcceptance({ paced: true });
      const paid = w.payByHand('6.0000000');
      busy(w, count);
      w.wait(SECOND);
      const press = () => (first === 'XLM' ? w.depositPrepare('window-A-key') : w.quote('quote-key-0001'));
      const answer = await press();
      refused(answer, 409, 'nothing_due');
      expect([first, answer.body.recorded]).toEqual([first, 1]);
      w.wait(16 * SECOND);
      expect((await w.check()).body.recorded).toBe(0);
      w.wait(16 * SECOND);
      refused(await w.depositPrepare('window-B-key'), 409, 'nothing_due');
      expect(w.memory.deposits(w.project.eventId).map((row) => row.txHash)).toEqual([paid.hash]);
      expect([w.credited(), w.attempts(), await w.prices()]).toEqual([[[XLM(6)], XLM(6)], [], 0]);
    }
  }, 120_000);

  it('after their conversion: the payment from it is prepared on the first press, without converting again', async () => {
    const w = usdcAcceptance({ paced: true });
    await landedConversion(w);
    busy(w, count);
    w.wait(16 * SECOND);
    const deposit = await w.depositPrepare('window-A-key');
    expect([deposit.status, deposit.body.error, deposit.body.attempt.route]).toEqual([200, undefined, 'USDC']);
    w.submit(deposit.body.xdr);
    w.wait(16 * SECOND);
    expect((await w.check()).body.recorded).toBe(1);
    expect([w.credited(), w.states(), await w.prices(), await w.submissions()]).toEqual([[[XLM(6)], XLM(6)], ['COMPLETE'], 1, [1, 1]]);
  }, 60_000);
});

describe('the answer to an approval comes late: the ledger closes on one side of the time limit or on the other', () => {
  /** The wallet has signed, and Stellar's answer is a time-out: the transaction waits for the next ledger. */
  const handedOver = async (w: UsdcWorld, xdr: string) => {
    await w.f.control('faults', { fault: 'hold' });
    const answer = await w.f.request('/transactions', { method: 'POST', body: 'tx=' + encodeURIComponent(w.sign(xdr)) });
    expect(answer.status).toBe(504);
  };

  it('a conversion that goes in at its limit, to the second: converted once, whoever asks and whenever, and the event is funded once', async () => {
    const w = usdcAcceptance();
    const conversion = await preparedConversion(w);
    w.wait(conversion.validUntil - w.now() - 5 * SECOND);
    await handedOver(w, conversion.xdr);
    expect((await w.confirm(conversion.id, 'window-A-key')).body.attempt.state).toBe('PREPARED');
    w.wait(5 * SECOND);
    expect(w.now()).toBe(conversion.validUntil);
    expect((await w.closeLedger()).released).toBe(true);
    // Everybody asks only long after the limit.
    w.wait(5 * MINUTE);
    await w.closeLedger();
    for (const key of ['window-B-key', undefined, 'window-A-key']) expect((await w.confirm(conversion.id, key)).body.attempt.state).toBe('CONVERTED');
    refused(await w.quote('quote-key-0002'), 409, 'conversion_awaiting_deposit');
    const deposit = await w.depositPrepare('window-A-key');
    w.submit(deposit.body.xdr);
    expect((await w.check()).body.recorded).toBe(1);
    expect([w.credited(), w.states(), await w.submissions()]).toEqual([[[XLM(6)], XLM(6)], ['COMPLETE'], [1, 1]]);
  });

  it('a conversion the ledger closes one second too late for: nothing was converted; no other is given out until a ledger proves that, and then one is', async () => {
    const w = usdcAcceptance();
    const conversion = await preparedConversion(w);
    const usdc = () => w.f.ledger.state.accounts as Record<string, { trustlines: Record<string, { balance: string }> }>;
    const held = structuredClone(usdc()[w.owner].trustlines);
    w.wait(conversion.validUntil - w.now() - 5 * SECOND);
    await handedOver(w, conversion.xdr);
    w.wait(6 * SECOND);
    expect((await w.closeLedger()).released).toBe(false);
    for (const seconds of [0, 4]) { // closed one second and five seconds after the limit: no proof yet
      w.wait(seconds * SECOND);
      if (seconds > 0) await w.closeLedger();
      expect([seconds, (await w.confirm(conversion.id, 'window-A-key')).body.attempt.state]).toEqual([seconds, 'PREPARED']);
      refused(await w.quote('quote-key-000' + seconds), 409, 'conversion_pending');
      refused(await w.depositPrepare('window-A-key'), 409, 'funding_in_progress');
    }
    w.wait(SECOND);
    await w.closeLedger();
    expect((await w.confirm(conversion.id, 'window-A-key')).body.attempt.state).toBe('EXPIRED');
    expect(usdc()[w.owner].trustlines).toEqual(held); // no USDC left the wallet
    const second = await preparedConversion(w, 'quote-key-0009');
    expect(w.submit(second.xdr).record?.successful).toBe(true);
    expect((await w.confirm(second.id, 'window-A-key')).body.attempt.state).toBe('CONVERTED');
    expect([w.states(), w.credited()]).toEqual([['EXPIRED', 'CONVERTED'], [[], 0n]]);
  });

  it.each([['in XLM', false], ['after a conversion', true]])('a payment %s, late by the same seconds: at its limit it is counted once; one second later it never was, and one new payment is given out after the proof', async (_what, converted) => {
    for (const late of [0, 1]) {
      const w = usdcAcceptance();
      if (converted) await landedConversion(w);
      const deposit = await w.depositPrepare('window-A-key');
      const limit = Date.parse(deposit.body.attempt.validUntil);
      w.wait(limit - w.now() - 5 * SECOND);
      await handedOver(w, deposit.body.xdr);
      w.wait((5 + late) * SECOND);
      expect([late, (await w.closeLedger()).released]).toEqual([late, late === 0]);
      if (late === 0) {
        w.wait(5 * MINUTE);
        await w.closeLedger();
        refused(await w.depositPrepare('window-B-key'), 409, 'nothing_due');
        expect((await w.check()).body.recorded).toBe(0);
      } else {
        for (const key of ['window-B-key', 'window-C-key']) refused(await w.depositPrepare(key), 409, 'funding_in_progress');
        w.wait(5 * SECOND);
        await w.closeLedger(); // six seconds after the limit
        const second = await w.depositPrepare('window-B-key');
        expect([second.status, second.body.attempt.route]).toEqual([200, converted ? 'USDC' : 'XLM']);
        w.submit(second.body.xdr);
        expect((await w.check()).body.recorded).toBe(1);
      }
      expect([late, w.credited()]).toEqual([late, [[XLM(6)], XLM(6)]]);
    }
  });
});

describe('the amount due is edited while the wallet asks about a payment', () => {
  // Another number of gifts, as the organizer's edit leaves it in the row. (An edit that leaves the amount due as it
  // was is not tested here: see the findings map, serious finding 3.)
  it.each([
    ['in XLM, 6 becomes 9', false, 3, { shortfallAtomic: '30000000', excessAtomic: '0' }],
    ['in XLM, 6 becomes 3', false, 1, { shortfallAtomic: '0', excessAtomic: '30000000' }],
    ['after a conversion, 6 becomes 9', true, 3, { shortfallAtomic: '30000000', excessAtomic: '0' }],
    ['after a conversion, 6 becomes 3', true, 1, { shortfallAtomic: '0', excessAtomic: '30000000' }],
  ] as const)('%s: the approval is not confirmed, nobody is given another payment, and one the wallet sent all the same is counted once', async (_what, converted, gifts, left) => {
    const w = usdcAcceptance();
    if (converted) await landedConversion(w);
    const deposit = await w.depositPrepare('window-A-key');
    expect(deposit.status).toBe(200);
    w.memory.event(w.project.eventId).poolSize = gifts;
    // What the page asks after the wallet answered, with the old amount and with the new one.
    for (const due of [XLM(6), XLM(gifts * 3)]) refused(await w.depositPrepare('window-A-key', due), 409, 'funding_changed');
    refused(await w.depositPrepare('window-B-key', XLM(gifts * 3)), 409, 'funding_in_progress');
    // This page sends nothing now. A wallet that sends by itself is not the page's to stop.
    expect(w.submit(deposit.body.xdr).record?.successful).toBe(true);
    expect([(await w.check()).body.recorded, (await w.check()).body.recorded]).toEqual([1, 0]);
    expect(w.credited()).toEqual([[XLM(6)], XLM(6)]);
    expect(await w.funding()).toMatchObject({ fundedAtomic: '60000000', ...left });
  });
});

describe('another transaction of the organizer takes the sequence number while the wallet asks about a payment', () => {
  it.each([['in XLM', false], ['after a conversion', true]])('%s: once Check again on another device has settled that, the answer to the approval never carries the approved bytes; one payment waits, it is this window\'s own, and the event is funded once', async (_what, converted) => {
    const w = usdcAcceptance();
    if (converted) await landedConversion(w);
    const deposit = await w.depositPrepare('window-A-key');
    w.wait(3 * SECOND);
    w.unrelated(w.owner, '0.0000001');
    w.wait(3 * SECOND);
    expect((await w.check()).body).toMatchObject({ recorded: 0, attempt: null });
    expect(w.attempts().at(-1)).toEqual(['DEPOSIT', 'EXPIRED']);
    const again = await w.depositPrepare('window-A-key');
    expect(again.body.attempt?.txHash).not.toBe(deposit.body.attempt.txHash);
    expect(again.body.xdr).not.toBe(deposit.body.xdr);
    expect(w.submit(deposit.body.xdr).record?.successful, 'the first can never happen').not.toBe(true);
    const waiting = () => w.attempts().filter(([, state]) => state === 'PREPARED').length;
    expect(waiting()).toBeLessThanOrEqual(1);
    refused(await w.depositPrepare('window-B-key'), 409, 'funding_in_progress');
    const next = await w.depositPrepare('window-A-key'); // the next press in this window
    expect(next.status).toBe(200);
    expect(waiting()).toBe(1);
    w.submit(next.body.xdr);
    expect([(await w.check()).body.recorded, (await w.check()).body.recorded]).toEqual([1, 0]);
    expect(w.credited()).toEqual([[XLM(6)], XLM(6)]);
  });
});

describe('Convert again, and the answer with the new quote is lost', () => {
  it('asked again under a new key, the same quote comes back with the time it has left and without another price; it converts, and the event is funded once', async () => {
    const w = usdcAcceptance();
    const first = await landedConversion(w);
    const lost = await w.quote('quote-key-0002', { acknowledgeConversionId: first.id });
    expect(lost.status).toBe(201);
    w.wait(4 * SECOND);
    const again = await w.quote('quote-key-0003', { acknowledgeConversionId: first.id });
    expect(again.status).toBe(201);
    expect(again.body.attempt).toEqual(lost.body.attempt);
    expect(again.body.attempt).toMatchObject({ state: 'QUOTED', previous: { id: first.id, state: 'CONVERTED' } });
    expect(await w.prices(), 'one for each conversion').toBe(2);
    const second = await w.prepare(again.body.attempt.id, 'window-A-key');
    expect(second.status).toBe(200);
    expect(w.submit(second.body.xdr).record?.successful).toBe(true);
    expect((await w.confirm(again.body.attempt.id, 'window-A-key')).body.attempt.state).toBe('CONVERTED');
    w.submit((await w.depositPrepare('window-A-key')).body.xdr);
    expect((await w.check()).body.recorded).toBe(1);
    expect([w.credited(), w.states().filter((state) => state === 'COMPLETE').length]).toEqual([[[XLM(6)], XLM(6)], 1]);
  });
});

describe('Convert again, and the organizer goes back without converting', () => {
  it('the new quote blocks nothing while it still has time: the payment from the first conversion is prepared at once, that quote is over, and the event is funded once', async () => {
    const w = usdcAcceptance();
    const first = await landedConversion(w);
    const further = await w.quote('quote-key-0002', { acknowledgeConversionId: first.id });
    expect([further.status, further.body.attempt.previous.id]).toEqual([201, first.id]);
    expect(further.body.funding.conversion.attempt, 'the first stays the event\'s').toMatchObject({ id: first.id, state: 'CONVERTED' });
    const deposit = await w.depositPrepare('window-A-key');
    expect([deposit.status, deposit.body.attempt.route]).toEqual([200, 'USDC']);
    refused(await w.prepare(further.body.attempt.id, 'window-A-key'), 409, 'quote_expired');
    w.submit(deposit.body.xdr);
    expect((await w.check()).body.recorded).toBe(1);
    expect([w.credited(), [...w.states()].sort()]).toEqual([[[XLM(6)], XLM(6)], ['COMPLETE', 'EXPIRED']]);
    expect(await w.submissions(), 'one conversion, one payment').toEqual([1, 1]);
  });
});
