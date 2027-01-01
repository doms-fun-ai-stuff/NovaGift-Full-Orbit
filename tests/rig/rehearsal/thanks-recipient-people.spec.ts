import { expect, test, type Page } from '@playwright/test';
import { loadRig } from '../support/rig';
import { gotoClaim, reloadClaim, withClaimLinksRedacted } from '../support/rehearsal-kit';
import { claimGift, expectBell, openBell, newSender, noteHeldFor, notifications, recipientBrowser, seenOf, sendGift, shot, thankYouRow, watchThanks, type Sender } from './thanks-kit';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

/**
 * The recipient's thank-you screen used the way people use it: pasted text with stray spaces
 * and line breaks, a double click, Back and Forward, a refresh or a closed tab in the middle of
 * sending, a slow answer, no connection, two tabs, the keyboard alone, a phone, reduced motion,
 * a long sender name, right-to-left and combining characters, and 200% zoom.
 * Against the real server (sim). One reply per gift, so each ending uses its own gift.
 *
 * Contract revision 2: the browser that claimed holds the reply key, so every case here claims in
 * the browser it then writes from. The server never returns the saved words: right after sending
 * the page shows what was typed, from memory; after a reload or in another tab it shows only
 * "Thank-you sent" and the date, and the words are checked on the sender's side.
 * Needs the revision 2 server (the redeem answer must carry the key).
 */

const THANKS = '**/api/thanks/gifts/*';
const sentText = (page: Page) => page.getByTestId('thanks-sent-text');
const posts = (calls: ReturnType<typeof watchThanks>) => calls.filter((c) => c.method === 'POST');
const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);

async function composeOwn(page: Page, text: string) {
  await page.getByTestId('thanks-open').click();
  await page.getByRole('button', { name: 'Write my own' }).click();
  await page.getByTestId('thanks-note').fill(text);
}

test.describe('Thank-you: the recipient screen, used like a person', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(() => loadRig().mode !== 'sim', 'simulation only');
  let sender: Sender;
  let paidGifts = 0;
  /** A gift that is collected here, whatever becomes of the thank-you: what the sender's designs are counted from. */
  const collects = async (...claim: Parameters<typeof claimGift>) => {
    await claimGift(...claim);
    paidGifts += 1;
  };
  const thankYous = async () => (await notifications(sender.api)).recentNotifications.filter((n) => n.type === 'thank_you');
  type Notices = Awaited<ReturnType<typeof thankYous>>;
  /** On the server: the thank-yous there were, untouched, with this many new ones (0 or 1) before them, and the designs of the gifts paid so far. */
  const expectAdded = async (before: Notices, added: 0 | 1) => {
    const held = await expectBell(sender.api, { paidGifts, thanks: [...Array<'unread'>(added).fill('unread'), ...before.map(seenOf)] });
    expect(held.slice(added).map((n) => n.id)).toEqual(before.map((n) => n.id));
    return held;
  };

  test.beforeAll(async ({ browser }) => {
    sender = await newSender(browser, loadRig());
  });
  test.afterAll(async () => {
    await sender?.context.close();
  });

  test('paste with spaces and line breaks, typing mistakes, Back and Forward, then a double click on a slow Send', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const phone = await recipientBrowser(browser, rig);
    const page = phone.page;
    const calls = watchThanks(page);
    await collects(page, gift);
    await page.getByTestId('thanks-open').click();
    await page.getByRole('button', { name: 'Write my own' }).click();
    const note = page.getByTestId('thanks-note');

    await test.step('only spaces and line breaks: 0/240, Send stays off', async () => {
      await note.focus();
      await page.keyboard.insertText('   \n\n  \t ');
      await expect(page.getByTestId('thanks-count')).toHaveText('0/240');
      await expect(page.getByTestId('thanks-send')).toBeDisabled();
    });

    await test.step('a pasted note with outer spaces and inner line breaks counts and is sent trimmed, inner breaks kept', async () => {
      await note.fill('');
      await note.focus();
      await page.keyboard.insertText('  \n Thank you!\n\nSee you Sunday.   \n\n');
      await expect(page.getByTestId('thanks-count')).toHaveText(`${Array.from('Thank you!\n\nSee you Sunday.').length}/240`);
    });

    await test.step('typing mistakes: a preset by mistake, back to "Write my own" keeps the draft; backspace updates the count', async () => {
      await page.getByRole('button', { name: 'That was so thoughtful' }).click();
      await expect(note).toHaveCount(0);
      await page.getByRole('button', { name: 'Write my own' }).click();
      await expect(note).toHaveValue('  \n Thank you!\n\nSee you Sunday.   \n\n');
      await note.fill('Thanx');
      await note.press('Backspace');
      await page.keyboard.type('ks!');
      await expect(note).toHaveValue('Thanks!');
      await expect(page.getByTestId('thanks-count')).toHaveText('7/240');
    });

    await test.step('Back then Forward: the gift page returns as paid with the offer; the unsent draft is gone and nothing was sent', async () => {
      await withClaimLinksRedacted(() => page.goBack());
      await withClaimLinksRedacted(() => page.goForward());
      await expect(page.getByTestId('thanks-received')).toHaveText('This gift was paid: 3 XLM');
      await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(page.getByTestId('thanks-open')).toBeVisible();
      expect(posts(calls)).toHaveLength(0);
      await composeOwn(page, '');
      await expect(page.getByTestId('thanks-note')).toHaveValue('');
    });

    await test.step('a slow answer: "Sending…", everything locked, a double click sends once', async () => {
      await page.getByTestId('thanks-note').fill('  Thank you!\n\nSee you Sunday.  ');
      let release = () => {};
      const held = new Promise<void>((done) => (release = done));
      await page.route(THANKS, async (route) => {
        if (route.request().method() === 'POST') await held;
        await route.continue();
      });
      await page.getByTestId('thanks-send').dblclick();
      await expect(page.getByTestId('thanks-send')).toHaveText('Sending…');
      await expect(page.getByTestId('thanks-send')).toBeDisabled();
      await expect(page.getByTestId('thanks-skip')).toBeDisabled();
      await expect(page.getByTestId('thanks-note')).toBeDisabled();
      await expect(page.getByTestId('thanks-sent')).toHaveCount(0);
      await page.waitForTimeout(3000);
      await expect(page.getByTestId('thanks-sent')).toHaveCount(0); // nothing is claimed while there is no answer
      await shot(page, 'b1-sending');
      release();
      await expect(sentText(page)).toHaveText('Thank you!\n\nSee you Sunday.');
      await page.unroute(THANKS);
      expect(posts(calls).map((c) => [c.status, c.body])).toEqual([[200, JSON.stringify({ text: 'Thank you!\n\nSee you Sunday.' })]]);
      // The line break is shown as one, not collapsed.
      expect(await sentText(page).evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('pre-wrap');
    });
    await phone.context.close();
  });

  test('closing the tab between Send and the answer: the note was saved once; coming back says it was sent, with the date and no words', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const before = await thankYous();
    const phone = await recipientBrowser(browser, rig);
    await collects(phone.page, gift);
    await composeOwn(phone.page, 'Sent just before my train');
    let arrived = () => {};
    const reached = new Promise<void>((done) => (arrived = done));
    await phone.page.route(THANKS, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fetch().catch(() => null); // the server answers; the answer never reaches the page
      arrived();
    });
    await phone.page.getByTestId('thanks-send').click();
    await reached;
    await expect(phone.page.getByTestId('thanks-send')).toHaveText('Sending…');
    await phone.page.close();

    const again = await phone.context.newPage();
    const calls = watchThanks(again);
    await gotoClaim(again, gift.link);
    await expect(again.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
    await expect(again.getByTestId('thanks-sent').locator('time')).toBeVisible();
    await expect(sentText(again)).toHaveCount(0);
    expect((await again.locator('body').innerText()).includes('Sent just before my train'), 'the words do not come back from the server').toBe(false);
    await expect(again.getByTestId('thanks-open')).toHaveCount(0);
    expect(posts(calls)).toHaveLength(0);
    expect(calls.every((c) => c.scheme === 'GiftReply' && !c.query)).toBe(true);
    // Saved once, with the words that were typed: the sender's side holds them.
    const held = await expectAdded(before, 1);
    expect(await noteHeldFor(sender.api, held[0].id)).toBe('Sent just before my train');
    await phone.context.close();
  });

  test('refresh mid-send, no connection, then a retry: never "sent" without an answer, the draft is kept, one note saved', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const before = await thankYous();
    const phone = await recipientBrowser(browser, rig);
    const page = phone.page;
    const calls = watchThanks(page);
    await collects(page, gift);

    await test.step('refresh while a send that never left is in flight: the offer is back, nothing was saved, the draft is gone', async () => {
      await composeOwn(page, 'Lost to a refresh');
      // Held and never passed on: the reload cancels it in the browser. (Removing the route instead would let it through.)
      let hold = true;
      await page.route(THANKS, (route) => (route.request().method() === 'POST' && hold ? undefined : route.continue()));
      await page.getByTestId('thanks-send').click();
      await expect(page.getByTestId('thanks-send')).toHaveText('Sending…');
      await reloadClaim(page);
      hold = false;
      await expect(page.getByTestId('thanks-open')).toBeVisible();
      await expect(page.getByTestId('thanks-sent')).toHaveCount(0);
      await expectAdded(before, 0);
    });

    await test.step('offline: Send says it could not be confirmed (never "not sent"), keeps the note, and offers Try again; the receipt stays', async () => {
      await composeOwn(page, 'Written on the subway 🚇');
      await phone.context.setOffline(true);
      await page.getByTestId('thanks-send').click();
      // The send got no answer and the check that follows it got none either: nothing is known, so nothing is claimed.
      await expect(page.getByTestId('thanks-problem')).toHaveText('We could not confirm whether your thank-you was sent. Your note is still here: try again in a moment.');
      await expect(page.getByTestId('thanks-send')).toHaveText('Try again');
      await expect(page.getByTestId('thanks-note')).toHaveValue('Written on the subway 🚇');
      await expect(page.getByTestId('thanks-sent')).toHaveCount(0);
      await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await shot(page, 'b2-offline');
      // Trying again while still offline reads first: the same message, still not "sent", and no second send is attempted.
      const sendsSoFar = posts(calls).length;
      await page.getByTestId('thanks-send').click();
      await expect(page.getByTestId('thanks-problem')).toHaveText(/could not confirm whether/);
      await expect(page.getByTestId('thanks-sent')).toHaveCount(0);
      expect(posts(calls).length, 'a check reads; it does not send again').toBe(sendsSoFar);
    });

    await test.step('online again: Try again reads first, finds nothing saved, and sends it once', async () => {
      await phone.context.setOffline(false);
      await page.getByTestId('thanks-send').click();
      await expect(sentText(page)).toHaveText('Written on the subway 🚇');
      await expect(page.getByTestId('thanks-problem')).toHaveCount(0);
      expect(posts(calls).filter((c) => c.status === 200)).toHaveLength(1);
      await expectAdded(before, 1);
    });
    await phone.context.close();
  });

  test('a slow or failed first answer: the receipt is whole at once; the offer arrives late or not at all, never as an error', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const phone = await recipientBrowser(browser, rig);
    const page = phone.page;
    await collects(page, gift);
    await expect(page.getByTestId('thanks-open')).toBeVisible();

    await test.step('the first read fails (the API answers 500): no offer, no error, the paid receipt complete; a reload brings the offer back', async () => {
      await page.route(THANKS, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"thanks_unavailable"}' }) : route.continue()));
      await reloadClaim(page);
      await expect(page.getByTestId('thanks-received')).toHaveText('This gift was paid: 3 XLM');
      await expect(page.getByTestId('claim-receipt')).toContainText('Paid: 3 XLM');
      await page.waitForTimeout(1500);
      await expect(page.getByTestId('thanks-open')).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(page.getByTestId('gift-thanks').getByRole('button')).toHaveText(['View receipt', 'Done']);
      await page.unroute(THANKS);
      await reloadClaim(page);
      await expect(page.getByTestId('thanks-open')).toBeVisible();
    });

    await test.step('the first read takes 4 seconds: "You received" and the receipt are there meanwhile; the offer then appears', async () => {
      let release = () => {};
      const held = new Promise<void>((done) => (release = done));
      await page.route(THANKS, async (route) => {
        if (route.request().method() === 'GET') await held;
        await route.continue();
      });
      await reloadClaim(page);
      await expect(page.getByTestId('thanks-received')).toHaveText('This gift was paid: 3 XLM');
      await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      const viewReceipt = page.getByTestId('thanks-view-receipt');
      await expect(viewReceipt).toBeVisible();
      await expect(page.getByTestId('thanks-open')).toHaveCount(0);
      const before = await viewReceipt.boundingBox();
      await page.waitForTimeout(4000);
      release();
      await expect(page.getByTestId('thanks-open')).toBeVisible();
      const after = await viewReceipt.boundingBox();
      // Not a failure, a measurement: how far the button under the finger moved when the offer arrived.
      test.info().annotations.push({ type: '"View receipt" moved by (px) when the offer arrived late', description: `${Math.round(after!.x - before!.x)}, ${Math.round(after!.y - before!.y)}` });
      await page.unroute(THANKS);
    });
    await phone.context.close();
  });

  test('two tabs: the first note wins; the second tab keeps its card and, when it sends, is told a thank-you had already been sent', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const before = await thankYous();
    const phone = await recipientBrowser(browser, rig);
    await collects(phone.page, gift);
    const other = await phone.context.newPage();
    const otherCalls = watchThanks(other);
    await gotoClaim(other, gift.link);
    await composeOwn(phone.page, 'From the first tab');
    await composeOwn(other, 'From the second tab');
    await phone.page.getByTestId('thanks-send').click();
    await expect(sentText(phone.page)).toHaveText('From the first tab');
    // The second tab's note card is left as it is; its own Send is answered by the server ("created": false).
    await expect(other.getByTestId('thanks-note')).toHaveValue('From the second tab');
    await other.getByTestId('thanks-send').click();
    await expect(other.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
    await expect(other.getByTestId('thanks-sent-earlier')).toHaveText('A thank-you had already been saved for this gift, so this send stored nothing.');
    await expect(sentText(other)).toHaveCount(0);
    const shown = await other.locator('body').innerText();
    expect(shown.includes('From the first tab') || shown.includes('From the second tab'), 'neither note is shown in the tab whose words were not saved').toBe(false);
    expect(posts(otherCalls).map((c) => c.status), 'the second tab\'s send was answered, and stored nothing').toEqual([200]);
    await shot(other, 'b3-second-tab');
    const held = await expectAdded(before, 1);
    expect(await noteHeldFor(sender.api, held[0].id)).toBe('From the first tab');
    await phone.context.close();
  });

  test('keyboard only, at 200% zoom, reduced motion, a 60-character sender name, right-to-left and combining characters', async ({ browser }) => {
    const rig = loadRig();
    const longName = 'Maximiliana-Alexandrovna Wolfeschlegelsteinhausenbergerdorff'; // 60 characters, one unbroken word of 37
    expect(longName.length).toBe(60);
    const gift = await sendGift(sender, rig, { senderName: longName, note: 'مبروك! هدية صغيرة لك 🎁 — Zoë' });
    // 200% zoom of a 1280 px desktop window lays out as 640 CSS px.
    const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 640, height: 480 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await answerPrivacyNotice(page);
    const calls = watchThanks(page);
    await collects(page, gift);
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.textContent?.trim().slice(0, 30) ?? document.activeElement?.tagName ?? '');
    const tabTo = async (testId: string, max = 60) => {
      for (let i = 0; i < max; i += 1) {
        if ((await focused()) === testId) return i;
        await page.keyboard.press('Tab');
      }
      throw new Error(`${testId} was not reached with Tab`);
    };
    const mixed = 'شكراً جزيلاً 💙 e\u0301te\u0301 — Zoe\u0308 ✓';

    await test.step('the paid screen fits at 200% with the long name; nothing scrolls sideways', async () => {
      await expect(page.getByTestId('thanks-received')).toHaveText('You received 3 XLM');
      expect(await noSidewaysScroll(page)).toBe(true);
    });

    await test.step('Tab reaches "Send a thank-you"; Enter opens the note card and focus moves into it', async () => {
      await tabTo('thanks-open');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('thanks-compose')).toBeVisible();
      await expect(page.getByTestId('thanks-compose')).toContainText(`Send a thank-you to ${longName}`);
      expect(await noSidewaysScroll(page)).toBe(true);
      // The card does not move under reduced motion.
      await expect(page.getByTestId('thanks-compose')).toHaveAttribute('data-motion', 'off');
      expect(await page.getByTestId('thanks-compose').evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="thanks-compose"]')), 'focus is inside the note card after it opens').toBe(true);
    });

    await test.step('Tab to "Write my own", Enter, type right-to-left and combining text; focus lands in the note field', async () => {
      expect(await focused()).toBe(`Send a thank-you to ${longName}`.slice(0, 30));
      for (let i = 0; i < 6 && (await focused()) !== 'Write my own'; i += 1) await page.keyboard.press('Tab');
      expect(await focused()).toBe('Write my own');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('thanks-note')).toBeFocused(); // no extra Tab: the field they asked for is ready
      await page.keyboard.insertText(mixed);
      await expect(page.getByTestId('thanks-count')).toHaveText(`${Array.from(mixed).length}/240`);
      // The note begins in Arabic, so the field lays it out right-to-left (dir="auto").
      expect(await page.getByTestId('thanks-note').evaluate((el) => getComputedStyle(el).direction)).toBe('rtl');
      await shot(page, 'b4-keyboard-rtl');
    });

    await test.step('Tab to Send, Enter: sent; focus is on the confirmation, not lost', async () => {
      await page.keyboard.press('Tab');
      expect(await focused()).toBe('thanks-send');
      await page.keyboard.press('Enter');
      await expect(sentText(page)).toHaveText(mixed);
      expect(posts(calls).map((c) => c.body)).toEqual([JSON.stringify({ text: mixed })]);
      // Shown right-to-left, starting at the right edge of the card.
      expect(await sentText(page).evaluate((el) => [getComputedStyle(el).direction, getComputedStyle(el).textAlign])).toEqual(['rtl', 'start']);
      await expect(page.getByTestId('thanks-sent')).toContainText(`Thank-you sent to ${longName}`);
      expect(await noSidewaysScroll(page)).toBe(true);
      await shot(page, 'b5-sent-200');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="gift-thanks"]')), 'focus stays in the thank-you section after sending').toBe(true);
    });

    await test.step('the sender reads the same characters, code point for code point', async () => {
      await sender.page.goto('/create');
      await openBell(sender.page);
      await thankYouRow(sender.page).click();
      await expect(sender.page.getByTestId('thank-you-text')).toHaveText(mixed);
      expect(await sender.page.getByTestId('thank-you-text').evaluate((el) => [getComputedStyle(el).direction, getComputedStyle(el).textAlign])).toEqual(['rtl', 'start']);
      const shown = (await sender.page.getByTestId('thank-you-text').textContent()) ?? '';
      expect(Array.from(shown).map((c) => c.codePointAt(0))).toEqual(Array.from(mixed).map((c) => c.codePointAt(0)));
      await shot(sender.page, 'b6-sender-rtl', false);
      await sender.page.keyboard.press('Escape');
    });
    await context.close();
  });
});
