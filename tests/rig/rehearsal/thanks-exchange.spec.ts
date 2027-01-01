import { expect, test } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { guest } from '../support/api';
import { expectCounters } from '../support/browser';
import { balance, expectOnLedger, waitForTransaction, xlm } from '../support/ledger';
import { loadRig } from '../support/rig';
import { gotoClaim, reloadClaim, watchReceipts } from '../support/rehearsal-kit';
import {
  bell, bellPanel, bellRows, bellUnread, expectBell, openBell, claimGift, directThanks, newSender, noteOf, notifications, recipientBrowser, RECEIPT_TIMEOUT, replyKeyFootprint,
  replyKeyOf, sendGift, shot, tokenOf, watchThanks, type Gift, type Sender,
  watchReferrers,
} from './thanks-kit';

/**
 * The private thank-you, first time against the real server (sim): a sender sends 3 XLM at the
 * front door, the recipient claims on a phone in a separate browser, the receipt turns to paid,
 * and the recipient sends one note. Four gifts, one per kind of note (each preset, one emoji,
 * 240 code points). The sender then reads them from the bell. Every screen is compared with what
 * the API returned for the same moment and with the simulated ledger.
 *
 * Contract revision 2: the note is authorised by the reply key the redeem answer gives the browser
 * that redeemed. That browser shows the typed words once, from memory, and after a reload only
 * "Thank-you sent" and the date; any other browser with the same link gets the receipt and makes
 * no thank-you request. NEEDS THE REVISION 2 SERVER (the redeem answer must carry the key).
 */

const PRESETS = ['You made my day 💙', 'That was so thoughtful'];

test.describe('Thank-you: the real exchange in two browsers', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(() => loadRig().mode !== 'sim', 'simulation only');
  let sender: Sender;
  const gifts: Gift[] = [];
  const notes: string[] = [];

  test.beforeAll(async ({ browser }) => {
    sender = await newSender(browser, loadRig());
  });
  test.afterAll(async () => {
    await sender?.context.close();
  });

  test('recipient: pending says nothing of "received"; paid says "You received 3 XLM"; preset 1 is sent; a reload shows only that it was sent; a fresh browser gets the receipt alone', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig, { amount: '3' });
    gifts.push(gift);
    const funding = await sender.api.funding(gift.projectId);
    const deposit = await waitForTransaction(rig, funding.deposits[0].txHash);
    const distribution = deposit.operations[0].destination;

    const phone = await recipientBrowser(browser, rig);
    // Frame-level watch: "You received" must never be in the page while the receipt is not confirmed.
    await phone.context.addInitScript(() => {
      const w = window as unknown as { __early: string[] };
      w.__early = [];
      new MutationObserver(() => {
        const received = document.querySelector('[data-testid="thanks-received"]');
        const receipt = document.querySelector('[data-testid="claim-receipt"]');
        if (received && receipt?.getAttribute('data-status') !== 'confirmed') w.__early.push(receipt?.getAttribute('data-status') ?? 'none');
      }).observe(document, { subtree: true, childList: true, attributes: true });
    });
    const page = phone.page;
    const polled = watchReceipts(page);
    const calls = watchThanks(page);
    const referrers = watchReferrers(page);
    const wallet = Keypair.random().publicKey();

    await test.step('before the claim: the amount and the sender, no thank-you request', async () => {
      await gotoClaim(page, gift.link);
      await expect(page.getByText('Jules sent you a gift.')).toBeVisible();
      await expect(page.getByTestId('gift-thanks')).toHaveCount(0);
      expect(calls).toHaveLength(0);
    });

    await test.step('claim: while the payout is not confirmed the page says "on its way", never "received"', async () => {
      await page.getByTestId('wallet-address-input').fill(wallet);
      await page.getByTestId('claim-confirm').click();
      await expect(page.getByTestId('claim-success')).toBeVisible();
      await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
      await expect(page.getByTestId('thanks-received')).toHaveText('You received 3 XLM');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Gift received');
      expect(await page.evaluate(() => (window as unknown as { __early: string[] }).__early), '"You received" was never shown with an unconfirmed receipt').toEqual([]);
      // The offer was asked for only once the payout was confirmed: with the reply key in the header, and no query string.
      expect(calls.map((c) => [c.method, c.status, c.scheme, c.query])).toEqual([['GET', 200, 'GiftReply', false]]);
      expect(polled.at(-1)?.status).toBe('confirmed');
    });

    await test.step('the reply key: in localStorage under a digest name only; never the address bar, sessionStorage, or beside the link\'s token', async () => {
      expect(await replyKeyFootprint(page, tokenOf(gift.link))).toEqual({ keyNames: ['ng.reply.<digest>'], keyInSessionStorage: false, keyInAddress: false, credentialStored: false });
    });

    await test.step('the paid screen agrees with the API and the ledger: amount, asset, network, hash', async () => {
      const pass = (await guest.pass(rig, tokenOf(gift.link))).body as unknown as {
        amount: string; assetCode: string; status: string; walletAddress: string;
        payout: { status: string; amountAtomic: string; txHash: string; deliveredAsset: string; destination: string };
      };
      expect([pass.status, pass.amount, pass.assetCode, pass.payout.status, pass.payout.amountAtomic, pass.payout.deliveredAsset]).toEqual(['REDEEMED', '3', 'XLM', 'confirmed', String(xlm(3)), 'XLM']);
      const settings = await guest.settings(rig);
      expect(settings.body.network).toBe('simulated');
      await expect(page.getByTestId('thanks-network')).toHaveText('Local simulation');
      await expect(page.getByTestId('thanks-network')).toHaveAttribute('data-network', 'simulated');
      await expect(page.getByTestId('claim-receipt')).toContainText('Paid: 3 XLM');
      await expect(page.getByTestId('claim-receipt')).toContainText(pass.payout.txHash);
      await expectOnLedger(rig, pass.payout.txHash, { type: 'create_account', source: distribution, destination: wallet, amount: xlm(3) });
      expect(await balance(rig, wallet)).toBe(xlm(3));
      const [payout] = await sender.api.payouts(gift.projectId);
      expect([payout.status, payout.destination, payout.amountAtomic, payout.txHash]).toEqual(['confirmed', wallet, String(xlm(3)), pass.payout.txHash]);
    });

    await test.step('the three actions: View receipt focuses the receipt, Done hides the row, a reload brings it back', async () => {
      const actions = page.getByTestId('gift-thanks').getByRole('button');
      await expect(actions).toHaveText(['Send a thank-you', 'View receipt', 'Done']);
      await page.getByTestId('thanks-view-receipt').click();
      expect(await page.evaluate(() => document.activeElement?.querySelector('[data-testid="claim-receipt"]') !== null)).toBe(true);
      await expect(page.getByTestId('claim-receipt')).toBeInViewport();
      await page.getByTestId('thanks-done').click();
      await expect(actions).toHaveCount(0);
      await expect(page.getByTestId('claim-receipt')).toBeVisible();
      expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
      await reloadClaim(page);
      await expect(page.getByTestId('thanks-open')).toBeVisible();
    });

    await test.step('each preset can be chosen; Skip sends nothing; preset 1 is sent as exactly {"text": …}', async () => {
      await page.getByTestId('thanks-open').click();
      await expect(page.getByTestId('thanks-compose')).toContainText('Send a thank-you to Jules');
      await expect(page.getByTestId('thanks-send')).toBeDisabled();
      for (const preset of [...PRESETS].reverse()) {
        await page.getByRole('button', { name: preset }).click();
        await expect(page.getByRole('button', { name: preset })).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByTestId('thanks-send')).toBeEnabled();
      }
      await page.getByTestId('thanks-skip').click();
      await expect(page.getByTestId('thanks-compose')).toHaveCount(0);
      expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
      await page.getByTestId('thanks-open').click();
      // The choice made before Skip is still selected.
      await expect(page.getByRole('button', { name: PRESETS[0] })).toHaveAttribute('aria-pressed', 'true');
      await shot(page, 'a1-compose-preset');
      await page.getByTestId('thanks-send').click();
      await expect(page.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
      await expect(page.getByTestId('thanks-sent-text')).toHaveText(PRESETS[0]);
      const posts = calls.filter((c) => c.method === 'POST');
      expect(posts.map((c) => [c.status, c.body])).toEqual([[200, JSON.stringify({ text: PRESETS[0] })]]);
      // Review T5: the page's address is the gift's credential, so no thank-you request may name the page it came
      // from. Read from the headers the browser really sent, for the read and for the send.
      await referrers.settled();
      expect([...new Set(referrers.thanks.map((r) => r.method))].sort(), 'reads and the send were both seen').toEqual(['GET', 'POST']);
      expect(referrers.thanks.filter((r) => r.sent), 'no thank-you request carried a Referer header').toEqual([]);
      test.info().annotations.push({ type: "the page's other API requests that carried a Referer (the control: the header is visible to this check)", description: `${referrers.others.filter(Boolean).length} of ${referrers.others.length}` });
      notes.push(PRESETS[0]);
      await shot(page, 'a2-sent');
      // No way to send another; the receipt is unchanged.
      await expect(page.getByTestId('thanks-open')).toHaveCount(0);
      await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    });

    await test.step('reload in the same browser: "Thank-you sent" and the date, no text; nothing of the note or the link\'s token stored', async () => {
      await reloadClaim(page);
      await expect(page.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
      await expect(page.getByTestId('thanks-sent').locator('time')).toBeVisible();
      await expect(page.getByTestId('thanks-sent-text')).toHaveCount(0);
      expect((await page.locator('body').innerText()).includes(PRESETS[0]), 'the words are not on the page after a reload').toBe(false);
      await expect(page.getByTestId('thanks-open')).toHaveCount(0);
      const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
      expect(stored.includes(tokenOf(gift.link)) || stored.includes(PRESETS[0])).toBe(false);
      // Every thank-you request this browser made carried the reply key in the header, and nothing in the URL.
      expect(calls.every((c) => c.scheme === 'GiftReply' && !c.query)).toBe(true);
    });

    await test.step('the link alone is not enough: the email credential is refused on both thank-you routes, and no text ever comes back', async () => {
      const payoutId = ((await guest.pass(rig, tokenOf(gift.link))).body as unknown as { payout: { id: string } }).payout.id;
      const withLink = `ClaimPass ${tokenOf(gift.link)}`;
      expect(await directThanks(rig, payoutId, withLink)).toMatchObject({ status: 401, error: 'invalid_credential', hasText: false });
      expect(await directThanks(rig, payoutId, withLink, 'Written by someone holding the link')).toMatchObject({ status: 401, error: 'invalid_credential' });
      // With the key: the reply's time, never its words.
      const withKey = await directThanks(rig, payoutId, `GiftReply ${await replyKeyOf(page)}`);
      expect([withKey.status, withKey.reply !== null, withKey.hasText]).toEqual([200, true, false]);
      await phone.context.close();
    });

    await test.step('the same link in a fresh browser: the receipt exactly as before, no offer, no note, and no thank-you request at all', async () => {
      const later = await recipientBrowser(browser, rig, false);
      const laterCalls = watchThanks(later.page);
      await gotoClaim(later.page, gift.link);
      await expect(later.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(later.page.getByTestId('thanks-received')).toHaveText('This gift was paid: 3 XLM');
      await expect(later.page.getByRole('heading', { level: 1 })).toHaveText('This gift was collected');
      await later.page.waitForTimeout(2000);
      await expect(later.page.getByTestId('thanks-open')).toHaveCount(0);
      await expect(later.page.getByTestId('thanks-sent')).toHaveCount(0);
      expect((await later.page.locator('body').innerText()).includes(PRESETS[0])).toBe(false);
      expect(laterCalls, 'a browser without the key asks the thank-you routes nothing').toHaveLength(0);
      expect((await replyKeyFootprint(later.page, tokenOf(gift.link))).keyNames).toEqual([]);
      // Their money did not move again, and exactly one note is held for the sender (its words are read in the sender's test below).
      expect(await balance(rig, wallet)).toBe(xlm(3));
      expect((await notifications(sender.api)).recentNotifications.filter((n) => n.type === 'thank_you')).toHaveLength(1);
      await later.context.close();
    });
  });

  test('sender: the bell shows the first thank-you without a reload, within one poll', async () => {
    // The sender's tab has been sitting on the "gift sent" summary all along.
    const before = await notifications(sender.api);
    expect([before.totalUnread, before.recentNotifications.map((n) => [n.type, n.title, n.message, n.read])]).toEqual([2, [['thank_you', 'Thank-you', 'You received a thank-you', false], ['system', 'Holo Blue unlocked', 'You reached 10 Aura Points. Use it on your next gift.', false]]]);
    await expect.poll(() => bellUnread(sender.page), { timeout: 45_000, message: 'the bell catches up with the server within one 30 s poll' }).toBe(2);
  });

  test('recipient: preset 2, one emoji, and "Write my own" at 241 then 240 code points', async ({ browser }) => {
    const rig = loadRig();

    await test.step('gift 2: the second preset', async () => {
      const gift = await sendGift(sender, rig);
      gifts.push(gift);
      const phone = await recipientBrowser(browser, rig);
      await claimGift(phone.page, gift);
      await phone.page.getByTestId('thanks-open').click();
      await phone.page.getByRole('button', { name: PRESETS[1] }).click();
      await phone.page.getByTestId('thanks-send').click();
      await expect(phone.page.getByTestId('thanks-sent-text')).toHaveText(PRESETS[1]);
      notes.push(PRESETS[1]);
      await phone.context.close();
    });

    await test.step('gift 3: "Write my own" with one emoji counts 1/240 and is sent', async () => {
      const gift = await sendGift(sender, rig);
      gifts.push(gift);
      const phone = await recipientBrowser(browser, rig);
      const calls = watchThanks(phone.page);
      await claimGift(phone.page, gift);
      await phone.page.getByTestId('thanks-open').click();
      await phone.page.getByRole('button', { name: 'Write my own' }).click();
      await expect(phone.page.getByTestId('thanks-send')).toBeDisabled();
      await expect(phone.page.getByTestId('thanks-count')).toHaveText('0/240');
      await phone.page.getByTestId('thanks-note').fill('👩‍👩‍👧');
      // One family emoji is five code points (three people, two joiners): the server counts the same way.
      await expect(phone.page.getByTestId('thanks-count')).toHaveText('5/240');
      await phone.page.getByTestId('thanks-note').fill('💙');
      await expect(phone.page.getByTestId('thanks-count')).toHaveText('1/240');
      await phone.page.getByTestId('thanks-send').click();
      await expect(phone.page.getByTestId('thanks-sent-text')).toHaveText('💙');
      expect(calls.filter((c) => c.method === 'POST').map((c) => [c.status, c.body])).toEqual([[200, JSON.stringify({ text: '💙' })]]);
      notes.push('💙');
      await phone.context.close();
    });

    await test.step('gift 4: 241 is refused before any request; the server refuses it too; 240 with emoji is sent and stored whole', async () => {
      const gift = await sendGift(sender, rig);
      gifts.push(gift);
      const phone = await recipientBrowser(browser, rig);
      const calls = watchThanks(phone.page);
      await claimGift(phone.page, gift);
      await phone.page.getByTestId('thanks-open').click();
      await phone.page.getByRole('button', { name: 'Write my own' }).click();
      const over = noteOf(241);
      const exact = noteOf(240);
      expect([Array.from(over).length, Array.from(exact).length]).toEqual([241, 240]);
      await phone.page.getByTestId('thanks-note').fill(over);
      await expect(phone.page.getByTestId('thanks-count')).toHaveText('241/240 · Keep it to 240 characters or fewer.');
      await expect(phone.page.getByTestId('thanks-send')).toBeDisabled();
      await shot(phone.page, 'a3-241');
      expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);

      // A request the page would never send, authorised as the page is: the server's own count agrees (400, nothing saved).
      const payoutId = ((await guest.pass(rig, tokenOf(gift.link))).body as unknown as { payout: { id: string } }).payout.id;
      const refused = await directThanks(rig, payoutId, `GiftReply ${await replyKeyOf(phone.page)}`, over);
      expect([refused.status, refused.error]).toEqual([400, 'invalid_note']);

      await phone.page.getByTestId('thanks-note').fill(exact);
      await expect(phone.page.getByTestId('thanks-count')).toHaveText('240/240');
      await phone.page.getByTestId('thanks-send').click();
      await expect(phone.page.getByTestId('thanks-sent-text')).toHaveText(exact);
      await shot(phone.page, 'a4-240-sent');
      await reloadClaim(phone.page);
      // After the reload only that it was sent; the sender's dialog (next test) shows all 240 code points.
      await expect(phone.page.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
      await expect(phone.page.getByTestId('thanks-sent-text')).toHaveCount(0);
      notes.push(exact);
      await phone.context.close();
    });
  });

  test('sender: bell count, the generic item, the detail, View gift, Back to Activity, read state after reload and in a second tab', async () => {
    const rig = loadRig();
    const page = sender.page;
    // A second tab opened before anything is read.
    const second = await sender.context.newPage();
    await second.goto('/create');
    await expect(bell(second)).toBeVisible();

    await test.step('the bell agrees with the API: 4 unread, four identical generic items, nothing private', async () => {
      await page.goto('/create');
      await expectBell(sender.api, { paidGifts: 4, thanks: ['unread', 'unread', 'unread', 'unread'] });
      await expect.poll(() => bellUnread(page)).toBe(6);
      await expect.poll(() => bellUnread(second)).toBe(6);
      await openBell(page);
      expect(await bellRows(page), 'the newest five: the third gift unlocked Cameo before it was answered').toEqual(['Thank-you, unread', 'Thank-you, unread', 'Cameo unlocked, unread', 'Thank-you, unread', 'Thank-you, unread']);
      await expect(bellPanel(page).getByRole('link', { name: 'All thank-yous' })).toBeVisible();
      const panel = await bellPanel(page).innerText();
      for (const secret of [...notes, ...gifts.map((g) => g.email)]) expect(panel.includes(secret), 'nothing of a note or a recipient before opening').toBe(false);
      await shot(page, 'a5-bell', false);
    });

    await test.step('opening the newest item: who, the whole 240-character note, the gift; the server marks it read', async () => {
      const opens = watchThanks(page);
      await bellPanel(page).getByTestId('bell-item').first().click();
      const dialog = page.getByTestId('thank-you-detail');
      await expect(dialog.getByRole('heading')).toHaveText(`${gifts[3].email} sent you a thank-you`);
      await expect(page.getByTestId('thank-you-text')).toHaveText(notes[3]);
      await expect(page.getByTestId('thank-you-gift')).toHaveText('For your gift of 3 XLM');
      await expect(page.getByTestId('thanks-art')).toBeVisible();
      await page.waitForTimeout(600);
      await shot(page, 'a6-detail', false);
      expect(opens.map((c) => [c.method, c.kind, c.status, c.body])).toEqual([['POST', 'open', 200, '{}']]);
      await expectBell(sender.api, { paidGifts: 4, thanks: ['read', 'unread', 'unread', 'unread'] });
      await expect.poll(() => bellUnread(page)).toBe(5);
      // Not kept anywhere in the browser.
      // The front door keeps the sender's own last gift (its email) under its per-wallet keys; the thank-you adds nothing.
      const holding = await page.evaluate(
        ([note, email]) =>
          [localStorage, sessionStorage].flatMap((store) =>
            Object.keys(store).filter((key) => (store.getItem(key) ?? '').includes(note) || (store.getItem(key) ?? '').includes(email)).map((key) => key.split('.').slice(0, 2).join('.')),
          ),
        [notes[3], gifts[3].email] as const,
      );
      expect(holding.filter((key) => key !== 'novagift.giftDraft' && key !== 'novagift.lastGift')).toEqual([]);
      const noteStored = await page.evaluate((note) => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes(note), notes[3]);
      expect(noteStored).toBe(false);
    });

    await test.step('View gift lands on that gift\'s own project: funded 3, paid 3, one confirmed payout', async () => {
      await page.getByTestId('thank-you-view-gift').click();
      await expect(page).toHaveURL(new RegExp(`/studio/projects/${gifts[3].projectId}$`));
      await expect(page.getByTestId('thank-you-detail')).toHaveCount(0);
      await expectCounters(page, { funded: 3, paid: 3, reserved: 0, available: 0 });
      await expect(page.getByTestId('payout-row')).toHaveAttribute('data-status', 'confirmed');
      await shot(page, 'a7-view-gift');
    });

    await test.step('browser Back, then the read item opens again; Back to Activity goes to /activity, which lists every thank-you', async () => {
      await page.goBack();
      await expect(page).toHaveURL(/\/create$/);
      await expect(page.getByTestId('thank-you-detail')).toHaveCount(0);
      await openBell(page);
      await bellPanel(page).getByTestId('bell-item').first().click();
      await expect(page.getByTestId('thank-you-text')).toHaveText(notes[3]);
      await page.getByTestId('thank-you-back').click();
      await expect(page).toHaveURL(/\/activity$/);
      await expect(page.getByTestId('thank-you-detail')).toHaveCount(0);
      // Review correction (b): the Activity page carries the list of thank-yous, generic until one is opened.
      const rows = page.getByTestId('thank-you-item');
      await expect(rows).toHaveCount(4);
      await expect(rows.filter({ hasText: 'Opened' })).toHaveCount(1);
      await expect(rows.filter({ hasText: 'New' })).toHaveCount(3);
      await shot(page, 'a8-activity');
      // Nothing of a note or a recipient is on the page it went to.
      const listed = await page.locator('body').innerText();
      for (const secret of [...notes, ...gifts.map((g) => g.email)]) expect(listed.includes(secret), 'the list is generic until an item is opened').toBe(false);
      // An item of the list opens the same private dialog: the third row is gift 2's note (newest first).
      await rows.nth(2).click();
      await expect(page.getByTestId('thank-you-text')).toHaveText(notes[1]);
      await page.getByRole('button', { name: 'Close' }).click();
      await expect(rows.filter({ hasText: 'Opened' })).toHaveCount(2);
      // From the bell, "All thank-yous" lands on the same list.
      await page.goto('/create');
      await openBell(page);
      await bellPanel(page).getByRole('link', { name: 'All thank-yous' }).click();
      await expect(page).toHaveURL(/\/activity#thank-yous$/);
      await expect(page.getByRole('heading', { name: 'Thank-yous' })).toBeFocused();
    });

    await test.step('read state: after a reload 2 unread; the second tab catches up on its next poll', async () => {
      await page.reload();
      await expect.poll(() => bellUnread(page)).toBe(4);
      const started = Date.now();
      await expect.poll(() => bellUnread(second), { timeout: 45_000 }).toBe(4);
      test.info().annotations.push({ type: 'second tab caught up after (ms)', description: String(Date.now() - started) });
      await second.reload();
      await expect.poll(() => bellUnread(second)).toBe(4);
      await openBell(second);
      expect(await bellRows(second)).toEqual(['Thank-you', 'Thank-you, unread', 'Cameo unlocked, unread', 'Thank-you', 'Thank-you, unread']);
      // The oldest item (preset 1) opened from the second tab.
      await bellPanel(second).getByTestId('bell-item').last().click();
      await expect(second.getByTestId('thank-you-detail').getByRole('heading')).toHaveText(`${gifts[0].email} sent you a thank-you`);
      await expect(second.getByTestId('thank-you-text')).toHaveText(notes[0]);
      await expectBell(sender.api, { paidGifts: 4, thanks: ['read', 'unread', 'read', 'read'] });
      await second.close();
    });

    await test.step('the ledger is as it was: every gift paid once, the money check is for the coordinator', async () => {
      for (const gift of gifts) {
        const payouts = await sender.api.payouts(gift.projectId);
        expect(payouts.map((p) => [p.kind, p.status, p.amountAtomic])).toEqual([['GIFT', 'confirmed', String(xlm(3))]]);
      }
      expect(rig.mode).toBe('sim');
    });
  });
});
