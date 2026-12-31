import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi, guest, type Funding } from './support/api';
import { confirmedOnPage, expectCounters, guestBrowser, hostBrowser, xlmText } from './support/browser';
import { prepareCast } from './support/cast';
import { moveClockPast, resetClock } from './support/clock';
import { STANDARD_EVIDENCE_PATH, evidenceTx, writeTestnetEvidence } from './support/evidence';
import { balance, expectArrived, expectOnLedger, waitForTransaction, xlm } from './support/ledger';
import { listMail, waitForOneMail } from './support/mail';
import { gotoClaim, reloadClaim } from './support/claim-links';
import { loadRig } from './support/rig';
import { sectionWith, snap } from './support/screenshots';
import { createStandardInWizard } from './support/wizard';

/**
 * A STANDARD project end to end: the host lists three recipients (two from a
 * pasted CSV, one by hand), funds their 9 XLM, sends emailed gifts with a short
 * expiry; two recipients claim from their real emailed links, the third gift
 * expires, and the host takes the unspent 3 XLM back. Sim uses the test clock to
 * pass the expiry; Testnet waits for it in real time.
 */

const MINUTE = 60_000;
const HASH = /^[0-9a-f]{64}$/;
/** Sim: long, then the test clock jumps past it. Testnet: long enough for two real claims, of which one may take 150 s to be confirmed. */
const EXPIRY_MINUTES = { sim: 30, testnet: 5 } as const;

/** Every stroop funded is paid, reserved, available, excess or refunded. */
function expectBalanced(f: Funding) {
  const parts = BigInt(f.paidAtomic) + BigInt(f.reservedAtomic) + BigInt(f.availableAtomic) + BigInt(f.excessAtomic) + BigInt(f.refundedAtomic);
  expect(parts).toBe(BigInt(f.fundedAtomic));
}

/** The sample CSV, with each address made unique to this run so the inbox holds only this run's mail. */
function sampleCsv(run: string): { csv: string; emails: string[] } {
  const csv = readFileSync(resolve('samples/standard-3.csv'), 'utf8').replace(/@example\.test/g, `+${run}@example.test`);
  const emails = csv.trim().split('\n').slice(1).map((line) => line.split(',')[1]);
  return { csv, emails };
}

const passToken = (link: string) => new URL(link).pathname.split('/').pop()!;

async function claimGift(page: Page, link: string, wallet: string) {
  await gotoClaim(page, link);
  await expect(page.getByTestId('claim-amount')).toHaveText(xlmText(3));
  await page.getByTestId('wallet-address-input').fill(wallet);
  await page.getByTestId('claim-confirm').click();
  await expect(page.getByTestId('claim-success')).toBeVisible();
  await confirmedOnPage(page);
  await reloadClaim(page); // a refresh shows the receipt, not an error
  await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
  await expect(page.getByTestId('claim-error')).toHaveCount(0);
}

const rowStatuses = (page: Page) => page.getByTestId('recipient-row').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-status')).sort());
/** The recipients' statuses, waited for (the table renders after the page's data loads). */
const expectStatuses = (page: Page, statuses: string[], timeout?: number) => expect.poll(() => rowStatuses(page), { timeout }).toEqual(statuses);

test('Standard gifts: recipients, fund, send, claim, expire, refund', async ({ browser }) => {
  const rig = loadRig();
  const testnet = rig.mode === 'testnet';
  test.setTimeout((testnet ? 20 : 8) * MINUTE);
  const run = Date.now().toString(36);
  const startedAt = new Date();
  // Guest B of the wallets file belongs to the Volunteer Night journey; this one pays a brand-new random account.
  const { host, guestA: existingAccount, thirdGuest } = await prepareCast(rig, { freshGuestB: false });
  const newAccount = Keypair.random().publicKey();
  const { csv, emails } = sampleCsv(run);
  const byHand = { name: 'Grace Hopper', email: `grace+${run}@example.test` };
  const inboxes = [emails[0], byHand.email, emails[1]]; // claims to an existing account, claims to a new one, never claims

  if (!testnet) resetClock(rig);
  const api = await StudioApi.signIn(rig, host);
  const studio = await hostBrowser(browser, rig, host);
  const hostPage = studio.page;
  let projectId = '';
  let distribution = '';
  let links: string[] = [];
  let expiresAt: Date | undefined;

  try {
    await test.step('1. the host lists three recipients and sees 9 XLM due', async () => {
      projectId = await createStandardInWizard(hostPage, { name: 'Thank-you gifts', budgetXlm: 9 });
      // The dialog is already open: two recipients by pasted CSV...
      await hostPage.getByTestId('recipients-mode-csv').click();
      await hostPage.getByTestId('csv-input').fill(csv);
      await expect(hostPage.getByTestId('csv-preview-row')).toHaveCount(2);
      await expect(hostPage.getByTestId('csv-row-error')).toHaveCount(0);
      await hostPage.getByTestId('recipients-submit').click();
      await expect(hostPage.getByTestId('recipient-row')).toHaveCount(2);
      // ...and one by hand.
      await hostPage.getByTestId('add-recipients').click();
      await hostPage.getByTestId('recipients-mode-manual').click();
      await hostPage.getByTestId('manual-name').fill(byHand.name);
      await hostPage.getByTestId('manual-email').fill(byHand.email);
      await hostPage.getByTestId('manual-amount').fill('3');
      await hostPage.getByTestId('manual-add').click();
      await hostPage.getByTestId('recipients-submit').click();
      await expect(hostPage.getByTestId('recipient-row')).toHaveCount(3);
      await expectStatuses(hostPage, ['draft', 'draft', 'draft']);
      await expect(hostPage.getByTestId('standard-total-due')).toHaveText(xlmText(9));
      // Drop the wizard's ?addRecipients=1, or every later reload would reopen the dialog over the page.
      await hostPage.goto(`/studio/projects/${projectId}`);
    });

    await test.step('2. sending waits for funding; the host funds 9 XLM with the wallet', async () => {
      await hostPage.getByTestId('standard-prepare-funding').click();
      await expect(hostPage.getByTestId('funding-status')).toHaveText(/Not funded/);
      await expect(hostPage.getByTestId('funding-amount-due')).toHaveText(xlmText(9));
      await expect(hostPage.getByTestId('standard-send')).toBeDisabled();
      const early = await api.sendGifts(projectId, EXPIRY_MINUTES[rig.mode]);
      expect([early.status, early.body.error]).toEqual([409, 'funding_required']);

      // The gifts' time starts when they are sent, after this payment: it has to be enough for both claims before anything is paid.
      expect(EXPIRY_MINUTES[rig.mode] * MINUTE, 'two claims need five minutes; raise EXPIRY_MINUTES before anything is paid').toBeGreaterThanOrEqual(5 * MINUTE);
      await hostPage.getByTestId('fund-with-wallet').click();
      await expect(hostPage.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 90_000 });
      await expectCounters(hostPage, { funded: 9, paid: 0, reserved: 0, available: 9, refunded: 0 });
      const funding = await api.funding(projectId);
      ({ destination: distribution } = funding.deposit!);
      expect(funding.deposits.map((d) => d.amountAtomic)).toEqual([String(xlm(9))]);
      const [deposit] = funding.deposits;
      await expectOnLedger(rig, deposit.txHash, { type: 'payment', source: host.publicKey(), destination: distribution, amount: xlm(9), memo: funding.deposit!.memo });
    });

    await test.step('3. sending emails three gifts with three distinct links', async () => {
      const sentAt = new Date();
      await hostPage.getByTestId('standard-expiry-minutes').fill(String(EXPIRY_MINUTES[rig.mode]));
      await hostPage.getByTestId('standard-send').click();
      await expectStatuses(hostPage, ['issued', 'issued', 'issued']);
      links = [];
      for (const to of inboxes) {
        const mail = await waitForOneMail(rig, { to, since: sentAt });
        links.push(mail.links.find((l) => l.includes('/claim-pass/'))!);
      }
      expect(links.every(Boolean)).toBe(true);
      expect(new Set(links).size).toBe(3);
      expect(await api.funding(projectId)).toMatchObject({ reservedAtomic: String(xlm(9)), availableAtomic: '0' });
      await snap(rig, hostPage, 'standard-project');
    });

    await test.step('4. two recipients claim from their emails, exactly 3 XLM each, once', async () => {
      const existingBefore = await balance(rig, existingAccount);
      const ends = Math.min(...(await api.recipients(projectId)).map((r) => Date.parse(r.pass!.expiresAt)));
      const stillOpen = (who: string) => expect(ends - Date.now(), `${who} needs the gifts still open; raise EXPIRY_MINUTES if the network is slow`).toBeGreaterThan(20_000);
      stillOpen('the first claim');
      const desk = await guestBrowser(browser, rig);
      await claimGift(desk.page, links[0], existingAccount);
      await desk.context.close();
      stillOpen('the second claim');
      const phone = await guestBrowser(browser, rig, true);
      await claimGift(phone.page, links[1], newAccount);
      await phone.context.close();

      await expectArrived(rig, existingAccount, existingBefore! + xlm(3));
      await expectArrived(rig, newAccount, xlm(3));
      const replay = await guest.redeemPass(rig, passToken(links[0]), thirdGuest);
      expect([replay.status, replay.body.error]).toEqual([400, 'already_redeemed']);
      expect(await balance(rig, thirdGuest)).toBeNull();

      await hostPage.reload();
      await expectStatuses(hostPage, ['issued', 'opened', 'opened']);
      await expectCounters(hostPage, { funded: 9, paid: 6, reserved: 3, available: 0, refunded: 0 });
    });

    await test.step('5. the third gift expires and its 3 XLM become available again', async () => {
      [expiresAt] = (await api.recipients(projectId)).filter((r) => r.pass).map((r) => new Date(r.pass!.expiresAt));
      // Sim jumps past the expiry with the test clock; Testnet waits for it in real time.
      if (!testnet) moveClockPast(rig, expiresAt);
      const waitMs = Math.max(0, expiresAt.getTime() - Date.now()) + 90_000;
      await expect
        .poll(async () => {
          await hostPage.reload();
          await hostPage.getByTestId('recipient-row').first().waitFor();
          return rowStatuses(hostPage);
        }, { timeout: waitMs, intervals: [3000] })
        .toEqual(['expired', 'opened', 'opened']);
      await expectCounters(hostPage, { funded: 9, paid: 6, reserved: 0, available: 3, refunded: 0 });
    });

    await test.step('6. the host takes back the unspent 3 XLM, once', async () => {
      const hostBefore = await balance(rig, host.publicKey());
      await hostPage.getByTestId('refund-unspent').click();
      await hostPage.getByTestId('refund-confirm').click();
      await confirmedOnPage(hostPage, 'refund-status');
      await expectArrived(rig, host.publicKey(), hostBefore! + xlm(3));
      const again = await api.refund(projectId);
      expect([again.status, again.body.error]).toEqual([409, 'nothing_to_refund']);
      await hostPage.reload();
      await expect(hostPage.getByTestId('refund-unspent')).toHaveCount(0);
      await expectCounters(hostPage, { funded: 9, paid: 6, reserved: 0, available: 0, refunded: 3 });
    });

    await test.step('final: two gifts paid, one refund, every transaction on the ledger', async () => {
      const payouts = await api.payouts(projectId);
      const gifts = payouts.filter((p) => p.kind === 'GIFT');
      const refunds = payouts.filter((p) => p.kind === 'REFUND');
      expect([gifts.length, refunds.length, payouts.length]).toEqual([2, 1, 3]);
      expect(payouts.every((p) => p.status === 'confirmed' && HASH.test(p.txHash ?? '') && p.amountAtomic === String(xlm(3)))).toBe(true);
      const hashTo = (destination: string) => payouts.find((p) => p.destination === destination)!.txHash!;
      const toExisting = await expectOnLedger(rig, hashTo(existingAccount), { type: 'payment', source: distribution, destination: existingAccount, amount: xlm(3) });
      const toNew = await expectOnLedger(rig, hashTo(newAccount), { type: 'create_account', source: distribution, destination: newAccount, amount: xlm(3) });
      const refund = await expectOnLedger(rig, refunds[0].txHash!, { type: 'payment', source: distribution, destination: host.publicKey(), amount: xlm(3) });

      const funding = await api.funding(projectId);
      expect([funding.fundedAtomic, funding.paidAtomic, funding.reservedAtomic, funding.availableAtomic, funding.refundedAtomic]).toEqual([
        String(xlm(9)), String(xlm(6)), '0', '0', String(xlm(3)),
      ]);
      expectBalanced(funding);
      // The gift's own email for each, and a receipt for each of the two that were paid. The third was never collected.
      await expect.poll(async () => Promise.all(inboxes.map(async (to) => (await listMail(rig, { to })).length)), { timeout: 30_000 }).toEqual([2, 2, 1]);
      for (const to of inboxes.slice(0, 2)) expect(await listMail(rig, { to, subject: /^Receipt: your gift/ })).toHaveLength(1);
      await snap(rig, sectionWith(hostPage, 'studio-refunded'), 'standard-final-counters');

      if (!testnet) return;
      const finishedAt = new Date();
      const deposits = await Promise.all(funding.deposits.map((d) => waitForTransaction(rig, d.txHash)));
      writeTestnetEvidence({
        mode: 'testnet',
        journey: 'standard-gifts',
        network: rig.networkPassphrase,
        horizon: rig.horizon,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        durationSeconds: Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000),
        project: { name: 'Thank-you gifts', recipients: 3, giftXlm: 3, expiresAt: expiresAt?.toISOString(), expiryMinutes: EXPIRY_MINUTES.testnet },
        accounts: { host: host.publicKey(), distribution, existingAccount, newAccount },
        deposits: deposits.map((tx) => evidenceTx('Fund with wallet', tx)),
        payouts: [evidenceTx('recipient 1, existing account', toExisting), evidenceTx('recipient 2, account created by the payout', toNew)],
        refund: evidenceTx('unspent 3 XLM of the expired gift, back to the host', refund),
      }, STANDARD_EVIDENCE_PATH);
    });
  } finally {
    if (!testnet) resetClock(rig);
    await studio.context.close();
  }
});
