import { describe, expect, it } from 'vitest';
import { MINUTE, SECOND, XLM, refused, usdcAcceptance } from './helpers/usdc-acceptance.js';

// Acceptance check C-22 with USDC: a busy NovaGift account (acceptance-c22-busy-account.test.ts is the same
// check for plain XLM). Hundreds of payouts leave the shared distribution account every few minutes. Neither
// the conversion nor the deposit after it depends on what that account did: the server reads the organizer's
// own history. With the paces of production, so "the first request" is the first one a page makes.

describe('C-22 a busy NovaGift account, funding from USDC', () => {
  it('C-22: after 260 payouts in the preceding minutes the first quote and the first prepare release one conversion, the first deposit prepare one payment, the project is funded once, and not one history page of the shared account is read', async () => {
    const w = usdcAcceptance({ at: Date.now() - 9 * MINUTE, paced: true });
    // Payouts two seconds apart: 260 of them in the nine minutes before the project is funded.
    const payouts = (count: number) => {
      for (let i = 0; i < count; i++) { w.wait(2 * SECOND); w.unrelated(w.distribution, '0.1000000'); }
    };
    payouts(260);
    // More than one page of that account's history: what a scan of it would have to get past.
    const page = await (await w.f.request('/accounts/' + w.distribution + '/transactions?order=desc&limit=200')).json();
    expect(page._embedded.records.length).toBe(200);
    w.reads();

    const quote = await w.quote('quote-key-0001');
    expect([quote.status, quote.body.error]).toEqual([201, undefined]);
    w.wait(3 * SECOND);
    const prepared = await w.prepare(quote.body.attempt.id, 'window-A-key');
    expect([prepared.status, prepared.body.error]).toEqual([200, undefined]);
    expect(w.decode(prepared.body.xdr).operations.map((op) => op.type)).toEqual(['pathPaymentStrictReceive']);
    expect(w.attempts()).toEqual([['CONVERSION', 'PREPARED']]);
    w.wait(5 * SECOND);
    expect(w.submit(prepared.body.xdr).record?.successful).toBe(true);
    expect((await w.confirm(quote.body.attempt.id, 'window-A-key')).body.attempt.state).toBe('CONVERTED');

    // The second approval, once the quote's look is 15 seconds ago: the first request releases the payment.
    w.wait(7 * SECOND);
    const deposit = await w.depositPrepare('window-A-key');
    expect([deposit.status, deposit.body.error]).toEqual([200, undefined]);
    const tx = w.decode(deposit.body.xdr);
    expect([tx.source, tx.memo.value?.toString(), tx.operations.length]).toEqual([w.owner, w.project.memo, 1]);
    expect(tx.operations[0]).toMatchObject({ type: 'payment', destination: w.distribution, amount: '6.0000000' });
    expect(w.attempts()).toEqual([['CONVERSION', 'VERIFIED'], ['DEPOSIT', 'PREPARED']]);

    // It lands, the page is closed, nobody reports the hash, and 260 more payouts leave the shared account.
    expect(w.submit(deposit.body.xdr).record?.successful).toBe(true);
    payouts(260);
    const checked = await w.check();
    expect([checked.status, checked.body.recorded]).toEqual([200, 1]);
    w.wait(16 * SECOND);
    const again = await w.depositPrepare('window-B-key');
    refused(again, 409, 'nothing_due');
    expect(again.body.recorded).toBe(0);
    expect([w.credited(), w.states()]).toEqual([[[XLM(6)], XLM(6)], ['COMPLETE']]);
    expect([await w.prices(), await w.submissions()]).toEqual([1, [1, 1]]);

    const asked = w.reads();
    const historyOf = (address: string) => asked.filter((path) => path.startsWith('/accounts/' + address + '/'));
    expect(historyOf(w.distribution)).toEqual([]);
    expect(historyOf(w.owner).length).toBeGreaterThan(0);
    expect(asked.filter((path) => path.startsWith('/transactions?') || path.startsWith('/payments'))).toEqual([]); // nor the whole ledger's
  }, 60_000);
});
