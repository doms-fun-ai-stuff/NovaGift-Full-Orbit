import { expect, test } from '@playwright/test';
import { balance, xlm } from '../support/ledger';
import { FEE, TX_PAGE, manyTransactions, payFromOutside, stranger } from './support/fixture';
import { approve, askConversion, askPayment, card, comeBack, convert, finish, funded, getQuote, notice, pay, pressForQuote, prompt, PROMPT_TIMEOUT, refusal, start, type Case } from './support/kit';
import { declareUnmatched, expectComplete, expectFacts, expectSheet, facts, fundedFromUsdc, fundedInXlm, moneyCheck, nothing, usdcDown, whole, xlmDown } from './support/money';

/**
 * V6 of the funding state table, and every payment NovaGift learns of late: the organizer pays from another wallet
 * app while the event's page is open, and the page does not know. Whatever they press next, the server looks at
 * the ledger first. The payment is credited once, no price is asked for, and no wallet is asked to pay it again.
 */

/** The payment is on the ledger, and NovaGift has counted nothing yet. The money check names it as a deposit to be found. */
async function landedUncounted(c: Case, hash: string): Promise<void> {
  expect((await c.api.funding(c.projectId)).fundedAtomic, 'on the ledger, not counted').toBe('0');
  await moneyCheck(c, [{ kind: 'uncounted-deposit', hash }]);
}

test('V6 at 9 XLM: 12 XLM from outside the app are found by the press for a quote: credited once, no price request, 3 XLM excess that only Sam\'s refund returns', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'v6-12-for-9', 3);
  const { page } = c;
  try {
    const hash = await payFromOutside(c.rig, c.who.host, c.books.distribution, 12, c.books.memo);
    await landedUncounted(c, hash);
    expect(await pressForQuote(page), 'the quote is refused and says what it recorded').toEqual({ status: 409, error: 'nothing_due', recorded: 1 });
    await funded(page);
    await expect(notice(page)).toHaveAttribute('data-code', 'found_earlier');
    await c.record.words('A press for a quote found a payment', card(page));
    const paid = nothing({ onLedger: { payments: 1 }, event: { gained: whole(12), funded: whole(12), excess: whole(3), deposits: 1 }, spent: { xlm: xlmDown(12, 1) } });
    await expectFacts(c, paid, 'one payment of 12, credited once; nothing priced, released or asked for');
    expect((await c.api.recordDeposit(c.projectId, hash)).body.alreadyRecorded, 'its hash credits nothing more').toBe(true);
    await expectSheet(c, { funded: 12, available: 9, excess: 3 });

    const early = await c.api.refund(c.projectId);
    expect([early.status, early.body.error], 'nothing comes back by itself, or before the end').toEqual([409, 'project_still_active']);
    await c.api.end(c.projectId);
    await comeBack(c, c.windows[0]);
    await page.getByTestId('refund-unspent').click();
    await page.getByTestId('refund-confirm').click();
    await expect.poll(() => balance(c.rig, c.who.host.publicKey()), { timeout: 60_000 }).toBe(c.books.opening.host.xlm - FEE);
    await expect(page.getByTestId('refund-status')).toHaveAttribute('data-status', 'confirmed', { timeout: 60_000 });
    await expectSheet(c, { funded: 12, refunded: 12 });
  } finally {
    await finish(c);
  }
});

test('V6 at 6 XLM: 8 XLM from outside the app are found by Fund with wallet: the wallet is not asked, 2 XLM excess', async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const c = await start(browser, 'v6-8-for-6', 2);
  try {
    const hash = await payFromOutside(c.rig, c.who.host, c.books.distribution, 8, c.books.memo);
    await landedUncounted(c, hash);
    await c.page.getByTestId('fund-with-wallet').click();
    await funded(c.page);
    await expect(prompt(c.page)).toHaveCount(0);
    await expectFacts(c, nothing({ onLedger: { payments: 1 }, event: { gained: whole(8), funded: whole(8), excess: whole(2), deposits: 1 }, spent: { xlm: xlmDown(8, 1) } }), 'one payment of 8, credited once; no wallet asked');
    await expectSheet(c, { funded: 8, available: 6, excess: 2 });
  } finally {
    await finish(c);
  }
});

test('an uncounted 2 XLM before a quote for 6: recorded once, no price request; the next quote is for 4, and the event ends at exactly 6', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'partial-before-quote', 2);
  const { page } = c;
  try {
    const hash = await payFromOutside(c.rig, c.who.host, c.books.distribution, 2, c.books.memo);
    await landedUncounted(c, hash);
    expect(await pressForQuote(page)).toEqual({ status: 409, error: 'funding_changed', recorded: 1 });
    await expect(refusal(page)).toContainText('4 XLM is still due');
    await expect(page.getByTestId('funding-amount-due')).toHaveText('4 XLM');
    const found = nothing({ onLedger: { payments: 1 }, event: { gained: whole(2), funded: whole(2), deposits: 1 }, spent: { xlm: xlmDown(2, 1) } });
    await expectFacts(c, found, 'counted once, and no price asked for an amount that is no longer due');

    await getQuote(page);
    await expect(page.getByTestId('usdc-receive')).toContainText('4 XLM');
    await expect(page.getByTestId('usdc-max')).toContainText('0.8040000 USDC');
    await askConversion(page);
    await approve(page);
    await expect(page.getByTestId('usdc-converted')).toBeVisible({ timeout: 60_000 });
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c, { onLedger: { payments: 2 }, event: { deposits: 2 }, spent: { xlm: xlmDown(2, 3), usdc: usdcDown(4) } }), '2 from outside and 4 from USDC: 6, never 8');
    await expectComplete(c, 4);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('3 XLM from outside land between the two approvals of 9: Fund event finds them first, asks for 6, and the other 3 stay in Sam\'s wallet', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'between-approvals', 3);
  const { page } = c;
  try {
    await convert(page);
    await payFromOutside(c.rig, c.who.host, c.books.distribution, 3, c.books.memo);
    await page.getByTestId('usdc-fund-event').click();
    await expect(page.getByTestId('funding-error')).toContainText('6 XLM is still due', { timeout: PROMPT_TIMEOUT });
    await c.record.words('Fund event found a payment', card(page));
    const now = await facts(c);
    expect([now.asked, now.released, now.event], 'the wallet was not asked for 9; the 3 are counted').toEqual([
      { conversions: 1, payments: 0 }, { conversions: 1, payments: 0, unreadable: 0 }, { gained: whole(3), funded: whole(3), excess: whole(0), deposits: 1 },
    ]);
    await askPayment(page);
    await expect(prompt(page)).toContainText('Pay 6 XLM to');
    await approve(page);
    await funded(page);
    await expectFacts(c, fundedFromUsdc(c, { onLedger: { payments: 2 }, event: { deposits: 2 }, spent: { xlm: xlmDown(0, 3) } }), '3 and 6: 9 XLM, never 12');
    await expectComplete(c, 6);
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});

// More than one page of the organizer's history (200) lies between the payment and the look. A history longer than
// one request reads (2,000) is the server's own test, not one for a browser: studio-conversion.test.ts, "after
// 1,000 later transactions of the owner the deposit is still prepared; after 2,500 the look reads on across
// requests", and "an incomplete or unreachable history costs zero price requests".
const LATER = TX_PAGE + 5;

test(`a payment for 6 XLM, then ${LATER} later transactions of the same wallet: the look before a quote still finds it, once, and asks for no price`, async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'long-history-before-quote', 2);
  try {
    const hash = await payFromOutside(c.rig, c.who.host, c.books.distribution, 6, c.books.memo);
    c.record.note(`${LATER} later transactions took ${(await manyTransactions(c.rig, c.who.host, LATER)).seconds} s`);
    await landedUncounted(c, hash);
    // An unfinished reading may refuse the first press (history_incomplete): it must then ask for no price either.
    let answer = await pressForQuote(c.page);
    for (let press = 1; answer.error === 'history_incomplete' && press < 5; press += 1) answer = await pressForQuote(c.page);
    expect(answer).toEqual({ status: 409, error: 'nothing_due', recorded: 1 });
    await funded(c.page);
    // The later transactions are Sam's own: one stroop and one fee each.
    const want = nothing({ onLedger: { payments: 1 }, event: { gained: whole(6), funded: whole(6), deposits: 1 }, spent: { xlm: xlmDown(6, 1 + LATER, BigInt(LATER)) } });
    await expectFacts(c, want, 'one payment, credited once; no price, no wallet');
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test(`a conversion of 9 XLM, then ${LATER} later transactions, then Resume funding: the payment is still prepared, and the event funded once`, async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'long-history-after-conversion', 3);
  const { page } = c;
  try {
    await convert(page);
    await page.getByTestId('usdc-finish-later').click();
    await manyTransactions(c.rig, c.who.host, LATER);
    await comeBack(c, c.windows[0]);
    await expect(page.getByTestId('usdc-resume')).toBeVisible({ timeout: 30_000 });
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c, { spent: { xlm: xlmDown(0, 2 + LATER, BigInt(LATER)) } }), 'one conversion, one payment');
    await expectComplete(c);
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});

// Last in this file: from here on this rig's funding account holds money that belongs to no event.
test('V6: a payment with no memo, and one under the memo from another wallet, are never credited, are named by the money check, and change nothing for the event', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'v6-strays', 2);
  const { page } = c;
  try {
    const noMemo = await payFromOutside(c.rig, c.who.host, c.books.distribution, 5);
    const otherWallet = await payFromOutside(c.rig, await stranger(c.rig), c.books.distribution, 2, c.books.memo);
    declareUnmatched([{ kind: 'stray', hash: noMemo }, { kind: 'refused-deposit', hash: otherWallet }]);
    await page.getByTestId('deposit-scan').click();
    await expect(page.getByTestId('funding-error')).toContainText('arrived from a different wallet', { timeout: 30_000 });
    for (const hash of [noMemo, otherWallet]) expect((await c.api.recordDeposit(c.projectId, hash)).status, 'refused by its hash too').toBe(422);
    expect((await c.api.funding(c.projectId)).fundedAtomic).toBe('0');

    await pay(page);
    // 5 and 2 are in NovaGift's account, credited to nobody; the event has its own 6 and no more.
    await expectFacts(c, fundedInXlm(c, { onLedger: { payments: 2 }, event: { gained: whole(13) }, spent: { xlm: xlmDown(11, 2) } }), 'the event is funded by its own payment only');
    await expectSheet(c, { funded: 6, available: 6 });
    await c.api.end(c.projectId);
    const refund = await c.api.refund(c.projectId);
    expect(refund.body.refundAtomic, 'and the strays are not returned through it').toBe(String(xlm(6)));
    await expect.poll(async () => (await c.api.payouts(c.projectId)).map((p) => p.status), { timeout: 60_000 }).toEqual(['confirmed']);
    await expectSheet(c, { funded: 6, refunded: 6 });
  } finally {
    await finish(c);
  }
});
