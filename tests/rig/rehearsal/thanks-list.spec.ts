import { expect, test } from '@playwright/test';
import { loadRig } from '../support/rig';
import { bellPanel, bellRows, bellUnread, claimAndThank, expectBell, openBell, sendGift, shot, switchableSender, walletButton, watchThanks, unlocksAfter, type Gift, type Sender } from './thanks-kit';

/**
 * Review correction (b): every thank-you stays reachable. A sender with twelve thank-yous (the
 * bell lists five notifications) finds all of them on the Activity page, a page at a time, and
 * from the bell's "All thank-yous"; a row is generic until it is opened in the private dialog.
 * Against the real server (sim): the list, the bell and the API must agree.
 *
 * The setup needs the revision 2 server: the twelve notes are written with the reply key the
 * redeem answer carries (claimAndThank in thanks-kit.ts).
 */

const TOTAL = 12;
const UNLOCKS = unlocksAfter(TOTAL).length;
/** The state of the twelve on the server, newest first, when these of them (1 is the first gift's) were opened; the unlocks stay unread. */
const expectOpened = (sender: Sender, ...opened: number[]) =>
  expectBell(sender.api, { paidGifts: TOTAL, thanks: Array.from({ length: TOTAL }, (_, i) => (opened.includes(TOTAL - i) ? 'read' : 'unread')) });
const note = (n: number) => `Private note number ${n} of ${TOTAL}`;

test.describe('Thank-you: the list of every thank-you', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(() => loadRig().mode !== 'sim', 'simulation only');
  test.setTimeout(10 * 60_000);
  let sender: Sender;
  const gifts: Gift[] = [];

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(10 * 60_000);
    const rig = loadRig();
    sender = await switchableSender(browser, rig);
    // The server lets one address create ten projects a minute (a gift at the front door is one project):
    // the eleventh and twelfth wait until the first and second are a minute old, as a person would have to.
    const started: number[] = [];
    for (let n = 1; n <= TOTAL; n += 1) {
      const wait = started.length >= 10 ? started[started.length - 10] + 61_000 - Date.now() : 0;
      if (wait > 0) await sender.page.waitForTimeout(wait);
      started.push(Date.now());
      const gift = await sendGift(sender, rig);
      gifts.push(gift);
      await claimAndThank(rig, gift, note(n));
    }
    await expectOpened(sender);
  });
  test.afterAll(async () => {
    await sender?.context.close();
  });

  test('ten rows, "Show more" for the rest, nothing private until a row is opened; the list, the bell and the API agree', async () => {
    const page = sender.page;
    const rows = page.getByTestId('thank-you-item');
    const requests: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === '/api/notifications' && url.searchParams.get('type') === 'thank_you') requests.push(url.search);
    });

    await test.step('from the bell (five items) "All thank-yous" lands on the list with its heading focused', async () => {
      await page.goto('/create');
      await expect.poll(() => bellUnread(page), { timeout: 10_000 }).toBe(TOTAL + UNLOCKS);
      await openBell(page);
      expect(await bellRows(page), 'the newest five: the tenth gift unlocked Aurora before it was answered').toEqual(['Thank-you, unread', 'Thank-you, unread', 'Thank-you, unread', 'Aurora unlocked, unread', 'Thank-you, unread']);
      await bellPanel(page).getByRole('link', { name: 'All thank-yous' }).click();
      await expect(page).toHaveURL(/\/activity#thank-yous$/);
      await expect(page.getByRole('heading', { name: 'Thank-yous' })).toBeFocused();
      await expect(bellPanel(page)).toHaveCount(0);
    });

    await test.step('the first page: ten generic rows, all "New", and a "Show more"', async () => {
      await expect(rows).toHaveCount(10);
      await expect(rows.filter({ hasText: 'New' })).toHaveCount(10);
      await expect(page.getByTestId('thank-you-more')).toHaveText('Show more');
      const text = await page.getByTestId('thank-you-list').innerText();
      for (const gift of gifts) expect(text.includes(gift.email), 'no recipient is named in the list').toBe(false);
      expect(/Private note number/.test(await page.locator('body').innerText()), 'no note is on the page').toBe(false);
      // The rig's dev server runs React's StrictMode, which mounts twice: the first page may be asked for twice there.
      expect([...new Set(requests)]).toEqual(['?type=thank_you&limit=11&offset=0']);
      expect(requests.length).toBeLessThanOrEqual(2);
      await shot(page, 'l1-list-first-page');
    });

    await test.step('"Show more" (double-clicked): the other two, none twice, and no more button', async () => {
      await page.getByTestId('thank-you-more').dblclick();
      await expect(rows).toHaveCount(TOTAL);
      await expect(page.getByTestId('thank-you-more')).toHaveCount(0);
      const ids = await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-id')));
      expect(new Set(ids).size).toBe(TOTAL);
      expect([...new Set(requests)]).toEqual(['?type=thank_you&limit=11&offset=0', '?type=thank_you&limit=11&offset=10']);
      expect(requests.filter((search) => search.endsWith('offset=10')), 'a double click asks for the next page once').toHaveLength(1);
      // Newest first, as the server lists them.
      const server = (await sender.api.raw<{ data: { recentNotifications: Array<{ id: string }> } }>('GET', '/api/notifications?type=thank_you&limit=50')).body.data.recentNotifications;
      expect(ids).toEqual(server.map((n) => n.id));
    });

    await test.step('the oldest row opens the first note in the private dialog; the row then reads "Opened" and the server agrees', async () => {
      const opens = watchThanks(page);
      await rows.last().focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByTestId('thank-you-detail');
      await expect(dialog.getByRole('heading')).toHaveText(`${gifts[0].email} sent you a thank-you`);
      await expect(page.getByTestId('thank-you-text')).toHaveText(note(1));
      expect(opens.map((c) => [c.method, c.kind, c.status])).toEqual([['POST', 'open', 200]]);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(rows.last()).toBeFocused(); // back on the row it was opened from
      await expect(rows.last()).toContainText('Opened');
      await expect(rows.filter({ hasText: 'New' })).toHaveCount(TOTAL - 1);
      expect(/Private note number/.test(await page.locator('body').innerText()), 'the note left the page with the dialog').toBe(false);
      await expectOpened(sender, 1);
      await shot(page, 'l2-list-after-open');
    });

    await test.step('"View gift" and the browser\'s Back: the list is there again, and what was opened still reads "Opened"', async () => {
      await rows.first().click();
      await expect(page.getByTestId('thank-you-text')).toHaveText(note(TOTAL));
      await page.getByTestId('thank-you-view-gift').click();
      await expect(page).toHaveURL(new RegExp(`/studio/projects/${gifts[TOTAL - 1].projectId}$`));
      await page.goBack();
      await expect(page).toHaveURL(/\/activity/);
      await expect(page.getByTestId('thank-you-detail')).toHaveCount(0);
      await expect(rows).toHaveCount(10);
      await expect(rows.first()).toContainText('Opened');
      await expectOpened(sender, 1, TOTAL);
    });

    await test.step('signed out on this page: the rows go at once and nothing is asked; signing in from the list brings them back', async () => {
      const before = requests.length;
      await walletButton(page, true).click();
      await expect(walletButton(page, false)).toBeVisible();
      expect(await rows.count(), 'no row is left for someone signed out').toBe(0);
      await expect(page.getByTestId('thank-you-list-signed-out')).toContainText('You are signed out.');
      await expect(page.getByText('No thank-yous yet')).toHaveCount(0);
      await page.waitForTimeout(1500);
      expect(requests.length, 'nothing is asked without a session').toBe(before);
      await shot(page, 'l3-list-signed-out');
      await page.getByRole('button', { name: 'Sign in to see your thank-yous' }).click();
      await expect(walletButton(page, true)).toBeVisible();
      await expect(rows).toHaveCount(10);
      await expect.poll(() => bellUnread(page), { timeout: 10_000 }).toBe(TOTAL - 2 + UNLOCKS);
    });
  });
});
