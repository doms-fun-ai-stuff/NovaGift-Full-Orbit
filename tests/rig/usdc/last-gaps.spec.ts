import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';
import { EVIDENCE, payFromOutside, stranger } from './support/fixture';
import {
  activate, approve, askConversion, askPayment, card, comeBack, convert, converted, decline, finish, funded, getQuote, notice, open, pay, pressForQuote, prompt, PROMPT_TIMEOUT, refusal, start, walletAsks, type Case,
} from './support/kit';
import { conversionOf, convertedOnly, expectComplete, expectFacts, expectSheet, facts, fundedFromUsdc, fundedInXlm, moneyCheck, nothing, releasesOf, whole, xlmDown } from './support/money';
import { watchWire, type Wire } from './support/watch';

/**
 * What the other journeys left to a browser: a phone's width, the keyboard alone, a wallet that changes or a sign-in
 * that ends at the worst moment, a payment that overtakes the second approval, an answer that never arrives, too
 * little XLM for the fees, and an organizer who comes back to a page that was left open.
 */

/** Nothing of the event is on the page: not its card, its name, where to pay, or its memo. */
async function nothingOfTheEvent(c: Case, page: Page): Promise<void> {
  await expect(card(page), 'the funding card is gone').toHaveCount(0);
  for (const of of ['Volunteer Night', c.books.memo, c.books.distribution]) await expect(page.locator('#root'), 'nothing of the event stays on the page').not.toContainText(of);
}

// ---------------------------------------------------------------- 1. a phone's width

const PHONE = { width: 390, height: 844 };

/** What does not fit: the page scrolling sideways (and because of what), the card or the wallet's window past the screen, a part of either past its box. */
async function tooWide(page: Page): Promise<string[]> {
  const boxes: Locator[] = [card(page)];
  if (await prompt(page).count()) boxes.push(prompt(page));
  const out = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const sideways = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - width;
    if (sideways <= 1) return [];
    const cutOff = (el: Element) => {
      for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) if (getComputedStyle(up).overflowX !== 'visible') return true;
      return false;
    };
    const past = [...document.body.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > width + 1 && !cutOff(el));
    const name = (el: Element) => `${el.tagName.toLowerCase()}[${el.getAttribute('data-testid') ?? el.getAttribute('class')?.slice(0, 80) ?? ''}] to ${Math.round(el.getBoundingClientRect().right)}px`;
    return [`the page is ${sideways}px wider than the window (overflow-x: html ${getComputedStyle(document.documentElement).overflowX}, body ${getComputedStyle(document.body).overflowX})`, ...past.filter((el) => !past.some((other) => other !== el && el.contains(other))).slice(0, 6).map(name)];
  });
  for (const box of boxes) {
    out.push(...(await box.evaluate((root) => {
      const found: string[] = [];
      const limit = root.getBoundingClientRect();
      const named = (el: Element) => `${el.tagName.toLowerCase()}[${el.getAttribute('data-testid') ?? el.getAttribute('class')?.slice(0, 60) ?? ''}]`;
      if (limit.left < 0 || limit.right > document.documentElement.clientWidth) found.push(`${named(root)} stands from ${Math.round(limit.left)}px to ${Math.round(limit.right)}px`);
      for (const el of root.querySelectorAll<HTMLElement>('*')) {
        const at = el.getBoundingClientRect();
        if (at.width === 0 || at.height === 0) continue;
        if (at.right > limit.right + 1 || at.left < limit.left - 1) found.push(`${named(el)} reaches ${Math.round(Math.max(at.right - limit.right, limit.left - at.left))}px past ${named(root)}`);
        if (el.children.length === 0 && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible') found.push(`${named(el)}: its text is ${el.scrollWidth - el.clientWidth}px wider than its box`);
      }
      return found;
    })));
  }
  return [...new Set(out)];
}

/** Collects what does not fit, state by state, so that one run names all of it. */
class Fitting {
  readonly wrong: string[] = [];
  readonly states: string[] = [];
  constructor(private readonly c: Case) {}
  async look(state: string): Promise<void> {
    const { page, record } = this.c;
    await page.waitForTimeout(400); // what fades or slides in has arrived
    const found = await tooWide(page);
    this.states.push(state);
    this.wrong.push(...found.map((text) => `${state}: ${text}`));
    await card(page).screenshot({ path: resolve(EVIDENCE, record.name, `${String(this.states.length).padStart(2, '0')}-${state.replace(/[^a-z0-9]+/gi, '-')}.png`) });
    await record.words(state, card(page));
  }
  all(): void {
    this.c.record.note(`at ${PHONE.width} pixels: ${this.states.length} states looked at (${this.states.join('; ')}); too wide: ${this.wrong.length === 0 ? 'nothing' : this.wrong.join(' | ')}`);
    expect(this.wrong, `everything fits into ${PHONE.width} pixels`).toEqual([]);
  }
}

test('at 390 pixels, from USDC: every state of the card on the way to an active event fits, and the page never scrolls sideways', async ({ browser }) => {
  test.setTimeout(9 * 60_000);
  const c = await start(browser, 'phone-usdc', 2);
  const { page } = c;
  try {
    await page.setViewportSize(PHONE);
    await comeBack(c, c.windows[0]);
    const fit = new Fitting(c);
    await expect(page.getByTestId('fund-with-wallet')).toBeEnabled({ timeout: 30_000 });
    await fit.look('not funded, XLM chosen');
    await page.getByTestId('funding-source-usdc').check();
    await expect(page.getByTestId('usdc-get-quote')).toBeEnabled();
    await fit.look('USDC chosen');
    await getQuote(page);
    await fit.look('quote');
    await expect(page.getByTestId('usdc-quote-expired')).toBeVisible({ timeout: 75_000 });
    await fit.look('quote expired');
    await getQuote(page);
    await askConversion(page);
    await fit.look('the wallet asks about the conversion');
    await decline(page);
    await expect(notice(page)).toHaveAttribute('data-code', 'declined', { timeout: 30_000 });
    await expect(page.getByTestId('usdc-ask-again')).toBeVisible();
    await fit.look('conversion declined, ask again');
    await page.getByTestId('usdc-ask-again').click();
    await walletAsks(page, 'conversion');
    await approve(page);
    await expect(page.getByTestId('usdc-converted')).toBeVisible({ timeout: 60_000 });
    await fit.look('converted');
    await page.getByTestId('usdc-finish-later').click();
    await expect(page.getByTestId('usdc-resume')).toBeVisible();
    await fit.look('finish later');
    await askPayment(page);
    await fit.look('the wallet asks about the payment');
    await decline(page);
    await expect(card(page)).toContainText('You declined the payment in your wallet, so nothing was sent.', { timeout: 30_000 });
    await fit.look('payment declined');
    await pay(page);
    await fit.look('funded');
    await activate(page);
    await fit.look('active');
    await expectFacts(c, fundedFromUsdc(c, { asked: { conversions: 2, payments: 2 }, priceRequests: 2 }), 'one conversion and one payment, each asked for twice; two quotes');
    await expectSheet(c, { funded: 6, available: 6 });
    fit.all();
  } finally {
    await finish(c);
  }
});

test('at 390 pixels, in plain XLM: every state of the card on the way to an active event fits, and the page never scrolls sideways', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'phone-xlm', 2);
  const { page } = c;
  try {
    await page.setViewportSize(PHONE);
    await comeBack(c, c.windows[0]);
    const fit = new Fitting(c);
    await expect(page.getByTestId('fund-with-wallet')).toBeEnabled({ timeout: 30_000 });
    await fit.look('not funded');
    await askPayment(page);
    await fit.look('the wallet asks about the payment');
    await decline(page);
    await expect(card(page)).toContainText('You declined the payment in your wallet, so nothing was sent.', { timeout: 30_000 });
    await fit.look('payment declined');
    await pay(page);
    await fit.look('funded');
    await activate(page);
    await fit.look('active');
    await expectFacts(c, fundedInXlm(c, { asked: { payments: 2 } }), 'one payment, asked for twice');
    await expectSheet(c, { funded: 6, available: 6 });
    fit.all();
    // The measuring itself sees what is too wide: a figure of 600 pixels put on the card for a moment.
    await card(page).evaluate((el) => {
      const part = el.appendChild(document.createElement('p'));
      part.dataset.testid = 'too-wide'; // the test's own: no id of the app (src/test/uiContract.spec.test.ts)
      part.style.width = '600px';
      part.textContent = 'too wide';
    });
    const seen = (await tooWide(page)).join(' | ');
    expect(seen).toMatch(/p\[too-wide\] reaches \d+px past section/);
    c.record.note(`with a part of 600 pixels on the card the measuring says: ${seen}`);
  } finally {
    await finish(c);
  }
});

// ---------------------------------------------------------------- 2. the keyboard alone

const LOST = 'the page (nothing has the focus)';
/** Where the focus is, as a person who listens to the page would hear it. */
const focusOf = (page: Page): Promise<string> =>
  page.evaluate((lost) => {
    const at = document.activeElement;
    if (!at || at === document.body || at === document.documentElement) return lost;
    return `${at.tagName.toLowerCase()}[${at.getAttribute('data-testid') ?? at.getAttribute('aria-label') ?? ''}] "${(at.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)}"`;
  }, LOST);
const holdsFocus = (target: Locator) => target.evaluate((el) => el === document.activeElement);

/** Presses Tab until the target has the focus. Returns how many presses that took. */
async function tabTo(page: Page, target: Locator, what: string): Promise<number> {
  for (let presses = 0; presses <= 150; presses += 1) {
    if (await holdsFocus(target)) return presses;
    await page.keyboard.press('Tab');
  }
  throw new Error(`150 presses of Tab did not reach ${what}; the focus is on ${await focusOf(page)}`);
}

/** What a person does with the keyboard, and where the focus is after each step. */
function byKeyboard(c: Case) {
  const { page, record } = c;
  const where: Array<[string, string]> = [];
  return {
    where,
    after: async (step: string, presses?: number) => {
      await page.waitForTimeout(600); // a step that takes the focus does so within a moment
      const at = await focusOf(page);
      where.push([step, at]);
      record.note(`after ${step}${presses === undefined ? '' : ` (Tab pressed ${presses} times to reach it)`}: ${at}`);
    },
    press: async (testId: string, step: string) => {
      const target = page.getByTestId(testId);
      await expect(target).toBeEnabled({ timeout: 30_000 });
      const presses = await tabTo(page, target, step);
      await page.keyboard.press('Enter');
      return presses;
    },
    /** In the wallet's window: Tab to Approve, which answers nothing for its first half second. */
    approveByKey: async (kind: 'conversion' | 'payment') => {
      await walletAsks(page, kind);
      expect(await prompt(page).evaluate((el) => el.contains(document.activeElement)), 'the wallet\'s window has the focus').toBe(true);
      const button = prompt(page).getByRole('button', { name: 'Approve' });
      await expect(button).toHaveAttribute('aria-disabled', 'false');
      await tabTo(page, button, 'Approve');
      await page.keyboard.press('Enter');
      await expect(prompt(page)).toHaveCount(0);
    },
  };
}

/**
 * Known, stated and not judged here: pressing Activate loses the focus (older than funding from USDC), and so does the
 * press that funds the event, because the control it came from leaves the card and nothing takes its place.
 */
const KNOWN_TO_LOSE_IT = ['Fund event and Approve', 'Activate event'];

test('with the keyboard alone, from USDC to an active event: each step can be reached and pressed, and until the event is funded the focus is never lost', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'keyboard', 2);
  const { page } = c;
  const { where, after, press, approveByKey } = byKeyboard(c);
  try {
    let presses = await tabTo(page, page.getByTestId('funding-source-xlm'), 'the choice between XLM and USDC');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('funding-source-usdc')).toBeChecked();
    await after('choosing USDC with the arrow key', presses);
    presses = await press('usdc-get-quote', 'Get a USDC quote');
    await expect(page.getByTestId('usdc-quote')).toBeVisible({ timeout: PROMPT_TIMEOUT });
    await after('Get a USDC quote', presses);
    presses = await press('usdc-convert', 'Convert in my wallet');
    await walletAsks(page, 'conversion');
    await after('Convert in my wallet, the wallet asks', presses);
    await page.keyboard.press('Escape');
    await expect(prompt(page)).toHaveCount(0);
    await expect(notice(page)).toHaveAttribute('data-code', 'declined', { timeout: 30_000 });
    await after('declining with Escape');
    presses = await press('usdc-ask-again', 'Ask my wallet again');
    await approveByKey('conversion');
    await expect(converted(page)).toBeVisible({ timeout: 60_000 });
    await after('Ask my wallet again and Approve', presses);
    presses = await press('usdc-fund-event', 'Fund event');
    await approveByKey('payment');
    await funded(page);
    await after('Fund event and Approve', presses);
    presses = await press('activate-project', 'Activate event');
    await expect(page.getByText('Event active')).toBeVisible({ timeout: 30_000 });
    await after('Activate event', presses);
    await expectFacts(c, fundedFromUsdc(c, { asked: { conversions: 2, payments: 1 } }), 'funded once, without a mouse');
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
    expect(where.filter(([step, at]) => at === LOST && !KNOWN_TO_LOSE_IT.includes(step)).map(([step]) => step), 'steps after which the focus was lost').toEqual([]);
  } finally {
    await finish(c);
  }
});

test('with the keyboard alone, in plain XLM: funded and active, and where the focus is after each step', async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const c = await start(browser, 'keyboard-xlm', 2);
  const { page } = c;
  const { after, press, approveByKey } = byKeyboard(c);
  try {
    let presses = await press('fund-with-wallet', 'Fund with wallet');
    await walletAsks(page, 'payment');
    await after('Fund with wallet, the wallet asks', presses);
    await page.keyboard.press('Escape');
    await expect(prompt(page)).toHaveCount(0);
    await expect(card(page)).toContainText('You declined the payment in your wallet, so nothing was sent.', { timeout: 30_000 });
    await after('declining with Escape');
    presses = await press('fund-with-wallet', 'Fund with wallet');
    await approveByKey('payment');
    await funded(page);
    await after('Fund with wallet and Approve', presses);
    presses = await press('activate-project', 'Activate event');
    await expect(page.getByText('Event active')).toBeVisible({ timeout: 30_000 });
    await after('Activate event', presses);
    await expectFacts(c, fundedInXlm(c, { asked: { payments: 2 } }), 'funded once, without a mouse');
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

// ---------------------------------------------------------------- 3. another account, before the wallet opens

/** The person switches their wallet to another account. */
const switchAccount = (page: Page) =>
  page.evaluate((secret) => {
    localStorage.setItem('novagift_dev_wallet_secret_2', secret);
    localStorage.setItem('novagift_dev_wallet_account', '2');
  }, Keypair.random().secret());

/** The person leaves the browser's window, does something elsewhere (in the wallet app), and comes back: the page loses the focus and gets it again, from the browser itself. */
async function awayAndBack(page: Page, elsewhere: () => Promise<void>): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false }); // else the page would never lose it
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
  await expect.poll(() => page.evaluate(() => document.hasFocus()), { message: 'the page has lost the focus' }).toBe(false);
  await elsewhere();
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
}

for (const kind of ['conversion', 'payment'] as const) {
  for (const [name, when] of [['noticed', 'after the page has noticed'], ['at-once', 'in the same moment']] as const) {
    test(`the wallet moves to another account while the ${kind} is being prepared, and the server's answer comes ${when}: no wallet window, nothing sent, nothing of the event on the page`, async ({ browser }) => {
      test.setTimeout(4 * 60_000);
      const c = await start(browser, `moved-${kind}-${name}`, 2);
      const { page } = c;
      try {
        let prepared!: () => void;
        let letGo!: () => void;
        const answered = new Promise<void>((done) => (prepared = done));
        const go = new Promise<void>((done) => (letGo = done));
        const path = kind === 'conversion' ? /\/funding\/conversions\/[^/]+\/prepare$/ : /\/deposits\/prepare$/;
        await page.route(
          (url) => path.test(url.pathname),
          async (route) => {
            const response = await route.fetch(); // the server has prepared it; the page has not heard
            prepared();
            await go;
            await route.fulfill({ response }).catch(() => {}); // the page may have given up on it
          },
        );
        if (kind === 'conversion') await getQuote(page);
        await page.getByTestId(kind === 'conversion' ? 'usdc-convert' : 'fund-with-wallet').click();
        await answered;
        await expect(prompt(page)).toHaveCount(0);
        if (name === 'noticed') {
          await awayAndBack(page, () => switchAccount(page));
          await expect(page.getByTestId('project-forbidden')).toBeVisible({ timeout: 30_000 });
        } else {
          await switchAccount(page); // the page has not had the focus back, and knows nothing
        }
        letGo();
        await expect(page.getByTestId('project-forbidden')).toBeVisible({ timeout: 30_000 });
        await nothingOfTheEvent(c, page);
        await page.waitForTimeout(5_000); // a window or a submission that came late would show
        await expect(prompt(page)).toHaveCount(0);
        const now = await facts(c);
        c.record.note(`the page read ${now.released.conversions + now.released.payments} prepared transaction(s) from the late answer`);
        expect(now, 'no wallet was asked, and nothing moved').toEqual(nothing({ released: now.released, priceRequests: kind === 'conversion' ? 1 : 0 }));
        expect(now.released.conversions + now.released.payments + now.released.unreadable).toBeLessThanOrEqual(1);
        await moneyCheck(c);
      } finally {
        await finish(c);
      }
    });
  }
}

// ---------------------------------------------------------------- 4. signed out in another tab

for (const kind of ['conversion', 'payment'] as const) {
  test(`signed out in another tab while the wallet asks about a ${kind}: the window closes unsigned, nothing is sent, and neither tab shows the event`, async ({ browser }) => {
    test.setTimeout(4 * 60_000);
    const c = await start(browser, `signed-out-${kind}`, 2);
    const { page } = c;
    try {
      const other = await open(browser, c, 'tab');
      if (kind === 'conversion') {
        await getQuote(page);
        await askConversion(page);
      } else {
        await askPayment(page);
      }
      await other.page.getByRole('button', { name: 'Disconnect wallet' }).click();
      const pressed = Date.now();
      await expect(prompt(page), 'nobody pressed anything in the wallet').toHaveCount(0, { timeout: 30_000 });
      c.record.note(`the wallet's window closed ${Math.round((Date.now() - pressed) / 100) / 10} s after the press in the other tab`);
      for (const tab of [page, other.page]) {
        await expect(tab.getByText(/Connect your wallet to manage this/)).toBeVisible({ timeout: 30_000 });
        await nothingOfTheEvent(c, tab);
      }
      await c.record.words('Signed out in another tab', page.locator('main').first());
      await page.waitForTimeout(3_000);
      const want = kind === 'conversion' ? nothing({ released: { conversions: 1 }, asked: { conversions: 1 }, priceRequests: 1 }) : nothing({ released: { payments: 1 }, asked: { payments: 1 } });
      await expectFacts(c, want, 'asked once, and nothing left the wallet');
      await moneyCheck(c);
    } finally {
      await finish(c);
    }
  });
}

// ---------------------------------------------------------------- 5. a payment overtakes the second approval

/** Converted, then 6 XLM from another app of the same wallet, while the wallet asks for the second approval. */
async function overtaken(browser: Browser, name: string): Promise<{ c: Case; hash: string }> {
  const c = await start(browser, name, 2);
  await convert(c.page);
  await askPayment(c.page);
  return { c, hash: await payFromOutside(c.rig, c.who.host, c.books.distribution, 6, c.books.memo) };
}
/** The other app's payment alone funded the event; the converted 6 XLM are in the wallet: 6 bought, 6 paid, two fees. */
const fundedByTheOther = (c: Case, handed: 0 | 1) =>
  convertedOnly(c, {
    released: { payments: 1 }, asked: { payments: 1 }, handedOver: { payments: handed }, onLedger: { payments: 1 }, event: { gained: whole(6), funded: whole(6), deposits: 1 }, spent: { xlm: xlmDown(0, 2) },
  });
/**
 * What the card says of the converted XLM is written down, not judged: the server closes a conversion as soon as
 * nothing is due (closeConverted in server/src/lib/studio-conversion.ts), so the page has nothing to say it from.
 */
async function afterwards(c: Case, handed: 0 | 1): Promise<void> {
  const { page } = c;
  await c.record.words('Funded by the other payment', card(page));
  await page.waitForTimeout(3_000);
  await expectFacts(c, fundedByTheOther(c, handed), 'one payment, the other app\'s; the approved one never landed');
  c.record.note(`the conversion afterwards: ${(await conversionOf(c)).state}; the card names the converted XLM: ${/converted USDC|arrived in your wallet/.test(await card(page).innerText()) ? 'yes' : 'no'}`);
  await comeBack(c, c.windows[0]);
  await funded(page);
  await c.record.words('The same, after the page was loaded again', card(page));
  await expectFacts(c, fundedByTheOther(c, handed), 'nothing more happens by itself');
  await expectSheet(c, { funded: 6, available: 6 });
}

test('6 XLM from another app arrive while the wallet asks for the second approval, and nobody knows of them yet: the approved payment is sent and the ledger refuses it, the event has 6 XLM once, and the converted 6 stay in the wallet', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const { c } = await overtaken(browser, 'overtaken');
  const { page } = c;
  try {
    const approved = Date.now();
    await approve(page);
    // Both payments were made with the same sequence number of the same account, so only one of them can ever land.
    await expect(page.getByTestId('funding-status')).toHaveText('Funded', { timeout: 150_000 });
    c.record.note(`Funded ${Math.round((Date.now() - approved) / 1000)} s after the approval`);
    await expect(card(page)).toContainText('another transaction of your account took its place, so it can no longer arrive. It is no longer held, and nothing left your wallet for it.');
    await expect(card(page)).toContainText('Found and recorded a payment for this event.');
    await afterwards(c, 1);
  } finally {
    await finish(c);
  }
});

/**
 * NovaGift knows of the other payment before the approval. The approved payment is held back, and the card names it
 * until it can no longer arrive (the wallet might have sent it by itself). What ends that, and what each button does
 * meanwhile, is written down; that none of them asks the wallet is judged.
 */
for (const [name, how] of [['left-alone', 'left alone'], ['asked-again', 'with a press on every button of it before the payment\'s time is over']] as const) {
  test(`the same, and NovaGift has recorded the other payment before the approval: the approved payment is not sent at all, and the page says so (${how})`, async ({ browser }) => {
    test.setTimeout(9 * 60_000);
    const { c, hash } = await overtaken(browser, `overtaken-and-known-${name}`);
    const { page, record } = c;
    try {
      const [{ validUntilMs }] = (await releasesOf(c)).filter((r) => r.is === 'payment');
      expect((await c.api.recordDeposit(c.projectId, hash)).status, 'recorded by its hash, from elsewhere').toBeLessThan(300);
      await approve(page);
      await expect(card(page)).toContainText('so the payment you just approved was not sent by NovaGift', { timeout: PROMPT_TIMEOUT });
      await funded(page);
      await page.waitForTimeout(3_000);
      await record.words('The approved payment was held back', card(page));
      const box = page.getByTestId('usdc-checking-deposit');
      const left = () => Math.round((validUntilMs - Date.now()) / 1000);
      const clock = () => (left() >= 0 ? `${left()} s before the payment's time limit` : `${-left()} s after the payment's time limit`);
      const boxShown = async () => ((await box.count()) ? 'shown' : 'gone');
      /** Every button of the box and the card's own ways to pay: which there are, and what a press on each does. No wallet may ask. */
      const pressAll = async (when: string) => {
        const buttons = page.locator('[data-testid="usdc-checking-deposit"] button, [data-testid="fund-with-wallet"], [data-testid="usdc-fund-event"], [data-testid="usdc-resume-funding"], [data-testid="deposit-recheck"]');
        const names = await buttons.evaluateAll((all) => all.map((el) => ({ id: el.getAttribute('data-testid') ?? '', text: (el.textContent ?? '').trim(), on: !(el as HTMLButtonElement).disabled })));
        record.note(`${clock()} the card offers: ${names.map((b) => `"${b.text}"${b.on ? '' : ' (off)'}`).join(', ') || 'no such button'}`);
        for (const b of names.filter((one) => one.on)) {
          const button = page.getByTestId(b.id).first();
          if (!(await button.count()) || !(await button.isEnabled())) {
            record.note(`"${b.text}" was gone or off before its turn`);
            continue;
          }
          await button.click();
          await page.waitForTimeout(20_000); // the server looks at the ledger once in 15 seconds
          await expect(prompt(page), `"${b.text}" asks no wallet`).toHaveCount(0);
          await record.words(`${when}: after a press on "${b.text}"`, card(page));
          record.note(`${when}, after a press on "${b.text}": the box is ${await boxShown()}`);
        }
      };
      record.note(`the approval was refused; the box is ${await boxShown()}, ${clock()}; Activate event can be pressed: ${(await page.getByTestId('activate-project').isEnabled()) ? 'yes' : 'no'}`);
      if (name === 'asked-again') await pressAll('before the limit');
      // Nobody touches the page until well after the limit: a ledger closed more than 5 s after it proves the end.
      if (await box.count()) {
        const gone = await expect(box).toHaveCount(0, { timeout: Math.max(0, left() * 1000) + 75_000 }).then(() => true, () => false);
        record.note(gone ? `the box went by itself, ${-left()} s after the limit` : `the box is still shown ${-left()} s after the limit, with nobody pressing anything`);
        await record.words('After the payment\'s time limit', card(page));
        if (!gone) await pressAll('after the limit');
      }
      await pressAll('once the box is gone');
      await afterwards(c, 0);
    } finally {
      await finish(c);
    }
  });
}

// ---------------------------------------------------------------- 6. an answer that never arrives

test('the answer to the first quote is lost: one more press shows that quote with the time it has left, for one price request, and it still pays the event', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const c = await start(browser, 'quote-answer-lost', 2);
  const { page } = c;
  try {
    let lost: { status: number; expiresAt?: string } | null = null;
    await page.route(
      (url) => url.pathname.endsWith('/funding/conversions/quote'),
      async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as { attempt?: { expiresAt: string } };
        lost = { status: response.status(), expiresAt: body.attempt?.expiresAt };
        await route.abort('connectionreset');
      },
      { times: 1 },
    );
    await page.getByTestId('funding-source-usdc').check();
    await page.getByTestId('usdc-get-quote').click();
    await expect(refusal(page)).toBeVisible({ timeout: PROMPT_TIMEOUT });
    await expect(page.getByTestId('usdc-quote')).toHaveCount(0);
    await c.record.words('The answer to the quote was lost', card(page));
    await page.waitForTimeout(12_000);
    const again = await pressForQuote(page);
    expect(lost!.expiresAt, 'the server had made a quote').toBeTruthy();
    expect(again.expiresAt, 'the same quote').toBe(lost!.expiresAt);
    await expect(page.getByTestId('usdc-quote')).toBeVisible();
    const left = Number(/\d+/.exec(await page.getByTestId('usdc-countdown').innerText())![0]);
    const really = (Date.parse(again.expiresAt!) - Date.now()) / 1000;
    c.record.note(`the quote shows ${left} s left; its time limit is ${Math.round(really)} s away`);
    expect(left, 'the time it has left, not a new 60 seconds').toBeLessThanOrEqual(48);
    expect(Math.abs(left - really)).toBeLessThanOrEqual(7); // a quote is shown as ended 5 seconds before its limit
    await c.record.words('One more press', card(page));
    await expectFacts(c, nothing({ priceRequests: 1 }), 'one price request for two presses');
    await askConversion(page);
    await approve(page);
    await expect(converted(page)).toBeVisible({ timeout: 60_000 });
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c), 'and one price request in all');
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

// ---------------------------------------------------------------- 7. too little XLM for the fees

test('too little XLM for the two network fees: the page names the amount and no price is asked for; after 1 XLM has arrived the same press works', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  // 1.5 XLM is what an account with a USDC line must keep; 100 stroops are free, and the two approvals need 200.
  const c = await start(browser, 'no-xlm-for-fees', 2, { host: { xlm: 15_000_100n } });
  const { page } = c;
  try {
    expect(await pressForQuote(page)).toMatchObject({ error: 'insufficient_fee_balance' });
    await expect(refusal(page)).toHaveAttribute('data-code', 'insufficient_fee_balance');
    await expect(refusal(page)).toContainText('0.00002 XLM');
    await c.record.words('Too little XLM for the fees', card(page));
    await expectFacts(c, nothing(), 'refused before any price was asked for');
    await payFromOutside(c.rig, await stranger(c.rig), c.who.host.publicKey(), 1);
    const again = await pressForQuote(page);
    expect(again.error, 'the same press').toBeUndefined();
    await expect(page.getByTestId('usdc-quote')).toBeVisible();
    await expect(refusal(page)).toHaveCount(0);
    await askConversion(page);
    await approve(page);
    await expect(converted(page)).toBeVisible({ timeout: 60_000 });
    await pay(page);
    await expectFacts(c, fundedFromUsdc(c, { spent: { xlm: xlmDown(-1, 2) } }), 'funded from USDC, with one price request');
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await finish(c);
  }
});

// ---------------------------------------------------------------- 8. an organizer who comes back

interface Seen {
  at: number;
  what: string;
}
interface ReturningHost {
  /** The page, while this process is connected to its browser. */
  page: Page;
  wire: Wire;
  /** Another tab is put in front, and this process lets go of the browser. */
  leave(): Promise<void>;
  /** The event's tab is put in front again. Returns when. */
  comeBack(): Promise<number>;
  /** Connects again and returns what the page went through, and the page. */
  seen(): Promise<{ page: Page; timeline: Seen[] }>;
  close(): Promise<void>;
}

/**
 * The organizer's second browser, started apart from the test's own. Playwright keeps every page it is connected to
 * "visible" and "focused", whatever tab is in front, so nobody can be away from a page it holds. Here the page is
 * opened and signed in through Playwright, which then disconnects; the tabs are switched by the browser itself (its
 * own /json/activate), and the page hears the browser's own visibilitychange. What the page went through meanwhile
 * is written down in the page and read afterwards.
 */
async function returningHost(c: Case): Promise<ReturningHost> {
  const profile = mkdtempSync(join(tmpdir(), 'novagift-returning-host-'));
  const child = spawn(
    chromium.executablePath(),
    ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--window-size=1440,1050', 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const at = await new Promise<string>((done, fail) => {
    let said = '';
    const late = setTimeout(() => fail(new Error('the second browser did not start')), 20_000);
    child.stderr.on('data', (data: Buffer) => {
      said += String(data);
      const found = /DevTools listening on ws:\/\/([^/]+)\//.exec(said);
      if (!found) return;
      clearTimeout(late);
      done(`http://${found[1]}`);
    });
  });
  const connect = (): Promise<Browser> => chromium.connectOverCDP(at, { noDefaults: true });
  let link = await connect();
  const [context] = link.contexts();
  await context.addInitScript((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), c.who.host.secret());
  const page = await context.newPage();
  const wire = await watchWire(page, c.rig);
  await answerPrivacyNotice(page);
  await page.setViewportSize({ width: 1440, height: 960 });
  const address = `${c.rig.web}/studio/projects/${c.projectId}`;
  await page.goto(address);
  await expect(page.getByTestId('funding-amount-due')).toHaveText(`${c.dueXlm} XLM`, { timeout: 30_000 });
  await expect(page.getByTestId('fund-with-wallet')).toBeEnabled();
  await page.evaluate(() => {
    const seen: Array<{ at: number; what: string }> = [];
    (window as unknown as { novagiftJourneySeen: typeof seen }).novagiftJourneySeen = seen;
    document.addEventListener('visibilitychange', (event) => seen.push({ at: Date.now(), what: `${document.visibilityState}${event.isTrusted ? '' : ' (made by a script)'}` }));
    let last = '';
    const read = () => {
      const status = document.querySelector('[data-testid="funding-status"]');
      const box = status?.closest('section');
      const standing = [...(box?.querySelectorAll('[role="alert"], [role="status"], [data-testid="funding-last-look"]') ?? [])].map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
      const what = [`status: ${status?.textContent?.trim() ?? 'no card'}`, ...standing].join(' | ');
      if (what !== last) seen.push({ at: Date.now(), what: (last = what) });
    };
    read();
    new MutationObserver(read).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  const tab = async () => ((await (await fetch(`${at}/json/list`)).json()) as Array<{ id: string; url: string; type: string }>).find((t) => t.type === 'page' && t.url.startsWith(address))!;
  return {
    page,
    wire,
    leave: async () => {
      await link.close(); // lets go of the browser, which stays open
      const opened = await fetch(`${at}/json/new?about:blank`, { method: 'PUT' });
      expect(opened.status, 'another tab is in front').toBe(200);
    },
    comeBack: async () => {
      expect((await fetch(`${at}/json/activate/${(await tab()).id}`)).status, 'the tab is in front again').toBe(200);
      return Date.now();
    },
    seen: async () => {
      if (!link.isConnected()) link = await connect();
      const now = link.contexts()[0].pages().find((p) => p.url().startsWith(address))!;
      return { page: now, timeline: await now.evaluate(() => (window as unknown as { novagiftJourneySeen: Array<{ at: number; what: string }> }).novagiftJourneySeen) };
    },
    close: async () => {
      await link.close().catch(() => {});
      const gone = new Promise<void>((done) => child.once('exit', () => done()));
      child.kill();
      await gone;
      // Its helpers write for a moment longer, so the folder is emptied again until it stays away.
      await expect
        .poll(() => {
          try {
            rmSync(profile, { recursive: true, force: true });
          } catch {
            // written to while it was being emptied: once more
          }
          return existsSync(profile);
        }, { timeout: 20_000, intervals: [250] })
        .toBe(false);
    },
  };
}

for (const [name, before] of [
  ['nothing', 'having pressed nothing'],
  ['quote-refused', 'having been refused a quote while the first browser\'s wallet was open'],
  ['payment-refused', 'having been refused a payment while the first browser\'s wallet was open'],
] as const) {
  test(`an organizer comes back to the page in a second browser, ${before}, after the first has funded the event: it says Funded by itself, and nothing else of it is out of date`, async ({ browser }) => {
    test.setTimeout(9 * 60_000);
    const c = await start(browser, `coming-back-${name}`, 2);
    const { page, record } = c;
    const second = await returningHost(c);
    try {
      await getQuote(page);
      await askConversion(page);
      if (name !== 'nothing') {
        if (name === 'quote-refused') await second.page.getByTestId('funding-source-usdc').check();
        await second.page.getByTestId(name === 'quote-refused' ? 'usdc-get-quote' : 'fund-with-wallet').click();
        await expect(second.page.getByRole('button', { name: 'Check again' }).first()).toBeVisible({ timeout: PROMPT_TIMEOUT });
        await expect(prompt(second.page), 'one wallet asks, not two').toHaveCount(0);
      }
      await record.words('Second browser, before it is left', card(second.page));
      expect(await second.wire.releases(), 'nothing was prepared for the second browser').toEqual([]);
      await second.leave();
      await approve(page);
      await expect(converted(page)).toBeVisible({ timeout: 60_000 });
      await pay(page);
      await record.words('First browser, funded', card(page));

      const back = await second.comeBack();
      await page.waitForTimeout(45_000);
      let { page: late, timeline } = await second.seen();
      const fundedAt = () => timeline.find((s) => s.at >= back - 1_000 && s.what.startsWith('status: Funded'))?.at;
      if (fundedAt() === undefined) {
        await page.waitForTimeout(Math.max(0, back + 180_000 - Date.now()));
        ({ page: late, timeline } = await second.seen());
      }
      const told = (list: Seen[]) => list.map((s) => `${((s.at - back) / 1000).toFixed(1)} s ${s.what}`).join(' // ');
      record.note(`the second browser, seconds counted from the return: ${told(timeline)}`);
      expect(timeline.map((s) => s.what).filter((what) => /^(hidden|visible)/.test(what)), 'the browser itself told the page that it was left and came back').toEqual(['hidden', 'visible']);
      await record.words('Second browser, after the return', card(late));
      const byItself = fundedAt();
      record.note(byItself === undefined ? 'three minutes after the return the second browser does not say Funded' : `Funded by itself ${((byItself - back) / 1000).toFixed(1)} s after the return`);
      if (byItself === undefined) {
        await late.getByRole('button', { name: 'Check again' }).or(late.getByRole('button', { name: 'Refresh', exact: true })).first().click();
        await late.waitForTimeout(20_000);
        await record.words('Second browser, after Check again', card(late));
      }
      expect(byItself, 'Funded, without a press').toBeDefined();
      // Of a finished matter no word stands on the card: no refusal, no "in progress", no payment that may be on its way.
      await expect(card(late).getByRole('alert')).toHaveCount(0);
      await expect(card(late)).not.toContainText(/in progress|not settled yet|may already be on the way|still needed/i);
      // Whether the button of an earlier look is left over is written down, and what a press on it does.
      const leftOver = card(late).getByRole('button', { name: 'Check again' });
      record.note(`"Check again" is left on the funded card: ${(await leftOver.count()) ? 'yes' : 'no'}`);
      if (await leftOver.count()) {
        await leftOver.first().click();
        await late.waitForTimeout(20_000);
        await record.words('Second browser, after a press on the Check again that was left', card(late));
        record.note(`after a press on it, it is there: ${(await leftOver.count()) ? 'yes' : 'no'}`);
        await expect(late.getByTestId('funding-status')).toHaveText('Funded');
        await expect(prompt(late), 'no wallet is asked').toHaveCount(0);
      }
      await expectFacts(c, fundedFromUsdc(c), 'funded once, by the first browser');
      await expectSheet(c, { funded: 6, available: 6 });
    } finally {
      await second.close();
      await finish(c);
    }
  });
}
