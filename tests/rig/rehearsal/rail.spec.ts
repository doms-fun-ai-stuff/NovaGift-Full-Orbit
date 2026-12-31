// The rail beside every page, and the same rail in the phone's drawer, on the running rig.
// RIG_PORT_OFFSET=<offset> npm run rehearsal:all -- --only rail (it wipes that copy of the rig)
import { Keypair } from '@stellar/stellar-sdk';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { appStarted, guestBrowser, hostBrowser } from '../support/browser';
import { loadRig } from '../support/rig';
import { createStandardInWizard } from '../support/wizard';

const rig = loadRig();
const pages = ['/overview', '/', '/open', '/contacts', '/activity', '/studio/projects', '/skins', '/guide', '/settings'];
const names = ['Overview', 'Projects', 'Gift Studio', 'Open', 'Contacts', 'Activity', 'Guide', 'Settings', 'Create'];
const rail = (page: Page) => page.getByRole('complementary').filter({ has: page.getByRole('navigation', { name: 'Main' }) });
const search = (page: Page) => page.getByRole('combobox', { name: 'Search projects' });
const contentLeft = (page: Page) => page.locator('#main').evaluate((main) => Math.round(main.getBoundingClientRect().left));

test("a host's projects: one read for the page and the rail, a count, and a search by keyboard", async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  for (const name of ['Spring thank-you gifts', 'Team lunch']) await createStandardInWizard(page, { name, budgetXlm: 9 });
  const reads: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'GET' && /^\/api\/qr\/projects\/?$/.test(new URL(request.url()).pathname)) reads.push(request.url());
  });
  for (const path of ['/studio/projects', '/']) {
    reads.length = 0;
    await page.goto(path);
    await expect(rail(page).getByRole('link', { name: 'Projects', exact: true })).toHaveAccessibleDescription('2 projects');
    await page.waitForTimeout(6_000);
    expect(reads, path).toHaveLength(1);
  }
  await search(page).fill('spring');
  await expect(page.getByRole('listbox', { name: 'Projects found' }).getByRole('option')).toHaveText(['Spring thank-you gifts']);
  await search(page).press('Enter');
  await expect(page.getByRole('heading', { name: 'Spring thank-you gifts', level: 1 })).toBeVisible();
  await expect(rail(page).getByRole('link', { name: 'Projects', exact: true })).toHaveAttribute('aria-current', 'page');
  await context.close();
});

test('the page that is open is marked in the rail, also on Create, folded, and with the Studio group closed', async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  const look = (name: string) =>
    rail(page).getByRole(name === 'Studio' ? 'button' : 'link', { name, exact: true }).evaluate((one) => {
      const { backgroundColor, borderColor, boxShadow } = getComputedStyle(one);
      return [backgroundColor, borderColor, boxShadow].join(' ');
    });
  await page.goto('/guide');
  await rail(page).getByRole('button', { name: 'Studio', exact: true }).press('Enter');
  await page.waitForTimeout(400); // its colours have settled
  const away = { Create: await look('Create'), Studio: await look('Studio') };
  await page.goto('/');
  await expect(rail(page).getByRole('link', { name: 'Create', exact: true })).toHaveAttribute('aria-current', 'page');
  expect(await look('Create')).not.toBe(away.Create);
  await page.getByRole('button', { name: 'Collapse sidebar' }).press('Enter');
  expect(await look('Create'), 'folded').not.toBe(away.Create);
  await page.getByRole('button', { name: 'Expand sidebar' }).press('Enter');
  await page.goto('/skins');
  await rail(page).getByRole('button', { name: 'Studio', exact: true }).press('Enter');
  await page.waitForTimeout(400);
  expect(await look('Studio'), 'closed, with the page in it').not.toBe(away.Studio);
  await context.close();
});

test('without a wallet: no figure, no read of a list, and the search says why', async ({ browser }) => {
  const { context, page } = await guestBrowser(browser, rig);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Disconnect wallet' }).click();
  await expect(page.getByRole('button', { name: 'Connect wallet', exact: true }).first()).toBeVisible();
  // From here on each page is opened by a visitor who has no wallet from its first moment.
  const reads: string[] = [];
  page.on('request', (request) => {
    if (/^\/api\/qr\/projects/.test(new URL(request.url()).pathname)) reads.push(request.url());
  });
  for (const path of ['/overview', '/settings', '/']) {
    await page.goto(path);
    await expect(page.getByRole('button', { name: 'Connect wallet', exact: true }).first()).toBeVisible();
    expect((await rail(page).textContent())!).not.toMatch(/\d/);
    await search(page).fill('team');
    await expect(rail(page).getByRole('status')).toHaveText('Connect your wallet to search your projects.');
    await page.waitForTimeout(1_500);
  }
  expect(reads).toEqual([]);
  await context.close();
});

/** Twelve projects whose names begin alike: more than the box of the search shows at once. */
const manyProjects = (page: Page) =>
  page.route((url) => /^\/api\/qr\/projects\/?$/.test(url.pathname), async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const projects = Array.from({ length: 12 }, (_, n) => ({ id: 'p' + n, name: `Party of the long table, evening ${n + 1}`, kind: 'STANDARD', status: 'ACTIVE', assetCode: 'XLM', budget: '9', _count: { recipients: 3 } }));
    await route.fulfill({ json: { projects } });
  });
/** The chosen result lies inside the box that scrolls. */
const chosenInView = (page: Page) =>
  page.locator('.ng-found:visible').evaluate((box) => {
    const [frame, one] = [box.getBoundingClientRect(), box.querySelector('[aria-selected="true"]')!.getBoundingClientRect()];
    return one.top >= frame.top && one.bottom <= frame.bottom;
  });

test('the search shows the result that Enter would open, however far down the list it is', async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  await manyProjects(page);
  await page.goto('/guide');
  await expect(rail(page).getByRole('link', { name: 'Projects', exact: true })).toHaveAccessibleDescription('12 projects');
  await search(page).fill('party');
  const top = await page.evaluate(() => scrollY);
  for (let n = 1; n < 12; n++) {
    await search(page).press('ArrowDown');
    await expect.poll(() => chosenInView(page), `result ${n + 1}`).toBe(true);
  }
  await expect(page.getByRole('option', { selected: true })).toHaveText(/evening 12$/);
  for (let n = 0; n < 11; n++) await search(page).press('ArrowUp');
  await expect.poll(() => chosenInView(page), 'and back').toBe(true);
  expect(await page.evaluate(() => scrollY), 'the page itself stays').toBe(top);
  await context.close();
});

test('in the drawer Escape closes the results first and the drawer second, and focus is back on its button', async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  await manyProjects(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/guide');
  await page.getByRole('button', { name: 'Open navigation' }).press('Enter');
  await search(page).fill('party');
  await expect(page.getByRole('listbox', { name: 'Projects found' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox', { name: 'Projects found' })).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
  await expect(search(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeFocused();
  await context.close();
});

/** The visitor allowed this browser to keep choices. */
const mayKeep = (context: BrowserContext) =>
  context.addInitScript(() => {
    if (!localStorage.getItem('nv.consent.preferences'))
      localStorage.setItem('nv.consent.preferences', JSON.stringify({ version: '1.0', preferences: { necessary: true, functional: true, analytics: false, marketing: false }, timestamp: 1 }));
  });

test('folds to its icons by keyboard, gives the page the room, and stays folded where that may be kept', async ({ browser }) => {
  const { context, page } = await guestBrowser(browser, rig);
  await mayKeep(context);
  await page.goto('/contacts');
  const wide = await contentLeft(page);
  await page.getByRole('button', { name: 'Collapse sidebar' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeFocused();
  await expect.poll(() => contentLeft(page)).toBeLessThan(wide - 150);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  for (const name of names) await expect(rail(page).getByRole('link', { name, exact: true })).toBeInViewport();
  await rail(page).getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL('/settings');
  await page.getByRole('button', { name: 'Search projects' }).click();
  await expect(search(page)).toBeFocused();
  await expect.poll(() => contentLeft(page)).toBeGreaterThan(wide - 60);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  await context.close();
});

test('Create beside the rail: the way a gift reaches somebody is readable in its field at every width', async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  await mayKeep(context);
  await page.goto('/');
  await page.getByRole('button', { name: 'Collapse sidebar' }).press('Enter');
  await page.getByRole('button', { name: 'Expand sidebar' }).press('Enter'); // by hand, so that it stays wide under 1280 too
  const delivery = page.getByTestId('gift-delivery');
  for (const width of [1440, 1280, 1024, 991, 990, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const way of ['wallet', 'email']) {
      await delivery.selectOption(way);
      const room = () =>
        delivery.evaluate((select: HTMLSelectElement) => {
          const style = getComputedStyle(select);
          const measure = document.createElement('span');
          measure.textContent = select.selectedOptions[0]!.text;
          Object.assign(measure.style, { position: 'absolute', whiteSpace: 'nowrap', font: style.font, letterSpacing: style.letterSpacing });
          document.body.append(measure);
          const words = measure.getBoundingClientRect().width;
          measure.remove();
          // The arrow at its end takes about 20 px of a select's own room.
          return Math.round(select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 20 - words);
        });
      await expect.poll(room, `${way} at ${width}`).toBeGreaterThanOrEqual(0);
    }
    await delivery.selectOption('wallet');
    await expect(page.getByText('Only that wallet can open and collect the gift.', { exact: true })).toBeVisible();
  }
  await context.close();
});

test('the privacy box of a first visit stands beside the rail, wide and folded, and not under it', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 900 } });
  await context.addInitScript((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), Keypair.random().secret());
  const page = await context.newPage();
  await page.goto('/guide');
  const box = page.getByRole('region', { name: 'We respect your privacy' });
  await expect(box).toBeVisible();
  const gap = () => page.evaluate(() => {
    const left = document.querySelector('[aria-labelledby="nv-consent-title"]')!.getBoundingClientRect().left;
    return Math.round(left - document.querySelector('.nova-rail')!.getBoundingClientRect().right);
  });
  expect(await gap()).toBe(0);
  await page.getByRole('button', { name: 'Collapse sidebar' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await expect.poll(gap).toBe(0);
  expect(await page.locator('.nova-rail').evaluate((rail) => rail.getBoundingClientRect().width)).toBeLessThan(120);
  await context.close();
});

for (const [width, height] of [[768, 1024], [390, 844], [320, 480]] as const) {
  test(`the drawer at ${width} by ${height}: opens by keyboard, reaches every link, closes on the one followed`, async ({ browser }) => {
    const { context, page } = await guestBrowser(browser, rig);
    await page.setViewportSize({ width, height });
    await page.goto('/contacts');
    await appStarted(page);
    for (const name of names) {
      await page.getByRole('button', { name: 'Open navigation' }).focus();
      await page.keyboard.press('Enter');
      const drawer = page.getByRole('dialog', { name: 'Navigation' });
      const link = drawer.getByRole('link', { name, exact: true });
      await link.focus();
      await expect(link).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Enter');
      await expect(drawer).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(0);
    }
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Open navigation' })).toBeFocused();
    await context.close();
  });
}

for (const [width, starts] of [[1440, 'wide'], [1280, 'wide'], [1279, 'folded'], [1024, 'folded'], [991, 'folded']] as const) {
  test(`at ${width} wide it starts ${starts}; wide and folded the pages fit beside it, and nothing in it is cut`, async ({ browser }) => {
    const { context, page } = await guestBrowser(browser, rig);
    await mayKeep(context);
    await page.setViewportSize({ width, height: 768 });
    const press = { wide: 'Collapse sidebar', folded: 'Expand sidebar' };
    await page.goto('/contacts');
    await expect(page.getByRole('button', { name: press[starts] })).toBeVisible();
    // What the fold is for: the header keeps the wallet's address.
    const address = page.locator('.nh-address');
    await expect.poll(async () => (await address.boundingBox())!.width).toBeGreaterThan(60);
    for (const round of [0, 1]) for (const path of pages) {
      if (round && path === pages[0]) await page.getByRole('button', { name: press[starts] }).press('Enter');
      await page.goto(path);
      await expect(page.getByRole('button', { name: press[(starts === 'wide') === !round ? 'wide' : 'folded'] })).toBeVisible();
      await expect(rail(page).getByRole('link', { name: 'Create', exact: true })).toBeInViewport({ ratio: 1 });
      const seen = await page.evaluate(() => {
        // Folded, the names are there for a screen reader only: what can be cut is an icon.
        const folded = document.querySelector('.nova-shell')!.getAttribute('data-rail') === 'narrow';
        const inside = (one: Element, box: Element) => {
          const [a, b] = [one.getBoundingClientRect(), box.getBoundingClientRect()];
          return a.width > 12 && a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
        };
        const cut = folded
          ? [...document.querySelectorAll('.nova-rail :is(.ng-row, .ng-create)')].filter((one) => !inside(one.querySelector('svg')!, one) || !inside(one, one.closest('.nova-rail')!))
          : [...document.querySelectorAll('.nova-rail :is(a, button, strong, small, .ng-label)')].filter((one) => one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== 'inline');
        const past = [...document.querySelectorAll('.nova-header button, .nova-header a, #main :is(a, button, input, select, h1, h2)')].filter((one) => one.getBoundingClientRect().right > innerWidth + 0.5);
        const covered = document.querySelector('.nova-rail')!.getBoundingClientRect().right > document.querySelector('.nova-content')!.getBoundingClientRect().left + 0.5;
        return { sideways: document.documentElement.scrollWidth - innerWidth, cut: cut.map((one) => one.textContent), past: past.map((one) => one.textContent), covered };
      });
      expect(seen, `${path}, ${round ? 'after the press' : 'as it starts'}`).toEqual({ sideways: 0, cut: [], past: [], covered: false });
    }
    await context.close();
  });
}
