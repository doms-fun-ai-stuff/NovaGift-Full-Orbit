import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from '../support/api';
import { expectCounters, guestBrowser, hostBrowser, xlmText } from '../support/browser';
import { pressToCreate } from '../support/creations';
import { balance, expectOnLedger, xlm } from '../support/ledger';
import { listMail, waitForOneMail } from '../support/mail';
import { loadRig } from '../support/rig';
import { gotoClaim, preparePeople, recordDialogs } from '../support/rehearsal-kit';

/**
 * Gap row 7, Standard gifts with the shipped sample: samples/demo-recipients.csv
 * (four recipients at 25 XLM) in a project whose budget is 12,312 XLM. The lead
 * expected a cap, 100 XLM due and 12,212 unused, accurate defaults, Add Now,
 * approvals, scheduling and delivery; what the screens offer today is recorded
 * where it differs, never forced. Offline only.
 *
 * It carries two short steps of others as well, for the project they need is here: C-27 (the transfer details of the
 * funding panel) in step 3, and F-7 (an address changed just before the send, also while the host visits another
 * project) before step 4.
 */

const BUDGET = 12_312;
const RECEIPT_TIMEOUT = 90_000;

test('Standard gifts: the four sample recipients at 25 XLM against a 12,312 XLM budget', async ({ browser }, testInfo) => {
  test.skip(loadRig().mode !== 'sim', 'row 7 is offline only (100 XLM would exceed the live run\'s 40 XLM limit)');
  test.setTimeout(8 * 60_000);
  const rig = loadRig();
  const run = Date.now().toString(36);
  const people = await preparePeople(rig, { freshGuestB: false });
  const api = await StudioApi.signIn(rig, people.host);
  const studio = await hostBrowser(browser, rig, people.host);
  const page = studio.page;
  const dialogs: Array<{ type: string; message: string }> = [];
  recordDialogs(page, dialogs);
  const note = (type: string, description: string) => testInfo.annotations.push({ type, description });
  const csv = readFileSync(resolve('samples/demo-recipients.csv'), 'utf8').replace(/@example\.test/g, `+${run}@example.test`);
  const emails = csv.trim().split('\n').slice(1).map((line) => line.split(',')[1]);
  let projectId = '';
  /** Addresses that stood in a recipient's row, or in its editor, and must get nothing. */
  const notSentTo: string[] = [];

  try {
    await test.step('1. Add Now opens the recipients dialog; the sample previews four valid rows', async () => {
      // The wizard as a host meets it (support/wizard.ts createStandardInWizard, with what each step asks recorded).
      const fields = async (step: string) => {
        const modal = page.getByTestId('new-project-modal');
        const texts = await modal.locator('label, h3, h4').allInnerTexts();
        note(`standard wizard ${step}`, texts.map((l) => l.trim().replace(/\s+/g, ' ')).filter(Boolean).join(' | ').slice(0, 600));
      };
      await page.goto('/studio/projects');
      await page.getByTestId('wizard-open').first().click();
      await page.getByTestId('wizard-kind-standard').click();
      await page.getByTestId('wizard-name').fill(`Sample gifts ${run}`);
      await page.getByTestId('wizard-budget').fill(String(BUDGET));
      await fields('step 1');
      await page.getByTestId('wizard-next').click();
      await fields('step 2');
      await page.getByRole('heading', { name: 'Add Now' }).click();
      await pressToCreate(page, () => page.getByTestId('wizard-submit').click());
      await page.waitForURL(/\/studio\/projects\/[^/?#]+\?addRecipients=1/);
      projectId = new URL(page.url()).pathname.split('/').pop()!;
      await page.getByTestId('recipients-mode-csv').click();
      await page.getByTestId('csv-input').fill(csv);
      await expect(page.getByTestId('csv-preview-row')).toHaveCount(4);
      await expect(page.getByTestId('csv-row-error')).toHaveCount(0);
      await page.getByTestId('recipients-submit').click();
      await expect(page.getByTestId('recipient-row')).toHaveCount(4);
      await expect(page.getByTestId('standard-total-due')).toHaveText(xlmText(100));
      await page.goto(`/studio/projects/${projectId}`);
    });

    await test.step('2. the budget against what is due: the screens show 100 XLM due; record whether 12,212 unused appears', async () => {
      const body = (await page.locator('main').first().innerText()).replace(/\s+/g, ' ');
      const shows = { budget12312: /12,?312/.test(body), unused12212: /12,?212/.test(body), capWord: /\bcap\b/i.test(body) };
      note('budget display', JSON.stringify(shows));
      // The contacts picker shows what is left of the budget; it is for all of them, so no contact is offered it as an amount.
      await page.getByTestId('add-recipients').click();
      await page.getByTestId('recipients-mode-contacts').click();
      const left = await page.getByTestId('contacts-sum').innerText().catch(() => 'no line about the budget');
      note('what is left of the budget for the next recipients', left);
      expect(left, 'the unused budget, 12,312 - 100').toBe(`Left of the budget: ${BUDGET - 100} XLM.`);
      await expect(page.getByTestId('contacts-amount')).toHaveValue('');
      await page.keyboard.press('Escape');
      await page.goto(`/studio/projects/${projectId}`);
    });

    await test.step('3. prepare and fund exactly 100 XLM with the wallet', async () => {
      await page.getByTestId('standard-prepare-funding').click();
      await expect(page.getByTestId('funding-amount-due')).toHaveText(xlmText(100));
      await expect(page.getByTestId('standard-send')).toBeDisabled();
      // Until the end of C-27 the payment reaches the ledger, and NovaGift does not hear of it.
      let heard = false;
      const recording = `**/api/qr/projects/${projectId}/deposits`;
      await page.route(recording, (route) => (heard ? route.continue() : route.abort()));
      await test.step('C-27. the one wallet a transfer must come from is named above the fields to copy; with a payment approved here on its way, there is nothing to copy', async () => {
        const source = page.getByTestId('funding-source');
        const copy = page.getByRole('button', { name: /^Copy (destination|memo|amount due)$/ });
        await expect(source).toContainText("Only pay from this project's own wallet");
        expect((await source.innerText()).match(/G[A-Z2-7]{55}/g), 'one wallet, in full').toEqual([people.host.publicKey()]);
        await expect(copy).toHaveCount(3);
        const under = async (locator: Locator) => (await locator.boundingBox())!;
        const named = await under(source);
        for (const field of await copy.all()) expect((await under(field)).y, 'the wallet is named above each field').toBeGreaterThanOrEqual(named.y + named.height);

        await page.getByTestId('fund-with-wallet').click();
        await expect(page.getByTestId('funding-pending')).toBeVisible({ timeout: 60_000 });
        await expect(page.getByTestId('deposit-check-again')).toBeEnabled({ timeout: 60_000 });
        await expect(page.getByTestId('fund-with-wallet')).toBeDisabled();
        // Read in one look: while the page checks, it hides the details for that moment in any case.
        const panel = page.getByTestId('funding-network').locator('xpath=ancestor::section[1]');
        const offered = () => panel.evaluate((card) => ({
          says: /A payment may already be on the way\. Choose Check again before making any transfer\./.test(card.textContent ?? ''),
          details: [...card.querySelectorAll('[data-testid]')].map((el) => el.getAttribute('data-testid')).filter((id) => /^funding-(source|destination|memo)$/.test(id!)),
          copies: [...card.querySelectorAll('button')].map((button) => button.getAttribute('aria-label') ?? '').filter((name) => name.startsWith('Copy')),
        }));
        await expect.poll(offered).toEqual({ says: true, details: [], copies: [] });
        heard = true; // the page keeps checking by itself, as it says
      });
      await expect(page.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 90_000 });
      await expectCounters(page, { funded: 100, paid: 0, reserved: 0, available: 100, refunded: 0 });
      const funding = await api.funding(projectId);
      expect([funding.fundedAtomic, funding.requiredAtomic, funding.excessAtomic]).toEqual([String(xlm(100)), String(xlm(100)), '0']);
      await expectOnLedger(rig, funding.deposits[0].txHash, { type: 'payment', source: people.host.publicKey(), destination: funding.deposit!.destination, amount: xlm(100), memo: funding.deposit!.memo });
    });

    await test.step('F-7. an address changed just before the send: Send waits for Save or Cancel, and then for the list that shows the change', async () => {
      const send = page.getByTestId('standard-send');
      const rows = page.getByTestId('recipient-row');
      const editor = rows.filter({ has: page.getByRole('textbox', { name: 'Email' }) });
      const why = page.getByText('Save or cancel the change to the recipient before sending.', { exact: true });
      const sends: string[] = [];
      page.on('request', (request) => { if (request.url().endsWith('/standard/send')) sends.push(request.method()); });
      /** Opens the row of `from`, types `to`, and presses Send all the same. */
      const change = async (from: string, to: string) => {
        await expect(send).toBeEnabled();
        await rows.filter({ hasText: from }).getByRole('button', { name: 'Edit' }).click();
        await editor.getByRole('textbox', { name: 'Email' }).fill(to);
        await expect(why).toBeVisible();
        await expect(send).toBeDisabled();
        await send.click({ force: true });
      };

      const [before, kept] = emails;
      const after = before.replace('@', '.new@');
      await change(before, after);
      // The list is not read again until this lets it be.
      const list = `**/api/qr/projects/${projectId}`;
      let letRead = () => {};
      const mayRead = new Promise<void>((done) => (letRead = done));
      await page.route(list, async (route) => { await mayRead; await route.continue(); });
      await editor.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.getByText('Sending waits until the changed list of recipients has been read again.')).toBeVisible();
      await expect(rows.filter({ hasText: before }), 'the list still shows the old address').toHaveCount(1);
      await expect(send).toBeDisabled();
      await send.click({ force: true });
      letRead();
      await expect(rows.getByText(after, { exact: true })).toBeVisible();
      await expect(send).toBeEnabled();
      await page.unroute(list);

      const typed = kept.replace('@', '.typed@');
      await change(kept, typed);
      await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(why).toHaveCount(0);
      await expect(rows.getByText(kept, { exact: true })).toBeVisible();
      await expect(send).toBeEnabled();
      expect(sends, 'no press before this one sent anything').toEqual([]);
      emails[0] = after;
      notSentTo.push(before, typed);

      await test.step('F-7. the save still on its way while the host visits another project: Send waits on return, and goes to the new address', async () => {
        const other = await api.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: `Choir ${run}`, assetCode: 'XLM', budget: '3' });
        expect(other.status).toBeLessThan(300);
        const old = emails[2];
        const corrected = old.replace('@', '.corrected@');
        const recipient = '**/api/recipients/*';
        let letSave = () => {};
        const maySave = new Promise<void>((done) => (letSave = done));
        await page.route(recipient, async (route) => { await maySave; await route.continue(); });
        await change(old, corrected);
        const asked = page.waitForRequest((request) => request.method() === 'PATCH');
        await editor.getByRole('button', { name: 'Save', exact: true }).click();
        await asked;

        // Inside the app, as a host goes: a page load would start from the server's own list.
        await page.locator('main').getByRole('button', { name: 'Projects', exact: true }).click();
        await page.getByRole('row', { name: `Open project Choir ${run}` }).click();
        await expect(page.getByRole('heading', { level: 1, name: `Choir ${run}` })).toBeVisible();
        await page.goBack();
        await page.goBack();
        await expect(page.getByRole('heading', { level: 1, name: `Sample gifts ${run}` })).toBeVisible();
        await expect(rows.getByText(old, { exact: true }), 'the save has not reached NovaGift').toBeVisible();
        await expect(page.getByText('Sending waits until the changed list of recipients has been read again.')).toBeVisible();
        await expect(send).toBeDisabled();
        await send.click({ force: true });
        expect(sends, 'nothing went to the old address').toEqual([]);
        emails[2] = corrected;
        notSentTo.push(old);
        letSave(); // step 4 presses Send as soon as it can be pressed
      });
    });

    await test.step('4. send: no approval or scheduling step exists; four emails with four distinct links; one recipient claims 25 XLM', async () => {
      const controls = await page.locator('section').filter({ hasText: 'SEND GIFTS' }).locator('button, select, input').evaluateAll((els) =>
        els.map((e) => `${e.tagName.toLowerCase()}:${(e.getAttribute('data-testid') ?? e.textContent ?? '').trim().slice(0, 30)}`),
      );
      note('send step controls', controls.join(' | '));
      const since = new Date();
      await page.getByTestId('standard-expiry-minutes').fill('30');
      await page.getByTestId('standard-send').click();
      await expect.poll(() => page.getByTestId('recipient-row').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-status')))).toEqual(['issued', 'issued', 'issued', 'issued']);
      const links: string[] = [];
      for (const to of emails) links.push((await waitForOneMail(rig, { to, since })).links.find((l) => l.includes('/claim-pass/')) ?? '');
      expect(links.every(Boolean) && new Set(links).size === 4, 'four distinct gift links').toBe(true);
      // F-7: the record names the addresses saved and the address kept, and the inbox has nothing for the others.
      expect((await api.recipients(projectId)).map((r) => r.email).sort()).toEqual([...emails].sort());
      for (const to of notSentTo) expect(await listMail(rig, { to }), 'no mail to an address that was changed or never saved').toEqual([]);
      expect(await api.funding(projectId)).toMatchObject({ reservedAtomic: String(xlm(100)), availableAtomic: '0' });

      // The sample's wallet column is not where the gift goes: the recipient chooses the address on the claim page.
      const wallet = Keypair.random().publicKey();
      const guest = await guestBrowser(browser, rig, true);
      await gotoClaim(guest.page, links[0]);
      await expect(guest.page.getByTestId('claim-amount')).toHaveText(xlmText(25));
      await guest.page.getByTestId('wallet-address-input').fill(wallet);
      await guest.page.getByTestId('claim-confirm').click();
      await expect(guest.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
      await guest.context.close();
      await expect.poll(() => balance(rig, wallet), { timeout: RECEIPT_TIMEOUT }).toBe(xlm(25));
      await page.reload();
      await expectCounters(page, { funded: 100, paid: 25, reserved: 75, available: 0, refunded: 0 });
    });

    await test.step('5. buttons on the page do something when pressed (Export CSV, Refresh, Payouts)', async () => {
      const outcomes: Record<string, string> = {};
      const [csvDownload] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }).catch(() => null), page.getByRole('button', { name: 'Export CSV' }).click()]);
      outcomes['Export CSV'] = csvDownload ? 'downloads a file' : 'NOTHING HAPPENED';
      const refresh = page.waitForRequest((r) => r.url().includes(`/api/qr/projects/${projectId}`), { timeout: 5000 }).then(() => 'refetches the project').catch(() => 'NOTHING HAPPENED');
      await page.getByRole('button', { name: 'Refresh' }).click();
      outcomes.Refresh = await refresh;
      await page.getByRole('link', { name: 'Payouts' }).click();
      outcomes.Payouts = page.url().endsWith('#payouts') ? 'jumps to the payouts list' : 'NOTHING HAPPENED';
      note('buttons', JSON.stringify(outcomes));
      note('browser dialogs', dialogs.length ? JSON.stringify(dialogs) : 'none');
      expect(Object.values(outcomes).filter((o) => o === 'NOTHING HAPPENED')).toEqual([]);
      expect(dialogs).toEqual([]);
    });
  } finally {
    await studio.context.close();
  }
});
