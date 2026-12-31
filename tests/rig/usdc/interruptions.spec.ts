import { expect, test, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { moveClockPast } from '../support/clock';
import { setMarket } from './support/fixture';
import { anotherEvent, approve, askConversion, askPayment, card, closeOnceLanded, convert, converted, decline, finish, funded, getQuote, noTransferByHand, notice, open, pay, payButton, pressForQuote, prompt, refusal, start, transferByHandShown, walletAsks, type Case } from './support/kit';
import { conversionOf, convertedOnly, expectComplete, expectFacts, expectSheet, facts, fundedFromUsdc, fundedInXlm, moneyCheck, nothing, releasesOf, xlmDown } from './support/money';

/**
 * What comes between an organizer and a funded event: a wallet that says no, a quote that runs out, an event that
 * is changed or ended while the wallet is open, a page that is closed or loaded again. The rule for all of them:
 * an approval that no longer stands is not sent, one that landed is found and counted once, and the money never
 * depends on a page having stayed open.
 *
 * Rig: quotes of 40 seconds (tests/rig/usdc/run.mjs).
 */

/** One conversion was released and asked about, and nothing of it left the wallet. */
const onlyAsked = nothing({ released: { conversions: 1 }, asked: { conversions: 1 }, priceRequests: 1 });
/** Converted; the payment was released and asked about, and nothing of it left the wallet. */
const paymentOnlyAsked = (c: Case) => convertedOnly(c, { released: { payments: 1 }, asked: { payments: 1 } });

/** Approve is pressed on terms that no longer hold. The page says that the conversion was not sent, and why. */
async function approvedTooLate(page: Page, code: RegExp): Promise<void> {
  await approve(page);
  await expect(refusal(page)).toHaveAttribute('data-code', code, { timeout: 30_000 });
  await expect(refusal(page)).toContainText('was not sent to Stellar');
  await page.waitForTimeout(2_500); // a submission that came late would show in the counts that follow
}

test('approval 1 declined, then approval 2 declined, each asked for again: the same two transactions, one conversion, one payment; a rename in between changes nothing', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'declined-twice', 2);
  const { page } = c;
  try {
    await transferByHandShown(c, page);
    await getQuote(page);
    await askConversion(page);
    await noTransferByHand(c, page); // prepared: the wallet is open
    await decline(page);
    await expect(notice(page)).toHaveAttribute('data-code', 'declined', { timeout: 30_000 });
    await expect(page.getByTestId('usdc-checking')).toBeVisible();
    await noTransferByHand(c, page); // being checked
    await c.record.words('Approval 1 declined', card(page));
    await expectFacts(c, onlyAsked, 'declined: nothing left the wallet');
    // A new name is not a change of the money or the schedule: the conversion stays good.
    expect((await c.api.raw('PATCH', `/api/qr/projects/${c.projectId}`, { name: 'Volunteer Night, renamed' })).status).toBe(200);
    await page.getByTestId('usdc-ask-again').click();
    await walletAsks(page, 'conversion');
    await approve(page);
    await expect(converted(page)).toBeVisible({ timeout: 60_000 });

    await askPayment(page);
    await noTransferByHand(c, page);
    await decline(page);
    await expect(card(page)).toContainText('You declined the payment in your wallet, so nothing was sent.', { timeout: 30_000 });
    await c.record.words('Approval 2 declined', card(page));
    await expectFacts(c, convertedOnly(c, { released: { payments: 1 }, asked: { conversions: 2, payments: 1 } }), 'declined: the event has nothing, the XLM is in the wallet');
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c, { asked: { conversions: 2, payments: 2 } }), 'asked four times, for two transactions');
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('approval 1 declined and left: its time runs out on the ledger, both ways of paying are offered again, and plain XLM funds the event once', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'declined-and-left', 3);
  const { page } = c;
  try {
    await getQuote(page);
    await askConversion(page);
    await decline(page);
    // Another device opens the event meanwhile: it is told as little about a transfer by hand as the one that declined.
    const other = await open(browser, c, 'device');
    await expect(other.page.getByTestId('usdc-checking')).toBeVisible({ timeout: 30_000 });
    await noTransferByHand(c, other.page);
    await expect(notice(page)).toHaveAttribute('data-code', 'expired', { timeout: 120_000 });
    expect((await conversionOf(c)).state).toBe('EXPIRED');
    await transferByHandShown(c, page); // proven over: nothing of it can land any more
    await page.getByTestId('funding-source-xlm').check();
    await pay(page);
    await expectFacts(c, fundedInXlm(c, { released: { conversions: 1 }, asked: { conversions: 1 }, priceRequests: 1 }), 'the payment was released only after the conversion was proven over');
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});

test('plain XLM declined and the page loaded again: Check again brings back the choice of USDC once the payment\'s time is over and not before, the wallet is not asked, and the event is funded once from USDC', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'declined-xlm-then-usdc', 2);
  const { page } = c;
  const choice = page.getByTestId('funding-source-usdc');
  const checkAgain = page.getByRole('button', { name: 'Check again' });
  const onlyPaymentAsked = nothing({ released: { payments: 1 }, asked: { payments: 1 } });
  try {
    await askPayment(page);
    await decline(page);
    const [{ validUntilMs }] = await releasesOf(c);
    await page.reload();
    await expect(card(page)).toBeVisible({ timeout: 30_000 });
    // The payment could still be signed and land: no other way of paying is offered beside it, also when asked.
    await expect(checkAgain).toBeVisible({ timeout: 30_000 });
    await expect(choice).toHaveCount(0);
    await noTransferByHand(c, page);
    await c.record.words('Declined, then loaded again', card(page));
    await checkAgain.click();
    await expect(checkAgain).toBeEnabled({ timeout: 45_000 });
    await c.record.words('Declined, loaded again, checked before its time was over', card(page));
    await page.waitForTimeout(Math.max(0, validUntilMs - 5_000 - Date.now()));
    await expect(choice, 'five seconds before its time is over').toHaveCount(0);
    await noTransferByHand(c, page);

    // Over, and a ledger has closed since (every five seconds): one press, and USDC can be chosen.
    await page.waitForTimeout(Math.max(0, validUntilMs + 12_000 - Date.now()));
    await checkAgain.click();
    await expect(choice).toBeVisible({ timeout: 45_000 });
    await transferByHandShown(c, page);
    await c.record.words('The choice is back', card(page));
    await expectFacts(c, onlyPaymentAsked, 'the wallet was asked for the declined payment and for nothing since');

    await getQuote(page);
    await askConversion(page);
    await approve(page);
    await expect(converted(page)).toBeVisible({ timeout: 60_000 });
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c, { released: { payments: 2 }, asked: { payments: 2 } }), 'the declined payment never left; one conversion and one payment did');
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('the quote runs out while the wallet is open: the approval is thrown away', async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const c = await start(browser, 'quote-expired-prompt-open', 3);
  try {
    await getQuote(c.page);
    await askConversion(c.page);
    const { expiresAt, validUntil } = (await c.api.funding(c.projectId)).conversion!.attempt!;
    // Business time passes the quote. The transaction's own limit is ledger time and still ahead, so only NovaGift stops it.
    moveClockPast(c.rig, new Date(expiresAt), 30_000);
    await expect.poll(async () => Date.parse((await c.api.funding(c.projectId)).conversion!.serverNow), { timeout: 10_000 }).toBeGreaterThan(Date.parse(expiresAt));
    expect(Date.parse(validUntil!) - Date.now(), 'the ledger would still take it').toBeGreaterThan(5_000);
    await approvedTooLate(c.page, /^(quote_expired|too_late)$/);
    await c.record.words('The quote ran out while the wallet was open', card(c.page));
    await expectFacts(c, onlyAsked, 'signed, and nothing handed to the ledger');
    await moneyCheck(c);
  } finally {
    await finish(c);
  }
});

test('the event is edited while the wallet asks about the conversion (another split, the same 6 XLM): the approval is thrown away', async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const c = await start(browser, 'edited-conversion-open', 2);
  try {
    await getQuote(c.page);
    await askConversion(c.page);
    await c.api.editGifts(c.event, 3, 2);
    expect((await c.api.funding(c.projectId)).shortfallAtomic, 'the total is the same').toBe('60000000');
    await approvedTooLate(c.page, /^funding_changed$/);
    await expectFacts(c, onlyAsked, 'signed for an event that is no longer the same one, and not sent');
    await moneyCheck(c);
  } finally {
    await finish(c);
  }
});

test('the event is edited while the wallet asks about the payment (6 XLM become 9): the payment is not sent, and the converted XLM stays in the wallet', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'edited-payment-open', 2);
  try {
    await convert(c.page);
    await askPayment(c.page);
    await c.api.editGifts(c.event, 3, 3);
    await approve(c.page);
    await expect(c.page.getByTestId('funding-error')).toContainText('is now 9 XLM, so the payment you just approved was not sent', { timeout: 30_000 });
    await c.page.waitForTimeout(2_500);
    await expectFacts(c, paymentOnlyAsked(c), 'nothing reached the event');
    await moneyCheck(c);
  } finally {
    await finish(c);
  }
});

test('the event is ended while the wallet asks about the conversion: the approval is thrown away', async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const c = await start(browser, 'ended-conversion-open', 3);
  try {
    await getQuote(c.page);
    await askConversion(c.page);
    await c.api.end(c.projectId);
    await approvedTooLate(c.page, /^event_ended$/);
    await expectFacts(c, onlyAsked, 'nothing converted for an ended event');
    await moneyCheck(c);
  } finally {
    await finish(c);
  }
});

for (const route of ['USDC', 'XLM'] as const) {
  test(`the event is ended while the wallet asks about the payment (${route === 'USDC' ? 'after a conversion' : 'plain XLM'}): the payment is not sent`, async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const c = await start(browser, `ended-payment-open-${route.toLowerCase()}`, 2);
    try {
      if (route === 'USDC') await convert(c.page);
      await askPayment(c.page);
      await c.api.end(c.projectId);
      await approve(c.page);
      await expect(c.page.getByTestId('funding-error')).toContainText('has ended, so the payment you just approved was not sent', { timeout: 30_000 });
      await c.page.waitForTimeout(2_500);
      await expectFacts(c, route === 'USDC' ? paymentOnlyAsked(c) : nothing({ released: { payments: 1 }, asked: { payments: 1 } }), 'nothing reached the ended event');
      await moneyCheck(c);
    } finally {
      await finish(c);
    }
  });
}

test('each approval lands and its page is closed before it hears so: the next device finds the conversion, the one after it finds the payment, once, and the conversion is complete', async ({ browser }) => {
  test.setTimeout(7 * 60_000);
  const c = await start(browser, 'closed-after-landing', 3);
  try {
    await getQuote(c.page);
    await askConversion(c.page);
    const first = await closeOnceLanded(c.windows[0], c.rig);
    await approve(c.page).catch(() => {}); // the page may be gone before it can say that the prompt closed
    await first.landed;

    const second = await open(browser, c, 'device');
    await expect(converted(second.page), 'the conversion is found on the ledger').toBeVisible({ timeout: 60_000 });
    await expectFacts(c, convertedOnly(c), 'one conversion, and no second one was needed');
    await askPayment(second.page);
    const again = await closeOnceLanded(second, c.rig);
    await approve(second.page).catch(() => {});
    await again.landed;
    expect((await c.api.funding(c.projectId)).fundedAtomic, 'landed, and nobody has told NovaGift').toBe('0');
    const payment = (await releasesOf(c)).find((r) => r.is === 'payment')!;
    await moneyCheck(c, [{ kind: 'uncounted-deposit', hash: payment.hash }]);

    const third = await open(browser, c, 'device');
    await expect(third.page.getByTestId('usdc-checking-deposit')).toBeVisible({ timeout: 30_000 });
    await noTransferByHand(c, third.page); // the 9 XLM have landed, and this page does not know it
    await third.page.getByTestId('usdc-check-again').click();
    await funded(third.page);
    await expectFacts(c, fundedFromUsdc(c), 'found once: 9 XLM, never 18');
    await expectComplete(c);
    expect((await c.api.recordDeposit(c.projectId, payment.hash)).body.alreadyRecorded).toBe(true);
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});

test('the page is loaded again while the wallet asks, and again between the approvals: nothing is signed by it, the same conversion is asked for, and Resume funding pays once', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'reloaded', 2);
  const { page } = c;
  try {
    await getQuote(page);
    await askConversion(page);
    await page.reload();
    await expect(page.getByTestId('usdc-checking')).toBeVisible({ timeout: 30_000 });
    await expect(prompt(page)).toHaveCount(0);
    await expectFacts(c, onlyAsked, 'a reload signs nothing');
    await page.getByTestId('usdc-ask-again').click();
    await walletAsks(page, 'conversion');
    await approve(page);
    await expect(converted(page)).toBeVisible({ timeout: 60_000 });

    await page.reload();
    await expect(page.getByTestId('usdc-resume')).toBeVisible({ timeout: 30_000 });
    await expect(payButton(page)).toHaveText('Resume funding');
    await c.record.words('On return: Resume funding', card(page));
    await expectFacts(c, convertedOnly(c, { asked: { conversions: 2 } }), 'opening the event again asked for nothing');
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c, { asked: { conversions: 2 } }), 'one quote, one conversion, one payment');
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('the price moves above the approved maximum before the conversion lands: it fails on the ledger, no USDC is spent, and plain XLM then funds the event once', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'above-the-maximum', 2);
  const { page } = c;
  try {
    await getQuote(page);
    await askConversion(page);
    await setMarket(c.rig, { usdcPerXlm: '0.21' });
    await approve(page);
    await expect(notice(page)).toHaveAttribute('data-code', 'op_over_source_max', { timeout: 60_000 });
    await expect(notice(page)).toContainText('No USDC was spent.');
    expect((await conversionOf(c)).state).toBe('FAILED');
    const failed = nothing({ released: { conversions: 1 }, asked: { conversions: 1 }, handedOver: { conversions: 1 }, onLedger: { failed: 1 }, priceRequests: 1, spent: { xlm: xlmDown(0, 1) } });
    await expectFacts(c, failed, 'one network fee, and nothing else');
    await page.getByTestId('funding-source-xlm').check();
    await pay(page);
    await expectFacts(c, fundedInXlm(c, { released: { conversions: 1 }, asked: { conversions: 1 }, handedOver: { conversions: 1 }, onLedger: { failed: 1 }, priceRequests: 1, spent: { xlm: xlmDown(6, 2) } }), '6 XLM once, two fees');
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('a conversion that failed on the ledger, then a new quote: the second conversion funds the event once', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'quote-after-a-failure', 3);
  const { page } = c;
  try {
    await getQuote(page);
    await askConversion(page);
    await setMarket(c.rig, { usdcPerXlm: '0.21' });
    await approve(page);
    await expect(notice(page)).toHaveAttribute('data-code', 'op_over_source_max', { timeout: 60_000 });
    await setMarket(c.rig, { usdcPerXlm: '0.2' });
    const { status } = await pressForQuote(page);
    expect(status, 'the new quote').toBe(201);
    await askConversion(page);
    await approve(page);
    await expect(converted(page)).toBeVisible({ timeout: 60_000 });
    await pay(page);
    const want = fundedFromUsdc(c, { released: { conversions: 2 }, asked: { conversions: 2 }, handedOver: { conversions: 2 }, onLedger: { failed: 1 }, priceRequests: 2, spent: { xlm: xlmDown(0, 3) } });
    await expectFacts(c, want, 'one failed and one good conversion, one payment, three fees');
    await expectComplete(c, 9, 2);
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});

// One live quote for a wallet (StudioConversion_quoted_wallet): while it lives it is in the way of the wallet's other
// events, which are told so and shown where. It lives for its own seconds and no longer: nobody has to open its event
// again, and nothing is reserved by it. (The server's own test: "an abandoned quote of one project".)
for (const how of ['left behind', 'left behind, and its event ended'] as const) {
  test(`a quote for one event is ${how}: the same organizer's other event waits until it has run out, and is then funded once`, async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const name = how.includes('ended') ? 'quote-ended' : 'quote-left';
    const quoted = await start(browser, name, 2);
    const other = await anotherEvent(browser, quoted, `${name}-other-event`, 3);
    try {
      const { expiresAt } = await pressForQuote(quoted.page);
      if (how.includes('ended')) await quoted.api.end(quoted.projectId);
      await quoted.windows[0].context.close(); // nobody opens the first event again

      const early = await pressForQuote(other.page);
      expect([early.status, early.error, early.otherProjectId === quoted.projectId], 'refused, and told which event it is').toEqual([409, 'conversion_pending', true]);
      expect(early.quoteExpiresAt, 'and until when').toBe(expiresAt);
      // Only a price stands there: the page says so, and when to ask here. Nothing is said to be checked or to be finished.
      await expect(refusal(other.page)).toContainText('A quote for another event of this wallet is still open');
      await expect(refusal(other.page)).toContainText('nothing was converted with it');
      await expect(refusal(other.page)).not.toContainText(/being checked|Finish/);
      const said = Number(/in about (\d+) seconds?/.exec(await refusal(other.page).innerText())?.[1]);
      const left = (Date.parse(expiresAt!) - Date.now()) / 1000;
      expect(Math.abs(said - left), `the page says ${said} seconds, ${left.toFixed(1)} are left`).toBeLessThanOrEqual(5);
      await expect(other.page.getByTestId('usdc-other-event')).toHaveAttribute('href', new RegExp(`/studio/projects/${quoted.projectId}`));
      await other.record.words('Another event has a live quote', card(other.page));
      await expectFacts(other, nothing({ priceRequests: 1 }), 'the one price request is the first event\'s; nothing was started for this one');

      await other.page.waitForTimeout(Math.max(0, Date.parse(expiresAt!) - Date.now() + 500));
      expect((await pressForQuote(other.page)).status, 'the first quote has run out by itself').toBe(201);
      await askConversion(other.page);
      await approve(other.page);
      await expect(converted(other.page)).toBeVisible({ timeout: 60_000 });
      await pay(other.page);
      await expectFacts(other, fundedFromUsdc(other, { priceRequests: 2 }), 'one price for each event; one conversion and one payment, for the second');
      await expectComplete(other);
      expect((await quoted.api.funding(quoted.projectId)).fundedAtomic, 'the first event has nothing').toBe('0');
      await expectSheet(other, { funded: 9, available: 9 });
    } finally {
      await finish(quoted);
      await finish(other);
    }
  });
}

test('the wallet moves to another account while it asks: it closes without signing, nothing is sent, and the page shows nothing of the event', async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const c = await start(browser, 'account-moved', 2);
  const { page } = c;
  try {
    await getQuote(page);
    await askConversion(page);
    await page.evaluate((secret) => {
      localStorage.setItem('novagift_dev_wallet_secret_2', secret);
      localStorage.setItem('novagift_dev_wallet_account', '2');
    }, Keypair.random().secret());
    await expect(prompt(page), 'nobody pressed anything').toHaveCount(0, { timeout: 15_000 });
    // The tab follows the wallet: it is the other account's now, and to that account the event does not exist.
    await expect(page.getByTestId('project-forbidden')).toBeVisible({ timeout: 30_000 });
    for (const of of [c.books.memo, 'Volunteer Night', c.books.distribution]) await expect(page.getByText(of), 'nothing of the event stays on the page').toHaveCount(0);
    await expect(card(page)).toHaveCount(0);
    await page.waitForTimeout(2_500);
    const now = await facts(c);
    expect(now).toEqual(onlyAsked);
    await moneyCheck(c);
  } finally {
    await finish(c);
  }
});
