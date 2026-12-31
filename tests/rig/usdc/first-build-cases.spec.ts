import { expect, test, type Page } from '@playwright/test';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';
import { payFromOutside, stranger } from './support/fixture';
import { anotherEvent, approve, askConversion, askPayment, card, convert, converted, decline, finish, funded, getQuote, notice, open, pay, payButton, pressForQuote, prompt, PROMPT_TIMEOUT, refusal, start, walletAsks } from './support/kit';
import { conversionOf, convertedOnly, expectComplete, expectFacts, expectSheet, fundedFromUsdc, moneyCheck, nothing, releasesOf, xlmDown } from './support/money';

/**
 * Cases that the first build of funding from USDC had browser tests for and this one had only below the browser
 * (component and server tests), written again for the rules of this build. Each is something that happens
 * to an organizer: too little XLM for the fees, the wallet used for something else meanwhile, signed out in another
 * tab, a page loaded again with a quote on it, a wallet left open, the page left with the wallet open, a phone, a
 * keyboard, a tab in the background, another event left in the middle.
 */

/** One conversion was released and asked about, and nothing of it left the wallet. */
const onlyAsked = (conversions = 1) => nothing({ released: { conversions: 1 }, asked: { conversions }, priceRequests: 1 });
const secondsLeft = async (page: Page) => Number(/(\d+)/.exec(await page.getByTestId('usdc-countdown').innerText())?.[1]);
/** What the quote says, without its moving countdown. */
const terms = (page: Page) => Promise.all(['usdc-receive', 'usdc-estimate', 'usdc-max', 'usdc-fee'].map((id) => page.getByTestId(id).innerText()));

test('one network fee is all the XLM the wallet can spend: the press for a quote says to add XLM, offers no way that cannot work, and works after XLM is added', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  // The account and its USDC line hold 1.5 XLM in reserve. One fee above that is one fee short of the two approvals.
  const c = await start(browser, 'no-xlm-for-fees', 2, { host: { xlm: 15_000_000n + 100n } });
  const { page } = c;
  try {
    const { status, error } = await pressForQuote(page);
    expect([status, error]).toEqual([422, 'insufficient_fee_balance']);
    await expect(refusal(page)).toContainText('does not have enough XLM available for the network fees');
    await expect(refusal(page)).toContainText('Add XLM to your wallet, then ask for a quote again.');
    await expect(page.getByTestId('usdc-use-xlm'), 'a wallet that cannot pay two fees cannot pay 6 XLM').toHaveCount(0);
    await c.record.words('Too little XLM for the fees', card(page));
    await expectFacts(c, nothing(), 'nothing was started, and no price was asked for');

    await payFromOutside(c.rig, c.who.funder, c.who.host.publicKey(), 1);
    await convert(page);
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c, { spent: { xlm: xlmDown(-1, 2) } }), 'one conversion and one payment, and the 1 XLM that was added');
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('the wallet is used for something else while it asks about the conversion: the approval cannot count any more, the page says so once the time limit is over and that no USDC left, and a new quote funds the event once', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'conversion-overtaken', 2);
  const { page } = c;
  try {
    const elsewhere = (await stranger(c.rig)).publicKey();
    await getQuote(page);
    await askConversion(page);
    await payFromOutside(c.rig, c.who.host, elsewhere, 1);
    await approve(page);
    await expect(page.getByTestId('usdc-checking')).toHaveAttribute('data-stage', 'checking', { timeout: 30_000 });
    await expect(page.getByTestId('usdc-check-again')).toBeEnabled();
    await c.record.words('Approved, but another transaction of the wallet came first: until the time limit', card(page));
    // Known: the card still offers the button that can no longer help. Pressed, it is answered at once, and gone.
    await expect(refusal(page)).toContainText('was not sent to Stellar by NovaGift: it can no longer be used');
    await page.getByTestId('usdc-ask-again').click();
    await expect(refusal(page)).toContainText('so this page did not ask your wallet for it. NovaGift keeps checking Stellar for it.', { timeout: 15_000 });
    await expect(prompt(page)).toHaveCount(0);
    await expect(page.getByTestId('usdc-ask-again')).toHaveCount(0);
    await expect(page.getByTestId('usdc-check-again')).toBeEnabled();
    await c.record.words('Ask my wallet again, pressed for a conversion that can no longer be used', card(page));
    // The server ends a conversion only when its time limit is over, also when its number is already used.
    const [{ validUntilMs }] = await releasesOf(c);
    await expect(notice(page)).toHaveAttribute('data-code', 'expired', { timeout: Math.max(0, validUntilMs - Date.now()) + 45_000 });
    await expect(notice(page)).toContainText('another transaction from your wallet took its place. No USDC left your wallet for it.');
    await c.record.words('Another transaction of the wallet came first', card(page));
    await expectFacts(c, nothing({ released: { conversions: 1 }, asked: { conversions: 1 }, priceRequests: 1, spent: { xlm: xlmDown(1, 1) } }), 'approved, and never handed to the ledger');
    expect((await conversionOf(c)).state).toBe('EXPIRED');

    await convert(page);
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c, { released: { conversions: 2 }, asked: { conversions: 2 }, priceRequests: 2, spent: { xlm: xlmDown(1, 3) } }), 'one conversion, one payment, and the 1 XLM paid elsewhere');
    await expectComplete(c, 6, 2);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('the organizer pays from another wallet app while the page\'s wallet asks for the payment, and then approves here too: paid once, and the page says that the event is funded', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'payment-overtaken', 3);
  const { page } = c;
  try {
    await convert(page);
    await askPayment(page);
    const elsewhere = await payFromOutside(c.rig, c.who.host, c.books.distribution, 9, c.books.memo);
    await approve(page);
    await funded(page);
    await c.record.words('Paid from another app while the wallet was open', card(page));
    await expect(card(page), 'the payment that counts is the one made elsewhere').toContainText(`${elsewhere.slice(0, 6)}…${elsewhere.slice(-6)}`);
    await expect(prompt(page)).toHaveCount(0);
    // The deposit's second look is for its own transaction only (server/src/lib/deposit-attempt.ts, askAgain): the approved
    // one is sent, and the ledger refuses it, because the payment made elsewhere used its sequence number.
    await expectFacts(c, fundedFromUsdc(c), 'one payment on the ledger; the approved one was sent and refused');
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});

test('the event is edited while the wallet asks about the payment (another split, the same 6 XLM): what is approved is still what is due, and it is paid once', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'edited-split-payment-open', 2);
  try {
    await convert(c.page);
    await askPayment(c.page);
    await c.api.editGifts(c.event, 3, 2);
    expect((await c.api.funding(c.projectId)).shortfallAtomic, 'the total is the same').toBe('60000000');
    await approve(c.page);
    await funded(c.page);
    await expectFacts(c, fundedFromUsdc(c), 'one conversion and one payment');
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('signed out in another tab while the wallet asks: the wallet\'s window closes, nothing is sent and the page shows nothing of the event; signed in again, the event is funded once', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'signed-out-elsewhere', 2);
  const { page } = c;
  try {
    await getQuote(page);
    await askConversion(page);
    const [{ validUntilMs }] = await releasesOf(c);
    const other = await c.windows[0].context.newPage();
    await answerPrivacyNotice(other);
    await other.goto('/studio/projects');
    const power = other.locator('.nova-connect');
    await expect(power).not.toHaveAttribute('aria-label', 'Connect wallet', { timeout: 30_000 });
    await power.click();
    await expect(power).toHaveAttribute('aria-label', 'Connect wallet');
    // Nobody touched the first tab.
    await expect(prompt(page), 'no approval is left to give for a session that has ended').toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('.nova-connect')).toHaveAttribute('aria-label', 'Connect wallet', { timeout: 15_000 });
    for (const of of [c.books.memo, c.books.distribution]) await expect(page.locator('#root'), 'nothing of the event stays on the page').not.toContainText(of);
    await expect(card(page)).toHaveCount(0);
    await page.waitForTimeout(2_500);
    await expectFacts(c, onlyAsked(), 'nothing was sent');
    await other.close();

    // Signed in again in the first tab, once the conversion that was left behind cannot happen any more.
    await page.locator('.nova-connect').click();
    await page.goto(`/studio/projects/${c.projectId}`);
    await expect(card(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(Math.max(0, validUntilMs + 7_000 - Date.now()));
    await expect(page.getByTestId('funding-source-usdc'), 'the choice is back').toBeVisible({ timeout: 60_000 });
    await convert(page);
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c, { released: { conversions: 2 }, asked: { conversions: 2 }, priceRequests: 2 }), 'one conversion and one payment');
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('a page with a quote on it is loaded again: the same quote with the time that is left, no second price, and it can be used', async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const c = await start(browser, 'quote-reloaded', 3);
  const { page } = c;
  try {
    await getQuote(page);
    const before = { seconds: await secondsLeft(page), terms: await terms(page) };
    await page.waitForTimeout(8_000);
    await page.reload();
    await expect(page.getByTestId('usdc-quote')).toBeVisible({ timeout: 30_000 });
    expect(await terms(page), 'the same amounts').toEqual(before.terms);
    const after = await secondsLeft(page);
    c.record.note(`countdown before the reload ${before.seconds} s, after it ${after} s`);
    expect(after, 'the time went on').toBeLessThanOrEqual(before.seconds - 8);
    expect(after).toBeGreaterThan(5);
    await expectFacts(c, nothing({ priceRequests: 1 }), 'a reload asks for no price and no wallet');
    await askConversion(page);
    await approve(page);
    await expect(converted(page)).toBeVisible({ timeout: 60_000 });
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c), 'one price for the whole journey');
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});

test('the answer to the press for a quote is lost, and the organizer presses again ten seconds later: the same quote with the time that is really left, and one price request', async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const c = await start(browser, 'quote-answer-lost', 2);
  const { page } = c;
  try {
    const path = '**/funding/conversions/quote';
    let lostAt = 0;
    await page.route(
      path,
      async (route) => {
        await route.fetch(); // made by the server; its answer never reaches the page
        lostAt = Date.now();
        await route.abort('failed');
      },
      { times: 1 },
    );
    await page.getByTestId('funding-source-usdc').check();
    await page.getByTestId('usdc-get-quote').click();
    await expect.poll(() => lostAt, { timeout: PROMPT_TIMEOUT }).toBeGreaterThan(0);
    await expect(page.getByTestId('usdc-get-quote')).toBeEnabled({ timeout: 30_000 });
    await expect(page.getByTestId('usdc-quote')).toHaveCount(0);
    await c.record.words('The answer to the press for a quote was lost', card(page));
    await page.waitForTimeout(10_000);
    await page.getByTestId('usdc-get-quote').click();
    await expect(page.getByTestId('usdc-quote')).toBeVisible({ timeout: PROMPT_TIMEOUT });
    const [shown, passed] = [await secondsLeft(page), (Date.now() - lostAt) / 1000];
    c.record.note(`shown ${shown} s left, ${passed.toFixed(1)} s after the lost answer to a quote of 60 s`);
    expect(shown, 'not a second more than is left').toBeLessThanOrEqual(Math.ceil(60 - passed) + 1);
    expect(shown).toBeGreaterThan(5);
    await expectFacts(c, nothing({ priceRequests: 1 }), 'the second press got the first quote again');
    await askConversion(page);
    await approve(page);
    await expect(converted(page)).toBeVisible({ timeout: 60_000 });
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c), 'funded once');
  } finally {
    await finish(c);
  }
});

test('walked away twice: a quote runs out on the page, then the wallet\'s window runs out unanswered; each time the page says so by itself, nothing is sent, and the third quote funds the event once', async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  const c = await start(browser, 'walked-away', 2);
  const { page } = c;
  try {
    await getQuote(page);
    await expect(page.getByTestId('usdc-quote-expired')).toBeVisible({ timeout: 75_000 });
    await expect(page.getByTestId('usdc-convert'), 'an expired quote cannot be approved').toBeDisabled();
    await expectFacts(c, nothing({ priceRequests: 1 }), 'no quote is renewed by itself');

    await page.getByTestId('usdc-get-quote').click();
    await expect(page.getByTestId('usdc-quote')).toBeVisible({ timeout: PROMPT_TIMEOUT });
    await askConversion(page);
    await expect(prompt(page), 'the window closes at the time limit, and nobody pressed anything').toHaveCount(0, { timeout: 75_000 });
    await expect(notice(page)).toHaveAttribute('data-code', 'expired', { timeout: 60_000 });
    await c.record.words('The wallet was left open until its time ran out', card(page));
    await expectFacts(c, nothing({ released: { conversions: 1 }, asked: { conversions: 1 }, priceRequests: 2 }), 'nothing was sent');

    await convert(page);
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c, { released: { conversions: 2 }, asked: { conversions: 2 }, priceRequests: 3 }), 'one conversion and one payment, from the third quote');
    await expectComplete(c, 6, 2);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('the page is left with the wallet open, and the request is approved there: nothing is sent, the event\'s page says so on return, and the same conversion can be asked for again', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'left-with-the-wallet-open', 3);
  const { page } = c;
  /** Moves inside the app, as its own links and the Back button do: the wallet's window stays open. */
  const goTo = (path: string) =>
    page.evaluate((to) => {
      history.pushState({}, '', to);
      dispatchEvent(new PopStateEvent('popstate'));
    }, path);
  try {
    await getQuote(page);
    await askConversion(page);
    await goTo('/studio/projects');
    await expect(page.getByTestId('funding-status')).toHaveCount(0);
    await walletAsks(page, 'conversion');
    await approve(page);
    await page.waitForTimeout(2_500);
    await expectFacts(c, onlyAsked(), 'approved for a page nobody sees: not sent');
    await goTo(`/studio/projects/${c.projectId}`);
    await expect(card(page)).toContainText('You left this page while your wallet was open for a conversion', { timeout: 30_000 });
    await c.record.words('Back on the event\'s page', card(page));
    await page.getByTestId('usdc-ask-again').click();
    await walletAsks(page, 'conversion');
    await approve(page);
    await expect(converted(page)).toBeVisible({ timeout: 60_000 });
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c, { asked: { conversions: 2 } }), 'the same conversion, on the ledger once');
    await expectComplete(c);
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(c);
  }
});

test('a conversion for one event is declined and left: USDC for the organizer\'s other event waits, names the first event and the way to it, and works after Check again once the first one\'s time is over', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const left = await start(browser, 'other-event-unfinished', 2);
  const c = await anotherEvent(browser, left, 'other-event-unfinished-second', 3);
  try {
    await getQuote(left.page);
    await askConversion(left.page);
    await decline(left.page);
    const [{ validUntilMs }] = await releasesOf(left);
    const early = await pressForQuote(c.page);
    expect([early.status, early.error, early.otherProjectId === left.projectId], 'refused, and told which event it is').toEqual([409, 'conversion_pending', true]);
    await expect(c.page.getByTestId('usdc-other-event')).toHaveAttribute('href', new RegExp(`/studio/projects/${left.projectId}`));
    await expect(c.page.getByTestId('usdc-ask-again'), 'the other event\'s conversion is not offered here').toHaveCount(0);
    await c.record.words('The wallet has an unfinished conversion for another event', card(c.page));
    await expectFacts(c, nothing({ priceRequests: 1 }), 'the one price is the first event\'s');

    // Read again, the event says so by itself: no quote is offered while that one can still happen, and Check again is.
    await c.page.getByRole('button', { name: 'Refresh', exact: true }).click();
    const unsettled = c.page.getByTestId('usdc-in-the-way');
    const checkAgain = c.page.getByTestId('usdc-check-again');
    await expect(unsettled).toBeVisible({ timeout: 30_000 });
    await expect(c.page.getByTestId('usdc-get-quote')).toHaveCount(0);
    await checkAgain.click();
    await expect(unsettled).toContainText('for another event is not settled yet', { timeout: 45_000 });
    await expect(unsettled.getByTestId('usdc-other-event')).toHaveAttribute('href', new RegExp(`/studio/projects/${left.projectId}`));
    await c.record.words('Read again, and Check again pressed before the first one\'s time was over', card(c.page));

    await c.page.waitForTimeout(Math.max(0, validUntilMs + 12_000 - Date.now()));
    if (await unsettled.isVisible()) {
      await expect(checkAgain).toBeEnabled({ timeout: 45_000 });
      await checkAgain.click();
      await expect(unsettled).toHaveCount(0, { timeout: 45_000 });
    }
    expect((await pressForQuote(c.page)).status, 'its time is over').toBe(201);
    await askConversion(c.page);
    await approve(c.page);
    await expect(converted(c.page)).toBeVisible({ timeout: 60_000 });
    await pay(c.page);
    await expectFacts(c, fundedFromUsdc(c, { priceRequests: 2 }), 'one conversion and one payment, for the second event');
    expect((await left.api.funding(left.projectId)).fundedAtomic, 'the first event has nothing').toBe('0');
    await expectSheet(c, { funded: 9, available: 9 });
  } finally {
    await finish(left);
    await finish(c);
  }
});

test('converted, then converting again is considered and given up: the warning says that it spends more USDC, the quote that was set aside is in nobody\'s way, and the first conversion funds the event', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'convert-again-given-up', 2);
  const { page } = c;
  try {
    await convert(page);
    await page.getByTestId('usdc-convert-again').click();
    await expect(page.getByTestId('usdc-again-warning')).toContainText('You already converted USDC into 6 XLM for this event');
    await c.record.words('Converting again: the warning', card(page));
    await page.getByTestId('usdc-get-quote').click();
    await expect(page.getByTestId('usdc-quote')).toBeVisible({ timeout: PROMPT_TIMEOUT });
    await page.getByTestId('usdc-convert-again-cancel').click();
    await expect(converted(page)).toBeVisible();
    await expectFacts(c, convertedOnly(c, { priceRequests: 2 }), 'a second price, and nothing else');
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c, { priceRequests: 2 }), 'USDC was spent once');
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

test('a tab in the background asks nothing about an unfinished conversion; looked at again, it asks at once and shows what happened', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'background-tab', 2);
  const [a] = c.windows;
  const setHidden = (page: Page, hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (value ? 'hidden' : 'visible') });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  try {
    await getQuote(a.page);
    await askConversion(a.page);
    const b = await open(browser, c, 'tab');
    const looks = () => b.wire.requests.filter((r) => r.path.endsWith('/confirm')).length;
    await expect(b.page.getByTestId('usdc-checking')).toBeVisible({ timeout: 30_000 });
    await expect.poll(looks, { message: 'seen, it asks by itself', timeout: 15_000 }).toBeGreaterThan(0);
    await setHidden(b.page, true);
    await b.page.waitForTimeout(1_000);
    const before = looks();
    await approve(a.page);
    await expect(converted(a.page)).toBeVisible({ timeout: 60_000 });
    await b.page.waitForTimeout(12_000);
    expect(looks(), 'hidden, it asks nothing').toBe(before);
    await setHidden(b.page, false);
    await expect(converted(b.page)).toBeVisible({ timeout: 10_000 });
    await pay(a.page);
    await funded(b.page);
    await expectFacts(c, fundedFromUsdc(c), 'one conversion and one payment');
  } finally {
    await finish(c);
  }
});

test('on a phone: the funding card and the wallet\'s window fit 390 pixels in every state, from the choice to the funded event', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'phone', 3);
  const { page } = c;
  /** What the organizer reads and presses to fund the event. Which elements, never what they say: tag and test id only. */
  const fits = async (state: string) => {
    const [wide, pageOver] = await page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const parts = [document.querySelector('[data-testid="funding-status"]')?.closest('section'), document.querySelector('[data-testid="dev-wallet-prompt"]')].filter((part): part is Element => !!part);
      const out = parts.flatMap((part) => [part, ...part.querySelectorAll('*')]).filter((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 1 && (box.right > width + 1 || box.left < -1);
      });
      return [[...new Set(out.map((element) => `${element.tagName.toLowerCase()}[${element.getAttribute('data-testid') ?? ''}]`))], document.documentElement.scrollWidth - width] as const;
    });
    expect(wide, `${state}: wider than the screen`).toEqual([]);
    c.record.note(`${state}: the whole page is ${pageOver} pixels wider than the screen`);
  };
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await fits('the choice');
    await getQuote(page);
    await fits('the quote');
    await askConversion(page);
    await fits('the wallet asks about the conversion');
    await decline(page);
    await expect(page.getByTestId('usdc-ask-again')).toBeVisible();
    await fits('declined');
    await page.getByTestId('usdc-ask-again').click();
    await walletAsks(page, 'conversion');
    await approve(page);
    await expect(converted(page)).toBeVisible({ timeout: 60_000 });
    await fits('converted');
    await askPayment(page);
    await fits('the wallet asks about the payment');
    await approve(page);
    await funded(page);
    await fits('funded');
    await expectFacts(c, fundedFromUsdc(c, { asked: { conversions: 2 } }), 'funded once');
    await moneyCheck(c);
  } finally {
    await finish(c);
  }
});

test('with the keyboard only: from the choice of USDC to the funded event, both approvals included', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'keyboard-only', 2);
  const { page } = c;
  /** Tab until this has the focus, as someone without a mouse does. */
  const tabTo = async (id: string, key = 'Tab') => {
    const target = page.getByTestId(id);
    await expect(target).toBeVisible({ timeout: 60_000 });
    for (let presses = 0; presses < 120; presses += 1) {
      if (await target.evaluate((element) => element === document.activeElement)) return target;
      await page.keyboard.press(key);
    }
    throw new Error(`the keyboard never reached ${id}`);
  };
  /** The wallet's window keeps the focus to itself; its Approve is reached with Tab and pressed with Enter. */
  const approveByKeyboard = async () => {
    const button = prompt(page).getByRole('button', { name: 'Approve' });
    await expect(button).toHaveAttribute('aria-disabled', 'false');
    for (let presses = 0; !(await button.evaluate((element) => element === document.activeElement)); presses += 1) {
      expect(presses, 'Approve can be reached').toBeLessThan(12);
      await page.keyboard.press('Tab');
      expect(await prompt(page).evaluate((element) => element.contains(document.activeElement)), 'the focus stays in the wallet\'s window').toBe(true);
    }
    await page.keyboard.press('Enter');
    await expect(prompt(page)).toHaveCount(0);
  };
  try {
    // The choice is one radio group: Tab reaches it, the arrow moves in it.
    await tabTo('funding-source-xlm');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('funding-source-usdc')).toBeChecked();
    await tabTo('usdc-get-quote');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('usdc-quote')).toBeVisible({ timeout: PROMPT_TIMEOUT });
    await tabTo('usdc-convert');
    await page.keyboard.press('Enter');
    await walletAsks(page, 'conversion');
    await approveByKeyboard();
    await expect(converted(page)).toBeVisible({ timeout: 60_000 });
    await tabTo('usdc-fund-event');
    await page.keyboard.press('Enter');
    await walletAsks(page, 'payment');
    await approveByKeyboard();
    await funded(page);
    await expect(payButton(page), 'nothing is left to pay').toBeDisabled();
    await expectFacts(c, fundedFromUsdc(c), 'funded once, without a mouse');
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});
