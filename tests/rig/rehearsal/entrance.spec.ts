// The entrance page (landing.html) in a real browser, on the running rig: it opens at a clean address, and its one link
// leads to Welcome, and on from there to the gift form, with the keyboard alone, with less motion and without WebGL;
// without any script it still leads on.
// RIG_PORT_OFFSET=<offset> npm run rehearsal:all -- --only entrance (it wipes that copy of the rig)
import { expect, test, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from '../support/api';
import { hostBrowser } from '../support/browser';
import { friendbot } from '../support/ledger';
import { loadRig } from '../support/rig';
import { answerPrivacyNotice, pressNecessaryOnly } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

const link = (page: Page) => page.getByRole('link', { name: 'Enter NovaGift', exact: true });
const create = (page: Page) => expect(page.getByRole('heading', { name: 'Create a gift', exact: true, level: 1 })).toBeVisible({ timeout: 60_000 });
const welcome = (page: Page) => expect(page.getByRole('heading', { name: 'Open a little joy.', exact: true, level: 1 })).toBeVisible({ timeout: 60_000 });
/** Create is there, and its form takes what is typed. */
const form = async (page: Page) => {
  await expect(page).toHaveURL('/create');
  await create(page);
  await page.getByLabel('Recipient email').fill('guest@example.test');
  await expect(page.getByLabel('Recipient email')).toHaveValue('guest@example.test');
};
/** From Welcome by the link that a visitor has there. */
const onToCreate = async (page: Page) => {
  await welcome(page);
  await page.locator('.welcome-city').getByRole('link', { name: 'Create a gift', exact: true }).click();
  await form(page);
};
const withoutWebgl = (page: Page) =>
  page.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) => unknown;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      return kind.startsWith('webgl') ? null : real.call(this, kind, ...rest);
    } as never;
  });
/** What the page fetched that only the moving sky needs. */
const sceneFiles = (page: Page) => {
  const files: string[] = [];
  page.on('request', (request) => {
    if (/charm.*\.glb|scene[.-]|three|GLTFLoader/.test(new URL(request.url()).pathname)) files.push(request.url());
  });
  return files;
};

for (const address of ['/landing', '/landing.html']) {
  test(`${address} opens the entrance, and the keyboard alone leads through Welcome to the gift form`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const files = sceneFiles(page);
    await page.goto(address);
    await expect(page.getByRole('heading', { name: 'NovaGift', exact: true, level: 1 })).toBeAttached();
    await expect(page.locator('main')).toHaveAttribute('data-view', 'still');
    await page.waitForLoadState('networkidle');
    expect(files, 'less motion: neither the model nor its code is fetched').toEqual([]);
    await page.keyboard.press('Tab');
    await expect(link(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/');
    await welcome(page);
    await tabTo(page, 'Create a gift');
    await page.keyboard.press('Enter');
    await form(page);
  });
}

test('without WebGL there is a still picture, no control that does nothing, and the way in', async ({ page }) => {
  await withoutWebgl(page);
  await page.goto('/landing');
  await expect(page.locator('main')).toHaveAttribute('data-view', 'still');
  await expect(page.getByRole('button')).toHaveCount(0);
  await link(page).click();
  await onToCreate(page);
});

test('without any script both pages say what is missing, and the way in still works', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  const page = await context.newPage();
  // Playwright's search by text leaves out what stands in a noscript.
  const needed = page.locator('noscript :is(p, strong)', { hasText: 'NovaGift needs JavaScript' });
  await page.goto('/landing');
  await expect(needed).toBeVisible();
  await link(page).click();
  await expect(page).toHaveURL('/');
  // Not a page that says it is loading for ever.
  await expect(needed).toBeVisible();
  for (const waiting of ['Loading NovaGift…', 'Taking too long?']) await expect(page.getByText(waiting)).toBeHidden();
  await expect(page.locator('noscript a', { hasText: 'reload this page' })).toBeVisible();
  await context.close();
});

/** The moving sky, asked for, with the introduction over. */
const play = async (page: Page) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/landing');
  await page.getByRole('button', { name: 'Play motion' }).click();
  await expect(page.locator('main')).toHaveAttribute('data-view', 'live', { timeout: 60_000 });
};
/** Whether what is on the canvas changes within a second. */
const moves = async (page: Page) => {
  const canvas = page.locator('canvas');
  const before = await canvas.screenshot();
  await page.waitForTimeout(1000);
  return !before.equals(await canvas.screenshot());
};

// First of the tests that play: on a server that has just started, a library which it finds only now would make it reload
// every open page.
test('playing the introduction reloads no other page: a gift that is being written stays', async ({ context, page }) => {
  await page.goto('/create');
  await create(page);
  await page.getByLabel('Recipient email').fill('guest@example.test');
  const other = await context.newPage();
  await play(other);
  await other.waitForTimeout(3000);
  await expect(page.getByLabel('Recipient email')).toHaveValue('guest@example.test');
});

test('the sky moves when asked, and stops when asked', async ({ page }) => {
  await play(page);
  await page.waitForTimeout(500); // the still picture is gone
  expect(await moves(page), 'playing').toBe(true);
  await page.getByRole('button', { name: 'Pause motion' }).click();
  await expect(page.getByRole('button', { name: 'Play motion' })).toBeVisible();
  expect(await moves(page), 'paused').toBe(false);
  await page.getByRole('button', { name: 'Replay introduction' }).click();
  await expect(page.getByRole('button', { name: 'Pause motion' })).toBeVisible();
  expect(await moves(page), 'again').toBe(true);
});

test('pressed while the sky moves, a load that is cancelled leaves the way in as it was: the next press leads through Welcome to Create, and Back returns to it', async ({ page }) => {
  await play(page);
  const asked: string[] = [];
  await page.route((url) => url.pathname === '/', async (route) => {
    if (!route.request().isNavigationRequest()) return route.continue();
    asked.push(route.request().url());
    // The browser's own Stop, or a connection that is lost before the page comes.
    return asked.length < 3 ? route.abort('aborted') : route.continue();
  });
  const words = page.locator('#prompt');
  for (const press of ['pressed', 'pressed again']) {
    await link(page).click();
    await expect.poll(() => asked.length, press).toBe(press === 'pressed' ? 1 : 2);
    await page.waitForTimeout(400);
    await expect(page).toHaveURL('/landing');
    await expect(words).toBeVisible();
    await expect(words).toHaveCSS('opacity', '1');
  }
  await page.keyboard.press('Enter'); // the link has the focus from the press
  await onToCreate(page);
  await page.goBack();
  await welcome(page);
  await page.goBack();
  await expect(words).toBeVisible();
  await link(page).click();
  await onToCreate(page);
});

test('no style sheet stands between the first paint and the way in', async ({ page }) => {
  // One that never comes. (Welcome's own come later, by the link.)
  await page.route((url) => url.pathname !== '/', (route) => (route.request().resourceType() === 'stylesheet' ? undefined : route.continue()));
  await page.goto('/landing', { waitUntil: 'commit' });
  await expect.poll(() => page.evaluate(() => performance.getEntriesByName('first-contentful-paint').length), 'the words are painted').toBe(1);
  await expect(link(page)).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#prompt')).toHaveCSS('color', 'rgb(237, 242, 255)');
  await expect(page.locator('#prompt')).toHaveCSS('text-transform', 'uppercase');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(1, 3, 10)');
});

test('nobody is sent through it: / is Welcome, one press from Create, for a first visit and a later one', async ({ page }) => {
  await page.goto('/');
  await onToCreate(page);
  await page.goto('/landing');
  await link(page).click();
  await onToCreate(page);
  await page.goto('/');
  await welcome(page);
  await expect(page).toHaveURL('/');
  await onToCreate(page);
});

for (const [width, height] of [[1440, 900], [1024, 768], [768, 1024], [390, 844], [320, 568], [667, 375], [568, 220], [480, 200], [320, 240]]) {
  test(`at ${width} by ${height} everything on it is inside the window and nothing covers the words`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/landing');
    await expect(page.getByRole('button', { name: 'Play motion' })).toBeVisible();
    const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
    const [words, foot, note, play] = [await box('#prompt'), await box('#foot'), await box('#foot p'), await box('#motion')];
    for (const { x, y, width: w, height: h } of [words, note, play]) {
      expect(Math.min(x, y)).toBeGreaterThanOrEqual(0);
      expect(x + w).toBeLessThanOrEqual(width);
      expect(y + h).toBeLessThanOrEqual(height);
    }
    expect(words.y + words.height, 'the words end above the foot').toBeLessThanOrEqual(foot.y + 1);
    const pressed = await page.locator('#prompt').evaluate((one) => {
      const { left, top, width, height } = one.getBoundingClientRect();
      const what = (x: number, y: number) => document.elementFromPoint(left + width * x, top + height * y);
      return [[0.5, 0.5], [0.3, 0.1], [0.7, 0.1], [0.3, 0.9], [0.7, 0.9]].map(([x, y]) => what(x!, y!)?.closest('#enter')?.id ?? what(x!, y!)?.outerHTML.slice(0, 40));
    });
    expect(pressed, 'a press on the words reaches the link').toEqual(Array(5).fill('enter'));
    expect(note.x + note.width, 'the sentence ends before the control').toBeLessThanOrEqual(play.x);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
}

// The welcome page (/welcome) and the personal home (/home), which stand in front of the same pages.
const welcomeTitle = (page: Page) => page.getByRole('heading', { name: 'Open a little joy.', level: 1 });
const homeTitle = (page: Page) => page.getByRole('heading', { name: 'Who’s it for?', level: 1 });
const people = (page: Page) => page.getByRole('button', { name: /^Send a gift to / });
const wallet = (page: Page) => page.locator('.nova-connect');
/** Goes on with Tab until this link has the focus, and looks that a person can see it there. */
async function tabTo(page: Page, name: string) {
  const wanted = page.locator('.welcome-city, .pf-home').getByRole('link', { name, exact: true });
  for (let press = 0; press < 40; press++) {
    await page.keyboard.press('Tab');
    if (await wanted.evaluate((one) => one === document.activeElement)) break;
  }
  await expect(wanted).toBeFocused();
  await expect(wanted).toBeInViewport();
  const mark = await wanted.evaluate((one) => {
    const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(one);
    return (outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2) || /\b[2-9]px\b/.test(boxShadow.replace(/rgba?\([^)]*\)/g, ''));
  });
  expect(mark, `the focus can be seen on ${name}`).toBe(true);
}

test('signed out, Welcome leads to a Home that shows nobody, and on to Open, by the keyboard alone', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // A new profile of the simulation connects its own throwaway wallet: a person without one is a person who disconnected it.
  await page.goto('/overview');
  await pressNecessaryOnly(page);
  await expect(wallet(page)).toHaveAttribute('aria-label', 'Disconnect wallet', { timeout: 30_000 });
  await wallet(page).click();
  await expect(wallet(page)).toHaveAttribute('aria-label', 'Connect wallet');
  const asked: string[] = [];
  page.on('request', (request) => void asked.push(new URL(request.url()).pathname));

  await page.goto('/welcome');
  await expect(welcomeTitle(page)).toBeVisible();
  await expect(page).toHaveTitle('Welcome · NovaGift');
  await expect(page.getByText('Local simulation', { exact: true })).toBeVisible();
  await tabTo(page, 'Explore NovaGift');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/home');
  await expect(page).toHaveTitle('Home · NovaGift');
  await expect(homeTitle(page)).toBeVisible();
  await expect(page.getByRole('link', { name: 'someone you know' })).toBeVisible();
  await expect(people(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('link', { name: 'someone you know' })).toBeVisible();
  await expect(people(page)).toHaveCount(0);
  expect(asked.filter((path) => path.startsWith('/api/contacts')), 'nobody is asked for').toEqual([]);

  await tabTo(page, 'Open a gift');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/open');
  await expect(page).toHaveTitle('Open a gift · NovaGift');
  await page.goBack();
  await expect(homeTitle(page)).toBeVisible();
  await page.goBack();
  await expect(welcomeTitle(page)).toBeVisible();
});

test('Home shows the contacts of the wallet that is signed in, opens Create for the one chosen, and forgets them with the wallet', async ({ browser }) => {
  const rig = loadRig();
  const [maya, noor] = [Keypair.random(), Keypair.random()];
  const save = async (owner: Keypair, displayName: string, email: string) => {
    await friendbot(rig, owner.publicKey());
    const api = await StudioApi.signIn(rig, owner);
    expect((await api.raw('POST', '/api/contacts', { displayName, email, tags: [] })).status).toBeLessThan(300);
  };
  await save(maya, 'Ines Okafor', 'ines@inbox.test');
  await save(noor, 'Tomas Lind', 'tomas@inbox.test');
  const { context, page } = await hostBrowser(browser, rig, null);
  await answerPrivacyNotice(page);
  await page.goto('/welcome');
  await page.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), maya.secret());
  await page.goto('/home');
  const ines = page.getByRole('button', { name: 'Send a gift to Ines Okafor' });
  await expect(ines).toBeVisible({ timeout: 30_000 });
  await expect(people(page)).toHaveCount(1);

  await test.step('the contact chosen fills in the gift form, and nothing of it is in the address', async () => {
    await ines.click();
    await create(page);
    await expect(page.getByTestId('gift-email')).toHaveValue('ines@inbox.test');
    expect(new URL(page.url()).search).toBe('');
  });

  await test.step('a gift for somebody else that was started before comes first, and says so; after it the form is for the contact', async () => {
    await page.route('**/api/qr/projects', (route) => (route.request().method() === 'POST' ? route.abort('failed') : route.fallback()));
    await page.getByTestId('gift-amount').fill('3');
    await page.getByTestId('gift-email').fill('someone.else@inbox.test');
    await page.getByTestId('gift-sender-name').fill('Maya');
    await page.getByTestId('gift-send').click();
    await expect(page.getByTestId('gift-error')).toBeVisible({ timeout: 30_000 });
    await page.goto('/home');
    await ines.click();
    await expect(page.getByTestId('gift-contact-waits')).toContainText('the form is filled in for Ines Okafor');
    await page.getByTestId('gift-start-over').click();
    await expect(page.getByTestId('gift-email')).toHaveValue('ines@inbox.test');
  });

  await test.step('another wallet sees its own contacts only, and without a wallet there are none', async () => {
    await page.goto('/home');
    await expect(ines).toBeVisible();
    await wallet(page).click();
    await expect(wallet(page)).toHaveAttribute('aria-label', 'Connect wallet');
    await expect(people(page)).toHaveCount(0);
    await expect(page.locator('.pf-home')).not.toContainText('Ines');
    await page.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), noor.secret());
    await wallet(page).click();
    await expect(page.getByRole('button', { name: 'Send a gift to Tomas Lind' })).toBeVisible({ timeout: 30_000 });
    await expect(people(page)).toHaveCount(1);
    await expect(page.locator('.pf-home')).not.toContainText('Ines');
  });

  await test.step('the server ends the session while the page is open: nobody is left on it', async () => {
    await page.route('**/api/contacts?**', (route) => route.fulfill({ status: 401, json: { error: 'unauthorized' } }));
    await page.getByRole('button', { name: 'Send a gift to Tomas Lind' }).click();
    await expect(people(page)).toHaveCount(0);
    await expect(page.locator('.pf-home')).not.toContainText('Tomas');
    await expect(page).toHaveURL('/home');
  });

  await test.step('a list that cannot be read is said to be so, not shown as an empty book', async () => {
    await page.unroute('**/api/contacts?**');
    await page.route('**/api/contacts?**', (route) => route.fulfill({ status: 500, json: { error: 'internal_server_error' } }));
    await page.reload();
    await expect(page.getByText('Your contacts could not be read.')).toBeVisible({ timeout: 30_000 });
    await expect(people(page)).toHaveCount(0);
    await page.unroute('**/api/contacts?**');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('button', { name: 'Send a gift to Tomas Lind' })).toBeVisible();
  });
  await context.close();
});

for (const [width, height] of [[1260, 900], [768, 1024], [390, 844], [320, 640]]) {
  test(`Welcome and Home at ${width} by ${height} are no wider than the window`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    for (const [address, title] of [['/welcome', welcomeTitle], ['/home', homeTitle]] as const) {
      await page.goto(address);
      await expect(title(page)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), address).toBe(0);
      for (const one of await page.locator('.welcome-city, .pf-home').getByRole('link').all()) {
        // To the middle: at an edge the browser scrolls by whole pixels and can leave half of one of a card outside.
        await one.evaluate((link) => link.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await expect(one).toBeInViewport({ ratio: 1 });
      }
    }
  });
}
