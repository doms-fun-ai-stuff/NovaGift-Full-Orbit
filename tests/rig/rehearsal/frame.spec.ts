// What stands around every page, as a first-time visitor meets it. Nothing here answers the privacy box by itself.
// RIG_PORT_OFFSET=<offset> npm run rehearsal:all -- --only frame (it wipes that copy of the rig)
import { Keypair } from '@stellar/stellar-sdk';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { appStarted, hostBrowser } from '../support/browser';
import { loadRig } from '../support/rig';
import { claimGift, newSender, recipientBrowser, sendGift } from './thanks-kit';
import { pressNecessaryOnly } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

const rig = loadRig();

const privacyBox = (page: Page) => page.getByRole('region', { name: 'We respect your privacy' });

/** A browser that was never here: no answer to the privacy box, and nothing that gives one. */
async function firstVisit(browser: Browser, size: { width: number; height: number }, theme: 'light' | 'dark', key?: Keypair) {
  const context = await browser.newContext({ baseURL: rig.web, viewport: size });
  await context.addInitScript(
    ([value, secret]) => {
      localStorage.setItem('novagift_theme', value!);
      if (secret) localStorage.setItem('novagift_dev_wallet_secret', secret);
    },
    [theme, key?.secret() ?? null] as const,
  );
  return { context, page: await context.newPage() };
}

/** Whether a press in the middle of this control reaches it, wherever on the screen it is met. */
const reachable = (control: Locator) =>
  control.evaluate((el) =>
    (['start', 'center', 'end'] as const).every((block) => {
      el.scrollIntoView({ block, behavior: 'instant' });
      const { left, top, width, height } = el.getBoundingClientRect();
      const met = document.elementFromPoint(left + width / 2, top + height / 2);
      return el.contains(met) || !!met?.closest('header');
    }),
  );

const tooWide = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('the privacy box covers neither the claim nor Send, and one press answers it', async ({ browser }) => {
  const sender = await newSender(browser, rig);
  const gift = await sendGift(sender, rig);
  await sender.context.close();
  for (const [width, height, theme] of [[1440, 900, 'light'], [390, 844, 'dark'], [320, 640, 'light']] as const) {
    const at = `at ${width}`;
    const { context, page } = await firstVisit(browser, { width, height }, theme, Keypair.random());

    await page.goto(gift.link);
    await expect(page.getByTestId('claim-confirm')).toBeVisible({ timeout: 30_000 });
    await expect(privacyBox(page)).toBeVisible();
    expect(await reachable(page.getByTestId('claim-confirm')), `the claim ${at}`).toBe(true);
    expect(await tooWide(page), `the gift page ${at}`).toBe(0);

    await page.goto('/create');
    await appStarted(page);
    const send = page.getByTestId('gift-send').or(page.getByTestId('gift-connect'));
    await expect(send).toBeVisible();
    expect(await reachable(send), `Send ${at}`).toBe(true);
    expect(await tooWide(page), `the gift form ${at}`).toBe(0);
    // At the very end of the page, and beside the side navigation, not under it.
    const box = (await privacyBox(page).boundingBox())!;
    expect(box.x, `beside the navigation ${at}`).toBe(await page.locator('.nova-content').evaluate((el) => el.getBoundingClientRect().left));
    expect(await privacyBox(page).evaluate((el) => Math.round(el.getBoundingClientRect().bottom + scrollY) === document.documentElement.scrollHeight), `the end ${at}`).toBe(true);

    await page.getByRole('button', { name: 'Necessary Only' }).press('Enter');
    await expect(privacyBox(page)).toHaveCount(0);
    await page.reload();
    await expect(send).toBeVisible();
    await expect(privacyBox(page)).toHaveCount(0);
    await context.close();
  }
});

test('every page has the mark of the network, the way past the navigation first, and its name in the tab', async ({ browser }) => {
  const { context, page } = await firstVisit(browser, { width: 1440, height: 800 }, 'light', Keypair.random());
  const mark = page.locator('.nova-network');
  // Answered first: pressing it scrolls to the end of the page, where it stands.
  await page.goto('/create');
  await pressNecessaryOnly(page);
  for (const width of [1440, 990, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [address, title] of [['/create', 'Create a gift'], ['/overview', 'Overview'], ['/contacts', 'Contacts'], ['/studio/projects', 'Projects'], ['/guide', 'Guide']]) {
      await page.goto(address!);
      await expect(page).toHaveTitle(`${title} · NovaGift`);
      await expect(mark).toHaveText('Local simulation');
      await expect(mark).toBeInViewport({ ratio: 1 });
      const header = (await page.locator('.nova-header').boundingBox())!;
      const box = (await mark.boundingBox())!;
      expect(box.y >= header.y && box.y + box.height <= header.y + header.height, `${address} at ${width}: in the header`).toBe(true);
      expect(await tooWide(page), `${address} at ${width}`).toBe(0);
    }
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('main')), `at ${width}`).toBe(true);
  }
  await context.close();
});

test('"Send a gift" on a contact fills the form in, and nothing of the contact stays in the address, the history or a reload', async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  const theirs = Keypair.random().publicKey();
  await page.goto('/contacts');
  await page.getByText('Import Contacts from CSV').click();
  await page.getByLabel('Contacts to import, as CSV').fill(`name,email,wallet,tags\nErin (test persona),erin@inbox.test,,Team;Friends\nNoah (test persona),,${theirs},VIP`);
  await page.getByRole('button', { name: 'Import Contacts' }).click();
  const erin = page.getByRole('row').filter({ hasText: 'Erin (test persona)' });
  for (const tag of ['Team', 'Friends']) await expect(erin.getByText(tag, { exact: true })).toBeVisible();

  await page.getByLabel('Search contacts').fill('nobody');
  await expect(page.getByText('No match for “nobody”')).toBeVisible();
  await expect(page.getByText('You have 2 contacts.')).toBeVisible();
  await page.getByRole('button', { name: 'Show all contacts' }).click();

  await page.getByRole('button', { name: 'Send a gift to Erin (test persona)' }).press('Enter');
  const email = page.getByTestId('gift-email');
  await expect(email).toHaveValue('erin@inbox.test');
  expect(new URL(page.url()).href).toBe(new URL('/create', rig.web).href);
  expect(await page.evaluate(() => JSON.stringify(history.state))).not.toMatch(/erin/i);
  await page.reload();
  await expect(email).toHaveValue('');

  // A wallet takes a gift only where the server makes one for it; there the whole address is on the page.
  const { boundGifts } = (await (await fetch(`${rig.web}/api/qr/settings`)).json()) as { boundGifts?: boolean };
  await page.goto('/contacts');
  await expect(erin).toBeVisible();
  const noah = page.getByRole('button', { name: 'Send a gift to Noah (test persona)' });
  if (!boundGifts) await expect(noah).toHaveCount(0);
  else {
    await noah.click();
    await expect(page.getByTestId('gift-wallet')).toHaveValue(theirs);
    await expect(page.getByTestId('gift-contact-address')).toContainText(theirs);
    expect(await tooWide(page)).toBe(0);
  }
  await context.close();
});

test('Activity lists a gift for the wallet that sent it and for the wallet it was paid to, and for nobody else', async ({ browser }) => {
  const sender = await newSender(browser, rig);
  const gift = await sendGift(sender, rig, { senderName: 'Jules', note: 'Between you and me' });
  const recipient = Keypair.random();

  await sender.page.goto('/activity');
  // Her only gift. The list is what somebody beside her sees too, so it says no address; the gift's own page does.
  const sent = sender.page.getByRole('row').filter({ hasText: 'Gift for an email address' });
  await expect(sent).toHaveCount(1);
  await expect(sent).toContainText('Not collected yet');
  expect(await sender.page.locator('main').innerHTML()).not.toContain(gift.email);

  const phone = await recipientBrowser(browser, rig);
  await claimGift(phone.page, gift, recipient.publicKey());
  await phone.context.close();

  await sender.page.reload();
  await expect(sent).toContainText('Collected');
  await expect(sent).toContainText('3 XLM');
  await sent.getByRole('link', { name: /^Open/ }).click();
  await expect(sender.page).toHaveURL(new RegExp(gift.projectId));
  await expect(sender.page.getByText(gift.email).first()).toBeVisible();
  await sender.context.close();

  const theirs = await hostBrowser(browser, rig, recipient);
  await theirs.page.goto('/activity');
  const row = theirs.page.getByRole('row').filter({ hasText: 'Jules' });
  await expect(row).toContainText('Received');
  await expect(row).toContainText('3 XLM');
  expect(await theirs.page.locator('main').innerText()).not.toMatch(/Between you and me|inbox\.test/);
  await row.getByRole('button', { name: /^View/ }).press('Enter');
  const details = theirs.page.getByRole('dialog', { name: 'Gift received' });
  await expect(details).toContainText('Transaction hash');
  await theirs.page.keyboard.press('Escape');
  await expect(details).toHaveCount(0);
  await theirs.context.close();

  const stranger = await hostBrowser(browser, rig, Keypair.random());
  await stranger.page.goto('/activity');
  await expect(stranger.page.getByText('No activity found')).toBeVisible();
  await stranger.context.close();
});
