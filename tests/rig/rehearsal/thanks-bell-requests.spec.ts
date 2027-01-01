import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { loadRig } from '../support/rig';
import { bellUnread, newSender } from './thanks-kit';

/**
 * How many bell reads one signed-in sender's browser makes per minute with one, three and seven tabs open
 * (independent frontend review, B1). A measurement, run only when asked: BELL_REQUESTS=<label>. Counts go to
 * test-results/bell-requests-<label>.json (numbers only).
 *
 * The bell reads every 4 seconds only in the tab that has the focus; other visible tabs read every 30 seconds. An
 * automated browser reports every tab as focused, which no real browser does, so here the first tab keeps the
 * focus and each further tab is told it has none (document.hasFocus() answers false there, as it does in a real
 * browser for a tab that is on screen but not in use). BELL_REQUESTS_ALL_FOCUSED=1 leaves every tab focused: the
 * worst case, which a real browser cannot reach.
 */
const LABEL = process.env.BELL_REQUESTS ?? '';
const WINDOW_MS = Number(process.env.BELL_REQUESTS_WINDOW_MS ?? 60_000);
const ALL_FOCUSED = process.env.BELL_REQUESTS_ALL_FOCUSED === '1';

test('Bell requests per minute with one, three and seven tabs', async ({ browser }) => {
  test.skip(LABEL === '', 'a measurement: set BELL_REQUESTS=<label> to run it');
  test.setTimeout(15 * 60_000);
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'simulation only');
  const sender = await newSender(browser, rig);
  const results: Array<{ tabs: number; reads: number; refused: number; perTab: number[]; overlapping: number }> = [];
  const pages: Page[] = [sender.page];
  const seen: Array<{ tab: number; at: number; status: number }> = [];
  const open = new Map<number, number>();
  let overlapping = 0;
  const watch = (page: Page, tab: number) => {
    page.on('request', (request) => {
      if (new URL(request.url()).pathname !== '/api/notifications' || request.method() !== 'GET') return;
      if ((open.get(tab) ?? 0) > 0) overlapping += 1; // a second read of one tab while its first is still out
      open.set(tab, (open.get(tab) ?? 0) + 1);
    });
    const done = (url: string, method: string, status: number) => {
      if (new URL(url).pathname !== '/api/notifications' || method !== 'GET') return;
      open.set(tab, Math.max(0, (open.get(tab) ?? 0) - 1));
      seen.push({ tab, at: Date.now(), status });
    };
    page.on('response', (response) => done(response.url(), response.request().method(), response.status()));
    page.on('requestfailed', (request) => done(request.url(), request.method(), 0));
  };
  watch(sender.page, 0);
  await sender.page.goto('/create');
  await expect(sender.page.getByTestId('gift-send')).toBeVisible();
  await expect.poll(() => bellUnread(sender.page), { timeout: 15_000 }).toBe(0);

  for (const tabs of [1, 3, 7]) {
    while (pages.length < tabs) {
      const page = await sender.context.newPage();
      if (!ALL_FOCUSED) await page.addInitScript(() => { Document.prototype.hasFocus = () => false; });
      watch(page, pages.length);
      await page.goto('/create');
      await expect(page.getByTestId('gift-send')).toBeVisible();
      pages.push(page);
    }
    if (!ALL_FOCUSED) await sender.page.bringToFront();
    await sender.page.waitForTimeout(8_000); // the reads each tab makes when it opens are not part of the minute
    const from = Date.now();
    overlapping = 0;
    await sender.page.waitForTimeout(WINDOW_MS);
    const during = seen.filter((r) => r.at >= from);
    const perMinute = (n: number) => Math.round((n * 60_000) / WINDOW_MS);
    results.push({
      tabs,
      reads: perMinute(during.length),
      refused: during.filter((r) => r.status === 429).length,
      perTab: pages.map((_, tab) => perMinute(during.filter((r) => r.tab === tab).length)),
      overlapping,
    });
  }
  mkdirSync('test-results', { recursive: true });
  writeFileSync(`test-results/bell-requests-${LABEL}.json`, `${JSON.stringify({ label: LABEL, windowMs: WINDOW_MS, allTabsFocused: ALL_FOCUSED, results }, null, 2)}\n`);
  for (const r of results) test.info().annotations.push({ type: `bell reads per minute, ${r.tabs} tab(s)`, description: `${r.reads} (per tab ${r.perTab.join(', ')}; refused ${r.refused}; overlapping ${r.overlapping})` });
  console.log(`[bell-requests ${LABEL}] ${results.map((r) => `${r.tabs} tab(s): ${r.reads}/min, refused ${r.refused}, overlapping ${r.overlapping}`).join(' | ')}`);
  await sender.context.close();
  // Nothing was refused and no tab ever had two reads out at once.
  expect(results.map((r) => [r.refused, r.overlapping])).toEqual(results.map(() => [0, 0]));
});
