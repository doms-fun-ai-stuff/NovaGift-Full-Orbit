import { expect, test, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from '../support/api';
import { pressToCreate } from '../support/creations';
import { friendbot } from '../support/ledger';
import { loadRig } from '../support/rig';
import {
  bell, bellPanel, bellRows, bellUnread, claimAndThank, expectBell, fillGift, inbox, openBell, openFrontDoor, sendGift, shot, switchableSender, walletButton, watchThanks,
  type Gift, type Sender,
} from './thanks-kit';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

/**
 * Where the thank-you screens meet the account-isolation layer (sim). A wallet change in one tab
 * signs the other tabs out and mounts their pages afresh (lib/walletScope). Each case here is one
 * thing a person can be in the middle of when that happens:
 * the bell open, the list of thank-yous open, a note open from the list, a thank-you half written
 * on the recipient's side, a gift on its way at the front door, and "Show more" with a lapsed session.
 *
 * Hard assertions: nothing of the previous wallet stays on screen, nothing typed by a person who
 * is not that wallet is lost, and nothing is paid twice or to the wrong place.
 */

const NOTE = 'Seam note: private words for the sender 💙';
const ITEM = 'You received a thank-you';
/** One gift was paid and one thank-you came: that thank-you, and the design the gift unlocked. */
const BOTH = ['Thank-you, unread', 'Holo Blue unlocked, unread'];
const bodyText = (page: Page) => page.locator('body').innerText();

/** The sender signs out in a second tab of the same browser, which is then closed. */
async function signOutInAnotherTab(sender: Sender) {
  const second = await sender.context.newPage();
  await second.goto('/create');
  await walletButton(second, true).click();
  await expect(walletButton(second, false)).toBeVisible();
  await second.close();
}

/** Connects again in this tab (a tab that followed a sign-out stays signed out until the person does this). */
async function connectHere(page: Page) {
  if (await walletButton(page, false).isVisible()) await walletButton(page, false).click();
  await expect(walletButton(page, true)).toBeVisible();
}

test.describe('Thank-you screens and the account-isolation layer: the seams', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(() => loadRig().mode !== 'sim', 'simulation only');
  let a: Sender;
  const gifts: Gift[] = [];

  test.beforeAll(async ({ browser }) => {
    const rig = loadRig();
    a = await switchableSender(browser, rig);
    gifts.push(await sendGift(a, rig));
    await claimAndThank(rig, gifts[0], NOTE);
    await expectBell(a.api, { paidGifts: 1, thanks: ['unread'] });
  });
  test.afterAll(async () => {
    await a?.context.close();
  });

  test('the bell is open when the sender signs out in another tab', async () => {
    const page = a.page;
    await page.goto('/create');
    await connectHere(page);
    await expect.poll(() => bellUnread(page), { timeout: 10_000 }).toBe(2);
    await openBell(page);
    expect(await bellRows(page)).toEqual(BOTH);
    const opens = watchThanks(page);

    await signOutInAnotherTab(a);
    await expect(walletButton(page, false)).toBeVisible();
    await expect(bell(page)).toHaveAttribute('aria-label', 'Notifications, signed out');
    expect(await page.getByText(ITEM).count(), 'no generic item is left on the page').toBe(0);
    const panelStillOpen = await bellPanel(page).isVisible();
    test.info().annotations.push({ type: 'bell panel after the sign-out elsewhere', description: panelStillOpen ? 'still open' : 'closed' });
    await expect(page.getByTestId('thank-you-closed'), 'no note was open: no notice about one').toHaveCount(0);
    // Opening the bell now tells the person what happened and offers the way back.
    await openBell(page);
    await expect(page.getByTestId('bell-signed-out')).toContainText('You are signed out.');
    await expect(page.getByTestId('bell-signed-out-why')).toHaveText('You signed out, or changed wallet, in another tab.');
    expect(opens.filter((c) => c.kind === 'open')).toHaveLength(0);
    await shot(page, 's1-bell-open-signed-out-elsewhere', false);
    await page.getByTestId('bell-sign-in').click();
    await expect(walletButton(page, true)).toBeVisible();
    await expect.poll(() => bellRows(page), { timeout: 10_000 }).toEqual(BOTH);
    await expect(page.getByTestId('bell-signed-out-why')).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  test('the list of thank-yous is open, then a note from it, when the sender signs out in another tab', async () => {
    const page = a.page;
    await page.goto('/activity#thank-yous');
    await connectHere(page);
    const rows = page.getByTestId('thank-you-item');
    await expect(rows).toHaveCount(1, { timeout: 10_000 });

    await signOutInAnotherTab(a);
    await expect(walletButton(page, false)).toBeVisible();
    expect(await rows.count(), 'no row is left').toBe(0);
    const signedOut = page.getByTestId('thank-you-list-signed-out');
    await expect(signedOut).toContainText('You are signed out.');
    await expect(signedOut.getByTestId('thank-you-list-signed-out-why')).toHaveText('You signed out, or changed wallet, in another tab.');
    await expect(page.getByText('No thank-yous yet')).toHaveCount(0);
    await shot(page, 's2-list-signed-out-elsewhere');

    // Sign in from the list, open the note, and sign out elsewhere while it is on screen.
    await signedOut.getByRole('button', { name: 'Sign in to see your thank-yous' }).click();
    await expect(rows).toHaveCount(1, { timeout: 10_000 });
    await rows.first().click();
    await expect(page.getByTestId('thank-you-text')).toHaveText(NOTE);
    await signOutInAnotherTab(a);
    const notice = page.getByTestId('thank-you-closed');
    await expect(notice.getByTestId('thank-you-closed-why')).toHaveText('This thank-you was closed because you signed out, or changed wallet, in another tab.');
    expect((await bodyText(page)).includes(NOTE), 'the note left the page with the sign-out').toBe(false);
    expect(await page.evaluate((note) => document.documentElement.innerHTML.includes(note), NOTE)).toBe(false);
    expect((await bodyText(page)).includes(gifts[0].email), 'the recipient is not named any more').toBe(false);
    await shot(page, 's3-note-open-signed-out-elsewhere', false);
    await notice.getByRole('button', { name: 'Close' }).click();
    await expect(notice).toHaveCount(0);
    expect(await rows.count()).toBe(0);
  });

  test("the gift's own page in Studio: the sender's note, a thank-you that may be waiting, and after it was opened, that it arrived", async () => {
    const rig = loadRig();
    const page = a.page;
    const SECOND = `${NOTE} (second gift)`;
    await page.goto('/create');
    await connectHere(page);
    gifts.push(await sendGift(a, rig, { note: 'For the garden, with love.' }));
    await claimAndThank(rig, gifts[1], SECOND);

    // A fresh page load: nothing has been opened in this tab.
    await page.goto(`/studio/projects/${gifts[1].projectId}`);
    await connectHere(page);
    const calls = watchThanks(page);
    const panel = page.getByTestId('gift-thank-you');
    await expect(panel.getByTestId('gift-own-note')).toHaveText('For the garden, with love.');
    await expect(panel).toContainText(`Your note to ${gifts[1].email}, signed ${gifts[1].senderName}`);
    const state = panel.getByTestId('gift-thank-you-state');
    await expect(state).toHaveAttribute('data-state', 'maybe', { timeout: 10_000 });
    await expect(state).toContainText('You have a thank-you you have not opened yet. It may be for this gift');
    await page.waitForTimeout(1500);
    expect(calls.filter((c) => c.kind === 'open'), 'the page opens nothing by itself (opening marks it read)').toHaveLength(0);
    expect((await bodyText(page)).includes(SECOND), 'no private words on the gift page').toBe(false);
    await expectBell(a.api, { paidGifts: 2, thanks: ['unread', 'read'] }); // and it is still unread on the server
    await shot(page, 's7-gift-page-thank-you-maybe');

    // The way from here: the list, where the newest thank-you is opened.
    await state.getByRole('link', { name: 'See your thank-yous' }).click();
    await expect(page).toHaveURL(/\/activity#thank-yous$/);
    const rows = page.getByTestId('thank-you-item');
    await expect(rows).toHaveCount(2, { timeout: 10_000 });
    await rows.first().click();
    await expect(page.getByTestId('thank-you-text')).toHaveText(SECOND);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('thank-you-detail')).toHaveCount(0);

    // Back on the gift's page (same tab, no reload): it arrived, and it opens from here.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/studio/projects/${gifts[1].projectId}$`));
    await expect(state).toHaveAttribute('data-state', 'arrived', { timeout: 10_000 });
    await expect(state).toContainText('A thank-you for this gift arrived on ');
    expect((await bodyText(page)).includes(SECOND), 'still no private words until it is opened').toBe(false);
    await shot(page, 's8-gift-page-thank-you-arrived', false);
    await state.getByTestId('gift-thank-you-open').click();
    await expect(page.getByTestId('thank-you-text')).toHaveText(SECOND);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('thank-you-detail')).toHaveCount(0);

    // What remains (needs a field from the server): after a reload the page no longer knows which gift it answered.
    await page.reload();
    await connectHere(page);
    await expect(state).toHaveAttribute('data-state', 'maybe', { timeout: 10_000 });
    await expect(page.getByText('No thank-you has arrived for this gift yet.'), 'it never claims there is none').toHaveCount(0);
    await expect(state).toContainText('Open your thank-yous to see whether one is for this gift.');
  });

  test('a recipient is half-way through a thank-you in a browser whose wallet signs out in another tab: the note stays', async () => {
    const rig = loadRig();
    // The same person sends and receives in one browser: tab 1 is the sender's front door, tab 2 a gift they were sent.
    const b = await switchableSender(a.context.browser()!, rig);
    const gift = await sendGift(b, rig); // any gift; who sent it does not matter to the recipient's page
    await connectHere(a.page);
    const claim = await a.context.newPage();
    await answerPrivacyNotice(claim);
    await claim.goto(gift.link);
    await claim.getByRole('button', { name: 'Use my connected wallet' }).click();
    await expect(claim.getByTestId('wallet-address-input')).toHaveValue(a.key.publicKey());
    await claim.getByTestId('claim-confirm').click();
    await expect(claim.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: 90_000 });
    await claim.getByTestId('thanks-open').click();
    await claim.getByRole('button', { name: 'Write my own' }).click();
    const typed = 'Half a thank-you, still being wr';
    await claim.getByTestId('thanks-note').fill(typed);
    const thanks = watchThanks(claim);

    await signOutInAnotherTab(a); // the wallet leaves the browser while the note is being written
    await claim.waitForTimeout(1500);
    await shot(claim, 's4-recipient-note-after-sign-out-elsewhere');
    await expect(claim.getByTestId('thanks-note'), 'the words typed so far are still in the note').toHaveValue(typed);
    await expect(claim.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    // And it can still be sent: the thank-you belongs to this browser's reply key, not to a wallet.
    await claim.getByTestId('thanks-note').fill(`${typed}itten. Done!`);
    await claim.getByTestId('thanks-send').click();
    await expect(claim.getByTestId('thanks-sent-text')).toHaveText(`${typed}itten. Done!`);
    expect(thanks.filter((c) => c.method === 'POST').map((c) => [c.kind, c.status, c.scheme])).toEqual([['gift', 200, 'GiftReply']]);
    await claim.close();
    await b.context.close();
  });

  test('the wallet leaves in another tab while a gift is on its way at the front door: nothing is paid, and the gift waits for its sender', async () => {
    const page = a.page;
    await page.goto('/create');
    await connectHere(page);
    await openFrontDoor(page);
    const email = inbox('seam');
    await fillGift(page, { amount: '2', email, senderName: 'Jules', note: 'A seam gift.' });
    // The answer to "prepare the payment" is held: the gift exists on the server, nothing is paid yet.
    let release = () => {};
    const gate = new Promise<void>((done) => (release = done));
    let reached = () => {};
    const arrived = new Promise<void>((done) => (reached = done));
    await page.route('**/api/qr/projects/*/standard/prepare', async (route) => {
      const answer = await route.fetch();
      reached();
      await gate;
      await route.fulfill({ response: answer }).catch(() => {});
    });
    const payments: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (request.method() === 'POST' && /\/(transactions|deposit|deposits)\b/.test(url.pathname)) payments.push(url.pathname.replace(/[A-Za-z0-9_-]{16,}/g, '<id>'));
    });
    await pressToCreate(page, () => page.getByTestId('gift-send').click());
    await arrived;

    await signOutInAnotherTab(a);
    await expect(walletButton(page, false)).toBeVisible();
    release();
    await page.waitForTimeout(3000);
    await page.unroute('**/api/qr/projects/*/standard/prepare');
    const after = await bodyText(page);
    await shot(page, 's5-front-door-after-sign-out-elsewhere');
    expect(after.includes(email), 'the recipient address of the departed wallet is not on the page').toBe(false);
    expect(after.includes('A seam gift.'), 'nor the note').toBe(false);
    await expect(page.getByTestId('gift-sent')).toHaveCount(0);
    expect(payments, 'no payment was started after the wallet left').toEqual([]);
    test.info().annotations.push({ type: 'front door after the wallet left mid-send', description: (await page.getByTestId('gift-connect').isVisible()) ? 'blank form, "Connect your wallet to send"' : 'other' });
    await expect(page.getByTestId('gift-signed-out-why'), 'the empty form says why, and what is kept').toHaveText(
      'You signed out, or changed wallet, in another tab. This form was cleared. A gift you had already started sending is kept: connect the same wallet to continue it.',
    );

    // The sender connects again: the started gift is theirs and waits, unpaid, to be continued.
    await connectHere(page);
    await expect(page.getByRole('heading', { name: 'Your gift' })).toBeVisible({ timeout: 10_000 });
    const resumed = await bodyText(page);
    expect(resumed.includes(email), 'the sender sees their own started gift again').toBe(true);
    const projects = (await a.api.raw<{ projects?: Array<{ name: string; status: string }> } | Array<{ name: string; status: string }>>('GET', '/api/qr/projects')).body;
    const list = Array.isArray(projects) ? projects : projects.projects ?? [];
    const mine = list.filter((p) => p.name === `Gift for ${email}`);
    test.info().annotations.push({ type: 'server: projects for the interrupted gift', description: JSON.stringify(mine.map((p) => p.status)) });
    expect(mine.length, 'one project, not two').toBe(1);
    await shot(page, 's6-front-door-resumed');
  });

  test('another wallet connects in another tab while a gift is on its way at the front door: the newcomer sees and pays nothing of it', async () => {
    const rig = loadRig();
    const c = await switchableSender(a.context.browser()!, rig);
    const other = Keypair.random();
    await friendbot(rig, other.publicKey());
    const page = c.page;
    try {
      await page.goto('/create');
      await connectHere(page);
      await openFrontDoor(page);
      const email = inbox('switch');
      await fillGift(page, { amount: '2', email, senderName: 'Jules', note: 'A gift from the first wallet.' });
      let release = () => {};
      const gate = new Promise<void>((done) => (release = done));
      let reached = () => {};
      const arrived = new Promise<void>((done) => (reached = done));
      await page.route('**/api/qr/projects/*/standard/prepare', async (route) => {
        const answer = await route.fetch();
        reached();
        await gate;
        await route.fulfill({ response: answer }).catch(() => {});
      });
      const writes: string[] = [];
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (request.method() !== 'GET' && /\/(api\/qr\/projects|transactions)\b/.test(url.pathname)) writes.push(`${request.method()} ${url.pathname.replace(/[A-Za-z0-9_-]{16,}/g, '<id>')}`);
      });
      await pressToCreate(page, () => page.getByTestId('gift-send').click());
      await arrived;
      const before = writes.length;

      // In a second tab of the same browser the first wallet disconnects and another one connects.
      const second = await c.context.newPage();
      await second.goto('/create');
      await walletButton(second, true).click();
      await expect(walletButton(second, false)).toBeVisible();
      await second.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), other.secret());
      await walletButton(second, false).click();
      await expect(walletButton(second, true)).toBeVisible();

      await expect(walletButton(page, false), 'the first tab is signed out, not handed to the other wallet').toBeVisible();
      release();
      await page.waitForTimeout(3000);
      await page.unroute('**/api/qr/projects/*/standard/prepare');
      await expect(page.getByTestId('gift-signed-out-why')).toContainText('You signed out, or changed wallet, in another tab.');
      await expect(page.getByTestId('gift-sent')).toHaveCount(0);
      expect((await bodyText(page)).includes(email)).toBe(false);
      expect(writes.slice(before), 'nothing was created, paid or sent after the wallet changed').toEqual([]);

      // The person at the first tab connects: it is the other wallet now, and it gets an empty form of its own.
      await connectHere(page);
      await page.waitForTimeout(2000);
      await shot(page, 's9-front-door-other-wallet');
      const text = await bodyText(page);
      expect(text.includes(email), "the first wallet's recipient is not shown to the other wallet").toBe(false);
      expect(text.includes('A gift from the first wallet.'), 'nor its note').toBe(false);
      await expect(page.getByRole('heading', { name: 'Your gift' }), 'no started gift is offered to the other wallet').toHaveCount(0);
      await expect(page.getByTestId('gift-email')).toHaveValue('');
      await expect(page.getByTestId('gift-signed-out-why')).toHaveCount(0);
      expect(writes.slice(before), 'connecting paid and sent nothing').toEqual([]);

      const listOf = async (api: StudioApi) => {
        const body = (await api.raw<{ projects?: Array<{ name: string; status: string }> } | Array<{ name: string; status: string }>>('GET', '/api/qr/projects')).body;
        return Array.isArray(body) ? body : body.projects ?? [];
      };
      expect(await listOf(await StudioApi.signIn(rig, other)), 'the other wallet owns no project').toEqual([]);
      const firstWallets = (await listOf(c.api)).filter((p) => p.name === `Gift for ${email}`);
      test.info().annotations.push({ type: "server: the first wallet's interrupted gift", description: JSON.stringify(firstWallets.map((p) => p.status)) });
      expect(firstWallets.length, 'the first wallet has its one started gift, unpaid').toBe(1);
      await second.close();
    } finally {
      await c.context.close();
    }
  });
});
