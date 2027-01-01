import { devices, expect, test, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { openMenu } from '../support/browser';
import { friendbot } from '../support/ledger';
import { loadRig } from '../support/rig';
import {
  bell, bellPanel, bellRows, bellUnread, claimAndThank, expectBell, notifications, openBell, sendGift, shot, switchableSender, thankYouRow, walletButton, watchFor, watchThanks,
  type Gift, type Sender,
} from './thanks-kit';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

/**
 * The sender's side on a shared screen (sim): what is left to see after the sender signs out,
 * when another wallet signs in at the same browser, when an answer arrives late, and when the
 * sign-out happens in another tab. Also the keyboard alone and a phone.
 *
 * Privacy invariants are hard assertions, and nothing here is declared an expected failure any more:
 * defects 3, 5 and 6 and first-time-user D13 were fixed in the bell, and
 * defect 4 (a sign-out in another tab) by the account-isolation layer.
 *
 * With that layer a sign-out or wallet change in another tab signs this tab out too, mounts its pages
 * afresh, and (with the simulation's wallet) keeps it signed out across a reload until the person
 * connects again. A thank-you that was open at that moment is replaced by a notice that says why it
 * closed and how to read it again.
 *
 * The setup needs the revision 2 server: the two thank-yous are written with the reply key the
 * redeem answer carries (claimAndThank in thanks-kit.ts).
 */

const NOTE_A = 'Private words for the sender only 💙';
const NOTE_B = 'A second private note';
const LONG_LOCAL = 'a.very.long.recipient.address.that.keeps.going.and.going.and.going.on'.slice(0, 64); // the longest local part an address may have
const ITEM = 'You received a thank-you';
const SIGN_IN = 'Sign in with the wallet that sent this gift to read it.';
const CLOSED_ELSEWHERE = 'This thank-you was closed because you signed out, or changed wallet, in another tab.';
const KEPT = 'It is kept for you: open it again from the bell, or from Thank-yous on the Activity page.';
const NOTHING_YET = 'No notifications yet';
const items = (page: Page) => bellPanel(page).getByTestId('bell-item');
/** The whole bell once the newer note was read: it, the older one that nobody opens before the phone does, and the design that the first gift unlocked. */
const LISTED = ['Thank-you', 'Thank-you, unread', 'Holo Blue unlocked, unread'];

const bodyText = (page: Page) => page.locator('body').innerText();
const inDom = (page: Page, text: string) => page.evaluate((t) => document.documentElement.innerHTML.includes(t), text);

async function openNewest(page: Page) {
  await openBell(page);
  await thankYouRow(page).click();
}

test.describe('Thank-you: the sender\'s side on a shared screen', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(() => loadRig().mode !== 'sim', 'simulation only');
  let a: Sender;
  let other: Keypair;
  const gifts: Gift[] = [];

  test.beforeAll(async ({ browser }) => {
    const rig = loadRig();
    expect(LONG_LOCAL.length).toBe(64);
    a = await switchableSender(browser, rig);
    other = Keypair.random();
    await friendbot(rig, other.publicKey());
    gifts.push(await sendGift(a, rig, { email: `${LONG_LOCAL}@inbox.test` }));
    await claimAndThank(rig, gifts[0], NOTE_B);
    gifts.push(await sendGift(a, rig));
    await claimAndThank(rig, gifts[1], NOTE_A);
    await expectBell(a.api, { paidGifts: 2, thanks: ['unread', 'unread'] });
  });
  test.afterAll(async () => {
    await a?.context.close();
  });

  test('the keyboard alone: the dialog traps focus, Escape closes it, and nothing is left behind', async () => {
    const page = a.page;
    await page.goto('/create');
    await expect.poll(() => bellUnread(page)).toBe(3);
    await openNewest(page);
    const dialog = page.getByTestId('thank-you-detail');
    await expect(page.getByTestId('thank-you-text')).toHaveText(NOTE_A);
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="thank-you-detail"]')), 'focus is inside the dialog').toBe(true);
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="thank-you-detail"]')), 'Tab stays inside the dialog').toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(await inDom(page, NOTE_A), 'the note leaves the page with the dialog').toBe(false);
  });

  test('the keyboard alone: a thank-you in the bell can be reached and opened without a mouse', async () => {
    // Was defect 3: bell items were click-only divs. They are buttons now.
    const page = a.page;
    await page.goto('/create');
    await bell(page).focus();
    await page.keyboard.press('Enter');
    await expect(bellPanel(page)).toBeVisible();
    // Focus is in the panel as soon as it opens (it is attached at the end of the page, 49 controls away by Tab).
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'focus moved into the bell panel').toBe('Notifications');
    let reached = false;
    let presses = 0;
    for (; presses < 3 && !reached; presses += 1) {
      await page.keyboard.press('Tab');
      reached = await page.evaluate((item) => document.activeElement?.getAttribute('data-testid') === 'bell-item' && (document.activeElement?.textContent ?? '').includes(item), ITEM);
    }
    test.info().annotations.push({ type: 'Tab presses from the open bell to the first thank-you', description: String(presses) });
    expect(reached, 'Tab reaches a thank-you item in the open bell panel within three presses').toBe(true);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('thank-you-detail')).toBeVisible({ timeout: 3000 });
    await expect(page.getByTestId('thank-you-text')).toHaveText(NOTE_A);
    await page.keyboard.press('Escape');
    // Escape closed the thank-you only: the bell is still open and focus is back on the item that was opened.
    await expect(page.getByTestId('thank-you-detail')).toHaveCount(0);
    await expect(items(page).first()).toBeFocused();
    // Space opens one too (the same one again: the older note stays unread for the tests that follow).
    await page.keyboard.press('Space');
    await expect(page.getByTestId('thank-you-text')).toHaveText(NOTE_A);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('thank-you-detail')).toHaveCount(0);
    // Escape again closes the bell and puts focus back on it.
    if (await bellPanel(page).isVisible()) {
      await items(page).first().focus();
      await page.keyboard.press('Escape');
    }
    await expect(bellPanel(page)).toHaveCount(0);
    await expect(bell(page)).toBeFocused();
  });

  test('a late answer: the sender signs out in another tab while the note is on its way; it is never painted, and this tab says why', async () => {
    const rig = loadRig();
    const page = a.page;
    await page.goto('/create');
    const second = await a.context.newPage();
    await second.goto('/create');
    await expect(walletButton(second, true)).toBeVisible();
    await expect.poll(() => bellUnread(page)).toBeGreaterThan(0);

    const text = await watchFor(page, 'thank-you-text');
    await text.arm();
    let release = () => {};
    const gate = new Promise<void>((done) => (release = done));
    let reached = () => {};
    const arrived = new Promise<void>((done) => (reached = done));
    await page.route('**/api/thanks/notifications/*/open', async (route) => {
      const answer = await route.fetch(); // the server answers with the note …
      reached();
      await gate; // … which is held on the wire
      await route.fulfill({ response: answer }).catch(() => {}); // the page has given the request up by then
    });
    await openNewest(page);
    await expect(page.getByTestId('thank-you-detail')).toContainText('Opening…');
    await arrived;

    await walletButton(second, true).click(); // signed out in the other tab
    await expect(walletButton(second, false)).toBeVisible();
    // This tab is signed out with it, and its pages are mounted afresh. The thank-you that was opening is
    // replaced by a notice: why it closed, who may read it, and where it is found again.
    const notice = page.getByTestId('thank-you-closed');
    await expect(notice.getByTestId('thank-you-closed-why')).toHaveText(CLOSED_ELSEWHERE);
    await expect(page.getByTestId('thank-you-denied')).toHaveText(SIGN_IN);
    await expect(notice.getByTestId('thank-you-closed-how')).toHaveText(KEPT);
    await expect(page.getByTestId('thank-you-detail'), 'the dialog that was opening is gone').toHaveCount(0);
    await expect(walletButton(page, false), 'this tab is signed out too').toBeVisible();
    release();
    await page.waitForTimeout(1500);
    expect(await text.seen(), 'the late note was never in the page, not even for a frame').toBe(0);
    expect(await inDom(page, NOTE_A)).toBe(false);
    await expect(page.getByTestId('thank-you-denied')).toHaveText(SIGN_IN);
    await expect(page.getByTestId('thank-you-view-gift')).toHaveCount(0);
    // The notice knows nothing of the note: not the recipient, not the gift.
    const said = await notice.innerText();
    for (const secret of [NOTE_A, gifts[1].email, gifts[1].projectId]) expect(said.includes(secret), 'the notice holds nothing private').toBe(false);
    await shot(page, 'c1-late-answer', false);
    await page.unroute('**/api/thanks/notifications/*/open');
    await page.keyboard.press('Escape');
    await expect(notice).toHaveCount(0);
    await expect(bell(page), 'closing the notice puts focus on the bell, where the note is found again').toBeFocused();
    // What the server did meanwhile: it marked the item read although nobody saw the note.
    const server = await notifications(a.api);
    test.info().annotations.push({ type: 'server after the discarded answer', description: `unread ${server.totalUnread}, newest read ${server.recentNotifications[0].read}` });
    await second.close();
    expect(rig.mode).toBe('sim');
  });

  test('after a sign-out in another tab, this tab opens nothing; signing in here brings the note back', async () => {
    // Was defect 4 for the note: this tab kept its session in memory and could open the note again.
    const page = a.page; // the previous test left this tab open; the sender signed out in the other tab
    const opens = watchThanks(page);
    // The bell knows at once: it lists nothing, not even a generic item, and says "signed out".
    await expect(bell(page)).toHaveAttribute('aria-label', 'Notifications, signed out');
    await openBell(page);
    expect(await items(page).count(), 'no bell item in a tab whose sender signed out elsewhere').toBe(0);
    const panel = page.getByTestId('bell-signed-out');
    await expect(panel).toContainText('You are signed out.');
    await expect(page.getByTestId('thank-you-text')).toHaveCount(0);
    await shot(page, 'c2-other-tab-signed-out', false);
    expect(opens.filter((c) => c.kind === 'open'), 'the server is not asked').toHaveLength(0);

    // A reload does not sign this tab in again behind the person's back.
    await page.reload();
    await expect(walletButton(page, false)).toBeVisible();
    await expect(bell(page)).toHaveAttribute('aria-label', 'Notifications, signed out');
    expect(await inDom(page, gifts[1].email), 'nothing of the sender on the reloaded page').toBe(false);

    // The way back the notice named: sign in here, and the note opens from the bell again.
    await openBell(page);
    await page.getByTestId('bell-sign-in').click();
    await expect(walletButton(page, true)).toBeVisible();
    await expect(items(page).first()).toBeVisible({ timeout: 10_000 });
    await items(page).first().click();
    await expect(page.getByTestId('thank-you-text')).toHaveText(NOTE_A);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('thank-you-detail')).toHaveCount(0);
    if (await bellPanel(page).isVisible()) await page.keyboard.press('Escape');
  });

  test('after a sign-out in another tab, this tab no longer shows the sender\'s gifts', async () => {
    // Was defect 4 (declared with test.fail until the account-isolation layer landed): the other tabs stayed
    // signed in and Studio still listed the gifts and their recipients there.
    const page = a.page;
    // This tab is signed in and showing the sender's own gifts in Studio; the sender then signs out in a second tab.
    await page.goto('/studio/projects');
    await expect(walletButton(page, true)).toBeVisible();
    await expect.poll(async () => (await bodyText(page)).includes(gifts[1].email), { timeout: 20_000, message: 'the sender sees their own gift in Studio first' }).toBe(true);
    const second = await a.context.newPage();
    await second.goto('/create');
    await walletButton(second, true).click();
    await expect(walletButton(second, false)).toBeVisible();
    await second.close();
    // No reload, no navigation: the list goes by itself.
    await expect(walletButton(page, false)).toBeVisible();
    const atOnce = await bodyText(page);
    expect(gifts.some((g) => atOnce.includes(g.email)), 'a recipient address is listed in a tab of a signed-out sender').toBe(false);
    await expect(page.getByTestId('thank-you-closed'), 'no thank-you was open, so no notice about one').toHaveCount(0);
    await openMenu(page);
    await page.getByRole('link', { name: 'Projects', exact: true }).click(); // in-app navigation, no reload
    await expect(page).toHaveURL(/\/studio\/projects$/);
    await page.waitForTimeout(2500);
    await shot(page, 'c2b-other-tab-studio');
    const listed = await bodyText(page);
    expect(gifts.some((g) => listed.includes(g.email)), 'a recipient address is listed in a tab of a signed-out sender').toBe(false);
  });

  test('signed out in this tab: the note, the label, the amount and the gift are gone at once; a stale bell item opens nothing', async () => {
    const page = a.page;
    await page.goto('/create');
    // The other tab's sign-out signed this tab out too, and a reload does not undo that: the person connects again.
    await expect(walletButton(page, false)).toBeVisible();
    await walletButton(page, false).click();
    await expect(walletButton(page, true)).toBeVisible();
    // The bell is read as soon as that sign-in completes (was defect 5: up to 30 s later).
    await expect.poll(() => bellUnread(page), { timeout: 10_000 }).toBeGreaterThan(0);
    await openNewest(page);
    await expect(page.getByTestId('thank-you-text')).toHaveText(NOTE_A);
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByTestId('gift-last')).toContainText(gifts[1].email);

    const opens = watchThanks(page);
    await walletButton(page, true).click();
    await expect(walletButton(page, false)).toBeVisible();
    const after = await bodyText(page);
    for (const secret of [NOTE_A, NOTE_B, gifts[0].email, gifts[1].email, LONG_LOCAL]) expect(after.includes(secret), 'nothing private on the page after sign-out').toBe(false);
    await expect(page.getByTestId('gift-last')).toHaveCount(0);
    expect(await inDom(page, NOTE_A)).toBe(false);
    await shot(page, 'c3-signed-out', false);

    // The bell says "signed out" at once: no count, no item to open, and the server is asked nothing.
    await expect(bell(page)).toHaveAttribute('aria-label', 'Notifications, signed out');
    await openBell(page);
    await expect(items(page)).toHaveCount(0);
    await expect(bellPanel(page).getByText(ITEM)).toHaveCount(0);
    expect(opens.filter((c) => c.kind === 'open')).toHaveLength(0);
    await shot(page, 'c4-bell-signed-out', false);
    await page.keyboard.press('Escape');

    // The gift's own page, reached with the browser's history or a bookmark, shows nothing of it either.
    await page.goto(`/studio/projects/${gifts[1].projectId}`);
    await page.waitForTimeout(1500);
    const project = await bodyText(page);
    for (const secret of [gifts[1].email, NOTE_A]) expect(project.includes(secret), 'the gift page shows nothing while signed out').toBe(false);
    await shot(page, 'c5-project-signed-out');
  });

  test('signed out: the bell is empty straight away, says "signed out" (never "No notifications yet"), and signs in from there', async () => {
    // Was defect 5: the bell kept the last wallet's count and generic items until its next 30 s poll.
    const page = a.page;
    await page.goto('/create');
    // Sign in again in this tab, load the bell, then sign out and look at once.
    await walletButton(page, false).click();
    await expect(walletButton(page, true)).toBeVisible();
    await page.reload();
    await expect.poll(() => bellUnread(page), { timeout: 10_000 }).toBeGreaterThan(0);
    const unread = await bellUnread(page);
    // From here on: were the words "No notifications yet" ever on the page?
    await page.evaluate((words) => {
      const w = window as unknown as { __saidNothingYet: boolean };
      w.__saidNothingYet = false;
      new MutationObserver(() => {
        if ((document.body.textContent ?? '').includes(words)) w.__saidNothingYet = true;
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    }, NOTHING_YET);
    await openBell(page);
    expect(await bellRows(page)).toEqual(LISTED);
    await walletButton(page, true).click();
    await expect(walletButton(page, false)).toBeVisible();
    // At once: the same look that shows the wallet as disconnected shows the bell as signed out.
    expect(await bell(page).getAttribute('aria-label')).toBe('Notifications, signed out');
    await openBell(page);
    expect(await items(page).count()).toBe(0);
    const panel = page.getByTestId('bell-signed-out');
    await expect(panel).toContainText('You are signed out.');
    await expect(bellPanel(page).getByText(NOTHING_YET)).toHaveCount(0);
    await expect(bellPanel(page).getByRole('link', { name: 'All thank-yous' })).toHaveCount(0);
    await shot(page, 'c4b-bell-signed-out-panel', false);

    // "Sign in to see notifications" is the app's ordinary sign-in: the wallet connects, and the bell is the sender's again.
    await panel.getByRole('button', { name: 'Sign in to see notifications' }).click();
    await expect(walletButton(page, true)).toBeVisible();
    await expect.poll(() => bellUnread(page), { timeout: 10_000 }).toBe(unread);
    await openBell(page);
    expect(await bellRows(page)).toEqual(LISTED);
    expect(await page.evaluate(() => (window as unknown as { __saidNothingYet: boolean }).__saidNothingYet), '"No notifications yet" was never on the page through sign-out and sign-in').toBe(false);
    await page.keyboard.press('Escape');
  });

  test('another wallet signs in at the same browser: it sees nothing of the first sender\'s thank-you, gift or last-gift line', async () => {
    const page = a.page;
    await page.goto('/create');
    if (await walletButton(page, false).isVisible()) await walletButton(page, false).click();
    await expect(walletButton(page, true)).toBeVisible();
    await page.reload();
    await expect.poll(() => bellUnread(page), { timeout: 10_000 }).toBeGreaterThan(0);
    const opens = watchThanks(page);

    // The first sender leaves; a second person connects their own wallet in the same tab, no reload.
    await walletButton(page, true).click();
    await expect(walletButton(page, false)).toBeVisible();
    await page.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), other.secret());
    await walletButton(page, false).click();
    await expect(walletButton(page, true)).toBeVisible();
    await expect(page.getByTestId('gift-send')).toBeVisible();

    const now = await bodyText(page);
    for (const secret of [NOTE_A, NOTE_B, gifts[0].email, gifts[1].email]) expect(now.includes(secret), 'nothing of the first sender on the page').toBe(false);
    await expect(page.getByTestId('gift-last')).toHaveCount(0);

    // The bell is the second wallet's own from the first look: nothing of the first sender's, not even a generic item.
    await openBell(page);
    expect(await items(page).count(), 'none of the first sender\'s items is listed for the second wallet').toBe(0);
    await expect.poll(() => bellUnread(page), { timeout: 10_000 }).toBe(0);
    await expect(items(page)).toHaveCount(0);
    expect(opens.filter((c) => c.kind === 'open')).toHaveLength(0);
    await shot(page, 'c6-other-wallet-bell', false);
    await page.keyboard.press('Escape');
    expect(await inDom(page, NOTE_A)).toBe(false);

    // The first sender's gift page, from the address bar, as the second wallet.
    await page.goto(`/studio/projects/${gifts[1].projectId}`);
    await page.waitForTimeout(2000);
    const project = await bodyText(page);
    for (const secret of [gifts[1].email, NOTE_A]) expect(project.includes(secret), 'the first sender\'s gift page shows nothing to the second wallet').toBe(false);
    // After a reload the bell is the second wallet's own: empty.
    await page.goto('/create');
    await expect.poll(() => bellUnread(page), { timeout: 20_000 }).toBe(0);
    // Nothing of the first sender's notes was ever marked or changed by the second wallet.
    await expectBell(a.api, { paidGifts: 2, thanks: ['read', 'unread'] });
  });

  test('a sender who leaves the tab open for 20 minutes is still told about the thank-you', async ({ browser }) => {
    // Was defect 6: the wallet session lasts 15 minutes; when it lapsed the bell emptied without a word
    // and stayed empty until a reload. The bell now signs in again before its read when the connected
    // wallet signs without a prompt (the simulation's wallet), and says "signed out" otherwise.
    const rig = loadRig();
    const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 960 }, timezoneId: 'UTC' });
    await context.addInitScript((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), a.key.secret());
    const page = await context.newPage();
    await answerPrivacyNotice(page);
    await page.clock.install(); // time runs normally until it is moved
    await page.goto('/create');
    const connect = page.getByTestId('gift-connect');
    await expect(connect.or(page.getByTestId('gift-send'))).toBeVisible();
    if (await connect.isVisible()) await connect.click();
    await expectBell(a.api, { paidGifts: 2, thanks: ['read', 'unread'] });
    await openBell(page);
    await expect.poll(() => bellRows(page), { timeout: 10_000 }).toEqual(LISTED);
    expect(await bellUnread(page)).toBe(2);
    const signIns: number[] = [];
    page.on('response', (response) => {
      if (/\/auth\/sep10\/verify/.test(new URL(response.url()).pathname)) signIns.push(response.status());
    });

    // Twenty minutes pass with the tab open: the page's own clock, so the page sees its session as lapsed.
    await page.clock.fastForward('20:00');
    await page.waitForTimeout(1500);
    await expect(bellPanel(page).getByText(NOTHING_YET), 'a lapsed session is never "No notifications yet"').toHaveCount(0);
    test.info().annotations.push({ type: 'bell right after the 20 minutes (the page sees its session as lapsed)', description: `${await bell(page).getAttribute('aria-label')}; sign-ins so far ${JSON.stringify(signIns)}` });
    // The server's clock did not move, so a session issued now would look expired on arrival to a page
    // twenty minutes ahead. Put the page's clock back and let the bell's next read come round.
    await page.clock.setSystemTime(new Date());
    await expect
      .poll(async () => {
        await page.clock.runFor(31_000);
        return { unread: await bellUnread(page), listed: await bellRows(page) };
      }, { timeout: 30_000, message: 'the bell signed in again by itself and shows the thank-yous' })
      .toEqual({ unread: 2, listed: LISTED });
    await shot(page, 'c9-after-20-minutes', false);
    test.info().annotations.push({ type: 'sign-in answers seen after the 20 minutes', description: JSON.stringify(signIns) });
    expect(signIns.filter((status) => status === 200).length, 'the lapsed session was replaced by a new sign-in, not kept').toBeGreaterThanOrEqual(1);
    await expect(bellPanel(page).getByText(NOTHING_YET)).toHaveCount(0);
    await context.close();
  });

  test('a new day, a new session, straight to Studio: the bell shows the waiting thank-yous as soon as the page has signed in', async ({ browser }) => {
    // First-time-user D13: a page that signs in on load showed "No notifications yet" for up to 30 s.
    const rig = loadRig();
    const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 960 }, timezoneId: 'UTC' });
    await context.addInitScript((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), a.key.secret());
    await context.addInitScript((words) => {
      // From the first moment: was "No notifications yet" ever on the page?
      (window as unknown as { __saidNothingYet: boolean }).__saidNothingYet = false;
      new MutationObserver(() => {
        if ((document.body?.textContent ?? '').includes(words)) (window as unknown as { __saidNothingYet: boolean }).__saidNothingYet = true;
      }).observe(document, { subtree: true, childList: true, characterData: true });
    }, NOTHING_YET);
    const page = await context.newPage();
    await answerPrivacyNotice(page);
    await expectBell(a.api, { paidGifts: 2, thanks: ['read', 'unread'] });
    await page.goto('/studio/projects');
    await openBell(page); // opened at once, before the page has finished signing in
    await expect(bellPanel(page)).toBeVisible();
    const started = Date.now();
    await expect.poll(() => bellRows(page), { timeout: 10_000 }).toEqual(LISTED);
    test.info().annotations.push({ type: 'bell filled after (ms)', description: String(Date.now() - started) });
    expect(await bellUnread(page)).toBe(2);
    expect(await page.evaluate(() => (window as unknown as { __saidNothingYet: boolean }).__saidNothingYet), '"No notifications yet" was never shown while thank-yous were waiting').toBe(false);
    await context.close();
  });

  test('on a phone: the bell opens, the detail fits with a 64-character address in the heading, nothing scrolls sideways', async ({ browser }) => {
    const rig = loadRig();
    const context = await browser.newContext({ ...devices['Pixel 5'], baseURL: rig.web });
    await context.addInitScript((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), a.key.secret());
    const page = await context.newPage();
    await answerPrivacyNotice(page);
    await page.goto('/create');
    const connect = page.getByTestId('gift-connect');
    if (await connect.isVisible().catch(() => false)) await connect.click();
    await expect(bell(page)).toBeVisible();
    await openBell(page);
    // A page that had to sign in on load fills its bell as soon as the sign-in completes (was defect 5: up to 30 s).
    await expect(items(page).first()).toBeVisible({ timeout: 10_000 });
    await shot(page, 'c7-phone-bell', false);
    expect(await bellRows(page)).toEqual(LISTED);
    await thankYouRow(page, 1).click(); // the older one: the long address
    const dialog = page.getByTestId('thank-you-detail');
    await expect(dialog.getByRole('heading')).toHaveText(`${LONG_LOCAL}@inbox.test sent you a thank-you`);
    await expect(page.getByTestId('thank-you-text')).toHaveText(NOTE_B);
    await page.waitForTimeout(600);
    await shot(page, 'c8-phone-detail', false);
    const fits = await dialog.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const heading = el.querySelector('h2')!.getBoundingClientRect();
      return { dialogInView: box.left >= 0 && box.right <= window.innerWidth + 1, headingInDialog: heading.right <= box.right + 1 && el.scrollWidth <= el.clientWidth + 1 };
    });
    expect(fits).toEqual({ dialogInView: true, headingInDialog: true });
    for (const id of ['thank-you-view-gift', 'thank-you-back']) await expect(page.getByTestId(id)).toBeInViewport();
    await context.close();
  });
});
