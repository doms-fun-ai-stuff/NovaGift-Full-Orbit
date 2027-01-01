import { execFileSync } from 'node:child_process';
import { expect, test, type BrowserContext } from '@playwright/test';
import { loadRig } from '../support/rig';
import { expectApiHealthy } from '../support/rehearsal-kit';
import { bellRows, bellUnread, claimAndThank, expectBell, openBell, claimGift, newSender, notifications, recipientBrowser, sendGift, shot, thankYouRow, watchThanks } from './thanks-kit';

/**
 * The servers stop and come back while both people are in the middle of the thank-you (sim).
 * Stopped and started with the rig's own npm scripts (rig:down keeps the database; rig:up
 * --tmux), for this copy only (RIG_PORT_OFFSET). The pages are kept from reloading themselves
 * when the dev server returns (a production page would not), so what is seen is the app's own
 * handling of an outage.
 *
 * Contract revision 2: a send that gets no answer is checked with a read before anything is said.
 * During the outage the read fails too, so the page says it could not confirm (never "not sent")
 * and offers "Try again"; once the servers are back that press reads first, finds nothing saved,
 * and sends once. Needs the revision 2 server (the setup reply and the page both use the reply key).
 */

const npm = (...args: string[]) => execFileSync('npm', ['run', ...args], { env: process.env, stdio: 'pipe', timeout: 240_000 }).toString();

/** The dev server's live-reload socket is answered locally, so its loss and return never reload the page. */
const noLiveReload = (context: BrowserContext) => context.routeWebSocket(/.*/, () => {});

test('Thank-you: the API restarts between writing the note and sending it, and while the sender is reading', async ({ browser }) => {
  test.skip(loadRig().mode !== 'sim', 'simulation only');
  test.skip(!process.env.RIG_PORT_OFFSET, 'needs this job\'s own rig copy (RIG_PORT_OFFSET)');
  test.setTimeout(10 * 60_000);
  const rig = loadRig();
  const sender = await newSender(browser, rig);
  await noLiveReload(sender.context);
  const earlier = await sendGift(sender, rig);
  await claimAndThank(rig, earlier, 'An earlier note');
  const gift = await sendGift(sender, rig);
  const phone = await recipientBrowser(browser, rig);
  await noLiveReload(phone.context);
  const page = phone.page;
  const calls = watchThanks(page);
  let down = false;

  try {
    await claimGift(page, gift);
    await page.getByTestId('thanks-open').click();
    await page.getByRole('button', { name: 'Write my own' }).click();
    await page.getByTestId('thanks-note').fill('Written before the outage');
    await sender.page.goto('/create');
    await expect.poll(() => bellUnread(sender.page), { timeout: 45_000 }).toBe(2);
    await expectBell(sender.api, { paidGifts: 2, thanks: ['unread'] });

    await test.step('the servers stop', async () => {
      down = true;
      expect(npm('rig:down')).toContain('All rig ports are free');
    });

    await test.step('recipient presses Send during the outage: neither "sent" nor "not sent", the note is kept, the receipt stays whole', async () => {
      await page.getByTestId('thanks-send').click();
      await expect(page.getByTestId('thanks-problem')).toBeVisible({ timeout: 40_000 });
      const said = (await page.getByTestId('thanks-problem').innerText()).trim();
      test.info().annotations.push({ type: 'recipient was told', description: said });
      await expect(page.getByTestId('thanks-sent')).toHaveCount(0);
      await expect(page.getByTestId('thanks-note')).toHaveValue('Written before the outage');
      expect(said).toBe('We could not confirm whether your thank-you was sent. Your note is still here: try again in a moment.');
      await expect(page.getByTestId('thanks-send')).toHaveText('Try again');
      await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(page.getByTestId('claim-receipt')).toContainText('Paid: 3 XLM');
      await shot(page, 'd1-outage-recipient');
    });

    await test.step('sender opens the earlier thank-you during the outage: told to try again, nothing half-shown', async () => {
      await openBell(sender.page);
      expect(await bellRows(sender.page)).toEqual(['Thank-you, unread', 'Holo Blue unlocked, unread']);
      await thankYouRow(sender.page).click();
      const dialog = sender.page.getByTestId('thank-you-detail');
      await expect(dialog.getByTestId('thank-you-error').or(dialog.getByTestId('thank-you-denied'))).toBeVisible({ timeout: 40_000 });
      test.info().annotations.push({ type: 'sender was told', description: (await dialog.innerText()).replace(/\n+/g, ' | ') });
      await expect(sender.page.getByTestId('thank-you-text')).toHaveCount(0);
      await shot(sender.page, 'd2-outage-sender', false);
      await sender.page.keyboard.press('Escape');
      test.info().annotations.push({ type: 'sender bell during the outage', description: String(await bellUnread(sender.page)) });
    });

    await test.step('the servers come back', async () => {
      expect(npm('rig:up', '--', '--tmux')).toContain('rig is up');
      down = false;
      await expectApiHealthy(rig);
    });

    await test.step('recipient presses Try again: it reads first, nothing was saved, so it is sent once, exactly as written', async () => {
      await page.getByTestId('thanks-send').click();
      await expect(page.getByTestId('thanks-sent-text')).toHaveText('Written before the outage', { timeout: 30_000 });
      expect(calls.filter((c) => c.method === 'POST' && c.status === 200)).toHaveLength(1);
    });

    await test.step('sender: the same tab, never reloaded, shows both thank-yous again and opens the new one', async () => {
      const server = await notifications(sender.api).catch(() => null);
      test.info().annotations.push({ type: 'sender API session after the restart', description: server ? `ok, ${server.totalUnread} unread` : 'refused' });
      const started = Date.now();
      await expect.poll(() => bellUnread(sender.page), { timeout: 75_000 }).toBe(3);
      test.info().annotations.push({ type: 'sender bell caught up after (ms)', description: String(Date.now() - started) });
      await openBell(sender.page);
      expect(await bellRows(sender.page)).toEqual(['Thank-you, unread', 'Thank-you, unread', 'Holo Blue unlocked, unread']);
      await thankYouRow(sender.page).click();
      await expect(sender.page.getByTestId('thank-you-text')).toHaveText('Written before the outage');
      await shot(sender.page, 'd3-after-restart-sender', false);
    });
  } finally {
    if (down) npm('rig:up', '--', '--tmux');
    await phone.context.close();
    await sender.context.close();
  }
});
