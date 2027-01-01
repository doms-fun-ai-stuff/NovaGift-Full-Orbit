// The header's tabs over every page, and the menu (the former rail) that its button opens, on the running rig.
// RIG_PORT_OFFSET=<offset> npm run rehearsal:all -- --only rail (it wipes that copy of the rig)
import { Keypair } from '@stellar/stellar-sdk';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { appStarted, guestBrowser, hostBrowser, openMenu } from '../support/browser';
import { loadRig } from '../support/rig';
import { createStandardInWizard } from '../support/wizard';

const rig = loadRig();
const pages = ['/overview', '/create', '/open', '/contacts', '/activity', '/studio/projects', '/skins', '/guide', '/settings'];
const names = ['Overview', 'Projects', 'Gift Studio', 'Open', 'Contacts', 'Activity', 'Guide', 'Settings', 'Create'];
const rail = (page: Page) => page.getByRole('complementary').filter({ has: page.getByRole('navigation', { name: 'Main' }) });
const search = (page: Page) => page.getByRole('combobox', { name: 'Search projects' });
const tabs = (page: Page) => page.getByRole('navigation', { name: 'Personal' });
/** Is this copy started with ticket events (TICKET_EVENTS=1 npm run demo)? Say so here too: TICKET_EVENTS=1 for this spec. */
const ticketEvents = process.env.TICKET_EVENTS === '1';
/** The tabs whose pages have the header over them, in their order. Clover Passes, after Contacts, opens a page of its own. */
const tabNames: [string, string][] = [['Home', '/home'], ['Gift Studio', '/skins'], ['Contacts', '/contacts'], ['Activity', '/activity'], ['Studio', '/studio/projects']];
const allTabs = ticketEvents ? [...tabNames.slice(0, 3).map(([name]) => name), 'Clover Passes', 'Activity', 'Studio'] : tabNames.map(([name]) => name);

test("a host's projects: one read for the page and the menu, a count, and a search by keyboard", async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  for (const name of ['Spring thank-you gifts', 'Team lunch']) await createStandardInWizard(page, { name, budgetXlm: 9 });
  const reads: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'GET' && /^\/api\/qr\/projects\/?$/.test(new URL(request.url()).pathname)) reads.push(request.url());
  });
  for (const path of ['/studio/projects', '/create']) {
    reads.length = 0;
    await page.goto(path);
    await openMenu(page);
    await expect(rail(page).getByRole('link', { name: 'Projects', exact: true })).toHaveAccessibleDescription('2 projects');
    await page.waitForTimeout(6_000);
    expect(reads, path).toHaveLength(1);
  }
  await search(page).fill('spring');
  await expect(page.getByRole('listbox', { name: 'Projects found' }).getByRole('option')).toHaveText(['Spring thank-you gifts']);
  await search(page).press('Enter');
  await expect(page.getByRole('heading', { name: 'Spring thank-you gifts', level: 1 })).toBeVisible();
  await openMenu(page);
  await expect(rail(page).getByRole('link', { name: 'Projects', exact: true })).toHaveAttribute('aria-current', 'page');
  await context.close();
});

test('the page that is open is marked in the menu, also on Create and with the Studio group closed, and its tab in the header', async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  const look = (name: string) =>
    rail(page).getByRole(name === 'Studio' ? 'button' : 'link', { name, exact: true }).evaluate((one) => {
      const { backgroundColor, borderColor, boxShadow } = getComputedStyle(one);
      return [backgroundColor, borderColor, boxShadow].join(' ');
    });
  await page.goto('/guide');
  await openMenu(page);
  await rail(page).getByRole('button', { name: 'Studio', exact: true }).press('Enter');
  await page.waitForTimeout(400); // its colours have settled
  const away = { Create: await look('Create'), Studio: await look('Studio') };
  await page.goto('/create');
  await openMenu(page);
  await expect(rail(page).getByRole('link', { name: 'Create', exact: true })).toHaveAttribute('aria-current', 'page');
  expect(await look('Create')).not.toBe(away.Create);
  await page.goto('/skins');
  await expect(tabs(page).locator('[aria-current="page"]')).toHaveText(['Gift Studio']);
  await openMenu(page);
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
  for (const path of ['/overview', '/settings', '/create']) {
    await page.goto(path);
    await expect(page.getByRole('button', { name: 'Connect wallet', exact: true }).first()).toBeVisible();
    await openMenu(page);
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
  await openMenu(page);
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

test('the tabs lead to their pages by the keyboard alone, and only the page that is open is marked', async ({ browser }) => {
  const { context, page } = await guestBrowser(browser, rig);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/guide');
    await appStarted(page);
    await expect(tabs(page).getByRole('link')).toHaveText(allTabs);
    await expect(tabs(page).locator('[aria-current]')).toHaveCount(0);
    for (const [name, address] of tabNames) {
      const tab = tabs(page).getByRole('link', { name, exact: true });
      await tab.focus();
      await expect(tab).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(address);
      await expect(tabs(page).locator('[aria-current="page"]')).toHaveText([name]);
    }
    // One after the other, in the order in which they are seen.
    await tabs(page).getByRole('link').first().focus();
    for (const name of allTabs.slice(1)) {
      await page.keyboard.press('Tab');
      const tab = tabs(page).getByRole('link', { name, exact: true });
      await expect(tab).toBeFocused();
      const mark = await tab.evaluate((one) => { const { outlineStyle, outlineWidth } = getComputedStyle(one); return outlineStyle === 'solid' && parseFloat(outlineWidth) >= 2; });
      expect(mark, `the focus can be seen on ${name} at ${width}`).toBe(true);
      await expect(tab).toBeInViewport({ ratio: 1 });
    }
    if (!ticketEvents) continue;
    await tabs(page).getByRole('link', { name: 'Clover Passes', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/passes');
    await expect(page.locator('.nova-header'), 'the passes have a page of their own').toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL('/studio/projects');
    await expect(tabs(page).locator('[aria-current="page"]')).toHaveText(['Studio']);
  }
  await context.close();
});

test('Create: the way a gift reaches somebody is readable in its field at every width', async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  await mayKeep(context);
  await page.goto('/create');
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

test('the privacy box of a first visit has the whole width of the page, and the open menu lies over it', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 900 } });
  await context.addInitScript((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), Keypair.random().secret());
  const page = await context.newPage();
  await page.goto('/guide');
  const box = page.getByRole('region', { name: 'We respect your privacy' });
  await expect(box).toBeVisible();
  /** From the page's left edge to its right one. */
  const edges = () => page.evaluate(() => {
    const { left, right } = document.querySelector('[aria-labelledby="nv-consent-title"]')!.getBoundingClientRect();
    return [Math.round(left), Math.round(document.documentElement.clientWidth - right)];
  });
  expect(await edges()).toEqual([0, 0]);
  // Opened by the keyboard, which leaves the page where it is: a press on the button would first bring the header back into view.
  await box.scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: 'Open navigation' }).evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
  await page.keyboard.press('Enter');
  const menu = page.getByRole('dialog', { name: 'Navigation' });
  await expect(menu).toBeVisible();
  await expect.poll(edges).toEqual([0, 0]);
  // They share a piece of the screen, and in every corner of it and in its middle the menu is what a person sees and presses.
  const shared = await page.evaluate(() => {
    const [box, menu] = ['[aria-labelledby="nv-consent-title"]', '.nova-drawer'].map((one) => document.querySelector(one)!.getBoundingClientRect());
    const [left, top, right, bottom] = [Math.max(box!.left, menu!.left), Math.max(box!.top, menu!.top), Math.min(box!.right, menu!.right), Math.min(box!.bottom, menu!.bottom)];
    const inMenu = (x: number, y: number) => !!document.elementFromPoint(x, y)?.closest('.nova-drawer');
    return { wide: right - left, high: bottom - top, menu: [[left + 2, top + 2], [right - 30, top + 2], [left + 30, bottom - 2], [(left + right) / 2, (top + bottom) / 2]].map(([x, y]) => inMenu(x!, y!)) };
  });
  expect(shared.wide).toBeGreaterThan(200);
  expect(shared.high).toBeGreaterThan(20);
  expect(shared.menu).toEqual([true, true, true, true]);
  for (const name of ['Settings', 'Create']) await expect(menu.getByRole('link', { name, exact: true })).toBeInViewport({ ratio: 1 });
  await menu.getByRole('link', { name: 'Settings', exact: true }).click(); // nothing lies over it
  await expect(page).toHaveURL('/settings');
  await context.close();
});

for (const [width, height] of [[1440, 900], [991, 768], [768, 1024], [390, 844], [320, 480]] as const) {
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

test('by the Tab key alone, from the top of the page: into the menu, around it both ways, out of it, and through it to a page', async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  await mayKeep(context); // no privacy box, which stands at the end of the page: pressed away, it would leave the first Tab there
  const name = () => page.evaluate(() => { const one = document.activeElement!; return (one.getAttribute('aria-label') ?? one.textContent ?? '').trim(); });
  const inside = () => page.evaluate(() => !!document.activeElement?.closest('.nova-drawer'));
  for (const [width, height] of [[1440, 900], [390, 844], [320, 480]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/contacts');
    await appStarted(page);
    await expect(page.getByTestId('aura-points')).toBeAttached({ timeout: 30_000 });
    await page.keyboard.press('Tab');
    expect(await name(), `at ${width}`).toBe('Skip to content');
    await page.keyboard.press('Tab');
    expect(await name()).toBe('Open navigation');
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'Navigation' });
    await expect(drawer).toBeVisible();
    await expect.poll(inside, 'the focus goes in with it').toBe(true);
    const first = await name();
    const way = [first];
    for (let n = 0; n < 40; n++) {
      await page.keyboard.press('Tab');
      expect(await inside(), `it stays in the menu after ${way.at(-1)}`).toBe(true);
      const seen = await page.evaluate(() => {
        const one = document.activeElement as HTMLElement;
        const { top, bottom, left, right } = one.getBoundingClientRect();
        const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(one);
        return { whole: top >= -0.5 && left >= -0.5 && bottom <= innerHeight + 0.5 && right <= innerWidth + 0.5, ring: (outlineStyle !== 'none' && parseFloat(outlineWidth) >= 1) || boxShadow !== 'none' };
      });
      expect(seen, `${await name()} at ${width}`).toEqual({ whole: true, ring: true });
      if ((await name()) === first) break;
      way.push(await name());
    }
    // Everything the menu has is on the way, each once, and after the last comes the first again.
    const all = await drawer.evaluate((menu) => [...menu.querySelectorAll<HTMLElement>('a, button, input')].filter((one) => !one.closest('[inert]') && one.getClientRects().length).map((one) => (one.getAttribute('aria-label') ?? one.textContent ?? '').trim()));
    expect([...way].sort()).toEqual([...all].sort());
    for (const one of names) expect(way).toContain(one);
    await page.keyboard.press('Shift+Tab');
    expect(await name(), 'backwards from the first comes the last').toBe(way.at(-1));
    await page.keyboard.press('Tab');
    expect(await name()).toBe(first);
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    expect(await name(), 'out of it again').toBe('Open navigation');
    await page.keyboard.press('Enter');
    await expect.poll(inside).toBe(true);
    for (let n = 0; n < 40 && (await name()) !== 'Settings'; n++) await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/settings');
    await expect(drawer).toHaveCount(0);
  }
  await context.close();
});

test('a panel of the header opened by the keyboard does not stay over the menu, nor on the next page', async ({ browser }) => {
  const { context, page } = await guestBrowser(browser, rig);
  await page.goto('/contacts');
  await appStarted(page);
  const panel = page.locator('.nh-menu');
  for (const width of [1280, 390]) for (const control of [page.getByRole('button', { name: /^Notifications/ }), page.getByRole('button', { name: 'Balance', exact: true })]) {
    await page.setViewportSize({ width, height: 800 });
    await control.press('Enter');
    await expect(panel).toBeVisible();
    await page.getByRole('button', { name: 'Open navigation' }).press('Enter');
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
    await expect(panel).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toHaveCount(0);
    await control.press('Enter');
    await expect(panel).toBeVisible();
    await tabs(page).locator('a:not([aria-current])').first().press('Enter');
    await expect(panel).toHaveCount(0);
  }
  await context.close();
});

test('motion off: the menu and the arrow of Studio do not move', async ({ browser }) => {
  for (const motion of ['on', 'off', 'off in the system']) {
    const { context, page } = await guestBrowser(browser, rig);
    if (motion === 'off in the system') await page.emulateMedia({ reducedMotion: 'reduce' });
    else await context.addInitScript((value) => localStorage.setItem('nova.motion', value), motion);
    await page.goto('/guide');
    await appStarted(page);
    await openMenu(page);
    const moving = () => page.evaluate(() => {
      const moves = (one: Element) => { const { transitionProperty, transitionDuration, animationName } = getComputedStyle(one); return animationName !== 'none' || (transitionProperty !== 'none' && transitionDuration.split(',').some((time) => parseFloat(time) > 0)); };
      const menu = document.querySelector('.nova-drawer')!;
      return { arrow: moves(menu.querySelector('.ng-disclosure svg:last-child')!), group: moves(menu.querySelector('.ng-group')!), any: [document.querySelector('.nova-scrim')!, menu, ...menu.querySelectorAll('*')].some(moves) };
    });
    expect(await moving(), `motion ${motion}`).toEqual(motion === 'on' ? { arrow: true, group: true, any: true } : { arrow: false, group: false, any: false });
    await rail(page).getByRole('button', { name: 'Studio', exact: true }).press('Enter');
    await expect(rail(page).getByRole('button', { name: 'Studio', exact: true })).toHaveAttribute('aria-expanded', 'false');
    expect(await page.evaluate(() => document.getAnimations().filter((one) => ((one as CSSTransition).effect as KeyframeEffect).target?.closest('.nova-drawer')).length > 0), `motion ${motion}, while it closes`).toBe(motion === 'on');
    await context.close();
  }
});

for (const width of [1440, 1280, 1279, 1024, 991]) {
  test(`at ${width} wide every page fits under the header, and nothing in the header or the menu is cut`, async ({ browser }) => {
    const { context, page } = await guestBrowser(browser, rig);
    await mayKeep(context);
    await page.setViewportSize({ width, height: 768 });
    await page.goto('/contacts');
    // The header keeps the wallet's address.
    const address = page.locator('.nh-address');
    await expect.poll(async () => (await address.boundingBox())!.width).toBeGreaterThan(60);
    // With ordinary figures the word Balance stays at every width beside which it had room before, and the mark keeps its size.
    await expect(page.getByTestId('aura-points')).toBeVisible();
    await expect(page.locator('.nova-balance .nova-signal')).toBeVisible();
    expect(Math.round((await page.locator('.nova-header .nova-brand img').boundingBox())!.width)).toBe(94);
    for (const path of ['/home', ...pages]) {
      await page.goto(path);
      for (const [name] of tabNames) await expect(tabs(page).getByRole('link', { name, exact: true })).toBeInViewport({ ratio: 1 });
      const seen = await page.evaluate(() => {
        const past = [...document.querySelectorAll('.nova-header button, .nova-header a, #main :is(a, button, input, select, h1, h2)')].filter((one) => one.getBoundingClientRect().right > innerWidth + 0.5);
        // Each control of the header lies in the header, on no other one, and the header lies over nothing of the page.
        const header = document.querySelector('.nova-header')!;
        const edge = header.getBoundingClientRect();
        const called = (one: Element) => one.getAttribute('aria-label') ?? one.textContent;
        const controls = [...header.querySelectorAll('.nova-mobile > button, .nova-brand, .nova-network, .nh-theme button, .nova-wallet > button, .nh-address, .nova-connect, .nh-me, .pf-nav a')].map((one) => ({ one, box: one.getBoundingClientRect() })).filter(({ box }) => box.width > 1);
        const outside = controls.filter(({ box }) => box.left < edge.left - 0.5 || box.right > edge.right + 0.5 || box.top < edge.top - 0.5 || box.bottom > edge.bottom + 0.5);
        const over = controls.flatMap(({ one, box: a }, i) => controls.slice(0, i).filter(({ box: b }) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5).map((other) => `${called(one)} over ${called(other.one)}`));
        const covered = [...document.querySelectorAll('#main :is(a, button, input, select, h1, h2, p)')].filter((one) => {
          const box = one.getBoundingClientRect();
          return box.width > 1 && box.height > 1 && box.top + scrollY < edge.bottom + scrollY - 0.5;
        });
        return { controls: controls.length > 10, sideways: document.documentElement.scrollWidth - innerWidth, past: past.map(called), outside: outside.map(({ one }) => called(one)), over, covered: covered.map(called) };
      });
      expect(seen, path).toEqual({ controls: true, sideways: 0, past: [], outside: [], over: [], covered: [] });
      await openMenu(page);
      await expect(rail(page).getByRole('link', { name: 'Create', exact: true })).toBeInViewport({ ratio: 1 });
      const cut = await page.evaluate(() => [...document.querySelectorAll('.nova-drawer :is(a, button, strong, small, .ng-label)')].filter((one) => one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== 'inline').map((one) => one.textContent));
      expect(cut, `the menu on ${path}`).toEqual([]);
    }
    await context.close();
  });
}
