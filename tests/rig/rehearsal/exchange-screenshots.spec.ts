import { expect, test, type Page } from '@playwright/test';
import { SENDER_NAME } from '../support/personas';
import { loadRig } from '../support/rig';
import { snap } from '../support/screenshots';
import { bellRows, bellUnread, claimGift, newSender, openBell, recipientBrowser, sendGift, thankYouRow, tokenOf, type Gift } from './thanks-kit';

/**
 * The README's three pictures of the gift exchange, taken while the exchange is walked once: a sender emails a
 * 3 XLM gift from the front page, the recipient collects it on a phone in a second browser and sends a private
 * thank-you, and the sender opens it from the bell in the header. snap() writes docs/screenshots/exchange-*.png
 * only with RIG_SCREENSHOTS=1 on the simulation; without it this is a short walk of the same path that writes nothing.
 *
 * A spec of its own, because the specs that already walk this path type their sender's name into their checks,
 * and a picture may show a person's name only from the shared test persona (SENDER_NAME). The note is the preset
 * without an emoji: a machine with no emoji font draws an empty box in its place. A page screenshot has no address
 * bar, and each page is checked for the gift link's token before it is pictured.
 *
 * Run: RIG_PORT_OFFSET=<offset> RIG_SCREENSHOTS=1 npx playwright test --config playwright.rehearsal.config.ts exchange-screenshots.spec
 */

const NOTE = 'That was so thoughtful';

// The recipient's phone tells the time in UTC as the sender's browser does, so the pictures agree.
test.use({ timezoneId: 'UTC' });

/** The words on a page about to be pictured do not hold the gift link's token (compared, never printed). */
async function expectNoLink(page: Page, gift: Gift) {
  expect((await page.locator('body').innerText()).includes(tokenOf(gift.link)), 'the page does not print the gift link').toBe(false);
}

test('Exchange pictures: a gift is emailed, collected on a phone with a thank-you, and the thank-you is opened from the bell', async ({ browser }) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'simulation only');
  const sender = await newSender(browser, rig);
  try {
    const gift = await sendGift(sender, rig, { senderName: SENDER_NAME });
    await expect(sender.page.getByTestId('gift-sent').getByRole('heading')).toHaveText('Gift emailed');
    await expect(sender.page.getByTestId('gift-sent')).toContainText(gift.email);
    // The picture is her whole page: the header has read her Aura Points and no longer offers to sign in for them.
    await expect(sender.page.getByRole('button', { name: 'Sign in to see your Aura Points' }), 'the header no longer says "Sign in" beside Aura Points').toHaveCount(0);
    await expectNoLink(sender.page, gift);
    await snap(rig, sender.page, 'exchange-gift-emailed');

    const phone = await recipientBrowser(browser, rig);
    await claimGift(phone.page, gift);
    await expect(phone.page.getByTestId('thanks-received')).toHaveText('You received 3 XLM');
    await phone.page.getByTestId('thanks-open').click();
    await phone.page.getByRole('button', { name: NOTE }).click();
    await phone.page.getByTestId('thanks-send').click();
    await expect(phone.page.getByTestId('thanks-sent')).toContainText(`Thank-you sent to ${SENDER_NAME}`);
    await expect(phone.page.getByTestId('thanks-sent-text')).toHaveText(NOTE);
    await expect(phone.page.getByTestId('thanks-sent'), 'the card has finished fading in').toHaveCSS('opacity', '1');
    await expectNoLink(phone.page, gift);
    await snap(rig, phone.page, 'exchange-receipt-thank-you');
    await phone.context.close();

    await expect.poll(() => bellUnread(sender.page), { timeout: 45_000, message: 'the bell shows the thank-you without a reload' }).toBe(2);
    await openBell(sender.page);
    expect(await bellRows(sender.page), 'the thank-you, and the design that the gift unlocked').toEqual(['Thank-you, unread', 'Holo Blue unlocked, unread']);
    await thankYouRow(sender.page).click();
    const opened = sender.page.getByTestId('thank-you-detail');
    await expect(opened.getByRole('heading')).toHaveText(`${gift.email} sent you a thank-you`);
    await expect(sender.page.getByTestId('thank-you-text')).toHaveText(NOTE);
    await expect(sender.page.getByTestId('thank-you-card'), 'the card has finished fading in').toHaveCSS('opacity', '1');
    await expectNoLink(sender.page, gift);
    await snap(rig, opened, 'exchange-bell');
  } finally {
    await sender.context.close();
  }
});
