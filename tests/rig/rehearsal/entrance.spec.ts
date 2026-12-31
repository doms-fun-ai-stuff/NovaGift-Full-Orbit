// The entrance page (landing.html) in a real browser, on the running rig: it opens at a clean address, and its one link
// leads to Create with the keyboard alone, with less motion, without WebGL and without any script.
// RIG_PORT_OFFSET=<offset> npm run rehearsal:all -- --only entrance (it wipes that copy of the rig)
import { expect, test, type Page } from '@playwright/test';

const link = (page: Page) => page.getByRole('link', { name: 'Enter NovaGift', exact: true });
const create = (page: Page) => expect(page.getByRole('heading', { name: 'Create a gift', exact: true, level: 1 })).toBeVisible({ timeout: 60_000 });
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
  test(`${address} opens the entrance, and the keyboard alone leads to Create`, async ({ page }) => {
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
    await create(page);
  });
}

test('without WebGL there is a still picture, no control that does nothing, and the way in', async ({ page }) => {
  await withoutWebgl(page);
  await page.goto('/landing');
  await expect(page.locator('main')).toHaveAttribute('data-view', 'still');
  await expect(page.getByRole('button')).toHaveCount(0);
  await link(page).click();
  await create(page);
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
  await page.goto('/');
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

test('pressed while the sky moves, a load that is cancelled leaves the way in as it was: the next press opens Create, and Back returns to it', async ({ page }) => {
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
  await create(page);
  await page.goBack();
  await expect(words).toBeVisible();
  await link(page).click();
  await create(page);
});

test('no style sheet stands between the first paint and the way in', async ({ page }) => {
  // One that never comes. (Create's own come later, by the link.)
  await page.route((url) => url.pathname !== '/', (route) => (route.request().resourceType() === 'stylesheet' ? undefined : route.continue()));
  await page.goto('/landing', { waitUntil: 'commit' });
  await expect.poll(() => page.evaluate(() => performance.getEntriesByName('first-contentful-paint').length), 'the words are painted').toBe(1);
  await expect(link(page)).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#prompt')).toHaveCSS('color', 'rgb(237, 242, 255)');
  await expect(page.locator('#prompt')).toHaveCSS('text-transform', 'uppercase');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(1, 3, 10)');
});

test('nobody is sent through it: / is Create, for a first visit and a later one', async ({ page }) => {
  await page.goto('/');
  await create(page);
  await page.goto('/landing');
  await link(page).click();
  await create(page);
  await page.goto('/');
  await create(page);
  await expect(page).toHaveURL('/');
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
