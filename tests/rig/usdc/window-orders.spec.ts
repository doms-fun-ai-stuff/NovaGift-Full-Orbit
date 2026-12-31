import { expect, test } from '@playwright/test';
import { approve, askConversion, askPayment, comeBack, convert, converted, decline, finish, finishedHere, funded, getQuote, holdAnswer, onlyFundedIsSaid, open, payButton, prompt, refusal, start, walletAsks, type Window } from './support/kit';
import { expectComplete, expectFacts, expectSheet, facts, fundedFromUsdc } from './support/money';

/**
 * Two windows and two approvals, in every order that a person can bring about: which window presses first (the one
 * the event was opened in, or the other), whether they are two tabs of one browser or two browsers, and what happens
 * to the first one's wallet request before it is approved. The same at both approvals of an event, so each test has
 * four presses of its own in a known order. (Both pressing at the same moment, where either may win: two-windows.spec.ts.)
 *
 * In every one: one conversion and one payment, each released to the window that pressed first and to no other, each
 * handed over once and in a ledger once.
 */

type Approval = 'conversion' | 'payment';
type How = 'tab' | 'device';
const BETWEEN = {
  nothing: 'approved',
  reload: 'its page is loaded again while the wallet asks, asked again, approved',
  late: 'the server\'s answer reaches it late, after the other window has pressed',
  declined: 'declined, pressed once more in the other window, asked again, approved',
} as const;
type Between = keyof typeof BETWEEN;

/** What the press is in this window now: the first press, or the same one once more. */
const press = (w: Window, approval: Approval) =>
  (approval === 'payment' ? payButton(w.page) : w.page.locator('[data-testid="usdc-ask-again"], [data-testid="usdc-convert"]').first()).click();

/** The second window pressed: it says why its wallet is not asked, and no wallet opens. */
async function turnedAway(w: Window, approval: Approval, reason: 'the other tab is asking' | 'reserved by the other window'): Promise<void> {
  if (approval === 'conversion') {
    await expect(refusal(w.page)).toHaveAttribute('data-code', reason === 'the other tab is asking' ? 'payment_busy' : 'conversion_pending', { timeout: 45_000 });
  } else {
    await expect(w.page.getByTestId('funding-error')).toContainText(reason === 'the other tab is asking' ? 'in progress in another tab or window of this browser' : 'already in progress', { timeout: 45_000 });
  }
  await expect(prompt(w.page)).toHaveCount(0);
}

/** From now on this window's own readings of the event wait, as on a slow line, until it may read again. What it asks by a press goes through. */
async function readsNothingNew(w: Window): Promise<() => void> {
  const reading = /\/api\/qr\/projects\/[^/]+(\/funding)?$/;
  let mayRead!: () => void;
  const until = new Promise<void>((done) => (mayRead = done));
  await w.page.route(reading, async (route) => {
    if (route.request().method() === 'GET') await until;
    await route.continue().catch(() => {});
  });
  return () => mayRead();
}

/** One approval: `first` presses first, `second` presses while the first one's request stands, and in the end `first` approves. */
async function approval(what: Approval, first: Window, second: Window, how: How, between: Between): Promise<void> {
  // One browser gives its tabs one wallet request at a time; two browsers know nothing of each other, and the server decides.
  const standing = how === 'tab' ? 'the other tab is asking' : 'reserved by the other window';
  if (between === 'late') {
    const answer = await holdAnswer(first.page, what === 'conversion' ? 'conversion/prepare' : 'payment/prepare');
    await press(first, what);
    await answer.answered;
    await press(second, what);
    await turnedAway(second, what, standing);
    await expect(prompt(first.page), 'the first window has not heard yet').toHaveCount(0);
    answer.letGo();
    await walletAsks(first.page, what);
  } else {
    await press(first, what);
    await walletAsks(first.page, what);
    await press(second, what);
    await turnedAway(second, what, standing);
  }
  if (between === 'declined') {
    await decline(first.page);
    await finishedHere(first.page);
    await press(second, what);
    await turnedAway(second, what, 'reserved by the other window');
    await press(first, what);
    await walletAsks(first.page, what);
  }
  if (between === 'reload') {
    await first.page.reload();
    await expect(first.page.getByTestId(what === 'conversion' ? 'usdc-checking' : 'usdc-checking-deposit')).toBeVisible({ timeout: 30_000 });
    await expect(prompt(first.page), 'a reload closes the wallet and signs nothing').toHaveCount(0);
    await press(first, what);
    await walletAsks(first.page, what);
  }
  await approve(first.page);
}

let gifts: 2 | 3 = 3;
for (const [how, windows] of [['tab', 'two tabs'], ['device', 'two browsers']] as const) {
  for (const [order, who] of [['a', 'the window the event was opened in'], ['b', 'the other window']] as const) {
    for (const [between, words] of Object.entries(BETWEEN) as Array<[Between, string]>) {
      gifts = gifts === 2 ? 3 : 2;
      const size = gifts;
      test(`${windows}, ${who} first at both approvals, ${size * 3} XLM: ${words}`, async ({ browser }) => {
        test.setTimeout(6 * 60_000);
        const c = await start(browser, `order-${how}-${order}-${between}`, size);
        try {
          const both = [c.windows[0], await open(browser, c, how)];
          for (const w of both) await getQuote(w.page);
          expect((await facts(c)).priceRequests, 'two windows, one quote').toBe(1);
          const [first, second] = order === 'a' ? both : [both[1], both[0]];
          await c.record.step('the conversion', async () => {
            await approval('conversion', first, second, how, between);
            await expect(converted(first.page)).toBeVisible({ timeout: 60_000 });
            await comeBack(c, second);
            await expect(converted(second.page), 'the other window learns of the conversion').toBeVisible({ timeout: 30_000 });
          });
          await c.record.step('the payment', async () => {
            await approval('payment', first, second, how, between);
            await funded(first.page);
            await onlyFundedIsSaid([first, second]);
          });
          const times = between === 'declined' || between === 'reload' ? 2 : 1;
          await expectFacts(c, fundedFromUsdc(c, { asked: { conversions: times, payments: times } }), 'one conversion and one payment, released to one window only');
          expect(second.wire.asked, 'the other window\'s wallet was never asked').toEqual([]);
          await expectComplete(c);
          await expectSheet(c, { funded: c.dueXlm, available: c.dueXlm });
        } finally {
          await finish(c);
        }
      });
    }
  }
}

for (const [how, windows] of [['tab', 'two tabs'], ['device', 'two browsers']] as const) {
  test(`${windows}, the other window presses only after the first one has finished, at both approvals: it is shown what happened, its wallet is never asked`, async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const c = await start(browser, `order-${how}-after`, 2);
    try {
      const [first, second] = [c.windows[0], await open(browser, c, how)];
      for (const w of [first, second]) await getQuote(w.page);
      await c.record.step('the conversion has happened; the other window still shows the quote', async () => {
        const letRead = await readsNothingNew(second);
        await askConversion(first.page);
        await approve(first.page);
        await expect(converted(first.page)).toBeVisible({ timeout: 60_000 });
        await expect(second.page.getByTestId('usdc-convert')).toBeEnabled();
        await second.page.getByTestId('usdc-convert').click();
        letRead();
        await expect(converted(second.page)).toBeVisible({ timeout: 45_000 });
      });
      await c.record.step('the event is funded; the other window has not read so', async () => {
        const letRead = await readsNothingNew(second);
        await askPayment(first.page);
        await approve(first.page);
        await funded(first.page);
        if (how === 'tab') {
          // Tabs of one browser tell each other: this one has read nothing new, and offers nothing any more all the same.
          await expect(payButton(second.page)).toBeDisabled();
        } else {
          await expect(payButton(second.page)).toBeEnabled();
          await payButton(second.page).click();
        }
        letRead();
        await funded(second.page);
        await onlyFundedIsSaid([first, second]);
      });
      expect(second.wire.asked, 'the other window\'s wallet was never asked').toEqual([]);
      await expectFacts(c, fundedFromUsdc(c), 'one conversion and one payment');
      await expectComplete(c);
      await expectSheet(c, { funded: 6, available: 6 });
    } finally {
      await finish(c);
    }
  });
}

test('two browsers, the first press for the payment is told to wait and hears so late, and the other window is served meanwhile: the first says that a payment is in progress, and the event is paid once', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'order-device-put-off', 3);
  try {
    const [first, second] = [c.windows[0], await open(browser, c, 'device')];
    await convert(first.page);
    await comeBack(c, second);
    await expect(converted(second.page)).toBeVisible({ timeout: 30_000 });
    // One look at the ledger in 15 seconds: right after the conversion the server puts the payment off, and reserves nothing.
    const wait = await holdAnswer(first.page, 'payment/prepare', 429);
    await press(first, 'payment');
    await wait.answered;
    await askPayment(second.page);
    wait.letGo();
    await turnedAway(first, 'payment', 'reserved by the other window');
    await approve(second.page);
    await funded(second.page);
    await onlyFundedIsSaid([first, second]);
    expect(first.wire.asked, 'the first window\'s wallet was asked for its conversion only').toEqual(['conversion']);
    await expectFacts(c, fundedFromUsdc(c), 'one conversion and one payment');
    await expectComplete(c);
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});
