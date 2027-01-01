// The Overview (/overview) on the running rig: its links lead where they say, and what it says about a host's projects is
// what the Projects page says, from one read of the list.
// RIG_PORT_OFFSET=<offset> npm run rehearsal:all -- --only overview (it wipes that copy of the rig)
import { Keypair } from '@stellar/stellar-sdk';
import { expect, test, type Page } from '@playwright/test';
import { appStarted, guestBrowser, hostBrowser, openMenu } from '../support/browser';
import { loadRig } from '../support/rig';
import { createStandardInWizard } from '../support/wizard';
import { fillGift, inbox, newSender, openFrontDoor, SENT_TIMEOUT } from './thanks-kit';
import { pressToCreate } from '../support/creations';

const rig = loadRig();
const projects = (page: Page) => page.getByRole('region', { name: 'Your projects' });
const countReads = (page: Page) => {
  const reads: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'GET' && /^\/api\/qr\/projects\/?$/.test(new URL(request.url()).pathname)) reads.push(request.url());
  });
  return reads;
};

test('every design has a link, and it opens Gift Studio with that design in front', async ({ browser }) => {
  const { context, page } = await guestBrowser(browser, rig);
  await page.goto('/overview');
  await appStarted(page);
  const links = new Map<string, string>();
  for (const kind of await page.getByRole('group', { name: 'Gift type' }).getByRole('button').all()) {
    await kind.click();
    for (const link of await page.getByRole('list', { name: 'Designs' }).getByRole('link').all())
      links.set((await link.getAttribute('href'))!, (await link.innerText()).trim());
  }
  expect(links.size).toBe(22);
  for (const [href, name] of links) {
    await page.goto(href);
    await expect(page.locator('.nv-config h2').first(), href).toHaveText(name);
  }
  await context.close();
});

test('Create and Open lead there, by keyboard too', async ({ browser }) => {
  const { context, page } = await guestBrowser(browser, rig);
  await page.goto('/overview');
  await page.locator('#main').getByRole('link', { name: 'Open a gift', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/open');
  await page.goBack();
  await page.locator('#main').getByRole('link', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Create a gift', exact: true, level: 1 })).toBeVisible();
  await context.close();
});

test('a gift just sent is there: the list the rail had before is not shown as today', async ({ browser }) => {
  const { context, page } = await newSender(browser, rig);
  await openFrontDoor(page);
  await openMenu(page);
  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(projects(page)).toContainText('No projects yet.');
  await openMenu(page);
  await page.getByRole('link', { name: 'Create', exact: true }).last().click();
  await fillGift(page, { amount: '3', email: inbox('friend'), senderName: 'Jules' });
  const reads = countReads(page);
  await pressToCreate(page, () => page.getByTestId('gift-send').click());
  await expect(page.getByTestId('gift-sent')).toBeVisible({ timeout: SENT_TIMEOUT });
  // Before any other page is opened: the menu itself knows the gift. Its reading is held here, so that what it shows
  // first can be looked at: no figure, and not the 0 of the list it had before.
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  const list = (url: URL) => /^\/api\/qr\/projects\/?$/.test(url.pathname);
  await page.route(list, async (route) => {
    await held;
    await route.continue();
  });
  const menu = await openMenu(page);
  const link = menu.getByRole('link', { name: 'Projects', exact: true });
  expect(await link.innerText(), 'the first thing it shows').toBe('Projects');
  await expect.poll(() => reads.length, 'the menu asks for the list').toBe(1);
  await expect(link).toHaveAccessibleDescription('');
  await expect(menu).not.toContainText(/\d/);
  release();
  await expect(link).toHaveAccessibleDescription('1 project');
  await page.unroute(list);
  expect(reads, 'it read the list once for the whole send').toHaveLength(1);
  await page.getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(projects(page)).toContainText('Projects1Active1Gifts opened0Pending1');
  await expect(projects(page)).toContainText(/These figures are from \d/);
  expect(reads, 'and the Overview reads it when it opens').toHaveLength(2);
  await context.close();
});

test('a signed-in host sees the figures of the Projects page and links to the projects', async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  const names = ['Spring thank-you gifts', 'Team lunch'];
  for (const name of names) await createStandardInWizard(page, { name, budgetXlm: 9 });
  await page.goto('/studio/projects');
  await expect(page.getByRole('region', { name: 'Project overview' })).toContainText('Total projects2');

  const reads = countReads(page);
  await page.goto('/overview');
  await expect(projects(page).getByRole('definition').first()).toHaveText('2');
  await expect(projects(page)).toContainText('Projects2Active0Gifts opened0Pending0');
  await expect(projects(page).getByRole('list', { name: 'Latest projects' }).getByRole('listitem')).toHaveText([/^Team lunch/, /^Spring thank-you gifts/]);
  await page.waitForTimeout(12_000);
  expect(reads).toHaveLength(1);
  // The page and the search in the menu share it: the menu opens within the half minute in which a reading is kept.
  const menu = await openMenu(page);
  await expect(menu.getByRole('link', { name: 'Projects', exact: true })).toHaveAccessibleDescription('2 projects');
  await menu.getByRole('combobox', { name: 'Search projects' }).fill('team');
  await expect(menu.getByRole('option')).toHaveText(['Team lunch']);
  await page.waitForTimeout(1_000);
  expect(reads, 'and the open menu asks for nothing more').toHaveLength(1);
  await menu.getByRole('button', { name: 'Close navigation' }).click();
  if (process.env.OVERVIEW_PICTURES)
    for (const [name, width, height, dark] of [['w1440', 1440, 900, false], ['w1440d', 1440, 900, true], ['w1024', 1024, 768, false], ['w768', 768, 1024, true], ['w390', 390, 844, false], ['w320', 320, 640, true]] as const) {
      await page.evaluate((theme) => localStorage.setItem('novagift_theme', theme), dark ? 'dark' : 'light');
      await page.setViewportSize({ width, height });
      await page.reload();
      await expect(projects(page).getByRole('definition').first()).toHaveText('2');
      await page.waitForTimeout(900);
      await page.screenshot({ path: process.env.OVERVIEW_PICTURES + '/' + name + '.png' });
    }
  await projects(page).getByRole('link', { name: /Team lunch/ }).click();
  await expect(page.getByRole('heading', { name: 'Team lunch', level: 1 })).toBeVisible();
  await context.close();
});

for (const width of [1440, 1024, 768, 390, 320]) {
  test(`at ${width} wide nothing goes past the edge`, async ({ browser }) => {
    const { context, page } = await guestBrowser(browser, rig);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/overview');
    await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
    for (const kind of await page.getByRole('group', { name: 'Gift type' }).getByRole('button').all()) {
      await kind.click();
      const past = await page.evaluate(() => {
        const main = document.querySelector('.ov-page')!;
        const edge = main.getBoundingClientRect().right + 0.5;
        const cut = [...main.querySelectorAll('a, button:not(.nv-specimen), h1, h2, p, strong:not(.nv-specimen *), small, dd, dt')].filter(
          (one) => one.getBoundingClientRect().right > edge || one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== 'inline'
        );
        return { sideways: document.documentElement.scrollWidth - innerWidth, cut: cut.map((one) => one.textContent) };
      });
      expect(past.sideways).toBeLessThanOrEqual(0);
      expect(past.cut).toEqual([]);
    }
    await context.close();
  });
}
