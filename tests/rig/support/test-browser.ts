import { devices, expect, type BrowserContextOptions, type Page } from '@playwright/test';

/** The engines a journey can run in. RIG_BROWSER names one; without it every journey runs in Chromium. */
const ENGINES = ['chromium', 'firefox', 'webkit'] as const;
export type Engine = (typeof ENGINES)[number];

export function testBrowser(env: NodeJS.ProcessEnv = process.env): Engine {
  const asked = env.RIG_BROWSER || 'chromium';
  const engine = ENGINES.find((one) => one === asked);
  if (!engine) throw new Error(`RIG_BROWSER is one of ${ENGINES.join(', ')}, or not set`);
  // What keeps a browser from every place but those of a run on Testnet are switches of Chromium (playwright.rig.config.ts).
  if (engine !== 'chromium' && (env.RIG_MODE === 'testnet' || env.RIG_JUDGE_TESTNET === '1')) {
    throw new Error('RIG_BROWSER is for the local simulation: on Testnet the journeys run in Chromium');
  }
  return engine;
}

/** A guest's phone in that engine. Firefox has no isMobile: there it is a phone's window and touch under Firefox's own name. */
export function phoneIn(engine: Engine): BrowserContextOptions {
  if (engine === 'webkit') return devices['iPhone 15'];
  if (engine === 'chromium') return devices['Pixel 5'];
  const { viewport, deviceScaleFactor, hasTouch } = devices['Pixel 5'];
  return { viewport, deviceScaleFactor, hasTouch };
}

/** The path of an address without its ids, codes and names: "/api/qr/projects/:id/deposits/prepare". */
export const pathOf = (url: string): string =>
  new URL(url).pathname.split('/').map((part) => (/^[a-z-]*$/.test(part) ? part : ':id')).join('/');

/**
 * When RIG_BROWSER names an engine, its pages are listened to. An error that no code of the page caught fails the journey. An
 * answer of 400 or more is told in the log, once for each path of a page: many are meant, and none fails anything.
 */
export function listenTo(page: Page): void {
  if (!process.env.RIG_BROWSER) return;
  const engine = testBrowser();
  const told = new Set<string>();
  page.on('response', (response) => {
    if (response.status() < 400) return;
    const line = `[${engine}] ${response.status()} for ${response.request().method()} ${pathOf(response.url())}`;
    if (!told.has(line)) console.log(line);
    told.add(line);
  });
  page.on('pageerror', (error) => {
    const said = error.message.replace(/[a-z]+:\/\/\S+/gi, '(address)');
    expect.soft(said, `${engine}: an error that nobody caught, on ${pathOf(page.url())}`).toBe('');
  });
}
