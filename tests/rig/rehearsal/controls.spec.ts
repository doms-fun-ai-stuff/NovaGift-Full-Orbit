import { expect, test } from '@playwright/test';
import { StudioApi } from '../support/api';
import { hostBrowser } from '../support/browser';
import { loadRig } from '../support/rig';
import { createQrEventPaced, preparePeople } from '../support/rehearsal-kit';

/**
 * Every control a host can press on a QR event's Studio page, pressed once:
 * each must do something a person can see (a download, a request, a change on
 * the page). "Generate More" asks in the app's own dialog: no control opens a
 * dialog of the browser (alert, confirm, prompt), and one that did would be recorded.
 */
test('QR event page: every control does something, and none opens a dialog of the browser', async ({ browser }, testInfo) => {
  const rig = loadRig();
  const people = await preparePeople(rig, { freshGuestB: false });
  const api = await StudioApi.signIn(rig, people.host);
  const { projectId } = await createQrEventPaced(api, { name: `Controls Night ${Date.now().toString(36)}`, poolSize: 1, amountXlm: 1, startsInMs: -60_000, endsInMs: 60 * 60_000 });
  const studio = await hostBrowser(browser, rig, people.host);
  const page = studio.page;
  const dialogs: string[] = [];
  page.on('dialog', async (d) => {
    dialogs.push(`${d.type()}: ${d.message().slice(0, 120)}`);
    await d.accept();
  });
  const outcome: Record<string, string> = {};
  const download = async (name: string, press: () => Promise<void>) => {
    const got = page.waitForEvent('download', { timeout: 8000 }).then(() => 'downloads a file').catch(() => '');
    await press();
    outcome[name] = (await got) || 'NOTHING HAPPENED';
  };
  try {
    await page.goto(`/studio/projects/${projectId}`);
    await expect(page.getByTestId('ticket-row')).toHaveCount(1);

    const refetch = page.waitForRequest((r) => r.url().includes(`/api/qr/projects/${projectId}`), { timeout: 5000 }).then(() => 'refetches the project').catch(() => 'NOTHING HAPPENED');
    await page.getByRole('button', { name: 'Refresh' }).click();
    outcome.Refresh = await refetch;
    const auto = page.getByRole('checkbox', { name: /Keep checking the event/ });
    await auto.check();
    outcome['Keep checking (30s)'] = (await auto.isChecked()) ? 'toggles on' : 'NOTHING HAPPENED';
    await auto.uncheck();
    await page.locator('a[href="#payouts"]').first().click();
    outcome['#payouts link'] = page.url().endsWith('#payouts') ? 'jumps to the payouts list' : 'NOTHING HAPPENED';
    await download('Download all PNGs', () => page.getByTestId('qr-download-all').click());
    await download('ticket PNG', () => page.getByTestId('qr-download-png').first().click());
    await download('Export CSV', () => page.getByRole('button', { name: 'Export CSV' }).click());
    await download('poster Download PNG', () => page.getByRole('button', { name: 'Download PNG' }).click());
    await page.getByRole('button', { name: 'Generate More' }).click();
    await page.getByTestId('more-tickets-count').fill('2');
    await page.getByTestId('more-tickets-submit').click();
    await expect(page.getByTestId('ticket-row')).toHaveCount(3, { timeout: 10_000 }).then(() => (outcome['Generate More'] = 'adds 2 tickets (through a dialog of the app)')).catch(() => (outcome['Generate More'] = 'NOTHING HAPPENED'));
    const activate = page.getByTestId('activate-project');
    outcome['Activate (unfunded)'] = (await activate.isDisabled()) ? 'disabled until funded' : 'ENABLED while unfunded';
    // The invite form with no address: the page must say why nothing was sent.
    const invite = page.getByTestId('invite-send');
    if (await invite.isDisabled()) outcome['Send invite (empty)'] = 'disabled until an address is typed';
    else {
      await invite.click();
      const said = await page.getByRole('alert').allInnerTexts();
      const valid = await page.getByTestId('invite-email-input').evaluate((el) => (el as HTMLInputElement).validationMessage);
      outcome['Send invite (empty)'] = said.length ? `says: ${said.join(' / ').slice(0, 120)}` : valid ? `browser says: ${valid}` : 'NOTHING HAPPENED';
    }

    testInfo.annotations.push({ type: 'controls', description: JSON.stringify(outcome) });
    testInfo.annotations.push({ type: 'browser dialogs', description: dialogs.length ? JSON.stringify(dialogs) : 'none' });
    const dead = Object.entries(outcome).filter(([, o]) => o === 'NOTHING HAPPENED' || o.startsWith('ENABLED')).map(([k]) => k);
    expect(dead, 'controls that look active but do nothing').toEqual([]);
    expect(dialogs, 'dialogs of the browser').toEqual([]);
  } finally {
    await studio.context.close();
  }
});
