// "My profile": a photo and a name on this device, for one wallet, on the running rig.
// RIG_PORT_OFFSET=<offset> npm run rehearsal:all -- --only profile (it wipes that copy of the rig)
import { Keypair } from '@stellar/stellar-sdk';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { hostBrowser } from '../support/browser';
import { loadRig } from '../support/rig';
import { walletButton } from './thanks-kit';

const rig = loadRig();
const entry = (page: Page) => page.getByRole('button', { name: 'My profile' });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'My profile' });
const mayKeep = (context: BrowserContext, theme = 'light') =>
  context.addInitScript((value) => {
    localStorage.setItem('novagift_theme', value);
    localStorage.setItem('nv.consent.preferences', JSON.stringify({ version: '1.0', preferences: { necessary: true, functional: true, analytics: false, marketing: false }, timestamp: 1 }));
  }, theme);
/** A real picture, 600 by 400, drawn by the browser itself. */
const picture = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 400;
    const draw = canvas.getContext('2d')!;
    draw.fillStyle = '#19a974';
    draw.fillRect(0, 0, 600, 400);
    draw.fillStyle = '#ffcc33';
    draw.fillRect(200, 100, 200, 200);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });

test('a photo and a name stay in this browser: there after a reload, sent nowhere, and unseen by the next wallet', async ({ browser }) => {
  const host = Keypair.random();
  const { context, page } = await hostBrowser(browser, rig, host);
  await mayKeep(context);
  const sent: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith('data:')) sent.push(request.url() + ' ' + (request.postData() ?? ''));
  });
  await page.goto('/contacts');
  await entry(page).press('Enter');
  await expect(dialog(page).getByRole('heading', { name: 'My profile' })).toBeFocused();
  await dialog(page).getByRole('textbox', { name: 'Display name' }).fill('Ana the host');
  await dialog(page).locator('input[type="file"]').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(await picture(page), 'base64') });
  await expect(dialog(page).getByRole('button', { name: 'Change photo' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(entry(page)).toBeFocused();
  const photo = page.locator('.nh-me img');
  await expect(photo).toBeVisible();

  await page.reload();
  await expect(photo).toBeVisible();
  expect(await photo.evaluate((one: HTMLImageElement) => [one.naturalWidth, one.naturalHeight, one.src.length < 60_000])).toEqual([192, 192, true]);
  await entry(page).click();
  await expect(dialog(page).getByRole('textbox', { name: 'Display name' })).toHaveValue('Ana the host');
  await page.keyboard.press('Escape');
  expect(sent.filter((one) => /Ana the host|Ana%20the|base64/.test(one))).toEqual([]);

  const next = Keypair.random();
  await walletButton(page, true).click();
  await expect(walletButton(page, false)).toBeVisible();
  await expect(entry(page)).toHaveCount(0);
  await page.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), next.secret());
  await walletButton(page, false).click();
  await expect(entry(page)).toBeVisible();
  await expect(photo).toHaveCount(0);
  await entry(page).click();
  await expect(dialog(page).getByRole('textbox', { name: 'Display name' })).toHaveValue('');
  await context.close();
});

test('opened while a panel of the header is open, it takes that panel away: nothing lies over it', async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/contacts');
  for (const name of [/^XLM price|XLM/, 'Balance']) {
    const opener = page.locator('.nova-wallet').getByRole('button', { name }).first();
    await opener.press('Enter');
    await expect(page.locator('div.fixed.nh-menu')).toBeVisible();
    await entry(page).press('Enter');
    await expect(dialog(page)).toBeVisible();
    await expect(page.locator('div.fixed.nh-menu')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(entry(page)).toBeFocused();
  }
  await context.close();
});

// The longest figures, and the longest with which the words beside their icons stay.
for (const [size, points, gifts, price, shown] of [['longest', 1_234_560, 123_456, '12345.68', '$12,345.68'], ['ordinary', 99, 99, '0.9999', '$0.9999']] as const) {
test(`the header has room for it at every width, with the ${size} figures`, async ({ browser }) => {
  const { context, page } = await hostBrowser(browser, rig, Keypair.random());
  await mayKeep(context);
  await page.route('**/api/aura', async (route) => {
    const response = await route.fetch();
    const body = JSON.stringify(await response.json().catch(() => ({})), (key, value) => (key === 'auraPoints' ? points : key === 'giftsDelivered' ? gifts : value));
    await route.fulfill({ response, body });
  });
  // The price too: the longest is longer than any there was.
  await page.route('**/api/prices?**', async (route) => {
    const response = await route.fetch();
    const body = JSON.stringify(await response.json(), (key, value) => (key === 'priceUsd' ? price : value));
    await route.fulfill({ response, body });
  });
  await page.goto('/contacts');
  await expect(page.getByTestId('aura-points')).toHaveText(String(points));
  await expect(page.locator('.nova-price')).toContainText(shown);
  for (const width of [991, 1010, 1040, 1062, 1064, 1070, 1078, 1090, 1120, 1150, 1181, 1220, 1260, 1275, 1280, 1300, 1366, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const faults = () =>
      page.evaluate(() => {
        const boxes = [...document.querySelectorAll<HTMLElement>('.nova-brand, .nova-network, .nh-theme button, .nova-wallet > button, .nova-wallet > .nova-aura, .nh-address, .nova-connect, .nh-me')]
          .map((one) => ({ name: one.getAttribute('aria-label') ?? one.className, box: one.getBoundingClientRect() }))
          .filter(({ box }) => box.width > 1)
          .sort((a, b) => a.box.left - b.box.left);
        const network = document.querySelector('.nova-network')!.getBoundingClientRect();
        return boxes.flatMap(({ name, box }, i) => {
          const before = boxes[i - 1];
          const end = box.right > document.documentElement.clientWidth ? [name + ' leaves the screen'] : [];
          return before && box.left < before.box.right - 0.5 ? [...end, name + ' lies over ' + before.name] : end;
        }).concat(network.height > 30 ? ['the name of the network is on two lines'] : []);
      });
    await expect.poll(faults, { message: `${width}` }).toEqual([]);
    await expect.poll(async () => Math.round((await page.locator('.nova-header .nova-brand img').boundingBox())!.width), `the mark at ${width}`).toBe(94);
    await expect(entry(page)).toBeVisible();
  }
  await context.close();
});
}

for (const [width, height, theme] of [[1440, 800, 'light'], [768, 1024, 'dark'], [390, 844, 'light'], [320, 480, 'dark']] as const) {
  test(`at ${width} by ${height} (${theme}) it opens ${width < 991 ? 'from the drawer' : 'from the header'}, fits, and is worked by keyboard`, async ({ browser }) => {
    const { context, page } = await hostBrowser(browser, rig, Keypair.random());
    await mayKeep(context, theme);
    await page.setViewportSize({ width, height });
    await page.goto('/contacts');
    await expect(walletButton(page, true)).toBeVisible();
    if (width < 991) {
      await expect(entry(page)).toHaveCount(0);
      await page.getByRole('button', { name: 'Open navigation' }).press('Enter');
    }
    await expect(entry(page)).toHaveCount(1);
    await entry(page).press('Enter');
    const box = dialog(page);
    await expect(box.getByRole('heading', { name: 'My profile' })).toBeFocused();
    await page.waitForTimeout(400); // its entrance has ended
    const cut = await box.evaluate((one) => {
      const frame = one.getBoundingClientRect();
      const out = [...one.querySelectorAll('h2, a, button, input:not([hidden]), p, strong, small')].filter((el) => { const at = el.getBoundingClientRect(); return at.left < frame.left || at.right > frame.right || (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline' && el.tagName !== 'INPUT'); });
      return { cut: out.map((el) => el.textContent), across: frame.left >= 0 && frame.right <= innerWidth, down: frame.top >= 0 && frame.bottom <= innerHeight, sideways: document.documentElement.scrollWidth - innerWidth };
    });
    expect(cut).toEqual({ cut: [], across: true, down: true, sideways: 0 });
    for (const [role, name] of [['button', 'Close'], ['button', 'Add a photo'], ['textbox', 'Display name'], ['button', 'Light'], ['button', 'Dark'], ['button', 'Off'], ['button', 'On'], ['link', /all settings$/i]] as const) {
      await page.keyboard.press('Tab');
      const control = box.getByRole(role, { name, exact: true });
      await expect(control).toBeFocused();
      await expect(control).toBeInViewport({ ratio: 1 });
    }
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/settings');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await context.close();
  });
}
