import { expect, test } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi, type Funding } from '../support/api';
import { guestBrowser, hostBrowser, xlmText } from '../support/browser';
import { balance, expectOnLedger, friendbot, payWithMemo, waitForTransaction, xlm } from '../support/ledger';
import { loadRig, type Rig } from '../support/rig';
import { createQrEventPaced, gotoClaim, paymentsInto, preparePeople, reloadClaim, watchReceipts, type PolledPayout } from '../support/rehearsal-kit';

/**
 * Transaction status while a payout is in flight, as a guest and a host see it,
 * with the simulator losing the answer to the payout's submission. For each fault
 * the guest's receipt and the payout record may say "confirmed" only once the
 * ledger already shows the money, and the guest is paid exactly once.
 * drop-before-apply: the submission never reaches a ledger. apply-then-drop: it is
 * applied, but the answer is lost. hold: the answer times out and the transaction
 * lands about 5 s later. Sim only (faults are a simulator feature).
 */

const AMOUNT = 2;
const RECEIPT_TIMEOUT = 120_000;
const balanced = (f: Funding) =>
  BigInt(f.paidAtomic) + BigInt(f.reservedAtomic) + BigInt(f.availableAtomic) + BigInt(f.excessAtomic) + BigInt(f.refundedAtomic) === BigInt(f.fundedAtomic);

async function fault(rig: Rig, name: string) {
  const res = await fetch(`${rig.horizon}/__sim/faults`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fault: name, times: 1 }) });
  expect(res.status, `the simulator accepts the fault ${name}`).toBe(200);
}

for (const name of ['drop-before-apply', 'apply-then-drop', 'hold'] as const) {
  test(`In flight (${name}): no "confirmed" before the ledger has the payment, and exactly one payment`, async ({ browser }, testInfo) => {
    const rig = loadRig();
    test.skip(rig.mode !== 'sim', 'simulator faults exist in sim mode only');
    test.setTimeout(5 * 60_000);
    const people = await preparePeople(rig, { freshGuestB: false });
    const api = await StudioApi.signIn(rig, people.host);
    const event = await createQrEventPaced(api, { name: `In flight ${name} ${Date.now().toString(36)}`, poolSize: 1, amountXlm: AMOUNT, startsInMs: -60_000, endsInMs: 60 * 60_000 });
    const { deposit } = await api.funding(event.projectId);
    const distribution = deposit!.destination;
    const depositHash = await payWithMemo(rig, people.host, distribution, String(AMOUNT), deposit!.memo);
    await waitForTransaction(rig, depositHash);
    // Funding is recorded through the API: the browser funding path is proven by the persona journey.
    expect((await api.recordDeposit(event.projectId, depositHash)).status).toBe(200);
    expect((await api.activate(event.projectId)).status).toBe(200);

    const wallet = Keypair.random().publicKey();
    await friendbot(rig, wallet);
    const before = (await balance(rig, wallet))!;
    const guest = await guestBrowser(browser, rig, true);
    const polled: PolledPayout[] = watchReceipts(guest.page);
    let shownHash = '';
    const samples: string[] = [];
    const violations: string[] = [];
    try {
      await gotoClaim(guest.page, event.tickets[0].url);
      await expect(guest.page.getByTestId('claim-amount')).toHaveText(xlmText(AMOUNT));
      await guest.page.getByTestId('wallet-address-input').fill(wallet);
      await fault(rig, name);
      await guest.page.getByTestId('claim-confirm').click();
      const deadline = Date.now() + RECEIPT_TIMEOUT;
      let settledFor = 0;
      // Keep observing the actual page and ledger every 400 ms. Two authenticated
      // organizer reads per sample would otherwise require 300 calls/minute.
      // Sample the host pair every two seconds and require three fresh pairs.
      let nextHostCheck = 0;
      for (let last = ''; Date.now() < deadline && settledFor < 3; await guest.page.waitForTimeout(400)) {
        const refused = guest.page.getByTestId('claim-error');
        if (await refused.count()) {
          samples.push(`page refused the claim: ${(await refused.first().innerText()).slice(0, 120)}`);
          break;
        }
        const pageStatus = (await guest.page.getByTestId('claim-receipt').getAttribute('data-status', { timeout: 1000 }).catch(() => null)) ?? 'none';
        if (Date.now() < nextHostCheck) {
          const delivered = ((await balance(rig, wallet)) ?? 0n) - before;
          if (pageStatus === 'confirmed' && delivered !== xlm(AMOUNT)) violations.push('guest confirmed before ledger');
          if (delivered > xlm(AMOUNT)) violations.push('guest paid more than once');
          if (pageStatus !== 'confirmed') settledFor = 0;
          continue;
        }
        nextHostCheck = Date.now() + 2_000;
        const payouts = await api.payouts(event.projectId);
        const funding = await api.funding(event.projectId);
        const onLedger = ((await balance(rig, wallet)) ?? 0n) - before;
        const record = payouts.map((p) => p.status).join(',') || 'none';
        const line = `page=${pageStatus} payout=${record} paid=${Number(funding.paidAtomic) / 1e7} reserved=${Number(funding.reservedAtomic) / 1e7} ledger=+${Number(onLedger) / 1e7}`;
        if (line !== last) samples.push(line);
        last = line;
        if ((pageStatus === 'confirmed' || record.includes('confirmed')) && onLedger !== xlm(AMOUNT)) violations.push(`confirmed before the ledger: ${line}`);
        if (onLedger > xlm(AMOUNT)) violations.push(`paid more than once: ${line}`);
        if (!balanced(funding)) violations.push(`funding does not balance: ${line}`);
        settledFor = pageStatus === 'confirmed' && record === 'confirmed' ? settledFor + 1 : 0;
      }
      testInfo.annotations.push({ type: `${name}: what the guest and host saw, in order`, description: samples.join(' -> ') });
      expect(violations).toEqual([]);
      await expect(guest.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await reloadClaim(guest.page);
      await expect(guest.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(guest.page.getByTestId('claim-error')).toHaveCount(0);
      shownHash = ((await guest.page.getByTestId('claim-receipt').locator('p.font-mono').first().textContent()) ?? '').trim();
    } finally {
      await guest.context.close();
      await fetch(`${rig.horizon}/__sim/faults`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fault: 'clear' }) });
    }

    await new Promise((done) => setTimeout(done, 3 * rig.reminderIntervalMs)); // the worker runs again
    expect(await balance(rig, wallet), 'paid exactly once').toBe(before + xlm(AMOUNT));
    const ledgerPayments = await paymentsInto(rig, wallet, distribution);
    expect(ledgerPayments.map((p) => [p.type, p.amount])).toEqual([['payment', xlm(AMOUNT)]]);
    const payouts = await api.payouts(event.projectId);
    expect(payouts.map((p) => [p.status, p.amountAtomic, p.txHash === ledgerPayments[0].hash])).toEqual([['confirmed', String(xlm(AMOUNT)), true]]);
    // The guest's receipt shows the hash that is on the ledger, and so did every confirmed answer it polled.
    expect(shownHash, 'the hash on the guest\'s receipt is the ledger\'s').toBe(ledgerPayments[0].hash);
    expect([...new Set(polled.filter((p) => p.status === 'confirmed').map((p) => p.txHash))]).toEqual([ledgerPayments[0].hash]);
    await expectOnLedger(rig, ledgerPayments[0].hash, { type: 'payment', source: distribution, destination: wallet, amount: xlm(AMOUNT) });
    const studio = await hostBrowser(browser, rig, people.host);
    await studio.page.goto(`/studio/projects/${event.projectId}`);
    await expect(studio.page.getByTestId('studio-paid')).toHaveText(xlmText(AMOUNT));
    await expect(studio.page.getByTestId('payout-row')).toHaveCount(1);
    await expect(studio.page.getByTestId('payout-row').first()).toHaveAttribute('data-status', 'confirmed');
    await studio.context.close();
  });
}
