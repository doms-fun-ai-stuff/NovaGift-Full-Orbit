import { expect, test, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi, guest } from './support/api';
import { confirmedOnPage, expectCounters, guestBrowser, hostBrowser, xlmText } from './support/browser';
import { prepareCast } from './support/cast';
import { moveClockPast, resetClock } from './support/clock';
import { pressToCreate } from './support/creations';
import { FRONT_DOOR_EVIDENCE_PATH, evidenceTx, writeTestnetEvidence } from './support/evidence';
import { balance, expectArrived, expectOnLedger, expectSpent, waitForTransaction, xlm, type LedgerTx } from './support/ledger';
import { listMail, waitForOneMail } from './support/mail';
import { gotoClaim, reloadClaim } from './support/claim-links';
import { loadRig } from './support/rig';
import { snap } from './support/screenshots';

/**
 * The front door: from the welcome page at / a sender opens Create, writes a gift
 * (amount, recipient email, their name, a note), picks a design and presses Send gift. That makes a
 * one-recipient STANDARD project, takes one wallet payment and emails the gift.
 * The recipient's link shows the design and the note, then the address step.
 * Also: a second gift left unclaimed past its expiry is taken back (sim: the
 * test clock passes the expiry; the front door's shortest expiry is one hour,
 * so Testnet skips that part), a locked design cannot be sent, and a double
 * click or a reload mid-flow makes exactly one project and one payment.
 */

const SENT_TIMEOUT = 120_000;
const HASH = /^[0-9a-f]{64}$/;
/** Network fees the sender's one payment may cost on top of the gift (one base fee is 0.00001 XLM). */
const MAX_FEES = 10_000n;
/** A design no new sender has unlocked (1000 Aura Points), saved as this browser's default. */
const LOCKED_DESIGN = { skin: 'obsidian', version: 1, assetVersion: 1, celebration: 'starlight', reveal: 'unfold' };

/** The front door as a visitor goes through it, / and then Create, with the sender's wallet connected (the dev wallet holds the host key). */
async function openFrontDoor(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Open a little joy.', exact: true, level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Create a gift', exact: true }).click();
  await expect(page).toHaveURL('/create');
  const connect = page.getByTestId('gift-connect');
  const send = page.getByTestId('gift-send');
  const another = page.getByRole('button', { name: 'Send another gift' });
  await expect(connect.or(send).or(another)).toBeVisible();
  if (await another.isVisible()) await another.click(); // the last gift's summary: start a new one
  if (await connect.isVisible()) await connect.click();
  await expect(send).toBeVisible();
}

async function fillGift(page: Page, gift: { amount: string; email: string; senderName: string; note?: string; expiryMinutes?: number }) {
  await page.getByTestId('gift-amount').fill(gift.amount);
  await page.getByTestId('gift-email').fill(gift.email);
  await page.getByTestId('gift-sender-name').fill(gift.senderName);
  await page.getByTestId('gift-note').fill(gift.note ?? '');
  if (gift.expiryMinutes) await page.getByLabel('Link expires in').selectOption(String(gift.expiryMinutes));
}

/** Picks an unlocked design other than the one shown; returns its value and the name the recipient sees. */
async function chooseOtherFreeDesign(page: Page): Promise<{ value: string; name: string }> {
  const select = page.getByRole('combobox', { name: 'Skin' });
  const current = await select.inputValue();
  const options = await select.locator('option:not([disabled])').evaluateAll((list) =>
    list.map((o) => ({ value: (o as HTMLOptionElement).value, name: (o.textContent ?? '').replace('★', '').trim() })),
  );
  const pick = options.find((o) => o.value !== current);
  expect(pick, 'an unlocked design other than the default').toBeTruthy();
  await select.selectOption(pick!.value);
  return pick!;
}

/**
 * After a reload in the middle of sending, drive the gift to "sent" the way a
 * person would: continue, re-check a payment that may be on its way, or pay
 * when the page asks for a payment. Whatever this clicks, the test then
 * asserts there is exactly one project and one payment.
 */
async function finishAfterReload(page: Page): Promise<string[]> {
  const clicked: string[] = [];
  const sent = page.getByTestId('gift-sent');
  const deadline = Date.now() + SENT_TIMEOUT;
  while (!(await sent.isVisible())) {
    if (Date.now() > deadline) throw new Error('the gift did not reach "sent" after the reload');
    for (const target of [page.getByTestId('gift-continue'), page.getByTestId('gift-pay-check'), page.getByTestId('gift-pay')]) {
      if ((await target.isVisible()) && (await target.isEnabled())) {
        // Check again can vanish at any moment (the automatic check recorded the payment): never wait on it.
        clicked.push((await target.innerText({ timeout: 2_000 }).catch(() => '')).trim());
        await target.click({ timeout: 5_000 }).catch(() => {});
        break;
      }
    }
    await page.waitForTimeout(1500);
  }
  return clicked;
}

const giftProjects = async (api: StudioApi, email: string) => (await api.projects()).filter((p) => p.name === `Gift for ${email}`);
const tokenOf = (link: string) => new URL(link).pathname.split('/').pop()!;

test('Front door: send a gift with a design and a note; it is claimed, another expires and is taken back', async ({ browser }) => {
  const rig = loadRig();
  const testnet = rig.mode === 'testnet';
  test.setTimeout((testnet ? 12 : 6) * 60_000);
  const run = Date.now().toString(36);
  const startedAt = new Date();
  const { host } = await prepareCast(rig, { freshGuestB: false });
  const api = await StudioApi.signIn(rig, host);
  const sender = await hostBrowser(browser, rig, host);
  const page = sender.page;
  const senderName = 'Jules';
  const note = `Thank you for the garden, ${run}!`;
  const first = { amount: '5', email: `friend+${run}@inbox.test`, senderName, note };
  const second = { amount: '3', email: `later+${run}@inbox.test`, senderName, note: 'For when you are back.', expiryMinutes: 60 };
  const newAccount = Keypair.random().publicKey();
  let firstProject = '';
  let firstLink = '';
  let firstDesign = { value: '', name: '' };
  let secondProject = '';
  let distribution = '';
  const deposits: LedgerTx[] = [];
  let payoutTx: LedgerTx | undefined;
  if (!testnet) resetClock(rig);

  try {
    await test.step('1. the sender writes a 5 XLM gift with another free design and a note, and double-clicks Send', async () => {
      const before = await balance(rig, host.publicKey());
      await openFrontDoor(page);
      // Below the minimum that opens a brand-new wallet (read from the public settings) the form warns.
      const settings = await guest.settings(rig);
      expect(settings.status).toBe(200);
      const newWalletMin = BigInt(settings.body.newWalletMinAtomic);
      expect(xlm(5) >= newWalletMin, 'the 5 XLM gift can open a new wallet').toBe(true);
      if (newWalletMin > xlm(1)) {
        await page.getByTestId('gift-amount').fill(String(Number(newWalletMin - xlm(1)) / 1e7));
        await expect(page.getByTestId('gift-min-warning')).toBeVisible();
      }
      await fillGift(page, first);
      await expect(page.getByTestId('gift-min-warning')).toHaveCount(0);
      const design = await chooseOtherFreeDesign(page);
      await expect(page.getByTestId('gift-lock-reason')).toHaveCount(0);
      await snap(rig, page, 'front-door-form');
      const since = new Date();
      await pressToCreate(page, () => page.getByTestId('gift-send').dblclick());
      await expect(page.getByTestId('gift-sent')).toBeVisible({ timeout: SENT_TIMEOUT });
      await expect(page.getByTestId('gift-error')).toHaveCount(0);
      const href = (await page.getByTestId('gift-studio-link').getAttribute('href')) ?? '';
      firstProject = href.split('/').pop() ?? '';

      // Exactly one project and one payment, whatever the double click did.
      const projects = await giftProjects(api, first.email);
      expect(projects.map((p) => [p.id, p.kind])).toEqual([[firstProject, 'STANDARD']]);
      const funding = await api.funding(firstProject);
      expect(funding.deposits).toHaveLength(1);
      expect([funding.fundedAtomic, funding.excessAtomic]).toEqual([String(xlm(5)), '0']);
      const deposit = await waitForTransaction(rig, funding.deposits[0].txHash);
      expect([deposit.successful, deposit.source, deposit.operations[0].amount]).toEqual([true, host.publicKey(), xlm(5)]);
      distribution = deposit.operations[0].destination;
      deposits.push(deposit);
      const spent = await expectSpent(rig, host.publicKey(), before!, xlm(5));
      expect(spent >= xlm(5) && spent <= xlm(5) + MAX_FEES, `the sender paid 5 XLM once (spent ${spent} stroops)`).toBe(true);

      // The email names the sender and carries the personal link.
      const mail = await waitForOneMail(rig, { to: first.email, subject: new RegExp(`^${senderName} sent you a gift$`), since });
      const link = mail.links.find((l) => l.includes('/claim-pass/')) ?? '';
      expect(link, 'the email carries the gift link').not.toBe('');
      const pass = await guest.pass(rig, tokenOf(link));
      expect(pass.status).toBe(200);
      expect([pass.body.kind, pass.body.senderName, pass.body.note]).toEqual(['GIFT', senderName, note]);
      expect(design.value.endsWith(pass.body.presentation?.skin ?? '?'), `the gift carries the chosen design ${design.value}`).toBe(true);
      firstLink = link;
      firstDesign = design;
    });

    await test.step('2. on a phone the recipient sees that design and the note, and claims to a new account: exactly 5 XLM, once', async () => {
      const phone = await guestBrowser(browser, rig, true);
      await gotoClaim(phone.page, firstLink);
      await expect(phone.page.locator('.nv-eyebrow').first()).toHaveText(firstDesign.name);
      await expect(phone.page.getByText(note).first()).toBeVisible();
      await expect(phone.page.getByText(`${senderName} sent you a gift.`)).toBeVisible();
      await expect(phone.page.getByTestId('claim-amount')).toHaveText(xlmText(5));
      await snap(rig, phone.page, 'front-door-recipient-phone');
      await phone.page.getByTestId('wallet-address-input').fill(newAccount);
      await phone.page.getByTestId('claim-confirm').click();
      await expect(phone.page.getByTestId('claim-success')).toBeVisible();
      await confirmedOnPage(phone.page);
      await reloadClaim(phone.page);
      await expect(phone.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await phone.context.close();

      const replay = await guest.redeemPass(rig, tokenOf(firstLink), Keypair.random().publicKey());
      expect([replay.status, replay.body.error]).toEqual([400, 'already_redeemed']);
      const payouts = await api.payouts(firstProject);
      expect(payouts).toHaveLength(1);
      const [payout] = payouts;
      expect([payout.kind, payout.status, payout.destination, payout.amountAtomic]).toEqual(['GIFT', 'confirmed', newAccount, String(xlm(5))]);
      expect(payout.txHash).toMatch(HASH);
      payoutTx = await expectOnLedger(rig, payout.txHash!, { type: 'create_account', source: distribution, destination: newAccount, amount: xlm(5) });
      await expectArrived(rig, newAccount, xlm(5));
    });

    await test.step('3. the sender\'s Studio project shows the gift paid, with its transaction', async () => {
      await page.getByTestId('gift-studio-link').click();
      await expect(page).toHaveURL(new RegExp(`/studio/projects/${firstProject}$`));
      await expectCounters(page, { funded: 5, paid: 5, reserved: 0, available: 0, refunded: 0 });
      const rows = page.getByTestId('payout-row');
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toHaveAttribute('data-status', 'confirmed');
      await expect(rows.first()).toContainText(payoutTx!.hash.slice(0, 6));
    });

    await test.step('4. a second gift of 3 XLM survives a reload mid-flow: one project, one payment', async () => {
      const before = await balance(rig, host.publicKey());
      await openFrontDoor(page);
      await fillGift(page, second);
      const since = new Date();
      // Hold the request that records the payment, then reload: the payment has gone to Stellar,
      // but the server has not heard of it yet (the riskiest moment for paying twice).
      const recording = '**/api/qr/projects/*/deposits';
      const paymentSent = new Promise<void>((seen) => {
        void page.route(recording, (route) => (route.request().method() === 'POST' ? seen() : route.continue()));
      });
      await pressToCreate(page, () => page.getByTestId('gift-send').click());
      await Promise.race([paymentSent, page.waitForTimeout(60_000).then(() => Promise.reject(new Error('the payment was never recorded')))]);
      await page.unroute(recording);
      await page.reload();
      const clicked = await finishAfterReload(page);
      test.info().annotations.push({ type: 'after the reload the test clicked', description: clicked.join(' > ') || 'nothing' });
      const href = (await page.getByTestId('gift-studio-link').getAttribute('href')) ?? '';
      secondProject = href.split('/').pop() ?? '';

      const projects = await giftProjects(api, second.email);
      expect(projects.map((p) => p.id)).toEqual([secondProject]);
      const funding = await api.funding(secondProject);
      expect(funding.deposits).toHaveLength(1);
      expect([funding.fundedAtomic, funding.excessAtomic]).toEqual([String(xlm(3)), '0']);
      deposits.push(await waitForTransaction(rig, funding.deposits[0].txHash));
      const spent = await expectSpent(rig, host.publicKey(), before!, xlm(3));
      expect(spent >= xlm(3) && spent <= xlm(3) + MAX_FEES, `the sender paid 3 XLM once (spent ${spent} stroops)`).toBe(true);
      await waitForOneMail(rig, { to: second.email, subject: new RegExp(`^${senderName} sent you a gift$`), since });
    });

    // The front door's shortest expiry is one hour: too long to wait for in real time. Expiry and take-back are
    // proven here on the simulated ledger, where the clock can move, and on Testnet by the Standard gifts journey.
    // (A test.skip inside a step would mark this whole journey skipped, hiding the steps that did run.)
    if (!testnet) {
      await test.step('5. nobody claims it; past its expiry the sender takes the 3 XLM back, once', async () => {
        const [recipient] = await api.recipients(secondProject);
        const expiresAt = new Date(recipient.pass!.expiresAt);
        moveClockPast(rig, expiresAt);
        await expect.poll(async () => (await api.recipients(secondProject))[0].status.toLowerCase(), { timeout: 60_000 }).toBe('expired');

        const before = await balance(rig, host.publicKey());
        await page.goto(`/studio/projects/${secondProject}`);
        await page.getByTestId('refund-unspent').click();
        await page.getByTestId('refund-confirm').click();
        await confirmedOnPage(page, 'refund-status');
        await expectArrived(rig, host.publicKey(), before! + xlm(3));
        const again = await api.refund(secondProject);
        expect([again.status, again.body.error]).toEqual([409, 'nothing_to_refund']);
        await page.reload();
        await expectCounters(page, { funded: 3, paid: 0, reserved: 0, available: 0, refunded: 3 });
        expect(await listMail(rig, { to: second.email })).toHaveLength(1);
      });
    }

    await test.step('6. a locked design cannot be sent', async () => {
      await page.goto('/create');
      await page.evaluate(
        ([owner, design]) => {
          localStorage.removeItem(`novagift.giftDraft.${owner}`);
          localStorage.setItem('nova.gift.default', JSON.stringify(design));
        },
        [host.publicKey(), LOCKED_DESIGN] as const,
      );
      await openFrontDoor(page);
      await fillGift(page, { amount: '2', email: `locked+${run}@inbox.test`, senderName });
      await expect(page.getByTestId('gift-lock-reason')).toBeVisible();
      await expect(page.getByTestId('gift-send')).toBeDisabled();
      expect(await giftProjects(api, `locked+${run}@inbox.test`)).toHaveLength(0);
      await page.evaluate(() => localStorage.removeItem('nova.gift.default'));

      // The server refuses it too, for a request the page would never send.
      const draft = await api.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: `Locked design check ${run}`, assetCode: 'XLM', budget: '2' });
      expect(draft.status).toBe(200);
      const lockedId = draft.body.project.id;
      const refused = await api.raw('POST', `/api/qr/projects/${lockedId}/standard/prepare`, { presentation: LOCKED_DESIGN, note: 'x', senderName });
      expect([refused.status, refused.body.error]).toEqual([403, 'skin_locked']);
      expect((await api.raw('DELETE', `/api/qr/projects/${lockedId}`)).status).toBe(200);

      if (!testnet) return;
      const finishedAt = new Date();
      writeTestnetEvidence(
        {
          mode: 'testnet',
          journey: 'front-door-gift',
          network: rig.networkPassphrase,
          horizon: rig.horizon,
          startedAt: startedAt.toISOString(),
          finishedAt: finishedAt.toISOString(),
          durationSeconds: Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000),
          accounts: { sender: host.publicKey(), distribution, recipient: newAccount },
          deposits: deposits.map((tx, i) => evidenceTx(i === 0 ? 'first gift, 5 XLM, one payment after a double click' : 'second gift, 3 XLM, one payment across a reload', tx)),
          payout: evidenceTx('first gift claimed to a new account', payoutTx!),
          notRun: 'expiry and take-back of the second gift (the front door\'s shortest expiry is one hour)',
        },
        FRONT_DOOR_EVIDENCE_PATH,
      );
    });
  } finally {
    if (!testnet) resetClock(rig);
    await sender.context.close();
  }
});
