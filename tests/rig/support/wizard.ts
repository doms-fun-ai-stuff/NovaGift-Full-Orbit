import { expect, type Page } from '@playwright/test';
import { pressToCreate } from './creations';

const MINUTE = 60_000;

/** The wizard works to the minute. */
export const toMinute = (ms: number) => new Date(Math.floor(ms / MINUTE) * MINUTE);
// The host's browser runs in UTC (see hostBrowser), so these are its wall-clock values.
const dateOf = (instant: Date) => instant.toISOString().slice(0, 10);
const timeOf = (instant: Date) => instant.toISOString().slice(11, 16);

export interface WizardEvent {
  name: string;
  budgetXlm: number;
  gifts: number;
  amountXlm: number;
  codes: number;
  /** On a minute boundary. */
  endAt: Date;
}

/**
 * Creates a STANDARD (emailed gifts) project through the wizard and picks "Add
 * Now", so the project page opens with the Add recipients dialog already open.
 * Returns the project's id.
 */
export async function createStandardInWizard(page: Page, project: { name: string; budgetXlm: number }): Promise<string> {
  await page.goto('/studio/projects');
  await page.getByTestId('wizard-open').first().click();
  await page.getByTestId('wizard-kind-standard').click();
  await page.getByTestId('wizard-name').fill(project.name);
  await page.getByTestId('wizard-budget').fill(String(project.budgetXlm));
  await page.getByTestId('wizard-next').click();
  // The "Add Now" choice has no test id; it is found by the words the host reads.
  await page.getByRole('heading', { name: 'Add Now' }).click();
  await pressToCreate(page, () => page.getByTestId('wizard-submit').click());
  await page.waitForURL(/\/studio\/projects\/[^/?#]+\?addRecipients=1/);
  return new URL(page.url()).pathname.split('/').pop()!;
}

/**
 * Creates a QR event through the New Project wizard, the way a host does. It
 * starts now (to the minute) and has no grace period, so the Save My Spot
 * reminder is due the moment it ends. Returns the id of the project it opens.
 */
export async function createEventInWizard(page: Page, event: WizardEvent): Promise<string> {
  await page.goto('/studio/projects');
  return fillEventWizard(page, event);
}

/** The same from the projects page as it stands, by clicks and typing alone. filledIn: called before the last button is pressed. */
export async function fillEventWizard(page: Page, event: WizardEvent, filledIn?: () => Promise<void>): Promise<string> {
  await page.getByTestId('wizard-open').first().click();
  await page.getByTestId('wizard-kind-qr').click();
  await page.getByTestId('wizard-name').fill(event.name);
  await page.getByTestId('wizard-budget').fill(String(event.budgetXlm));
  await page.getByTestId('wizard-next').click();

  await expect(page.getByTestId('wizard-timezone')).toHaveText('UTC');
  const start = toMinute(Date.now());
  await page.getByTestId('wizard-start-date').fill(dateOf(start));
  await page.getByTestId('wizard-start-time').fill(timeOf(start));
  await page.getByTestId('wizard-end-date').fill(dateOf(event.endAt));
  await page.getByTestId('wizard-end-time').fill(timeOf(event.endAt));
  await page.getByTestId('wizard-pool-size').fill(String(event.gifts));
  await page.getByTestId('wizard-amount').fill(String(event.amountXlm));
  // Grace is zero so the reminder is due the moment the event ends (the default is 15 minutes).
  await page.getByTestId('wizard-grace').fill('0');
  await page.getByTestId('wizard-next').click();

  await page.getByTestId('wizard-code-count').fill(String(event.codes));
  await filledIn?.();
  await pressToCreate(page, () => page.getByTestId('wizard-submit').click(), { count: 2 });
  // The wizard opens the new project's page (with a #funding anchor).
  await page.waitForURL(/\/studio\/projects\/[^/?#]+(#.*)?$/);
  return new URL(page.url()).pathname.split('/').pop()!;
}
