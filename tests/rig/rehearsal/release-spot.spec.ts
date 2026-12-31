import { expect, test } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi, guest, type Funding } from '../support/api';
import { expectCounters, guestBrowser, hostBrowser, xlmText } from '../support/browser';
import { balance, friendbot, payWithMemo, waitForTransaction, xlm } from '../support/ledger';
import { waitForOneMail } from '../support/mail';
import { loadRig } from '../support/rig';
import { createQrEventPaced, gotoClaim, paymentsInto, preparePeople } from '../support/rehearsal-kit';

/**
 * Round 4, C1b: a host releases a saved spot from Studio. A guest without a wallet saves a spot on the event's
 * only ticket; the host presses Release spot on the saved-spots table and confirms; the held amount goes back
 * to the event's available budget; the guest's Claim Pass link stops working; and the ticket is claimed by
 * another guest and paid exactly once. Sim only. The released guest who tries Save My Spot again with the
 * same email is told the spot has ended (the server's pass_ended answer), not to check an inbox.
 *
 * Run: RIG_PORT_OFFSET=<offset> RIG_MODE=sim npx playwright test --config playwright.rehearsal.config.ts tests/rig/rehearsal/release-spot.spec.ts
 * against a running sim rig at that offset.
 */

const AMOUNT = 2;
const RECEIPT_TIMEOUT = 90_000;
const balanced = (f: Funding) =>
  BigInt(f.paidAtomic) + BigInt(f.reservedAtomic) + BigInt(f.availableAtomic) + BigInt(f.excessAtomic) + BigInt(f.refundedAtomic) === BigInt(f.fundedAtomic);
const tokenOf = (link: string) => new URL(link).pathname.split('/').pop()!;

test('Release spot: the host releases a saved spot in Studio; the amount returns, the link stops working, another guest is paid once', async ({ browser }, testInfo) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'sim only: no live transactions in this round');
  test.setTimeout(6 * 60_000);
  const run = Date.now().toString(36);
  const note = (type: string, description: string) => testInfo.annotations.push({ type, description });
  const people = await preparePeople(rig, { freshGuestB: false });
  const api = await StudioApi.signIn(rig, people.host);
  const event = await createQrEventPaced(api, { name: `Release Night ${run}`, poolSize: 1, amountXlm: AMOUNT, startsInMs: -60_000, endsInMs: 60 * 60_000 });
  const { deposit } = await api.funding(event.projectId);
  const distribution = deposit!.destination;
  const depositHash = await payWithMemo(rig, people.host, distribution, String(AMOUNT), deposit!.memo);
  await waitForTransaction(rig, depositHash);
  expect((await api.recordDeposit(event.projectId, depositHash)).status).toBe(200);
  expect((await api.activate(event.projectId)).status).toBe(200);
  const ticket = event.tickets[0];
  const inbox = `release-guest-${run}@inbox.test`;
  let passToken = '';

  await test.step('1. a guest without a wallet saves a spot on the only ticket', async () => {
    const since = new Date();
    const g = await guestBrowser(browser, rig, true);
    try {
      await gotoClaim(g.page, ticket.url);
      await expect(g.page.getByTestId('claim-amount')).toHaveText(xlmText(AMOUNT));
      await g.page.getByTestId('save-my-spot').click();
      await expect(g.page.getByText('The host of this event can see this address.')).toBeVisible();
      await g.page.getByTestId('save-my-spot-email').fill(inbox);
      await g.page.getByTestId('save-my-spot-submit').click();
      await expect(g.page.getByTestId('spot-saved')).toBeVisible();
    } finally {
      await g.context.close();
    }
    const mail = await waitForOneMail(rig, { to: inbox, subject: /spot is saved/i, since });
    const link = mail.links.find((l) => l.includes('/claim-pass/')) ?? '';
    expect(link, 'the confirmation carries a Claim Pass link').not.toBe('');
    passToken = tokenOf(link);
    const funding = await api.funding(event.projectId);
    expect([funding.reservedAtomic, funding.availableAtomic, funding.paidAtomic]).toEqual([String(xlm(AMOUNT)), '0', '0']);
    expect((await guest.ticket(rig, ticket.code)).body).toMatchObject({ reserved: true });
  });

  await test.step('2. the host presses Release spot in Studio and confirms; the held amount returns to available', async () => {
    const studio = await hostBrowser(browser, rig, people.host);
    try {
      await studio.page.goto(`/studio/projects/${event.projectId}`);
      await expectCounters(studio.page, { funded: AMOUNT, paid: 0, reserved: AMOUNT, available: 0 });
      const row = studio.page.getByTestId('saved-spot-row');
      await expect(row).toHaveCount(1);
      await expect(row).toHaveAttribute('data-status', 'issued');
      await row.getByTestId('saved-spot-release').click();
      await expect(studio.page.getByTestId('saved-spot-release-confirm-text')).toHaveText(
        `Release the spot saved for ${inbox}? The guest's link stops working, and the guest is not told. The ${AMOUNT} XLM held for them returns to the event's available budget.`,
      );
      const revokes: string[] = [];
      studio.page.on('request', (r) => {
        if (r.method() === 'POST' && r.url().includes('/claim-passes/') && r.url().endsWith('/revoke')) revokes.push(r.url());
      });
      await studio.page.getByTestId('saved-spot-release-confirm').dblclick(); // a double click is one release
      await expect(row).toHaveAttribute('data-status', 'expired');
      // Ended while its expiry is still ahead: the row reads Released, never "Expired" next to a future date.
      await expect(row).toContainText('Released');
      await expect(row).not.toContainText('Expired');
      await expect(row.getByTestId('saved-spot-release')).toHaveCount(0);
      await expectCounters(studio.page, { funded: AMOUNT, paid: 0, reserved: 0, available: AMOUNT });
      expect(revokes, 'one release request').toHaveLength(1);
    } finally {
      await studio.context.close();
    }
    const funding = await api.funding(event.projectId);
    expect([funding.reservedAtomic, funding.availableAtomic, funding.paidAtomic]).toEqual(['0', String(xlm(AMOUNT)), '0']);
    expect(balanced(funding)).toBe(true);
    expect((await guest.ticket(rig, ticket.code)).body).toMatchObject({ status: 'ACTIVE', reserved: false });
  });

  await test.step('3. the guest\'s Claim Pass link no longer works', async () => {
    const pass = await guest.pass(rig, passToken);
    note('pass link after release', `HTTP ${pass.status} ${pass.body.status ?? (pass.body as { error?: string }).error ?? ''}`);
    expect(pass.body.status, 'the pass has ended').toBe('EXPIRED');
    const late = Keypair.random().publicKey();
    const redeem = await guest.redeemPass(rig, passToken, late);
    note('redeem after release', `HTTP ${redeem.status} ${redeem.body.error ?? ''}`);
    expect(redeem.status, 'the released pass cannot be redeemed').not.toBe(200);
    expect(await balance(rig, late)).toBeNull();
    const g = await guestBrowser(browser, rig, true);
    try {
      await gotoClaim(g.page, `${rig.web}/claim-pass/${passToken}`);
      // Released before its expiry time: the page says it has ended, never that it expired on a date still ahead.
      await expect(g.page.getByRole('heading', { name: 'Pass ended' })).toBeVisible();
      await expect(g.page.getByText('This Claim Pass has ended.')).toBeVisible();
      await expect(g.page.getByText(/expired on/i)).toHaveCount(0);
      await expect(g.page.getByTestId('wallet-address-input')).toHaveCount(0);
    } finally {
      await g.context.close();
    }
  });

  await test.step('3b. the released guest tries Save My Spot again with the same email: told the spot has ended', async () => {
    const t = (await guest.ticket(rig, ticket.code)).body as unknown as Record<string, unknown>;
    note('ticket before the second try', JSON.stringify({ status: t.status, active: t.active, reserved: t.reserved, windowStatus: t.windowStatus }));
    const g = await guestBrowser(browser, rig, true);
    let shown = '';
    try {
      await gotoClaim(g.page, ticket.url);
      await expect(g.page.getByTestId('claim-amount')).toHaveText(xlmText(AMOUNT));
      await g.page.getByTestId('save-my-spot').click();
      await g.page.getByTestId('save-my-spot-email').fill(inbox);
      await g.page.getByTestId('save-my-spot-submit').click();
      shown = (await g.page.getByTestId('claim-error').innerText()).trim();
      await expect(g.page.getByTestId('spot-saved')).toHaveCount(0);
      await expect(g.page.getByTestId('save-my-spot-email')).toHaveValue(inbox);
    } finally {
      await g.context.close();
    }
    note('what the released guest is told', shown);
    expect(shown).not.toMatch(/check your inbox/i);
    const again = await fetch(`${rig.web}/api/qr/passes/issue`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: event.projectId, code: ticket.code, email: inbox }),
    });
    const body = (await again.json()) as { error?: string; message?: string };
    expect([again.status, body.error]).toEqual([409, 'pass_ended']);
    expect(shown, 'the page shows the server sentence as it is').toBe(body.message);
    expect((await guest.ticket(rig, ticket.code)).body, 'nothing is held again').toMatchObject({ status: 'ACTIVE', reserved: false });
    expect((await api.funding(event.projectId)).reservedAtomic).toBe('0');
  });

  await test.step('4. another guest claims the ticket and is paid exactly once', async () => {
    const wallet = Keypair.random().publicKey();
    await friendbot(rig, wallet);
    const before = (await balance(rig, wallet))!;
    const g = await guestBrowser(browser, rig, true);
    try {
      await gotoClaim(g.page, ticket.url);
      await expect(g.page.getByTestId('claim-amount')).toHaveText(xlmText(AMOUNT));
      await g.page.getByTestId('wallet-address-input').fill(wallet);
      await g.page.getByTestId('claim-confirm').click();
      await expect(g.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
    } finally {
      await g.context.close();
    }
    await expect.poll(() => balance(rig, wallet), { timeout: RECEIPT_TIMEOUT }).toBe(before + xlm(AMOUNT));
    await new Promise((done) => setTimeout(done, 3 * rig.reminderIntervalMs)); // the worker runs again
    expect(await balance(rig, wallet), 'paid exactly once').toBe(before + xlm(AMOUNT));
    const payments = await paymentsInto(rig, wallet, distribution);
    expect(payments.map((p) => [p.type, p.amount])).toEqual([['payment', xlm(AMOUNT)]]);
    const payouts = await api.payouts(event.projectId);
    expect(payouts.map((p) => [p.status, p.destination, p.amountAtomic])).toEqual([['confirmed', wallet, String(xlm(AMOUNT))]]);
    const funding = await api.funding(event.projectId);
    expect([funding.paidAtomic, funding.reservedAtomic, funding.availableAtomic]).toEqual([String(xlm(AMOUNT)), '0', '0']);
    expect(balanced(funding)).toBe(true);
  });
});
