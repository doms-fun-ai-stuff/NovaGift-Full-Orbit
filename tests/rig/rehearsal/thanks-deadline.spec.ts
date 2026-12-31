import { expect, test } from '@playwright/test';
import { moveClockPast, resetClock } from '../support/clock';
import { loadRig } from '../support/rig';
import { gotoClaim, reloadClaim } from '../support/rehearsal-kit';
import { claimGift, newSender, notifications, recipientBrowser, sendGift, watchThanks } from './thanks-kit';

/**
 * The reply window against the real server (sim, test clock): a note written before the gift
 * link's deadline and sent after it is refused plainly and the receipt stays whole; a page
 * opened after the deadline makes no offer; a note saved before the deadline still reads
 * "Thank-you sent" with its date for its writer (contract revision 2: the browser that claimed;
 * the words never come back), and the same link in another browser shows the receipt alone and
 * asks the thank-you routes nothing.
 * Moves this rig copy's business clock forward and puts it back. Needs the revision 2 server.
 */
test('Thank-you: the reply window closes at the gift link\'s deadline', async ({ browser }) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'the test clock exists in the simulation only');
  const sender = await newSender(browser, rig);
  resetClock(rig);
  try {
    const answered = await sendGift(sender, rig);
    const writer = await recipientBrowser(browser, rig);
    await claimGift(writer.page, answered);
    await writer.page.getByTestId('thanks-open').click();
    await writer.page.getByRole('button', { name: 'Write my own' }).click();
    await writer.page.getByTestId('thanks-note').fill('Sent in good time');
    await writer.page.getByTestId('thanks-send').click();
    await expect(writer.page.getByTestId('thanks-sent-text')).toHaveText('Sent in good time');
    const gift = await sendGift(sender, rig);
    const phone = await recipientBrowser(browser, rig);
    const page = phone.page;
    const calls = watchThanks(page);
    await claimGift(page, gift);
    await page.getByTestId('thanks-open').click();
    await page.getByRole('button', { name: 'That was so thoughtful' }).click();
    const before = (await notifications(sender.api)).recentNotifications.length;

    const [recipient] = await sender.api.recipients(gift.projectId);
    moveClockPast(rig, new Date(recipient.pass!.expiresAt));
    // The API re-reads the clock file at most every 250 ms (server/src/lib/clock.ts): give it that long.
    await page.waitForTimeout(1000);
    const health = await sender.api.recipients(gift.projectId); // any request, so the new offset is in use
    expect(health).toHaveLength(1);

    await test.step('Send after the deadline: one plain line, no "sent", the paid receipt unchanged, nothing saved', async () => {
      await page.getByTestId('thanks-send').click();
      await expect(page.getByTestId('thanks-closed')).toHaveText('A thank-you can no longer be sent for this gift.');
      await expect(page.getByTestId('thanks-sent')).toHaveCount(0);
      await expect(page.getByTestId('thanks-compose')).toHaveCount(0);
      await expect(page.getByTestId('thanks-open')).toHaveCount(0);
      await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(page.getByTestId('thanks-received')).toHaveText('You received 3 XLM');
      expect(calls.filter((c) => c.method === 'POST').map((c) => c.status)).toEqual([409]);
      expect((await notifications(sender.api)).recentNotifications.length).toBe(before);
    });

    await test.step('the page opened again after the deadline: paid receipt, no offer, no error', async () => {
      await reloadClaim(page);
      await expect(page.getByTestId('thanks-received')).toHaveText('This gift was paid: 3 XLM');
      await expect(page.getByTestId('claim-receipt')).toContainText('Paid: 3 XLM');
      await page.waitForTimeout(1500);
      await expect(page.getByTestId('thanks-open')).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
    });

    await test.step('a note saved before the deadline: its writer still sees "Thank-you sent" and the date, not the words', async () => {
      await reloadClaim(writer.page);
      await expect(writer.page.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
      await expect(writer.page.getByTestId('thanks-sent').locator('time')).toBeVisible();
      await expect(writer.page.getByTestId('thanks-sent-text')).toHaveCount(0);
      expect((await writer.page.locator('body').innerText()).includes('Sent in good time')).toBe(false);
    });

    await test.step('the answered gift\'s link in another browser: the paid receipt alone, and no thank-you request', async () => {
      const elsewhere = watchThanks(page);
      await gotoClaim(page, answered.link);
      await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(page.getByTestId('thanks-received')).toHaveText('This gift was paid: 3 XLM');
      await page.waitForTimeout(1500);
      await expect(page.getByTestId('thanks-sent')).toHaveCount(0);
      await expect(page.getByTestId('thanks-open')).toHaveCount(0);
      await expect(page.getByTestId('thanks-elsewhere')).toHaveText('A thank-you can only be sent from the browser that collected this gift.');
      expect(elsewhere).toHaveLength(0);
    });
    await writer.context.close();
    await phone.context.close();
  } finally {
    resetClock(rig);
    await sender.context.close();
  }
});
