import { expect, test, type Page } from '@playwright/test';
import { STROOPS, setFault } from './support/fixture';
import { approve, askConversion, askPayment, card, closeOnceLanded, comeBack, converted, finish, funded, getQuote, noTransferByHand, notice, open, payButton, prompt, refusal, start, theOneAsking, walletAsks, type Case, type Window } from './support/kit';
import { convertedOnly, expectComplete, expectFacts, expectSheet, facts, fundedFromUsdc, fundedInXlm, releasesOf } from './support/money';

/**
 * V7 of the funding state table: one organizer, two windows (two devices, or two tabs of one browser), on each
 * route and across the two routes. At any moment at most one transaction that could be signed exists for the
 * event, and in the end the event has 6 or 9 XLM, never 12 or 18.
 *
 * What is counted at the end of every test is the whole of it (support/money.ts): transactions released, windows
 * that got one, wallets asked, submissions by the ledger's own counter, transactions in a ledger. A second window
 * that was refused shows as a count of one, not as a sentence on a page.
 *
 * With funding from USDC switched off, and after a restart: restarts-and-switch-off.spec.ts. That the database
 * itself refuses the second reservation, whatever the server does: deposit-attempt.db.test.ts and
 * studio-conversion.db.test.ts.
 *
 * Not shown here: a second quote made in the instant in which the first one is being reserved (one window presses
 * Convert between the other's last look at what is in the way and its look for a live quote). Only database
 * reads lie between the two, a few milliseconds; the one ledger read among them, the funding account's balance, is
 * shared by every request that waits for it (loadFloat, server/src/lib/funding.ts), so holding it holds both
 * windows. Hitting it from a browser is luck, and a test that passes by luck proves nothing: it belongs to the
 * PostgreSQL tests, with two clients.
 */

/** Any further device is refused by every route, and gets no transaction. */
async function nobodyElseGetsOne(c: Case, error: 'conversion_pending' | 'funding_in_progress', conversionId?: string): Promise<void> {
  const answers = await c.api.anotherDevice(c.projectId, BigInt(c.dueXlm) * STROOPS, c.who.issuer, conversionId);
  expect(answers.map((a) => [a.route, a.status, a.error, a.gotTransaction])).toEqual([
    ['deposits/prepare', 409, 'funding_in_progress', false],
    ['conversions/quote', 409, error, false],
    ...(conversionId ? [['conversions/<id>/prepare', 409, 'conversion_pending', false]] : []),
  ]);
}

/** The page's own Refresh button: what is on the card is read again, and nothing else of the page starts anew. */
const refresh = (page: Page): Promise<void> => page.getByRole('button', { name: 'Refresh', exact: true }).click();

/** Both windows hold the event's one live quote; the second is given the first's, with no second price request. */
async function sameQuote(c: Case, windows: Window[]): Promise<void> {
  for (const w of windows) await getQuote(w.page);
  expect((await facts(c)).priceRequests, 'two windows, one price request').toBe(1);
}

for (const [gifts, how] of [[2, 'device'], [3, 'tab']] as const) {
  test(`V7 at ${gifts * 3} XLM, USDC in both windows (${how === 'tab' ? 'two tabs' : 'two devices'}): both approvals pressed at the same moment in both`, async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const c = await start(browser, `v7-usdc-${gifts * 3}-${how}`, gifts);
    try {
      const both = [c.windows[0], await open(browser, c, how)];
      await sameQuote(c, both);
      await c.record.step('Convert in my wallet, double clicked in both', async () => {
        await Promise.all(both.map((w) => w.page.getByTestId('usdc-convert').dblclick()));
        const { asking, waiting } = await theOneAsking(both);
        await nobodyElseGetsOne(c, 'conversion_pending', (await asking.wire.releases())[0].conversionId!);
        await approve(asking.page);
        await expect(converted(asking.page)).toBeVisible({ timeout: 60_000 });
        await c.record.words('The window that was not asked', card(waiting[0].page));
        await comeBack(c, waiting[0]);
        await expect(converted(waiting[0].page), 'the other window learns of the conversion').toBeVisible({ timeout: 30_000 });
      });
      await c.record.step('the payment, double clicked in both', async () => {
        await Promise.all(both.map((w) => payButton(w.page).dblclick()));
        const { asking, waiting } = await theOneAsking(both);
        await nobodyElseGetsOne(c, 'funding_in_progress');
        await approve(asking.page);
        await funded(asking.page);
        await comeBack(c, waiting[0]);
        await funded(waiting[0].page);
      });
      await expectFacts(c, fundedFromUsdc(c), 'one conversion and one payment, each released to one window and handed over once');
      await expectComplete(c);
      await expectSheet(c, { funded: c.dueXlm, available: c.dueXlm });
    } finally {
      await finish(c);
    }
  });
}

for (const gifts of [2, 3] as const) {
  test(`V7 at ${gifts * 3} XLM: a conversion lands and its window is closed before it hears so; the other device, with the same quote on its screen, presses Convert: USDC is spent once`, async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const c = await start(browser, `v7-landed-unheard-${gifts * 3}`, gifts);
    const [a] = c.windows;
    try {
      const b = await open(browser, c, 'device');
      await sameQuote(c, [a, b]);
      await askConversion(a.page);
      const { landed } = await closeOnceLanded(a, c.rig);
      await approve(a.page).catch(() => {}); // the page may be gone before it can say that the prompt closed
      await landed;
      await b.page.getByTestId('usdc-convert').click();
      await expect(converted(b.page), 'the other device finds the conversion that landed').toBeVisible({ timeout: 90_000 });
      const elsewhere = await c.api.quoteElsewhere(c.projectId, BigInt(c.dueXlm) * STROOPS, c.who.issuer);
      expect(elsewhere, 'whoever asks for another quote is told of it').toEqual({ status: 409, error: 'conversion_awaiting_deposit' });
      await expectFacts(c, convertedOnly(c), 'one conversion; the other device was handed nothing and asked nothing');
      await askPayment(b.page);
      await approve(b.page);
      await funded(b.page);
      await expectFacts(c, fundedFromUsdc(c), 'and the event is funded from it, once');
      await expectComplete(c);
      await expectSheet(c, { funded: c.dueXlm, available: c.dueXlm });
    } finally {
      await finish(c);
    }
  });
}

test('V7 at 9 XLM, plain XLM on two devices: Fund with wallet pressed at the same moment on both', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'v7-xlm-9-device', 3);
  try {
    const both = [c.windows[0], await open(browser, c, 'device')];
    await Promise.all(both.map((w) => w.page.getByTestId('fund-with-wallet').dblclick()));
    const { asking, waiting } = await theOneAsking(both);
    await nobodyElseGetsOne(c, 'funding_in_progress');
    await approve(asking.page);
    await funded(asking.page);
    // The other device's press waited out the server's pace. It then hears that the event is paid, or is refused and
    // presses once more, not knowing. Either way it is told, not charged.
    const other = waiting[0].page;
    const knows = async () => (await other.getByTestId('funding-status').innerText()).trim() === 'Funded';
    await expect.poll(async () => (await knows()) || (await payButton(other).isEnabled()), { timeout: 45_000 }).toBe(true);
    if (!(await knows())) await payButton(other).click();
    await funded(other);
    await expectFacts(c, fundedInXlm(c), 'one payment of 9, never 18');
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});

test('V7 across the routes at 6 XLM: a conversion waits for its approval on one device; plain XLM pressed on the other gets nothing, then pays from the conversion', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'v7-conversion-then-xlm', 2);
  const [a] = c.windows;
  try {
    const b = await open(browser, c, 'device');
    await getQuote(a.page);
    await askConversion(a.page);
    await b.page.getByTestId('fund-with-wallet').click();
    await expect(b.page.getByTestId('funding-error')).toContainText('A conversion from USDC for this project is already in progress', { timeout: 45_000 });
    await expect(prompt(b.page)).toHaveCount(0);
    await c.record.words('Plain XLM pressed while a conversion waits', card(b.page));
    await nobodyElseGetsOne(c, 'conversion_pending', (await a.wire.releases())[0].conversionId!);
    await approve(a.page);
    await expect(converted(a.page)).toBeVisible({ timeout: 60_000 });

    // Converted: the event has one payment to make, whichever button asks for it. B is first.
    await payButton(b.page).click();
    await walletAsks(b.page, 'payment');
    await payButton(a.page).click();
    await expect(a.page.getByTestId('funding-error')).toContainText('already in progress', { timeout: 45_000 });
    await expect(prompt(a.page)).toHaveCount(0);
    await approve(b.page);
    await funded(b.page);
    // Not loaded again, which would take the sentence away anyway: the page's own Refresh.
    await refresh(a.page);
    await funded(a.page);
    await expect(a.page.getByTestId('funding-error'), 'A was refused; now that the event is funded it no longer says that a payment is in progress').toHaveCount(0);
    await expectFacts(c, fundedFromUsdc(c), '6 XLM once, never 12');
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('V7 across the routes at 9 XLM: plain XLM waits for its approval on one device; USDC pressed on the other gets no quote and asks for no price', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'v7-xlm-then-usdc', 3);
  const [a] = c.windows;
  try {
    const b = await open(browser, c, 'device');
    await askPayment(a.page);
    await b.page.getByTestId('funding-source-usdc').check();
    await b.page.getByTestId('usdc-get-quote').click();
    await expect(refusal(b.page)).toHaveAttribute('data-code', 'funding_in_progress', { timeout: 45_000 });
    await expect(b.page.getByTestId('usdc-quote')).toHaveCount(0);
    await c.record.words('USDC pressed while a payment waits', card(b.page));
    await nobodyElseGetsOne(c, 'funding_in_progress');
    await approve(a.page);
    await funded(a.page);
    await refresh(b.page);
    await funded(b.page);
    await expect(refusal(b.page), 'B was refused; now that the event is funded it no longer says that a payment is in progress').toHaveCount(0);
    await c.record.words('The refused window, once the event is funded', card(b.page));
    await expectFacts(c, fundedInXlm(c), '9 XLM once; no price request, no USDC spent');
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});

test('V7 across the routes at 6 XLM: a live quote on one device is over once the other is handed a payment; Convert then releases nothing', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'v7-quote-then-xlm', 2);
  const [a] = c.windows;
  try {
    const b = await open(browser, c, 'device');
    await getQuote(b.page);
    await askPayment(a.page);
    await expect(b.page.getByTestId('usdc-convert'), 'the quote on the other device still counts down').toBeEnabled();
    await b.page.getByTestId('usdc-convert').click();
    await expect(notice(b.page)).toHaveAttribute('data-code', 'not_prepared', { timeout: 45_000 });
    await expect(b.page.getByTestId('usdc-convert')).toHaveCount(0);
    // The other device's payment can still land: B is told of it, and not how to make another by hand.
    await expect(b.page.getByTestId('usdc-in-the-way')).toBeVisible({ timeout: 45_000 });
    await noTransferByHand(c, b.page);
    await c.record.words('Convert, after the other device was handed a payment', card(b.page));
    // Fund with wallet stays there, for the window whose payment it is: to this one it gives nothing. (First the page's own look ends, at the server's pace.)
    await expect(payButton(b.page)).toBeEnabled({ timeout: 45_000 });
    await noTransferByHand(c, b.page);
    await payButton(b.page).click();
    await expect(b.page.getByTestId('funding-error')).toContainText('already in progress', { timeout: 45_000 });
    await noTransferByHand(c, b.page);
    await expect(prompt(b.page)).toHaveCount(0);
    expect(new Set((await releasesOf(c)).map((r) => r.hash)).size, 'one transaction could be signed at this moment').toBe(1);
    await approve(a.page);
    await funded(a.page);
    await expectFacts(c, fundedInXlm(c, { priceRequests: 1 }), 'the one price request was the quote\'s; one payment, no conversion');
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('V7 across the routes at 9 XLM: Convert on one device and Fund with wallet on the other at the same moment: one of them, whichever, and 9 XLM once', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'v7-race-across', 3);
  const [a] = c.windows;
  try {
    const b = await open(browser, c, 'device');
    await getQuote(b.page);
    // The look before the quote is more than 15 seconds old: neither press waits for the server's pace, so it is a race.
    await b.page.waitForTimeout(16_000);
    await Promise.all([a.page.getByTestId('fund-with-wallet').click(), b.page.getByTestId('usdc-convert').click()]);
    const { asking } = await theOneAsking([a, b]);
    const won = asking === b ? 'the conversion' : 'the payment';
    c.record.note(`the race was won by ${won}`);
    await nobodyElseGetsOne(c, asking === b ? 'conversion_pending' : 'funding_in_progress');
    await approve(asking.page);
    if (asking === b) {
      await expect(converted(b.page)).toBeVisible({ timeout: 60_000 });
      await askPayment(b.page);
      await approve(b.page);
    }
    await funded(asking.page);
    await expectFacts(c, asking === b ? fundedFromUsdc(c) : fundedInXlm(c, { priceRequests: 1 }), `${won} won; 9 XLM once, never 18`);
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});

test('V7 at 6 XLM with a slow ledger: a conversion that is answered with a timeout, and a payment whose answer is lost, are each followed to their end; nothing is prepared beside them', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'v7-slow-ledger', 2);
  const [a] = c.windows;
  try {
    const b = await open(browser, c, 'device');
    await getQuote(a.page);
    await askConversion(a.page);
    await setFault(c.rig, 'hold'); // taken by the ledger, answered 504, and in a ledger five seconds later
    await approve(a.page);
    await expect.poll(() => a.wire.handed.length, { message: 'handed over', timeout: 15_000 }).toBe(1);
    await nobodyElseGetsOne(c, 'conversion_pending');
    await b.page.getByTestId('fund-with-wallet').click();
    await expect(converted(a.page), 'found on the ledger, though its submission was never answered').toBeVisible({ timeout: 60_000 });

    // B was told to wait, or found the conversion landed and now holds the one payment: either way there is one.
    await expect.poll(async () => (await prompt(b.page).count()) > 0 || (await payButton(b.page).isEnabled()), { timeout: 45_000 }).toBe(true);
    if ((await prompt(b.page).count()) === 0) await askPayment(b.page);
    await setFault(c.rig, 'apply-then-drop'); // in a ledger, and the connection closed without an answer
    await approve(b.page);
    await funded(b.page);
    const now = await facts(c);
    // A browser may send a request again when its connection was closed unanswered: the same transaction, twice handed over, once in a ledger.
    expect(now.handedOver.payments).toBeGreaterThanOrEqual(1);
    expect(now).toEqual(fundedFromUsdc(c, { handedOver: { payments: now.handedOver.payments } }));
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});
