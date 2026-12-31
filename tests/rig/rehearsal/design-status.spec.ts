import { expect, test, type Page } from '@playwright/test';
import { StudioApi, guest } from '../support/api';
import { guestBrowser, hostBrowser, xlmText } from '../support/browser';
import { resetClock } from '../support/clock';
import { pressToCreate } from '../support/creations';
import { loadRig } from '../support/rig';
import { toMinute } from '../support/wizard';
import { cut, gotoClaim, preparePeople, recordDialogs } from '../support/rehearsal-kit';
import { openRunEvidence } from '../support/rehearsal-evidence';

/**
 * Gap row 8, design and status, on top of what the persona journey proves
 * (50% and 100% progress, a Blue Seal front-door gift through the guest reveal
 * with no payment on opening, no error page after a paid refresh, ticket rows
 * that turn "used" at once). Here: where design and message can be set for an
 * event, the event's own design on the guest page (not a Holo Blue fallback),
 * the Unlocked filter for a new host with zero Aura Points, and no invented trend.
 */

const dateOf = (d: Date) => d.toISOString().slice(0, 10);
const timeOf = (d: Date) => d.toISOString().slice(11, 16);

/** The New Project wizard for a QR event, as support/wizard.ts drives it, plus a ticket design chosen on step 3. */
async function eventWizardToStep3(page: Page, event: { name: string; amountXlm: number; endAt: Date }) {
  await page.goto('/studio/projects');
  await page.getByTestId('wizard-open').first().click();
  await page.getByTestId('wizard-kind-qr').click();
  await page.getByTestId('wizard-name').fill(event.name);
  await page.getByTestId('wizard-budget').fill(String(event.amountXlm));
  await page.getByTestId('wizard-next').click();
  const start = toMinute(Date.now());
  await page.getByTestId('wizard-start-date').fill(dateOf(start));
  await page.getByTestId('wizard-start-time').fill(timeOf(start));
  await page.getByTestId('wizard-end-date').fill(dateOf(event.endAt));
  await page.getByTestId('wizard-end-time').fill(timeOf(event.endAt));
  await page.getByTestId('wizard-pool-size').fill('1');
  await page.getByTestId('wizard-amount').fill(String(event.amountXlm));
  await page.getByTestId('wizard-grace').fill('0');
  await page.getByTestId('wizard-next').click();
  await page.getByTestId('wizard-code-count').fill('1');
}

test('Design: an event takes a ticket skin only; the guest page shows that skin, opening pays nothing, and the trend is not invented', async ({ browser }, testInfo) => {
  test.setTimeout(5 * 60_000);
  const rig = loadRig();
  if (rig.mode === 'sim') resetClock(rig);
  const note = (type: string, description: string) => testInfo.annotations.push({ type, description });
  const people = await preparePeople(rig, { freshGuestB: false }); // the host only: guest B stays new for the persona journey
  const evidence = await openRunEvidence(rig, 'design-status', { host: people.host.publicKey() });
  const api = await StudioApi.signIn(rig, people.host);
  const studio = await hostBrowser(browser, rig, people.host);
  const page = studio.page;
  const dialogs: Array<{ type: string; message: string }> = [];
  recordDialogs(page, dialogs);
  try {
    await eventWizardToStep3(page, { name: `Design Night ${Date.now().toString(36)}`, amountXlm: 1, endAt: toMinute(Date.now() + 60 * 60_000) });
    const modal = page.getByTestId('new-project-modal');
    const options = await page.getByTestId('wizard-skin').locator('option').evaluateAll((list) => list.map((o) => ({ value: (o as HTMLOptionElement).value, text: (o.textContent ?? '').trim() })));
    const textBoxes = await modal.locator('textarea, input[type="text"]').evaluateAll((list) => list.map((e) => e.getAttribute('data-testid') ?? e.getAttribute('name') ?? e.getAttribute('aria-label') ?? '?'));
    note('event wizard design choices', options.map((o) => o.text).join(' | '));
    note('event wizard text fields on the design step', textBoxes.join(' | ') || 'none');
    expect(options.some((o) => /(red|blue) seal|wax/i.test(o.text)), 'the event wizard offers no wrap (Blue Seal is a front-door and Standard design)').toBe(false);
    expect(await modal.getByRole('group', { name: /Gift type|Gift wrapping/ }).count()).toBe(0);
    const pick = options.find((o) => o.value === 'amethyst' && !/lock|points/i.test(o.text));
    expect(pick, 'Amethyst, a free starter skin, can be chosen').toBeTruthy();
    await page.getByTestId('wizard-skin').selectOption('amethyst');
    await pressToCreate(page, () => page.getByTestId('wizard-submit').click(), { count: 2 });
    await page.waitForURL(/\/studio\/projects\/[^/?#]+(#.*)?$/);
    const projectId = new URL(page.url()).pathname.split('/').pop()!;
    await page.getByTestId('fund-with-wallet').click();
    await expect(page.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 90_000 });
    await page.getByTestId('activate-project').click();
    await expect(page.getByText('Event active')).toBeVisible();
    const funding = await api.funding(projectId);
    expect([funding.fundedAtomic, funding.deposits.length]).toEqual(['10000000', 1]);
    await evidence.tx(funding.deposits[0].txHash, { label: 'host funds Design Night, 1 XLM with the event memo', kind: 'gift-funding' });

    // No invented trend: no history per day is recorded, so only the two views with data are offered.
    await expect(page.getByRole('button', { name: 'Bar', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Trend' })).toHaveCount(0);

    const [ticket] = await api.tickets(projectId);
    const g = await guestBrowser(browser, rig, true);
    recordDialogs(g.page, dialogs);
    await gotoClaim(g.page, ticket.url);
    await expect(g.page.getByTestId('claim-amount')).toHaveText(xlmText(1));
    const eyebrow = ((await g.page.locator('.nv-eyebrow').first().textContent()) ?? '').trim();
    const wrap = await g.page.locator('.nv-stage').first().getAttribute('data-wrap');
    note('guest page design', `eyebrow "${eyebrow}", wrap ${wrap}`);
    expect(eyebrow, 'the guest sees the event\'s own skin, not a Holo Blue fallback').toBe('Amethyst');
    await g.context.close();
    expect((await guest.ticket(rig, ticket.code)).body, 'opening holds nothing').toMatchObject({ status: 'ACTIVE', reserved: false });
    expect(await api.payouts(projectId), 'opening pays nothing').toEqual([]);
    // Deliberately never claimed: its 1 XLM stays with the event (not a gift for the audit's one-payout rule).
    evidence.gift({ id: `design-${projectId.slice(0, 8)}-ticket`, label: `Design Night ticket (${cut(ticket.code)}): opened by a guest to check the design, never claimed`, amountStroops: 10_000_000n, expectedPayouts: 0 });
    note('browser dialogs', dialogs.length ? JSON.stringify(dialogs) : 'none');
    expect(dialogs).toEqual([]);
  } finally {
    await studio.context.close();
    await evidence.finish();
  }
});

test('Gift Studio: for a new host with zero Aura Points, Unlocked shows only unlocked skins and Locked the rest', async ({ browser }, testInfo) => {
  const rig = loadRig();
  const people = await preparePeople(rig, { freshGuestB: false }); // the host only: guest B stays new for the persona journey
  const studio = await hostBrowser(browser, rig, people.host);
  const page = studio.page;
  try {
    await page.goto('/skins');
    const filter = page.getByRole('group', { name: 'Filter skins' });
    const cards = page.getByTestId('skin-card');
    await expect(cards.first()).toBeVisible();
    const counts: Record<string, string[]> = {};
    for (const value of ['All', 'Unlocked', 'Locked']) {
      await filter.getByRole('button', { name: value, exact: true }).click();
      await expect(filter.getByRole('button', { name: value, exact: true })).toHaveAttribute('aria-pressed', 'true');
      counts[value] = await cards.evaluateAll((list) => list.map((c) => `${c.getAttribute('data-skin-id')}:${c.getAttribute('data-locked')}`));
    }
    testInfo.annotations.push({ type: 'Blue Seal family cards', description: JSON.stringify(counts) });
    expect(counts.Unlocked.length).toBeGreaterThan(0);
    expect(counts.Unlocked.every((c) => c.endsWith(':false'))).toBe(true);
    expect(counts.Locked.every((c) => c.endsWith(':true'))).toBe(true);
    expect(counts.Unlocked.length + counts.Locked.length).toBe(counts.All.length);
  } finally {
    await studio.context.close();
  }
});
