import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { Rig } from './rig';
import { pressNecessaryOnly } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

const DIR = resolve('docs/screenshots');

const isLocator = (target: Page | Locator): target is Locator => typeof (target as Locator).page === 'function';

/** The privacy banner would cover the bottom of a screenshot; answer it the way a guest would. */
async function clearBanner(page: Page): Promise<void> {
  const banner = page.getByRole('heading', { name: 'We respect your privacy' });
  if (await banner.isVisible()) await pressNecessaryOnly(page);
}

/**
 * Saves a README screenshot to docs/screenshots/<name>.png, but only when
 * RIG_SCREENSHOTS=1 and only on the simulated ledger (made-up wallets, inboxes
 * and ticket codes), so an ordinary test run never changes the tree.
 */
export async function snap(rig: Rig, target: Page | Locator, name: string): Promise<void> {
  if (process.env.RIG_SCREENSHOTS !== '1' || rig.mode !== 'sim') return;
  const page = isLocator(target) ? target.page() : target;
  await clearBanner(page);
  mkdirSync(DIR, { recursive: true });
  await target.screenshot({ path: `${DIR}/${name}.png` });
}

/** The innermost section holding a test id: a tight frame for a screenshot. */
export const sectionWith = (page: Page, testId: string) => page.locator('section').filter({ has: page.getByTestId(testId) }).last();
