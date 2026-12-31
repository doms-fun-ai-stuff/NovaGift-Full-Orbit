import { expect, test } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from '../support/api';
import { balance, payWithMemo, waitForTransaction, xlm } from '../support/ledger';
import { createQrEventPaced, expectApiHealthy, preparePeople } from '../support/rehearsal-kit';
import { loadRig } from '../support/rig';

// Run alone on a fresh simulator API. All browser contexts use the same network address.
// No exported links or wallets. The 12 real tickets are issued and funded through Studio.
test('venue Wi-Fi: 12 distinct claims, one payment each and a balanced budget', async ({ browser }, testInfo) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'Uses the local simulated ledger only');
  await expectApiHealthy(rig);
  const { host } = await preparePeople(rig, { freshGuestB: false });
  const api = await StudioApi.signIn(rig, host);
  const count = 12;
  const amount = 3;
  const event = await createQrEventPaced(api, {
    name: 'Venue ' + Date.now(), poolSize: count, amountXlm: amount, startsInMs: -60_000, endsInMs: 3_600_000,
  });
  const { projectId, tickets } = event;
  expect(tickets).toHaveLength(count);
  const { deposit } = await api.funding(projectId);
  const hash = await payWithMemo(rig, host, deposit!.destination, String(count * amount), deposit!.memo);
  await waitForTransaction(rig, hash);
  expect((await api.recordDeposit(projectId, hash)).status).toBe(200);
  expect((await api.activate(projectId)).status).toBe(200);

  const wallets = tickets.map(() => Keypair.random().publicKey());
  const statuses: number[] = [];
  for (const [i, ticket] of tickets.entries()) {
    const phone = await browser.newContext({ baseURL: rig.web });
    try {
      const response = await phone.request.post('/api/qr/claim', { data: { code: ticket.code, wallet: wallets[i] } });
      statuses.push(response.status());
    } finally {
      await phone.close();
    }
  }
  testInfo.annotations.push({ type: '12 claims', description: statuses.join(', ') });
  expect(statuses).toEqual(Array(count).fill(200));

  // A second claimant must never redirect the payout or create a second job.
  const other = Keypair.random().publicKey();
  const retry = await fetch(rig.web + '/api/qr/claim', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: tickets[0].code, wallet: other }),
  });
  expect((await retry.json()).error).toBe('code_already_used');
  await expect.poll(async () => (await api.payouts(projectId)).filter(p => p.status === 'confirmed').length,
    { timeout: 120_000, intervals: [1000, 2500] }).toBe(count);
  const payouts = await api.payouts(projectId);
  expect(payouts.map(p => p.destination).sort()).toEqual([...wallets].sort());
  expect(new Set(payouts.map(p => p.txHash).filter(Boolean)).size).toBe(count);
  for (const wallet of wallets) expect(await balance(rig, wallet)).toBe(xlm(amount));
  expect(await balance(rig, other)).toBeNull();
  const total = String(xlm(count * amount));
  expect(await api.funding(projectId)).toMatchObject({
    fundedAtomic: total, paidAtomic: total, reservedAtomic: '0', availableAtomic: '0', excessAtomic: '0', refundedAtomic: '0',
  });
});
