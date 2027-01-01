// LEGACY, not part of this submission's checks and not run by any npm script: it targets a
// separate NovaGift stack on http://localhost:5182 (an older docker compose project), not this
// tree's rig. Run it by hand against that stack only:
//   npx playwright test --config playwright.studio.config.ts
// The maintained browser tests are tests/rig/*.spec.ts (npm run demo:verify).
import { test, expect, type Page } from '@playwright/test';
import { artwork } from '../../src/components/gift/artwork';

const sample = {
  id: 'studio-fixture',
  amount: '100',
  assetCode: 'XLM',
  asset: 'XLM',
  senderMessage: 'Here’s to your next adventure!',
  status: 'FUNDED',
  expiresAt: '2030-12-31T19:00:00Z',
  claimMode: 'contract',
  presentation: {
    version: 1,
    assetVersion: 1,
    skin: 'iceglass',
    inside: 'coral',
    reveal: 'unfold',
    celebration: 'starlight',
  },
};
const claim = '/claim/' + sample.id;
const stage = (page: Page) => page.locator('.nv-stage');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const renderMode = async (page: Page, mode = 'webgl') =>
  expect(stage(page)).toHaveAttribute('data-renderer', mode);
const noOverflow = async (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBeLessThanOrEqual(0);
const issues = new WeakMap<Page, string[]>();
const pathFor = (path: string) => '**/api/' + path;

async function invitation(page: Page, fields: Record<string, unknown> = {}) {
  await page.route(pathFor('claim/' + sample.id), (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { ok: true, data: { ...sample, ...fields } } })
      : route.fallback()
  );
}
async function open(page: Page) {
  await button(page, 'Open gift').click();
  await expect(stage(page)).toHaveAttribute('data-phase', 'open');
}
async function skip(page: Page) {
  await button(page, 'Open gift').click();
  await button(page, 'Skip animation').click();
  await expect(stage(page)).toHaveAttribute('data-phase', 'open');
  await expect(page.locator('.nv-burst')).toHaveCount(0);
}
test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  issues.set(page, errors);
  page.on('pageerror', (error) => errors.push(error.message));
  // The browser tests have no reason to mutate real data or submit a payment.
  await page.route('**/api/**', (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/events') return route.fulfill({ status: 204 });
    if (req.method() === 'GET') return route.continue();
    errors.push(req.method() + ' ' + path);
    return route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      'nv.consent.preferences',
      JSON.stringify({
        version: '1.0',
        preferences: { necessary: true, functional: false, analytics: false, marketing: false },
      })
    );
    localStorage.setItem('novagift_theme', 'light');
  });
});
test.afterEach(async ({ page }) => {
  expect(issues.get(page)).toEqual([]);
});

test('Open keeps the original claw machine and routes a private invitation to its saved gift', async ({
  page,
  isMobile,
}) => {
  await invitation(page);
  await page.goto('/open');
  await expect(page.getByRole('heading', { name: 'Open Gift Envelope' })).toBeVisible();
  const machine = page.getByRole('img', { name: 'Nova Gift claw machine' });
  await expect(machine).toHaveAttribute('src', '/nova-gift-clawmachine.png');
  await expect(machine).toBeInViewport();
  const illustration = page.locator('.nv-open-card');
  await expect(illustration.locator('canvas')).toHaveCount(0);
  if (isMobile) {
    await expect(illustration).toBeHidden();
  } else {
    const envelope = illustration.locator('img');
    await expect(envelope).toHaveAttribute('src', '/gifts/editions/wax-signature.webp');
    await expect(envelope).toBeInViewport();
    await expect
      .poll(() => envelope.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
  }
  await expect
    .poll(() => machine.evaluate((node: HTMLImageElement) => node.naturalWidth))
    .toBe(1024);
  await noOverflow(page);
  const field = page.getByRole('textbox', { name: /Envelope ID/i });
  // Tailwind 4 puts space-y on the preceding child. Check the visible gap
  // rather than a margin so an old input override cannot double it.
  const label = page.locator('label[for="envelope-id"]');
  await expect(label).toHaveCSS('display', 'block');
  await expect(field).toHaveCSS('padding-inline-start', '16px');
  await expect
    .poll(() =>
      field.evaluate((input: HTMLInputElement) => {
        const bottom = input.labels?.[0]?.getBoundingClientRect().bottom;
        return bottom === undefined ? null : input.getBoundingClientRect().top - bottom;
      })
    )
    .toBe(16);
  const submit = button(page, 'Open Now');
  await expect(submit).toBeDisabled();
  await field.fill('https://example.org/c/studio-fixture');
  await submit.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await field.fill('http://localhost:5182/c/studio-fixture?t=a%2Bb&ignored=yes');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await field.press('Enter');
  await expect(page).toHaveURL('http://localhost:5182/claim/studio-fixture?t=a%2Bb');
  await expect(stage(page)).toHaveAttribute('data-skin', 'iceglass');
  await expect(button(page, 'Open gift')).toBeVisible();
  await page.goto('/open');
  await field.fill('studio-fixture');
  await submit.click();
  await expect(page).toHaveURL('http://localhost:5182' + claim);
});

test('the header pill keeps prices, AP, balance, alerts and the green Connect control', async ({
  page,
  isMobile,
}) => {
  // Counts an earlier version kept in the browser must not show: Aura Points come from the server.
  await page.addInitScript(() => {
    localStorage.setItem('soro.sendCount', '123456');
    localStorage.setItem('soro.totalXlmStroops', '1234567890000000');
  });
  await page.goto('/open');
  const pill = page.locator('header .nova-wallet');
  const wallet = pill.getByRole('button', { name: 'Connect wallet' });
  await expect(wallet).toBeVisible();
  await expect(pill.locator('.nova-aura')).not.toContainText('123456');
  const dot = wallet.locator('.nova-power');
  await expect(dot).toBeInViewport({ ratio: 1 });
  await expect(dot).toHaveCSS('background-color', 'rgb(16, 185, 129)');
  if (!isMobile) {
    await expect(pill.getByTestId('aura-connect')).toBeVisible();
    await wallet.hover();
    await expect(pill.getByText('Find a wallet')).toBeVisible();
    await page.mouse.move(1, 1);
  }
  await pill.getByRole('button', { name: /XLM price/ }).click();
  await expect(page.getByRole('heading', { name: /Market prices/ })).toBeVisible();
  await expect(page.getByTestId('aura-detail')).toHaveText('Connect your wallet to see your Aura Points.');
  await pill.getByRole('button', { name: /Balance/ }).click();
  await expect(page.getByText('Connect your wallet to see your balances.')).toBeVisible();
  await pill.getByRole('button', { name: /Notifications/ }).click();
  const notifications = page.getByRole('heading', { name: 'Notifications' });
  await expect(notifications).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(notifications).toHaveCount(0);
  await button(page, 'Toggle theme').click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await noOverflow(page);
  for (const width of [1181, 991, 831, 681, 320]) {
    await page.setViewportSize({ width, height: 680 });
    await expect(dot).toBeInViewport({ ratio: 1 });
    await expect(pill.getByRole('button', { name: /Balance/ })).toBeVisible();
    await noOverflow(page);
  }
});

test('Create shows the small mark of the header and a rotatable red seal with reduced motion', async ({
  page,
  isMobile,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  if (isMobile) await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/create');
  const home = page.getByRole('link', { name: 'NovaGift home' });
  const logo = home.locator('img');
  await expect(logo).toHaveAttribute('src', '/novagift-compact.svg');
  await logo.evaluate((img: HTMLImageElement) => img.decode());
  await expect(logo).toBeInViewport({ ratio: 1 });
  await expect(button(page, 'Connect wallet')).toBeInViewport({ ratio: 1 });
  await noOverflow(page);
  await button(page, 'Toggle theme').click();
  await expect(logo).toBeVisible();
  await expect(button(page, 'Reduced motion')).toBeDisabled();
  await stage(page).scrollIntoViewIfNeeded();
  await renderMode(page);
  await expect(stage(page)).toHaveAttribute('data-wrap', 'wax');
  await expect(stage(page)).toHaveAttribute('data-skin', 'signature');
  const surface = page.locator('.nv-interact');
  await surface.focus();
  for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight');
  await expect(stage(page)).toHaveAttribute('data-side', 'back');
  await page.keyboard.press('Home');
  await expect(stage(page)).toHaveAttribute('data-side', 'front');
  await button(page, 'Preview recipient experience').click();
  await expect(stage(page)).toHaveAttribute('data-wrap', 'wax');
  await open(page);
  await expect(page.locator('.nv-burst')).toHaveCount(0);
  await button(page, 'Back to design').click();
  await expect(button(page, 'Red Seal')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('canvas')).toHaveCount(1);
  await noOverflow(page);
});

test('compact preview keeps the entire creation draft through Studio and the recipient rehearsal', async ({
  page,
  isMobile,
}) => {
  page.setDefaultTimeout(6000);
  await page.goto('/create');
  await renderMode(page);
  await expect(page.locator('.nv-thumb')).toHaveCount(0);
  const draft = page.locator('.nv-draft');
  await expect(stage(page)).toHaveAttribute('data-wrap', 'wax');
  await expect(button(page, 'Red Seal')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.nv-cosmos')).toHaveCount(0);
  const stageBox = (await stage(page).boundingBox())!;
  const form = (await page.locator('form.nv-form').boundingBox())!;
  if (!isMobile) {
    expect(form.width).toBeGreaterThan(stageBox.width);
    expect(form.x + form.width).toBeLessThan(stageBox.x);
  } else expect(form.y + form.height).toBeLessThan(stageBox.y);
  await page.getByLabel('Amount (XLM)').fill('13.002');
  await page.getByLabel('Expires in').selectOption('1440');
  await page.getByLabel(/Recipient email/).fill('sample@example.invalid');
  await page.getByLabel(/Message/).fill('All the stars');
  await expect(draft).toContainText('13.002 XLM');
  await expect(draft).toContainText('All the stars');
  await button(page, 'Present').click();
  await expect(button(page, 'Lift lid')).toBeVisible();
  await page.getByRole('combobox', { name: 'Skin', exact: true }).selectOption('silver');
  await button(page, 'Confetti').click();
  await button(page, 'Browse Gift Studio').click();
  await expect(stage(page)).toHaveAttribute('data-skin', 'silver');
  await expect(stage(page)).toHaveAttribute('data-wrap', 'present');
  await button(page, 'Coral Celebration').click();
  await button(page, 'Use for this gift').click();
  await page.getByLabel('Inside finish').selectOption('coral');
  await button(page, 'Preview recipient experience').click();
  await renderMode(page);
  await expect(page.locator('canvas')).toHaveCount(1);
  await skip(page);
  await expect(stage(page)).toHaveAttribute('data-wrap', 'present');
  await expect(page.getByText('All the stars')).toBeVisible();
  await button(page, 'Back to design').click();
  await expect(page.getByLabel('Inside finish')).toHaveValue('coral');
  await expect(button(page, 'Present')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('combobox', { name: 'Skin', exact: true })).toHaveValue('coral');
  await expect(page.getByLabel('Amount (XLM)')).toHaveValue('13.002');
  await expect(page.getByLabel('Expires in')).toHaveValue('1440');
  await expect(page.getByLabel(/Recipient email/)).toHaveValue('sample@example.invalid');
  await expect(page.getByLabel(/Message/)).toHaveValue('All the stars');
  await expect(button(page, 'Confetti')).toHaveAttribute('aria-pressed', 'true');
  await noOverflow(page);
});

test('a short laptop shows the selected finish and the collection labels together', async ({
  page,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 1024, height: 768 });
  else await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/skins');
  await renderMode(page);
  await expect(button(page, 'Vaporwave Red Seal')).toBeInViewport({ ratio: 1 });
  await button(page, 'Obsidian Gold Seal, locked').click();
  await expect(button(page, 'Obsidian Gold Seal, locked')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.nv-customize summary')).toBeInViewport({ ratio: 1 });
  await expect(button(page, 'Demo opening')).toBeHidden();
  await noOverflow(page);
});

test('an interrupted app download offers a manual reload of the same invitation', async ({
  page,
}) => {
  await invitation(page);
  // Vite appends ?t=… after hot reload. Fail the entry module in either case.
  const entry = (url: URL) => url.pathname === '/src/main.tsx';
  let interrupted = false;
  await page.route(entry, (route) => {
    interrupted = true;
    return route.abort('failed');
  });
  const link = claim + '?t=fixture';
  await page.goto(link);
  const reload = page.getByRole('link', { name: /Reload this page/ });
  await expect(reload).toBeVisible();
  expect(interrupted).toBe(true);
  await page.unroute(entry);
  await reload.click();
  await renderMode(page);
  await expect(page).toHaveURL('http://localhost:5182' + link);
  await expect(button(page, 'Open gift')).toBeVisible();
});

test('browse, rotate, switch finish, theme and carry a one-gift draft to the sender', async ({
  page,
}) => {
  await page.goto('/skins');
  await renderMode(page);
  await expect(stage(page)).toHaveAttribute('data-skin', 'signature');
  await expect(page.locator('.nv-thumb')).toHaveCount(5);
  await page.locator('.nv-customize summary').click();
  await expect(page.locator('canvas')).toHaveCount(1);
  expect(await page.evaluate(() => localStorage.getItem('nova.gift.default'))).toBeNull();
  await button(page, 'Motion on').click();
  const surface = page.locator('.nv-interact');
  await surface.focus();
  await page.keyboard.press('ArrowRight');
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
  await expect(stage(page)).toHaveAttribute('data-side', 'back');
  for (let i = 0; i < 7; i++) await page.keyboard.press('=');
  await expect(stage(page)).toHaveAttribute('data-zoom', '1.32');
  for (let i = 0; i < 9; i++) await page.keyboard.press('-');
  await expect(stage(page)).toHaveAttribute('data-zoom', '0.72');
  await page.keyboard.press('Home');
  await expect(stage(page)).toHaveAttribute('data-zoom', '1.00');
  await button(page, 'Back').click();
  await expect(stage(page)).toHaveAttribute('data-side', 'back');
  await button(page, 'Front').click();
  await button(page, 'Zoom in').click();
  await button(page, 'Reset view').click();
  await button(page, 'Toggle theme').click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  for (const [name, id] of [
    ['Obsidian Gold Seal, locked', 'obsidian'],
    ['Midnight Starlight Seal, locked', 'starlight'],
    ['Iceglass Seal', 'iceglass'],
  ]) {
    await button(page, name).click();
    await expect(stage(page)).toHaveAttribute('data-skin', id);
    await renderMode(page);
    if (id !== 'iceglass') await expect(button(page, 'Use for this gift')).toHaveCount(0);
  }
  await button(page, 'Motion off').click();
  await page.getByLabel('Inside finish').selectOption('coral');
  await button(page, 'Confetti').click();
  await button(page, 'Use for this gift').click();
  await expect(page.getByRole('heading', { name: 'Create a gift' })).toBeVisible();
  await expect(stage(page)).toHaveAttribute('data-skin', 'iceglass');
  await page.getByLabel('Amount (XLM)').fill('12.3456789');
  await page.getByPlaceholder('Write a personal note…').fill('Just for you');
  await button(page, 'Preview recipient experience').click();
  await renderMode(page);
  await expect(page.locator('canvas')).toHaveCount(1);
  await skip(page);
  await expect(page.getByText('12.3456789 XLM')).toBeVisible();
  await expect(page.getByText('Just for you')).toBeVisible();
  await expect(button(page, 'Claim gift')).toHaveCount(0);
  await button(page, 'Back to design').click();
  await expect(page.getByLabel('Amount (XLM)')).toHaveValue('12.3456789');
  await expect(page.getByPlaceholder('Write a personal note…')).toHaveValue('Just for you');
  expect(await page.evaluate(() => localStorage.getItem('nova.gift.default'))).toBeNull();
  await noOverflow(page);
});

test('saved appearance survives changes of default, reload during opening and replay', async ({
  page,
}) => {
  await invitation(page);
  await page.goto('/skins');
  await expect(page.locator('.nv-collection')).toBeVisible();
  await expect(page.locator('.nv-cosmos')).toHaveCount(0);
  await button(page, 'Present').click();
  await page.locator('.nv-customize summary').click();
  await button(page, 'Silver Ribbon').click();
  await button(page, 'Set as default').click();
  await page.goto('/create');
  await expect(stage(page)).toHaveAttribute('data-skin', 'silver');
  await page.goto('/open/' + sample.id + '?t=fixture');
  await renderMode(page);
  await expect(stage(page)).toHaveAttribute('data-skin', 'iceglass');
  await button(page, 'Open gift').click();
  await page.reload();
  await expect(stage(page)).toHaveAttribute('data-phase', 'closed');
  await renderMode(page);
  await skip(page);
  await expect(button(page, 'Connect wallet to claim')).toBeVisible();
  const deadline = await page.locator('time').getAttribute('datetime');
  await button(page, 'Replay animation').click();
  await expect(page.locator('[data-effect=starlight]')).toHaveCount(1);
  await expect(stage(page)).toHaveAttribute('data-phase', 'open');
  await expect(page.locator('time')).toHaveAttribute('datetime', deadline!);
  await expect(page.getByText('100 XLM')).toBeVisible();
  await expect(page.getByText(/funds received|already claimed/i)).toHaveCount(0);
  await noOverflow(page);
});

for (const effect of ['confetti', 'starlight', 'none']) {
  test('walletless, silent ' + effect + ' reveal on the real viewer', async ({ page }) => {
    await page.goto('/dev/gift?skin=auroraUnique&celebration=' + effect);
    await renderMode(page);
    await expect(page.locator('audio')).toHaveCount(0);
    await button(page, 'Open gift').click();
    await expect(button(page, 'Skip animation')).toBeVisible();
    if (effect !== 'none')
      await expect(page.locator('[data-effect=' + effect + '] i').first()).toBeAttached();
    await expect(stage(page)).toHaveAttribute('data-phase', 'open');
    if (effect === 'none') await expect(page.locator('.nv-burst')).toHaveCount(0);
    await expect(page.getByText('100 XLM')).toBeVisible();
    await expect(page.getByRole('button', { name: /wallet|claim/i })).toHaveCount(0);
    await button(page, 'Replay animation').click();
    await button(page, 'Skip animation').click();
    await expect(page.locator('.nv-burst')).toHaveCount(0);
    await noOverflow(page);
  });
}

test('reduced motion and missing WebGL keep details and claim controls', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    Object.defineProperty(window, 'WebGL2RenderingContext', { value: undefined });
  });
  await invitation(page, { asset: 'USDC', assetCode: 'USDC' });
  await page.goto(claim);
  await renderMode(page, 'static');
  await expect(button(page, 'Reduced motion')).toBeDisabled();
  await button(page, 'Back').click();
  await button(page, 'Front').click();
  await open(page);
  await expect(page.getByText('100 USDC')).toBeVisible();
  const layers = stage(page).locator('.nv-flat-open img');
  await expect(layers).toHaveCount(3);
  await expect(layers.nth(1)).toHaveAttribute('src', artwork('coral', 'note'));
  await expect(layers.nth(2)).toHaveAttribute('src', artwork('iceglass', 'pocket'));
  await expect(page.locator('canvas,.nv-burst')).toHaveCount(0);
  await expect(button(page, 'Replay animation')).toHaveCount(0);
  await expect(button(page, 'Connect wallet to claim')).toBeVisible();
  await noOverflow(page);
});

test('pending receipt survives reload and never initiates confirmation', async ({ page }) => {
  await invitation(page);
  await page.addInitScript(() =>
    sessionStorage.setItem(
      'nova.pendingClaim.studio-fixture',
      JSON.stringify({ recipient: 'G' + 'A'.repeat(55), txId: 'a'.repeat(64) })
    )
  );
  await page.goto(claim);
  await page.reload();
  await expect(page.getByText(/Claim pending/)).toBeVisible();
  await expect(button(page, 'Check claim status')).toBeVisible();
  await expect(button(page, 'Claim gift')).toHaveCount(0);
  await button(page, 'Replay animation').click();
  await button(page, 'Skip animation').click();
  await expect(button(page, 'Check claim status')).toBeVisible();
});

test('legacy defaults and a deadline passing during reveal', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'WebGL2RenderingContext', { value: undefined });
  });
  await invitation(page, { presentation: null });
  await page.goto(claim);
  await expect(stage(page)).toHaveAttribute('data-skin', 'holoBlue');
  await open(page);
  await expect(page.locator('.nv-burst')).toHaveCount(0);
  await page.clock.install();
  const now = Date.parse('2026-12-14T12:00:00Z');
  await page.clock.setFixedTime(now);
  await invitation(page, { expiresAt: new Date(now + 3000).toISOString() });
  await page.reload();
  await button(page, 'Open gift').click();
  await page.clock.setFixedTime(now + 4000);
  await page.clock.fastForward(4000);
  await expect(page.getByRole('heading', { name: 'Gift expired' })).toBeVisible();
  await expect(button(page, 'Connect wallet to claim')).toHaveCount(0);
});

test('a lost context and a failed texture preserve recipient actions', async ({ page }) => {
  await invitation(page);
  await page.goto(claim);
  await renderMode(page);
  await page.locator('canvas').evaluate((el: HTMLCanvasElement) => {
    const ext = el.getContext('webgl2')?.getExtension('WEBGL_lose_context');
    if (!ext) throw new Error('Browser cannot exercise context loss');
    ext.loseContext();
  });
  await renderMode(page, 'static');
  await skip(page);
  await expect(button(page, 'Connect wallet to claim')).toBeVisible();
  await page.addInitScript(() => {
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = function () {
      return this.src.startsWith('data:image/svg')
        ? Promise.reject(new Error('test decode failure'))
        : decode.call(this);
    };
  });
  await page.reload();
  await renderMode(page, 'static');
  await page.locator('.nv-poster img').dispatchEvent('error');
  await expect(page.locator('.nv-paper')).toBeVisible();
  await skip(page);
  await expect(page.getByText('100 XLM')).toBeVisible();
  await expect(button(page, 'Connect wallet to claim')).toBeVisible();
});

test('a browser with WebGL disabled at context creation falls back', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: function (kind: string, ...args: unknown[]) {
        if (kind.startsWith('webgl')) return null;
        return Reflect.apply(original, this, [kind, ...args]);
      },
    });
  });
  await invitation(page);
  await page.goto(claim);
  await renderMode(page, 'static');
  await skip(page);
  await expect(button(page, 'Connect wallet to claim')).toBeVisible();
});

test('the static designer keeps the imprint and rehearses the saved wax envelope', async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, 'WebGL2RenderingContext', { value: undefined })
  );
  await page.goto('/create');
  await renderMode(page, 'static');
  const poster = stage(page).locator('.nv-poster img');
  await expect(poster).toHaveAttribute('src', '/gifts/editions/wax-signature.webp');
  await poster.evaluate((image: HTMLImageElement) => image.decode());
  await page.getByRole('combobox', { name: 'Skin', exact: true }).selectOption('vaporwave');
  await expect(poster).toHaveAttribute('src', '/gifts/editions/wax-vaporwave.webp');
  await poster.evaluate((image: HTMLImageElement) => image.decode());
  await button(page, 'Preview recipient experience').click();
  await expect(poster).toHaveAttribute('src', '/gifts/editions/wax-vaporwave.webp');
  await skip(page);
  await expect(page.getByText('100 XLM')).toBeVisible();
});

test('original editions retain both the design imprint and historical recipient artwork', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'WebGL2RenderingContext', { value: undefined });
    localStorage.setItem(
      'nova.gift.default',
      JSON.stringify({
        version: 1,
        assetVersion: 1,
        skin: 'vaporwave',
        wrap: 'wax',
        reveal: 'unfold',
        celebration: 'none',
      })
    );
  });
  await page.goto('/create');
  const poster = stage(page).locator('.nv-poster img');
  await expect(poster).toHaveAttribute('src', artwork('vaporwave', 'previewSealed', 'wax'));
  expect(decodeURIComponent((await poster.getAttribute('src'))!)).toContain('NOVA·GIFT');
  await button(page, 'Preview recipient experience').click();
  await expect(poster).toHaveAttribute('src', artwork('vaporwave', 'sealed', 'wax'));
});

test('a stalled renderer gives way to the poster with no blocked action', async ({ page }) => {
  await invitation(page);
  await page.route('**/GiftModel.tsx*', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 7000));
    await route.abort().catch(() => {});
  });
  await page.goto(claim);
  await expect(page.locator('.nv-poster img')).toBeVisible();
  await skip(page);
  await expect(button(page, 'Connect wallet to claim')).toBeVisible();
  await renderMode(page, 'static');
});

for (const path of ['/create', '/skins']) {
  test(`desktop drag or mobile swipe rotates, vertical scrolling still works on ${path}`, async ({
    page,
    isMobile,
  }) => {
    await page.goto(path);
    await checkRotation(page, isMobile);
  });
}

async function checkRotation(page: Page, isMobile: boolean) {
  await page.locator('.nv-interact').evaluate((node) => {
    node.scrollIntoView({ block: 'center' });
    // The collapsed Studio can leave just 27px below a centred preview.
    // Keep enough document below the finger to observe an actual scroll.
    window.scrollTo(
      0,
      Math.min(scrollY, document.documentElement.scrollHeight - innerHeight - 120)
    );
  });
  await renderMode(page);
  const rect = (await page.locator('.nv-interact').boundingBox())!;
  const startX = rect.x + rect.width * 0.18;
  const y = rect.y + rect.height * 0.5;
  if (isMobile) {
    const cdp = await page.context().newCDPSession(page);
    async function swipe(x: number, y: number, dx: number, dy: number) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 1; i <= 9; i++)
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: x + (dx * i) / 9, y: y + (dy * i) / 9 }],
        });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await swipe(startX, y, 180, 0);
    await expect(stage(page)).toHaveAttribute('data-side', 'back');
    const oldY = await page.evaluate(() => window.scrollY);
    await swipe(startX, y + 55, 0, -150);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(oldY + 30);
  } else {
    await page.mouse.move(startX, y);
    await page.mouse.down();
    await page.mouse.move(startX + 180, y, { steps: 8 });
    await page.mouse.up();
    await expect(stage(page)).toHaveAttribute('data-side', 'back');
  }
  await expect(page.getByRole('dialog', { name: 'Gift showroom' })).toHaveCount(0);
  await noOverflow(page);
}

test('status and stale success URLs can never manufacture a successful payout', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'WebGL2RenderingContext', { value: undefined });
  });
  for (const [status, proof, title] of [
    ['PENDING', false, 'Funding pending'],
    ['OPENED', false, 'Payment unverified'],
    ['OPENED', true, 'Already claimed'],
    ['CANCELED', false, 'Gift canceled'],
    ['CANCELED', true, 'Gift refunded'],
    ['FAILED', false, 'Payment failed'],
    ['REJECTED', false, 'Payment rejected'],
    ['CLAIMED', true, 'Already claimed'],
  ] as const) {
    await invitation(page, {
      status,
      paymentVerified: proof,
      refunded: proof,
      amount: undefined,
      senderMessage: undefined,
    });
    await page.goto(claim + '/success?txHash=forged');
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.getByRole('button', { name: /open gift|claim gift|wallet/i })).toHaveCount(0);
  }
});

test('an instant reveal can dismiss confetti and respects a later motion preference', async ({
  page,
}) => {
  await invitation(page, {
    presentation: { ...sample.presentation, reveal: 'instant', celebration: 'confetti' },
  });
  await page.goto(claim);
  await renderMode(page);
  await open(page);
  await expect(page.locator('[data-effect=confetti]')).toHaveCount(1);
  await button(page, 'Skip animation').click();
  await expect(page.locator('.nv-burst')).toHaveCount(0);
  await button(page, 'Motion on').click();
  await page.reload();
  await expect(button(page, 'Motion off')).toBeVisible();
  await open(page);
  await expect(page.locator('.nv-burst')).toHaveCount(0);
  await expect(button(page, 'Replay animation')).toHaveCount(0);
});

test('QR and pass delivery controls need no extra opening step', async ({ page }) => {
  const direct = { amount: '4', assetCode: 'XLM', presentation: sample.presentation };
  await page.route(pathFor('qr/preview'), (route) =>
    route.fulfill({
      json: {
        ...direct,
        eventName: 'Test event',
        eventType: 'POOL',
        status: 'ACTIVE',
        active: true,
      },
    })
  );
  await page.route(pathFor('qr/passes/preview'), (route) =>
    route.fulfill({
      json: {
        ...direct,
        projectName: 'Test event',
        status: 'ISSUED',
        canRedeem: true,
        expiresAt: sample.expiresAt,
      },
    })
  );
  for (const url of ['/qr-claim?code=preview', '/claim-pass/preview']) {
    await page.goto(url);
    await expect(stage(page)).toHaveAttribute('data-skin', 'iceglass');
    await expect(page.getByText('4 XLM', { exact: true })).toBeVisible();
    await expect(button(page, 'Open gift')).toHaveCount(0);
    await expect(page.locator('.nv-claim button').first()).toBeVisible();
    await button(page, 'Replay animation').click();
    await expect(page.locator('.nv-claim button').first()).toBeVisible();
    await button(page, 'Skip animation').click();
    await noOverflow(page);
  }
  await page.route(pathFor('qr/passes/preview'), (route) =>
    route.fulfill({
      json: {
        ...direct,
        projectName: 'Test event',
        status: 'REDEEMED',
        canRedeem: false,
        expiresAt: sample.expiresAt,
      },
    })
  );
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Claim submitted' })).toBeVisible();
  await expect(page.getByText(/delivery is unverified/i)).toBeVisible();
  await expect(page.getByText(/successfully claimed/i)).toHaveCount(0);
});

test('authored funding screens match the saved design and never suggest a substitute transfer', async ({
  page,
}) => {
  const id = 'e'.repeat(64);
  await page.route(pathFor('envelope/' + id), (r) =>
    r.fulfill({
      json: {
        ok: true,
        data: {
          id,
          amount: '11.5',
          status: 'CREATED',
          asset: 'XLM',
          expiryTs: Date.parse(sample.expiresAt) / 1000,
          presentation: sample.presentation,
          prepared: true,
        },
      },
    })
  );
  await page.goto('/fund');
  await page.getByLabel('Envelope ID').fill(id);
  await button(page, 'Find envelope').click();
  await expect(page.getByText('11.5 XLM')).toBeVisible();
  await expect(stage(page)).toHaveAttribute('data-skin', 'iceglass');
  await expect(button(page, 'Check funding')).toBeDisabled();
  await expect(page.getByText(/USDC|scan to fund/i)).toHaveCount(0);
  await noOverflow(page);
});

test('controls keep keyboard focus through replay and narrow widths have normal page scrolling', async ({
  page,
}) => {
  await invitation(page);
  await page.goto(claim);
  await renderMode(page);
  await button(page, 'Open gift').focus();
  await page.keyboard.press('Enter');
  await expect(button(page, 'Skip animation')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(button(page, 'Replay animation')).toBeFocused();
  await expect(button(page, 'Connect wallet to claim')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(button(page, 'Connect wallet to claim')).toBeFocused();
  for (const width of [320, 360, 768, 860, 1024]) {
    await page.setViewportSize({ width, height: 740 });
    await noOverflow(page);
    const rect = await stage(page).boundingBox();
    expect(rect?.width).toBeGreaterThanOrEqual(280);
  }
});

test('offscreen and hidden scenes stop drawing and do not replay particles when restored', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const stats = { draws: 0 };
    Object.assign(window, { stageAudit: stats });
    const proto = WebGL2RenderingContext.prototype;
    const draw = proto.drawElements;
    Reflect.set(proto, 'drawElements', function (this: WebGL2RenderingContext, ...args: unknown[]) {
      if (this.canvas instanceof HTMLCanvasElement && this.canvas.closest('.nv-stage'))
        stats.draws++;
      return Reflect.apply(draw, this, args);
    });
  });
  const count = () =>
    page.evaluate(() => (window as unknown as { stageAudit: { draws: number } }).stageAudit.draws);
  await page.goto('/dev/gift');
  await renderMode(page);
  await expect.poll(count).toBeGreaterThan(2);
  await page.evaluate(() => {
    document.body.style.paddingBottom = '200vh';
    window.scrollTo(0, innerHeight * 1.6);
  });
  await expect(stage(page)).not.toBeInViewport();
  await page.waitForTimeout(200);
  const paused = await count();
  await page.waitForTimeout(360);
  expect(await count()).toBe(paused);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(count).toBeGreaterThan(paused);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(200);
  const hidden = await count();
  await page.waitForTimeout(360);
  expect(await count()).toBe(hidden);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(count).toBeGreaterThan(hidden);
});

if (process.env.STUDIO_STATIC === '1') {
  test('static rollback retains browsing, saved choices, recipient details and payment actions', async ({
    page,
  }) => {
    const fetched: string[] = [];
    page.on('request', (req) => {
      if (/GiftModel|Celebration\.(tsx|js)|react-three|three\.js/.test(req.url()))
        fetched.push(req.url());
    });
    await page.goto('/skins');
    await renderMode(page, 'static');
    await expect(page.locator('.nv-poster img')).toBeVisible();
    await button(page, 'Iceglass Seal').click();
    await button(page, 'Use for this gift').click();
    await button(page, 'Preview recipient experience').click();
    await open(page);
    await expect(page.getByText('100 XLM')).toBeVisible();
    await invitation(page);
    await page.goto(claim);
    await renderMode(page, 'static');
    await expect(stage(page)).toHaveAttribute('data-skin', 'iceglass');
    await open(page);
    await expect(page.getByText('100 XLM')).toBeVisible();
    await expect(button(page, 'Connect wallet to claim')).toBeVisible();
    await expect(page.locator('canvas,.nv-burst')).toHaveCount(0);
    expect(fetched).toEqual([]);
    await noOverflow(page);
  });
}

test('showroom retains a single canvas, closes on Escape and restores focus', async ({ page }) => {
  await page.goto('/skins');
  const expand = button(page, 'Expand showroom');
  await expand.scrollIntoViewIfNeeded();
  await renderMode(page);
  const canvas = await stage(page).locator('canvas').elementHandle();
  await page.locator('.nv-customize summary').click();
  await button(page, 'Zoom in').click();
  await expand.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Gift showroom' });
  await expect(dialog).toBeVisible();
  await expect(stage(page)).toHaveAttribute('data-zoom', '1.10');
  await expect(dialog.locator('canvas')).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Red Seal' }).click();
  await expect(stage(page)).toHaveAttribute('data-wrap', 'wax');
  await renderMode(page);
  expect(await canvas!.evaluate((node) => !!node.closest('dialog'))).toBe(true);
  await button(page, 'Next skin').click();
  await renderMode(page);
  await button(page, 'Demo opening').click();
  await button(page, 'Skip animation').click();
  await expect(stage(page)).toHaveAttribute('data-phase', 'open');
  await noOverflow(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(expand).toBeFocused();
  expect(await canvas!.evaluate((node) => !!node.closest('.nv-inline'))).toBe(true);
  await expand.click();
  await button(page, 'Close showroom').click();
  await expect(expand).toBeFocused();
});

test('favourites, lock rules and wrapping preferences survive reload without changing a sent present', async ({
  page,
}) => {
  await invitation(page, { presentation: { ...sample.presentation, wrap: 'present' } });
  await page.goto('/skins');
  await button(page, 'Locked').click();
  await page.locator('.nv-customize summary').click();
  await button(page, 'Obsidian Gold Seal, locked').click();
  await renderMode(page);
  await expect(button(page, 'Favourite skin')).toBeDisabled();
  await expect(button(page, 'Set as default')).toHaveCount(0);
  await button(page, 'All').click();
  await button(page, 'Iceglass Seal').click();
  await button(page, 'Favourite skin').click();
  await button(page, 'Confetti').click();
  await button(page, 'Set as default').click();
  await page.reload();
  await button(page, 'Favourites').click();
  await expect(page.locator('.nv-thumb')).toHaveCount(1);
  await expect(page.locator('.nv-thumb small')).toHaveText('Equipped');
  await page.goto('/create');
  await expect(button(page, 'Red Seal')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'Confetti')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Motion on').click();
  await page.goto(claim);
  await expect(button(page, 'Motion off')).toBeVisible();
  await expect(stage(page)).toHaveAttribute('data-wrap', 'present');
  await renderMode(page);
  await open(page);
  await expect(page.locator('.nv-burst')).toHaveCount(0);
  await expect(button(page, 'Connect wallet to claim')).toBeVisible();
  await noOverflow(page);
});

test('the present and red seal posters decode and preserve the reveal if WebGL is unavailable', async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, 'WebGL2RenderingContext', { value: undefined })
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const wrap of ['present', 'wax'] as const) {
    await page.goto('/dev/gift?wrap=' + wrap + '&skin=obsidian&inside=coral');
    await renderMode(page, 'static');
    const image = stage(page).locator('img').first();
    await expect(image).toHaveAttribute('src', artwork('obsidian', 'sealed', wrap, false, 'coral'));
    await image.evaluate((img: HTMLImageElement) => img.decode());
    await open(page);
    await image.evaluate((img: HTMLImageElement) => img.decode());
    await expect(page.getByText('100 XLM')).toBeVisible();
    await noOverflow(page);
  }
});

test('all seventeen options switch in the same viewer, preserving the chosen wrapping', async ({
  page,
  isMobile,
}) => {
  await page.goto('/skins');
  await page.locator('.nv-customize summary').click();
  await page
    .getByRole('combobox', { name: 'Skin', exact: true })
    .selectOption('original:vaporwave');
  await button(page, 'Expand showroom').click();
  const dialog = page.getByRole('dialog', { name: 'Gift showroom' });
  await dialog
    .getByRole('button', { name: isMobile ? 'Present' : 'Envelope', exact: true })
    .click();
  const select = dialog.getByRole('combobox');
  const values = await select
    .locator('option')
    .evaluateAll((nodes) => nodes.map((node) => (node as HTMLOptionElement).value));
  expect(values.length).toEqual(17);
  for (const id of values) {
    await select.selectOption(id);
    await expect(stage(page)).toHaveAttribute('data-skin', id.slice(9));
    await renderMode(page);
    await expect(page.locator('canvas')).toHaveCount(1);
    await expect(stage(page)).toHaveAttribute(
      'data-wrap',
      id === 'original:heirloom' ? 'heirloom' : isMobile ? 'present' : 'envelope'
    );
  }
  await noOverflow(page);
});

test('present lid and red seal reveal the card with no claim or expiry side effects', async ({
  page,
  isMobile,
}) => {
  const wrap = isMobile ? 'present' : 'wax';
  await invitation(page, { presentation: { ...sample.presentation, wrap } });
  await page.goto(claim);
  await renderMode(page);
  const time = page.locator('time');
  const deadline = await time.getAttribute('datetime');
  await expect(stage(page)).toHaveAttribute('data-wrap', wrap);
  await button(page, 'Open gift').click();
  await expect(stage(page)).toHaveAttribute('data-phase', 'opening');
  await expect(page.locator('[data-effect=starlight]')).toBeAttached();
  await expect(stage(page)).toHaveAttribute('data-phase', 'open');
  await expect(page.getByText(sample.senderMessage)).toBeVisible();
  await expect(button(page, 'Connect wallet to claim')).toBeVisible();
  await button(page, 'Replay animation').click();
  await button(page, 'Skip animation').click();
  await expect(stage(page)).toHaveAttribute('data-phase', 'open');
  await expect(time).toHaveAttribute('datetime', deadline!);
  await expect(page.getByText(/funds received|already claimed/i)).toHaveCount(0);
});

test('Signature survives rapid browsing, expansion, reduced motion and a missing GLB', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/skins');
  await renderMode(page);
  await expect(button(page, 'Zoom in')).toBeHidden();
  await expect(page.locator('.nv-customize')).not.toHaveAttribute('open', '');
  await page.evaluate(() => {
    for (const name of [
      'Signature Ivory',
      'Iceglass Seal',
      'Signature Ivory',
      'Vaporwave Red Seal',
      'Signature Ivory',
    ])
      document.querySelector<HTMLButtonElement>(`.nv-thumb[aria-label="${name}"]`)!.click();
  });
  await expect(stage(page)).toHaveAttribute('data-skin', 'signature');
  await renderMode(page);
  await expect(page.locator('canvas')).toHaveCount(1);
  await button(page, 'Expand showroom').click();
  await button(page, 'Demo opening').click();
  await expect(stage(page)).toHaveAttribute('data-phase', 'open');
  await expect(page.locator('.nv-burst')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(button(page, 'Expand showroom')).toBeFocused();
  await page.route('**/gifts/wax-v2.glb', (route) => route.abort());
  await page.reload();
  await button(page, 'Signature Ivory').click();
  await renderMode(page, 'static');
  await expect(page.locator('.nv-poster img')).toHaveAttribute('src', /wax-signature.webp/);
  await button(page, 'Present').click();
  await renderMode(page);
  await button(page, 'Red Seal').click();
  await button(page, 'Signature Ivory').click();
  await button(page, 'Use for this gift').click();
  await button(page, 'Preview recipient experience').click();
  await button(page, 'Open gift').click();
  await renderMode(page, 'static');
  await expect(page.locator('.nv-poster img')).toHaveAttribute('src', /wax-signature-open.webp/);
  await expect(page.getByText('100 XLM')).toBeVisible();
  await expect(button(page, 'Back to design')).toBeVisible();
  await noOverflow(page);
});

test('local study mounts one optional charm and keeps it outside gift preferences', async ({
  page,
  isMobile,
}) => {
  await page.goto('/dev/gift?study=heirloom');
  await renderMode(page);
  await page.getByText('Customize', { exact: true }).click();
  const choose = page.getByRole('combobox', { name: 'Charm', exact: true });
  await expect(choose).toHaveValue('none');
  await button(page, 'Motion on').click();
  await page.waitForTimeout(350);
  const plain = await stage(page).screenshot();
  await choose.selectOption('heart');
  await expect.poll(async () => !(await stage(page).screenshot()).equals(plain)).toBe(true);
  await page.reload();
  await renderMode(page);
  await page.getByText('Customize', { exact: true }).click();
  await expect(choose).toHaveValue('heart');
  await choose.selectOption('star');
  await page.getByLabel('Gift shape').selectOption('signature');
  await renderMode(page);
  await button(page, 'Motion off').click();
  await button(page, 'Expand showroom').click();
  await button(page, 'Demo opening').click();
  await button(page, 'Skip animation').click();
  const resolution = () =>
    page
      .locator('canvas')
      .evaluate(
        (canvas) => (canvas as HTMLCanvasElement).width / canvas.getBoundingClientRect().width
      );
  if (isMobile) await expect.poll(resolution).toBeGreaterThan(1.4);
  await button(page, 'Replay animation').click();
  if (isMobile) await expect.poll(resolution).toBeLessThan(1.1);
  await expect(stage(page)).toHaveAttribute('data-phase', 'open');
  if (isMobile) await expect.poll(resolution).toBeGreaterThan(1.4);
  await expect(page.locator('canvas')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(
    page.getByRole('button', { name: /claim|send gift|use for this gift/i })
  ).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('nova.gift.default'))).toBeNull();
  await noOverflow(page);
});

test('Present is visible in the collection and carries a finish through Create and preview', async ({
  page,
}) => {
  await page.goto('/skins');
  const choices = page.getByRole('region', { name: 'Skin collection' });
  const present = choices.getByRole('button', { name: 'Present', exact: true });
  await expect(present).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.nv-customize')).not.toHaveAttribute('open', '');
  await present.click();
  await expect(present).toHaveAttribute('aria-pressed', 'true');
  await expect(stage(page)).toHaveAttribute('data-wrap', 'present');
  await expect(button(page, 'Silver Ribbon').locator('img')).toHaveAttribute(
    'src',
    '/gifts/editions/present-silver.webp'
  );
  const tile = button(page, 'Silver Ribbon');
  const image = (await tile.locator('img').boundingBox())!;
  const frame = (await tile.locator('span').boundingBox())!;
  expect(image.y + image.height).toBeLessThanOrEqual(frame.y + frame.height);
  await button(page, 'Silver Ribbon').click();
  await renderMode(page);
  await expect(page.locator('canvas')).toHaveCount(1);
  await expect(stage(page)).toHaveAttribute('data-skin', 'silver');
  await noOverflow(page);
  await button(page, 'Use for this gift').click();
  await expect(button(page, 'Present')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'Lift lid')).toBeVisible();
  await button(page, 'Preview recipient experience').click();
  await expect(stage(page)).toHaveAttribute('data-wrap', 'present');
  await expect(stage(page)).toHaveAttribute('data-skin', 'silver');
  await skip(page);
  await expect(page.getByText('100 XLM')).toBeVisible();
  await button(page, 'Back to design').click();
  await expect(button(page, 'Present')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => localStorage.getItem('nova.gift.default'))).toBeNull();
});

test('Heirloom carries through Studio, Create and the saved invitation independently of later defaults', async ({
  page,
}) => {
  await invitation(page, {
    presentation: { ...sample.presentation, skin: 'heirloom', inside: 'iceglass' },
  });
  await page.goto('/create');
  await renderMode(page);
  await expect(stage(page)).toHaveAttribute('data-skin', 'signature');
  await page.getByLabel('Amount (XLM)').fill('17');
  await button(page, 'Browse Gift Studio').click();
  await expect(button(page, 'Heirloom')).toBeVisible();
  await button(page, 'Heirloom').click();
  await renderMode(page);
  await expect(stage(page)).toHaveAttribute('data-wrap', 'heirloom');
  await expect(page.locator('canvas')).toHaveCount(1);
  await button(page, 'Favourite skin').click();
  await page.locator('.nv-customize summary').click();
  await expect(button(page, 'Lift lid')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Gift wrapping' })).toHaveCount(0);
  await page.getByLabel('Inside finish').selectOption('iceglass');
  await button(page, 'Set as default').click();
  await button(page, 'Use for this gift').click();
  await expect(page.getByLabel('Amount (XLM)')).toHaveValue('17');
  await expect(stage(page)).toHaveAttribute('data-skin', 'heirloom');
  await button(page, 'Preview recipient experience').click();
  await renderMode(page);
  await expect(stage(page)).toHaveAttribute('data-skin', 'heirloom');
  await skip(page);
  await expect(page.getByText('17 XLM')).toBeVisible();
  await button(page, 'Back to design').click();
  await page.reload();
  await expect(stage(page)).toHaveAttribute('data-skin', 'heirloom');
  await page.goto('/skins');
  await expect(button(page, 'Favourite skin')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Red Seal').click();
  await page.locator('.nv-customize summary').click();
  await button(page, 'Set as default').click();
  await page.goto(claim);
  await renderMode(page);
  await expect(stage(page)).toHaveAttribute('data-skin', 'heirloom');
  await skip(page);
  await expect(button(page, 'Connect wallet to claim')).toBeVisible();
  await noOverflow(page);
});

test('Heirloom falls back to the correct pose if its model is unavailable', async ({ page }) => {
  await page.route('**/gifts/heirloom-v1.glb', (route) => route.abort());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/dev/gift?skin=heirloom');
  await renderMode(page, 'static');
  const image = stage(page).locator('.nv-poster img');
  for (const [name, suffix] of [
    ['Back', '-back'],
    ['Front', ''],
    ['Open gift', '-open'],
    ['Back', '-reverse'],
  ]) {
    await button(page, name).click();
    await expect(image).toHaveAttribute('src', '/gifts/heirloom-v1' + suffix + '.webp');
    await image.evaluate((node: HTMLImageElement) => node.decode());
  }
  await expect(page.getByText('100 XLM')).toBeVisible();
  await noOverflow(page);
});

test('four curated families switch all twenty skins on one stage', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto('/skins');
  const types = page.getByRole('group', { name: 'Gift type' });
  await expect(types.getByRole('button')).toHaveCount(4);
  for (const [title, wrap] of [
    ['Red Seal', 'wax'],
    ['Heirloom', 'heirloom'],
    ['Present', 'present'],
    ['Postcard / Card', 'card'],
  ]) {
    const pick = types.getByRole('button', { name: title, exact: true });
    await pick.click();
    await expect(pick).toHaveAttribute('aria-pressed', 'true');
    const tiles = page.locator('.nv-thumb');
    await expect(tiles).toHaveCount(5);
    for (let i = 0; i < 5; i++) {
      const tile = tiles.nth(i);
      await tile.locator('img').evaluate((img: HTMLImageElement) => img.decode());
      await tile.click();
      await stage(page).scrollIntoViewIfNeeded();
      await renderMode(page);
      await expect(stage(page)).toHaveAttribute('data-edition', '2');
      await expect(stage(page)).toHaveAttribute('data-wrap', wrap);
      const skin = await stage(page).getAttribute('data-skin');
      await expect(tile.locator('img')).toHaveAttribute(
        'src',
        '/gifts/editions/' + wrap + '-' + skin + '.webp'
      );
      await expect(page.locator('canvas')).toHaveCount(1);
      const locked = (await tile.getAttribute('aria-label'))!.endsWith(', locked');
      await expect(button(page, 'Use for this gift')).toHaveCount(locked ? 0 : 1);
      await expect(button(page, 'Favourite skin')).toBeEnabled({ enabled: !locked });
    }
    await noOverflow(page);
  }
  expect(await page.evaluate(() => localStorage.getItem('nova.gift.default'))).toBeNull();
});

test('card turns, replays and survives handoff, missing artwork and a later default', async ({
  page,
}) => {
  await page.goto('/create');
  await page.getByPlaceholder('Write a personal note…').fill('A personal wish');
  await button(page, 'Browse Gift Studio').click();
  await button(page, 'Postcard / Card').click();
  await button(page, 'Celebration Postcard').click();
  await page.locator('.nv-customize summary').click();
  await expect(button(page, 'Turn over')).toBeVisible();
  await button(page, 'Set as default').click();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('nova.gift.default')!));
  expect(saved).toMatchObject({ assetVersion: 2, skin: 'coral', wrap: 'card' });
  await button(page, 'Use for this gift').click();
  await button(page, 'Preview recipient experience').click();
  await renderMode(page);
  await open(page);
  await expect(page.getByText('A personal wish')).toBeVisible();
  await button(page, 'Replay animation').click();
  await button(page, 'Skip animation').click();
  await button(page, 'Back to design').click();
  await expect(button(page, 'Card')).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/skins');
  await button(page, 'Heirloom').click();
  await page.locator('.nv-customize summary').click();
  await button(page, 'Set as default').click();
  await invitation(page, { presentation: saved });
  await page.route('**/gifts/card-v2.glb', (route) => route.abort());
  await page.goto(claim);
  await renderMode(page, 'static');
  await expect(stage(page).locator('img')).toHaveAttribute(
    'src',
    '/gifts/editions/card-coral.webp'
  );
  await skip(page);
  await expect(stage(page).locator('img')).toHaveAttribute(
    'src',
    '/gifts/editions/card-coral-open.webp'
  );
  await expect(button(page, 'Connect wallet to claim')).toBeVisible();
  await noOverflow(page);
});
