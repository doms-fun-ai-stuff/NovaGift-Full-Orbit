import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import { StudioApi } from '../support/api';
import { downloadTicketPng, guestBrowser, hostBrowser } from '../support/browser';
import { decodeQrPng } from '../support/qr';
import { loadRig } from '../support/rig';
import { createQrEventPaced, gotoClaim, pngToY4m, preparePeople, redactUrl } from '../support/rehearsal-kit';

/**
 * Image decoding and the virtual camera, reported separately. The ticket PNG
 * comes from the Studio page's PNG button. (1) The file's pixels are decoded.
 * (2) The same image is fed to the app's in-page scanner (src/components/QRScanner.tsx)
 * through Chromium's fake camera: the PNG becomes a .y4m video written here in
 * plain JavaScript. No route mounts QRScanner today, so the spec mounts the
 * real component from the running Vite dev server on an app page. The scanner's
 * decoder (zxing-wasm) would fetch its .wasm from a CDN; the spec serves the
 * copy in node_modules instead and blocks every request that leaves the machine.
 */

const WASM = resolve('node_modules/zxing-wasm/dist/reader/zxing_reader.wasm');

test('Ticket QR: the downloaded image decodes, and the in-page scanner reads it from a virtual camera', async ({ browser }, testInfo) => {
  test.setTimeout(4 * 60_000);
  const rig = loadRig();
  const note = (type: string, description: string) => testInfo.annotations.push({ type, description });
  const people = await preparePeople(rig, { freshGuestB: false });
  const api = await StudioApi.signIn(rig, people.host);
  const { projectId, tickets } = await createQrEventPaced(api, { name: `Camera Night ${Date.now().toString(36)}`, poolSize: 1, amountXlm: 1, startsInMs: -60_000, endsInMs: 60 * 60_000 });
  expect((await api.activate(projectId)).status, 'activation of an unfunded event is refused').toBe(409);

  const studio = await hostBrowser(browser, rig, people.host);
  const png = testInfo.outputPath('camera-ticket.png');
  try {
    await studio.page.goto(`/studio/projects/${projectId}`);
    await downloadTicketPng(studio.page, tickets[0].code, png);
  } finally {
    await studio.context.close();
  }

  // (1) Image decoding: the file's own pixels.
  const fromImage = decodeQrPng(png);
  note('image decoding', `passed: ${redactUrl(fromImage)}`);
  expect(fromImage === tickets[0].url, 'the image decodes to its ticket').toBe(true);

  // (2) Virtual camera: the same image as a fake camera feed into the app's QRScanner component.
  const y4m = testInfo.outputPath('camera-ticket.y4m');
  // 1280x720: the scanner library asks the camera for at least 640 px in each direction (a 640x480 feed is "overconstrained").
  pngToY4m(png, y4m, { width: 1280, height: 720 }, 10);
  expect(existsSync(WASM), 'zxing-wasm is installed').toBe(true);
  const camera = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ['--enable-unsafe-swiftshader', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${y4m}`],
  });
  const blocked: string[] = [];
  const consoleErrors: string[] = [];
  let wasmServed = 0;
  try {
    const context = await camera.newContext({ baseURL: rig.web, permissions: ['camera'] });
    const page = await context.newPage();
    const local = new URL(rig.web).host;
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.host === local) return route.continue();
      if (url.pathname.endsWith('/zxing_reader.wasm')) {
        wasmServed += 1;
        return route.fulfill({ status: 200, contentType: 'application/wasm', body: readFileSync(WASM) });
      }
      blocked.push(url.host);
      return route.abort();
    });
    page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text().slice(0, 200)));
    await page.goto('/qr-claim'); // any app page: index.html installs the React refresh preamble the component needs
    await expect(page.getByTestId('claim-error')).toBeVisible();
    const mounted = await page.evaluate(async () => {
      const source = await (await fetch('/src/components/QRScanner.tsx')).text();
      const reactUrl = /"([^"]*\/deps\/react\.js\?v=[^"]+)"/.exec(source)?.[1];
      if (!reactUrl) return 'no react import in the transformed module';
      const React = (await import(/* @vite-ignore */ reactUrl)).default;
      const { createRoot } = (await import(/* @vite-ignore */ reactUrl.replace('/react.js', '/react-dom_client.js'))).default;
      const { QRScanner } = await import(/* @vite-ignore */ '/src/components/QRScanner.tsx');
      const w = window as unknown as { __scanned: string[] };
      w.__scanned = [];
      const host = document.createElement('div');
      document.body.appendChild(host);
      createRoot(host).render(React.createElement(QRScanner, { onResult: (text: string) => w.__scanned.push(text), overlayLabel: 'Rehearsal scanner' }));
      return 'mounted';
    });
    note('scanner mount', mounted);
    expect(mounted).toBe('mounted');
    await expect(page.getByText('Rehearsal scanner')).toBeVisible();
    const scanned = await expect
      .poll(() => page.evaluate(() => (window as unknown as { __scanned: string[] }).__scanned[0] ?? ''), { timeout: 45_000, intervals: [1000] })
      .not.toBe('')
      .then(() => page.evaluate(() => (window as unknown as { __scanned: string[] }).__scanned[0]))
      .catch(async () => {
        const fallback = await page.locator('h3').allInnerTexts();
        note('virtual camera', `blocked: the scanner reported nothing in 45 s; its panel says ${JSON.stringify(fallback)}; console errors: ${JSON.stringify(consoleErrors.slice(0, 5))}; blocked hosts: ${JSON.stringify([...new Set(blocked)])}`);
        return '';
      });
    if (scanned) note('virtual camera', `passed: ${redactUrl(scanned)}; zxing wasm served locally ${wasmServed} time(s) instead of from ${blocked.length ? 'and other' : 'its'} CDN; other blocked hosts: ${JSON.stringify([...new Set(blocked)])}`);
    expect(scanned === tickets[0].url, 'the in-page scanner reads the ticket from the fake camera').toBe(true);
    await context.close();
  } finally {
    await camera.close();
  }

  // What the scanner read opens the right ticket in a fresh guest context (nothing is claimed).
  const g = await guestBrowser(browser, rig, true);
  await gotoClaim(g.page, fromImage);
  await expect(g.page.getByText('Event not open').or(g.page.getByTestId('claim-amount'))).toBeVisible();
  await g.context.close();
});
