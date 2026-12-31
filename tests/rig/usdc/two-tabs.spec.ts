import { expect, test, type Page } from '@playwright/test';
import { approve, askConversion, askPayment, card, converted, decline, finish, finishedHere, funded, getQuote, holdAnswer, notice, onlyFundedIsSaid, open, pay, payButton, prompt, refusal, start, walletAsks, type Held, type Window } from './support/kit';
import { convertedOnly, expectComplete, expectFacts, expectSheet, fundedFromUsdc } from './support/money';

/**
 * One conversion in two tabs of one browser, and Ask my wallet again in the second.
 *
 * Why these tests exist. In the prototype the page asked the server by itself what became of a conversion, and while
 * that question had no answer a press on Ask my wallet again was thrown away without a word: the button could be
 * pressed, no wallet opened, nothing was said (its test "two tabs, one prompt each for the same conversion" failed now
 * and then for that reason). So the answer to the page's own question is kept back here while the button is pressed.
 * Every press has to be answered, by the wallet or by a sentence.
 *
 * There is one moment more: after a decline the first tab still asks the server what became of the conversion and keeps
 * the browser's payment lock until it is answered. A press in the other tab is refused in that moment, with a sentence
 * (known: the sentence stays until the next press). The other tests press once the first tab is finished.
 *
 * Whose wallet may be asked is another matter, and differs from the prototype on purpose: the server hands a
 * transaction only to the window that prepared it. A second tab is told so. Only a
 * tab made by duplicating the first has the first one's key and may take over from it, one tab at a time.
 */

const askAgain = (page: Page) => page.getByTestId('usdc-ask-again');
/** Said at once: well before the page's own question can have been answered (it is kept back). */
const AT_ONCE = { timeout: 10_000 };

/** The page's own question is with the server and has no answer yet; the button can be pressed all the same, and is. */
async function pressWhileUnanswered(w: Window, check: Held): Promise<void> {
  await check.answered;
  await expect(askAgain(w.page)).toBeEnabled();
  expect(w.wire.requests.filter((r) => r.path.endsWith('/confirm')).at(-1)?.status, 'the page has not heard yet').toBeNull();
  await askAgain(w.page).click();
}
/** This browser's other tab has its wallet open: said here, and no second one is opened. */
async function toldOtherTabIsAsking(page: Page): Promise<void> {
  await expect(refusal(page)).toHaveAttribute('data-code', 'payment_busy', AT_ONCE);
  await expect(refusal(page)).toContainText('is in progress in another tab or window of this browser, so your wallet was not asked here');
  await expect(prompt(page)).toHaveCount(0);
}
/** Prepared in another window: said once, and the button that cannot help is taken away. */
async function toldItIsAnotherWindows(page: Page): Promise<void> {
  await expect(refusal(page)).toHaveAttribute('data-code', 'conversion_pending', AT_ONCE);
  await expect(refusal(page)).toContainText('This conversion was prepared in another window');
  await expect(refusal(page)).toContainText('NovaGift keeps checking Stellar for it.');
  await expect(prompt(page)).toHaveCount(0);
  await expect(askAgain(page)).toHaveCount(0);
}

test('Ask my wallet again is pressed while the page\'s own question to the server has no answer: every press is answered at once, in both tabs; one conversion, one payment', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'two-tabs-unanswered', 2);
  const [a] = c.windows;
  try {
    await getQuote(a.page);
    await askConversion(a.page);
    let check!: Held;
    const b = await open(browser, c, 'tab', { before: async (page) => void (check = await holdAnswer(page, 'conversion/confirm')) });
    await c.record.step('the first tab\'s wallet is open: the second tab is told so', async () => {
      await expect(b.page.getByTestId('usdc-checking')).toBeVisible({ timeout: 30_000 });
      await expect(b.page.getByTestId('funding-source-usdc'), 'no second quote is offered').toHaveCount(0);
      await pressWhileUnanswered(b, check);
      await toldOtherTabIsAsking(b.page);
      await c.record.words('The second tab, while the first tab\'s wallet is open', card(b.page));
      check.letGo();
    });
    await c.record.step('the first tab\'s request is declined: the second tab is told whose it is', async () => {
      await decline(a.page);
      await finishedHere(a.page);
      check = await holdAnswer(b.page, 'conversion/confirm');
      await pressWhileUnanswered(b, check);
      await toldItIsAnotherWindows(b.page);
      await c.record.words('The second tab, after the first tab declined', card(b.page));
      check.letGo();
    });
    await c.record.step('the first tab, whose conversion it is: its wallet is asked', async () => {
      check = await holdAnswer(a.page, 'conversion/confirm');
      await pressWhileUnanswered(a, check);
      await expect(prompt(a.page), 'the wallet is asked though the page still waits for its answer').toBeVisible(AT_ONCE);
      await walletAsks(a.page, 'conversion');
      check.letGo();
      await approve(a.page);
      await expect(converted(a.page)).toBeVisible({ timeout: 60_000 });
    });
    await expect(converted(b.page), 'the second tab learns of it by itself').toBeVisible({ timeout: 30_000 });
    await expectFacts(c, convertedOnly(c, { asked: { conversions: 2 } }), 'four presses, two wallet windows, one transaction');
    await pay(b.page);
    await onlyFundedIsSaid([a, b]);
    await expectFacts(c, fundedFromUsdc(c, { asked: { conversions: 2 } }), 'and one payment, from the tab that did not convert');
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('the tab that prepared the conversion is closed with its wallet open: the other tab says why it cannot ask, offers a new quote by itself once the time is over, and funds the event once', async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  const c = await start(browser, 'two-tabs-first-gone', 3);
  const [a] = c.windows;
  try {
    await getQuote(a.page);
    await askConversion(a.page);
    const b = await open(browser, c, 'tab');
    await expect(b.page.getByTestId('usdc-checking')).toBeVisible({ timeout: 30_000 });
    await a.wire.releases();
    await a.page.close();
    await askAgain(b.page).click();
    await toldItIsAnotherWindows(b.page);
    await expect(b.page.getByTestId('usdc-check-again'), 'something can be pressed meanwhile').toBeEnabled();
    await c.record.words('The other tab, after the first was closed', card(b.page));
    // Nobody presses anything: the time runs out on the ledger, the page finds that, and paying is offered again.
    await expect(notice(b.page)).toHaveAttribute('data-code', 'expired', { timeout: 150_000 });
    await c.record.words('Its time is over', card(b.page));
    await getQuote(b.page);
    await askConversion(b.page);
    await approve(b.page);
    await expect(converted(b.page)).toBeVisible({ timeout: 60_000 });
    await pay(b.page);
    await onlyFundedIsSaid([b]);
    await expectFacts(c, fundedFromUsdc(c, { released: { conversions: 2 }, asked: { conversions: 2 }, priceRequests: 2 }), 'the first conversion never left; the second one did, once');
    await expectComplete(c, 9, 2);
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});

test('declined in the first tab, which still asks the server what became of it: every press in the other tab is answered with a sentence meanwhile, and once the first tab is finished the same press opens the wallet', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'two-tabs-just-declined', 2);
  const [a] = c.windows;
  try {
    await getQuote(a.page);
    await askConversion(a.page);
    const b = await open(browser, c, 'duplicate');
    await expect(b.page.getByTestId('usdc-checking')).toBeVisible({ timeout: 30_000 });
    const check = await holdAnswer(a.page, 'conversion/confirm');
    await decline(a.page);
    await check.answered;
    await expect(refusal(b.page), 'nothing is said yet').toHaveCount(0);
    await askAgain(b.page).click();
    await toldOtherTabIsAsking(b.page);
    await c.record.words('The other tab, right after the first one\'s request was declined', card(b.page));
    // The sentence stands there now. A press that is thrown away would leave it as it is; an answered one says it anew.
    await refusal(b.page).evaluate((said) => said.setAttribute('data-from-the-press-before', ''));
    await askAgain(b.page).click();
    await expect(b.page.locator('[data-testid="usdc-refusal"]:not([data-from-the-press-before])'), 'said again, by this press').toBeVisible(AT_ONCE);
    await toldOtherTabIsAsking(b.page);
    check.letGo();
    await finishedHere(a.page);
    await askAgain(b.page).click();
    await walletAsks(b.page, 'conversion');
    await approve(b.page);
    await expect(converted(b.page)).toBeVisible({ timeout: 60_000 });
    await expect(converted(a.page), 'the first tab learns of it by itself').toBeVisible({ timeout: 30_000 });
    await pay(a.page);
    await onlyFundedIsSaid([a, b]);
    await expectFacts(c, fundedFromUsdc(c, { releasedTwice: 1, asked: { conversions: 2 } }), 'the same conversion in two tabs, on the ledger once; one payment');
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

for (const last of ['the duplicate', 'the first tab'] as const) {
  test(`a tab and its duplicate, which has the same key: one wallet window at a time, the same transaction in both, and ${last} approves: one conversion, one payment`, async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const c = await start(browser, `two-tabs-duplicate-${last === 'the duplicate' ? 'approves' : 'declines'}`, last === 'the duplicate' ? 2 : 3);
    const [a] = c.windows;
    try {
      await getQuote(a.page);
      await askConversion(a.page);
      const b = await open(browser, c, 'duplicate');
      await c.record.step('the first tab\'s wallet is open', async () => {
        await expect(b.page.getByTestId('usdc-checking')).toBeVisible({ timeout: 30_000 });
        await askAgain(b.page).click();
        await toldOtherTabIsAsking(b.page);
      });
      await c.record.step('declined there: the duplicate\'s wallet is asked for the same conversion, and the first tab is told to wait', async () => {
        await decline(a.page);
        await finishedHere(a.page);
        await askAgain(b.page).click();
        await walletAsks(b.page, 'conversion');
        await askAgain(a.page).click();
        await toldOtherTabIsAsking(a.page);
      });
      if (last === 'the first tab') {
        await decline(b.page);
        await finishedHere(b.page);
        await askAgain(a.page).click();
        await walletAsks(a.page, 'conversion');
      }
      const [asking, other] = last === 'the duplicate' ? [b, a] : [a, b];
      await approve(asking.page);
      await expect(converted(asking.page)).toBeVisible({ timeout: 60_000 });
      await expect(converted(other.page), 'the other tab learns of it by itself').toBeVisible({ timeout: 30_000 });

      await c.record.step('the payment: asked for in one tab, pressed in the other as well', async () => {
        await askPayment(asking.page);
        await payButton(other.page).click();
        await expect(other.page.getByTestId('funding-error')).toContainText('in progress in another tab or window of this browser', { timeout: 30_000 });
        await expect(prompt(other.page)).toHaveCount(0);
        await approve(asking.page);
        await funded(asking.page);
        await onlyFundedIsSaid([a, b]);
      });
      // One transaction, released to both tabs because both have the key it was prepared under: it can land once.
      const asked = { conversions: last === 'the duplicate' ? 2 : 3, payments: 1 };
      await expectFacts(c, fundedFromUsdc(c, { releasedTwice: 1, asked }), 'the same conversion in two tabs, on the ledger once; one payment');
      await expectComplete(c);
      await expectSheet(c, { funded: c.dueXlm, available: c.dueXlm });
    } finally {
      await finish(c);
    }
  });
}
