// The header's wallet control on the running rig: where a person begins, at every width and in both themes.
// RIG_PORT_OFFSET=<offset> npm run rehearsal:all -- --only wallet-control (it wipes that copy of the rig)
import { Keypair } from '@stellar/stellar-sdk';
import { expect, test, type Page } from '@playwright/test';
import { hostBrowser } from '../support/browser';
import { loadRig } from '../support/rig';

const rig = loadRig();
const widths = [1440, 1101, 1024, 991, 990, 768, 767, 390, 320];
/** The words need this much of the header, wherever the side navigation leaves it (wallet.css). */
const roomy = (page: Page) =>
  page.locator('.nova-header').evaluate((header) => {
    const { paddingLeft, paddingRight } = getComputedStyle(header);
    return header.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) > 733;
  });
/** Sets the width and waits until the page is drawn with it: a reading in the middle of the resize mixes both widths. */
const resize = async (page: Page, width: number) => {
  await page.setViewportSize({ width, height: 800 });
  await page.waitForFunction((wanted) => innerWidth === wanted, width);
  await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
};
const named = (page: Page, name: string) => page.locator(`button[aria-label="${name}"]`);

/** What does not fit: a page wider than the screen, header controls over each other or past its edge, a target too small. */
const faults = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth) found.push(`the page is ${root.scrollWidth - root.clientWidth} px too wide`);
    const header = document.querySelector('.nova-header') as HTMLElement;
    const parts = [...header.querySelectorAll<HTMLElement>('.nova-mobile > button, .nova-brand, .nova-network, .nh-theme button, .nova-wallet > button, .nh-address, .nova-connect, .nh-me')]
      .map((el) => ({ name: el.getAttribute('aria-label') ?? el.className, target: el.tagName === 'BUTTON', box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 1);
    // The network's name has a line of its own on a phone; everything else stands on one line.
    const line = (box: DOMRect) => box.top + box.height / 2;
    parts.forEach(({ name, target, box }, i) => {
      for (const { name: other, box: b } of parts.slice(0, i))
        if (box.left < b.right - 0.5 && box.right > b.left + 0.5 && box.top < b.bottom - 0.5 && box.bottom > b.top + 0.5) found.push(`${name} lies over ${other}`);
      if (!name.includes('nova-network') && Math.abs(line(box) - line(parts[0].box)) > 8) found.push(`${name} is on another line`);
      if (box.left < 0 || box.right > root.clientWidth) found.push(`${name} leaves the screen`);
      if (target && (box.width < 37.5 || box.height < 39.5)) found.push(`${name} is ${box.width} by ${box.height}`);
    });
    return found;
  });

for (const theme of ['light', 'dark'] as const) {
  test(`fits the header at every width, connected and not, with long figures (${theme})`, async ({ browser }) => {
    const { context, page } = await hostBrowser(browser, rig, Keypair.random());
    await context.addInitScript((value) => localStorage.setItem('novagift_theme', value), theme);
    // As many points as nobody has yet.
    await page.route('**/api/aura', async (route) => {
      const response = await route.fetch();
      const body = JSON.stringify(await response.json().catch(() => ({})), (key, value) => (key === 'auraPoints' ? 1_234_560 : key === 'giftsDelivered' ? 123_456 : value));
      await route.fulfill({ response, body });
    });
    await page.goto('/studio/projects');
    await expect(page.getByTestId('aura-points')).toHaveText('1234560');
    for (const width of widths) {
      await resize(page, width);
      await expect.poll(() => faults(page), `connected at ${width}`).toEqual([]);
      await expect(named(page, 'Disconnect wallet')).toHaveCount(1);
      await expect(named(page, 'Connect wallet')).toHaveCount(0);
      const address = (await page.locator('.nh-address').boundingBox())!;
      expect(address.width > 60, `the address is readable at ${width}`).toBe(await roomy(page));
    }
    await resize(page, 1440);
    await named(page, 'Disconnect wallet').click();
    for (const width of widths) {
      await resize(page, width);
      await expect(named(page, 'Connect wallet')).toHaveCount(1);
      await expect(named(page, 'Connect wallet')).toBeInViewport({ ratio: 1 });
      await expect.poll(() => faults(page), `signed out at ${width}`).toEqual([]);
      await expect(page.locator('.nova-connect').getByText('Connect wallet')).toBeVisible({ visible: await roomy(page) });
    }
    // Whatever the side navigation takes: words on a tablet held upright and on a desktop, the icon alone on a phone.
    for (const [width, words] of [[1440, true], [768, true], [390, false]] as const) {
      await resize(page, width);
      await expect.poll(() => roomy(page), `${width}`).toBe(words);
    }
    await context.close();
  });
}

test('by keyboard: last in the header, one press to disconnect and one to connect, the hint after it', async ({ browser }) => {
  const host = Keypair.random();
  const { context, page } = await hostBrowser(browser, rig, host);
  await page.goto('/contacts');
  await expect(named(page, 'Disconnect wallet')).toBeVisible();
  const key = host.publicKey();
  await expect(page.locator('.nh-address')).toHaveText(`Connected wallet ${key.slice(0, 4)}…${key.slice(-4)}`);

  const focused = () => page.evaluate(() => (document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').replace(/,.*/, ''));
  await page.getByRole('button', { name: /^Notifications/ }).focus();
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Disconnect wallet');
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Copy address');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(named(page, 'Connect wallet')).toBeVisible();
  await expect(page.locator('.nh-address')).toHaveCount(0);

  await page.getByRole('button', { name: /^Notifications/ }).focus();
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Connect wallet');
  await page.keyboard.press('Tab');
  expect(await focused()).toBe('Find a wallet');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(named(page, 'Disconnect wallet')).toBeVisible();
  await context.close();
});

for (const [width, height, theme] of [[1440, 800, 'light'], [1024, 768, 'dark'], [390, 844, 'dark'], [320, 568, 'light']] as const) {
  test(`"My wallet" at ${width} (${theme}): the longest figures fit, focus goes in and comes back, and Disconnect in it disconnects`, async ({ browser }) => {
    const { context, page } = await hostBrowser(browser, rig, Keypair.random());
    await context.addInitScript((value) => localStorage.setItem('novagift_theme', value), theme);
    const most = '922337203685.4775807';
    const issuers = [Keypair.random().publicKey(), Keypair.random().publicKey()];
    await page.route('**/api/wallet/balances/**', (route) =>
      route.fulfill({ json: { ok: true, xlm: most, balances: [...issuers.map((issuer, i) => ({ code: ['USDC', 'LONGASSETCOD'][i], issuer, balance: most })), { code: 'XLM', issuer: null, balance: most }] } }));
    await page.setViewportSize({ width, height });
    await page.goto('/contacts');
    await expect(named(page, 'Disconnect wallet')).toBeVisible();
    const opener = page.getByRole('button', { name: 'Balance', exact: true });
    const panel = page.getByRole('region', { name: 'My wallet' });
    await opener.focus();
    await page.keyboard.press('Enter');
    await expect(panel).toBeFocused();
    await expect(panel.getByRole('listitem')).toHaveCount(3);
    await expect(panel.getByRole('listitem').first()).toContainText(most);
    await expect(panel.getByRole('listitem').first()).toContainText(/1 XLM = \$0\.\d+ · Simulated/);
    await page.waitForTimeout(400); // its entrance has ended
    const cut = () => panel.evaluate((one) => {
      const frame = one.parentElement!.getBoundingClientRect();
      const inside = [...one.querySelectorAll('h3, a, button, li, b, small, p')].filter((el) => { const box = el.getBoundingClientRect(); return box.left < frame.left || box.right > frame.right || el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline'; });
      return { cut: inside.map((el) => el.textContent), onScreen: frame.left >= 0 && frame.right <= innerWidth && frame.top >= 0 && frame.bottom <= innerHeight, sideways: document.documentElement.scrollWidth - innerWidth };
    });
    expect(await cut()).toEqual({ cut: [], onScreen: true, sideways: 0 });
    for (const name of [/^Copy wallet address/, 'Recent activity', 'Disconnect']) {
      await page.keyboard.press('Tab');
      await expect(panel.getByRole(name === 'Recent activity' ? 'link' : 'button', { name, exact: true })).toBeFocused();
    }
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(opener).toBeFocused();
    await opener.click();
    await panel.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(named(page, 'Connect wallet')).toBeVisible();
    await expect(panel).toHaveCount(0);
    await context.close();
  });
}
