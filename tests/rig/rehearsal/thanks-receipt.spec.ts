import { expect, test, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { balance, xlm } from '../support/ledger';
import { loadRig } from '../support/rig';
import { gotoClaim, reloadClaim } from '../support/rehearsal-kit';
import { newSender, recipientBrowser, replyKeyFootprint, RECEIPT_TIMEOUT, sendGift, shot, tokenOf, watchThanks, type Sender } from './thanks-kit';

/**
 * The gift receipt itself (sim), on either server revision: nothing here needs the reply key.
 *
 * - The heading follows the payout: "Gift on its way" until the ledger confirms it, "Gift received"
 *   in the tab that claimed, "You collected this gift" when that browser opens the link again, "This gift was collected"
 *   in any other.
 * - The page catches up with the ledger within a few seconds of the money arriving (first-time-user
 *   D16: it used to look again only every 15 s), without asking more often than the lookup limit allows.
 * - A browser that did not claim shows the receipt alone and asks the thank-you routes nothing.
 * - Two tabs, two addresses: the tab that loses says the gift was already collected and to which
 *   address, sends nothing to the address typed there, and offers no thank-you.
 */

const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const NOT_YET = /has not reached (?:Stellar|the local simulation) yet/;

/** Every look the page takes at the pass (the route the lookup limit counts), with its status. */
function watchLookups(page: Page, token: string) {
  const seen: Array<{ at: number; status: number }> = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (response.request().method() === 'GET' && url.pathname === `/api/qr/passes/${token}`) seen.push({ at: Date.now(), status: response.status() });
  });
  return seen;
}

test.describe('Gift receipt: heading, catching up, and the tab that lost', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(() => loadRig().mode !== 'sim', 'simulation only');
  let sender: Sender;

  test.beforeAll(async ({ browser }) => {
    sender = await newSender(browser, loadRig());
  });
  test.afterAll(async () => {
    await sender?.context.close();
  });

  test('claiming: "Gift on its way", then "Gift received" within a few seconds of the money arriving; a fresh browser gets the receipt only', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const token = tokenOf(gift.link);
    const wallet = Keypair.random().publicKey();
    const phone = await recipientBrowser(browser, rig);
    const page = phone.page;
    const calls = watchThanks(page);
    const lookups = watchLookups(page, token);

    await gotoClaim(page, gift.link);
    await page.getByTestId('wallet-address-input').fill(wallet);
    const pressed = Date.now();
    await page.getByTestId('claim-confirm').click();
    // From the first receipt on, the heading is one of the two; it never says "claimed" for money that has not arrived.
    await expect(page.getByTestId('claim-receipt')).toBeVisible({ timeout: 20_000 });
    // Both in one look: a payment confirmed between two looks would show the old heading beside the new state.
    const first = await page.evaluate(() => ({
      heading: document.querySelector('h1')?.textContent?.trim(),
      status: document.querySelector('[data-testid="claim-receipt"]')?.getAttribute('data-status'),
    }));
    test.info().annotations.push({ type: 'first receipt', description: JSON.stringify(first) });
    expect(first.status === 'confirmed' ? first.heading === 'Gift received' : first.heading === 'Gift on its way', `heading "${first.heading}" matches payout state "${first.status}"`).toBe(true);

    await expect.poll(() => balance(rig, wallet), { timeout: RECEIPT_TIMEOUT, intervals: [250] }).toBe(xlm(3));
    const arrived = Date.now();
    await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: 8_000 });
    const caughtUp = Date.now() - arrived;
    test.info().annotations.push({ type: 'page said "received" after the ledger had the money (ms)', description: String(caughtUp) });
    test.info().annotations.push({ type: 'claim pressed to money on the ledger (ms)', description: String(arrived - pressed) });
    await expect(heading(page)).toHaveText('Gift received');
    await expect(page.getByText(NOT_YET)).toHaveCount(0);
    await expect(page.getByTestId('thanks-received')).toHaveText('You received 3 XLM');
    await shot(page, 'r1-received');

    await test.step('not hammering: the looks so far are few, spaced, and none was refused', async () => {
      const gaps = lookups.slice(1).map((look, i) => look.at - lookups[i].at);
      test.info().annotations.push({ type: 'pass lookups until confirmed (count; gaps ms)', description: `${lookups.length}; ${gaps.join(', ')}` });
      expect(lookups.every((look) => look.status === 200)).toBe(true);
      // The schedule's fastest pace is one look every 2 s (plus the open and the look right after the claim).
      expect(lookups.length).toBeLessThanOrEqual(3 + Math.ceil((Date.now() - pressed) / 2000));
      // Once the receipt is final the page stops asking.
      const settled = lookups.length;
      await page.waitForTimeout(9000);
      expect(lookups.length - settled, 'no more looks once the payment is confirmed').toBeLessThanOrEqual(1);
    });

    await test.step('the thank-you routes are asked only by a browser that holds a reply key', async () => {
      const footprint = await replyKeyFootprint(page, token);
      test.info().annotations.push({ type: 'reply key held after the claim (true needs the revision 2 server)', description: String(footprint.keyNames.length === 1) });
      expect([footprint.keyInSessionStorage, footprint.keyInAddress, footprint.credentialStored]).toEqual([false, false, false]);
      if (footprint.keyNames.length === 0) {
        expect(calls, 'no key, no thank-you request').toHaveLength(0);
        await expect(page.getByTestId('thanks-open')).toHaveCount(0);
        await expect(page.getByTestId('gift-thanks').getByRole('button')).toHaveText(['View receipt', 'Done']);
      } else {
        expect(footprint.keyNames).toEqual(['ng.reply.<digest>']);
        expect(calls.every((c) => c.scheme === 'GiftReply' && !c.query)).toBe(true);
      }
    });

    await test.step('reload in the same browser: still "received" in substance, now under "You collected this gift"', async () => {
      await reloadClaim(page);
      await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(heading(page)).toHaveText('You collected this gift');
      await expect(page.getByTestId('thanks-received')).toHaveText('This gift was paid: 3 XLM');
    });

    await test.step('the same link in a fresh browser: the receipt alone, and no thank-you request at all', async () => {
      const later = await recipientBrowser(browser, rig, false);
      const laterCalls = watchThanks(later.page);
      await gotoClaim(later.page, gift.link);
      await expect(later.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(heading(later.page)).toHaveText('This gift was collected');
      await expect(later.page.getByTestId('thanks-received')).toHaveText('This gift was paid: 3 XLM');
      await expect(later.page.getByTestId('claim-receipt')).toContainText('Paid: 3 XLM');
      await later.page.waitForTimeout(2500);
      await expect(later.page.getByTestId('thanks-open')).toHaveCount(0);
      await expect(later.page.getByTestId('thanks-sent')).toHaveCount(0);
      await expect(later.page.getByRole('alert')).toHaveCount(0);
      expect(laterCalls).toHaveLength(0);
      expect((await replyKeyFootprint(later.page, token)).keyNames).toEqual([]);
      await shot(later.page, 'r2-fresh-browser');
      await later.context.close();
    });

    expect(await balance(rig, wallet)).toBe(xlm(3));
    await phone.context.close();
  });

  test('two tabs, two addresses: the tab that loses says who was paid, sends nothing, and offers no thank-you', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const [winner, loser] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
    const phone = await recipientBrowser(browser, rig);
    const first = phone.page;
    const second = await phone.context.newPage();
    const secondCalls = watchThanks(second);
    await gotoClaim(first, gift.link);
    await gotoClaim(second, gift.link);
    await first.getByTestId('wallet-address-input').fill(winner);
    await second.getByTestId('wallet-address-input').fill(loser);

    await first.getByTestId('claim-confirm').click();
    await expect(first.getByTestId('claim-receipt')).toBeVisible({ timeout: 20_000 });
    await second.getByTestId('claim-confirm').click();

    const notice = second.getByTestId('claim-already-collected');
    await expect(notice).toBeVisible({ timeout: 20_000 });
    await expect(heading(second)).toHaveText('Gift already collected');
    await expect(notice).toContainText('This gift was already collected.');
    await expect(notice).toContainText(short(winner));
    await expect(notice).toContainText(`not to the address you entered here (${short(loser)})`);
    await expect(notice).toContainText('Nothing was sent to the address you entered.');
    // Never the winner's celebration, and no thank-you offer from the tab that did not collect.
    await expect(second.getByTestId('thanks-received')).toHaveCount(0);
    await expect(second.getByTestId('thanks-open')).toHaveCount(0);
    await expect(second.getByText(/^You received/)).toHaveCount(0);
    await shot(second, 'r3-losing-tab');

    await expect(first.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
    await expect(heading(first)).toHaveText('Gift received');
    // The losing tab follows the same payout to its end and still makes no claim for its own address.
    await expect(notice).toContainText(`It was paid to ${short(winner)}`, { timeout: 30_000 });
    await expect(heading(second)).toHaveText('Gift already collected');
    await expect(second.getByTestId('thanks-open')).toHaveCount(0);
    expect(secondCalls.filter((c) => c.method === 'POST'), 'the losing tab sends no thank-you').toHaveLength(0);

    // The screen, the API and the ledger agree: one payout, to the winner; the other address was never created.
    const payouts = await sender.api.payouts(gift.projectId);
    expect(payouts.map((p) => [p.status, p.destination, p.amountAtomic])).toEqual([['confirmed', winner, String(xlm(3))]]);
    expect([await balance(rig, winner), await balance(rig, loser)]).toEqual([xlm(3), null]);

    await test.step('the losing tab reloaded: a neutral "This gift was collected" receipt, as for anyone who opens the link later', async () => {
      await reloadClaim(second);
      await expect(second.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(heading(second)).toHaveText('This gift was collected');
      await expect(second.getByTestId('claim-already-collected')).toHaveCount(0);
    });
    await phone.context.close();
  });

  test('a double click on Claim and a refresh while it is on its way: one payout, and the page says where it stands', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const wallet = Keypair.random().publicKey();
    const phone = await recipientBrowser(browser, rig);
    const page = phone.page;
    await gotoClaim(page, gift.link);
    await page.getByTestId('wallet-address-input').fill(wallet);
    await page.getByTestId('claim-confirm').dblclick();
    await reloadClaim(page); // refreshed before the first receipt
    await expect(page.getByTestId('claim-receipt')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('claim-already-collected'), 'their own claim is not reported as someone else\'s').toHaveCount(0);
    await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
    // The refresh may have cut off the claim's answer, and the reply key with it: then the browser does not know.
    const knows = (await replyKeyFootprint(page, tokenOf(gift.link))).keyNames.length === 1;
    await expect(heading(page)).toHaveText(knows ? 'You collected this gift' : 'This gift was collected');
    await expect(page.getByTestId('thanks-received')).toHaveText('This gift was paid: 3 XLM');
    const payouts = await sender.api.payouts(gift.projectId);
    expect(payouts.map((p) => [p.status, p.destination, p.amountAtomic])).toEqual([['confirmed', wallet, String(xlm(3))]]);
    expect(await balance(rig, wallet)).toBe(xlm(3));
    await phone.context.close();
  });
});
