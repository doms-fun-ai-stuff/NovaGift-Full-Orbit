import { expect, test, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from '../support/api';
import { hostBrowser } from '../support/browser';
import { balance, payWithMemo, waitForTransaction } from '../support/ledger';
import { createQrEventPaced, expectApiHealthy, preparePeople } from '../support/rehearsal-kit';
import { loadRig, type Rig } from '../support/rig';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

const AMOUNT = 3;
const ORGANIZER = [/^\/api\/qr\/projects(?:\/[\w-]+(?:\/(?:funding|claim-passes))?)?\/?$/, /^\/api\/outbox\/projects\/[\w-]+\/payouts\/?$/];
type Read = { t: number; window: number; status: number };
type Sample = { t: number; paid: number | null; rows: number; confirmedRows: number; stale: string | null; asOf: number | null; final: boolean };

function watchReads(page: Page, window: number, into: Read[]) {
  page.on('response', (response) => {
    const request = response.request();
    if (request.method() !== 'GET') return;
    const path = new URL(request.url()).pathname;
    if (ORGANIZER.some((re) => re.test(path))) into.push({ t: Date.now(), window, status: response.status() });
  });
}

async function openStudio(page: Page, projectId: string) {
  await answerPrivacyNotice(page);
  await page.goto(`/studio/projects/${projectId}`);
  await expect(page.getByTestId('studio-funded')).toHaveText(/\d/, { timeout: 60_000 });
}

/** What a window shows: Paid, its payout rows, its out-of-date note (if any), the time of its figures, and "final". */
function sample(page: Page): Promise<Sample> {
  return page.evaluate(() => {
    const visible = (el: Element) => (el as HTMLElement).offsetParent !== null;
    const paid = /([\d.]+)\s*XLM/.exec(document.querySelector('[data-testid="studio-paid"]')?.textContent ?? '');
    const rows = [...document.querySelectorAll('[data-testid="payout-row"]')];
    const asOf = document.querySelector('[data-testid="money-as-of"]');
    const stale = [...document.querySelectorAll('[data-testid="money-stale"]')].find(visible);
    return {
      t: Date.now(),
      paid: paid ? Number(paid[1]) : null,
      rows: rows.length,
      confirmedRows: rows.filter((r) => r.getAttribute('data-status') === 'confirmed').length,
      stale: stale ? (stale.textContent ?? '') : null,
      asOf: asOf?.getAttribute('data-at') ? Number(asOf.getAttribute('data-at')) : null,
      final: asOf?.getAttribute('data-final') === 'true',
    };
  });
}

/** A funded, active QR event of `pool` tickets of 3 XLM. */
async function liveEvent(rig: Rig, pool: number, name: string) {
  const { host } = await preparePeople(rig, { freshGuestB: false });
  const api = await StudioApi.signIn(rig, host);
  const event = await createQrEventPaced(api, { name: `${name} ${Date.now().toString(36)}`, poolSize: pool, amountXlm: AMOUNT, startsInMs: -60_000, endsInMs: 2 * 60 * 60_000 });
  const { deposit } = await api.funding(event.projectId);
  const depositHash = await payWithMemo(rig, host, deposit!.destination, String(pool * AMOUNT), deposit!.memo);
  await waitForTransaction(rig, depositHash);
  expect((await api.recordDeposit(event.projectId, depositHash)).status).toBe(200);
  expect((await api.activate(event.projectId)).status).toBe(200);
  return { host, api, event };
}

/** Guests claim through the API, the way the claim page does, one ticket every `everyMs`, for `forMs`. */
async function claimFor(rig: Rig, tickets: Array<{ code: string }>, everyMs: number, forMs: number, wallets: string[]) {
  const start = Date.now();
  const statuses: number[] = [];
  for (const ticket of tickets) {
    if (Date.now() - start >= forMs) break;
    const wallet = Keypair.random().publicKey();
    const res = await fetch(`${rig.web}/api/qr/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: ticket.code, wallet }) });
    statuses.push(res.status);
    if (res.status === 200) wallets.push(wallet);
    await new Promise((done) => setTimeout(done, everyMs));
  }
  return statuses;
}

async function ledgerPaid(rig: Rig, wallets: string[]) {
  let total = 0n;
  for (const wallet of [...wallets]) total += (await balance(rig, wallet)) ?? 0n;
  return Number(total / 10_000_000n);
}

/**
 * Round 6, R1c (hands-on finding H1), and the allowance for separate devices. Three browser profiles of the same
 * host (three devices: they cannot share a reader) watch one busy event for a minute; then device 1 ends the event
 * and takes the money back, and device 2 must never go on showing the event as open, the money as available, or a
 * "Take back" button for money already asked back. Sim only. No ticket code, claim link or key is printed.
 */
test('Studio on separate devices of one host: within the allowance, and End and Take back on one device show on the other', async ({ browser }, testInfo) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'Uses the local simulated ledger only');
  test.setTimeout(10 * 60_000);
  await expectApiHealthy(rig);
  const POOL = 20;
  const { host, api, event } = await liveEvent(rig, POOL, 'Two devices');
  const devices = [await hostBrowser(browser, rig, host), await hostBrowser(browser, rig, host), await hostBrowser(browser, rig, host)];
  const reads: Read[] = [];
  for (const [i, device] of devices.entries()) {
    watchReads(device.page, i + 1, reads);
    await openStudio(device.page, event.projectId);
  }
  const [d1, d2, d3] = devices.map((d) => d.page);
  const notes: string[] = [];

  // Phase A: three devices, guests claiming every 4 s for a minute.
  const wallets: string[] = [];
  const start = Date.now();
  const statuses = await claimFor(rig, event.tickets, 4_000, 60_000, wallets);
  const claimMinute = reads.filter((r) => r.t >= start && r.t < start + 60_000);
  const perDevice = [1, 2, 3].map((w) => claimMinute.filter((r) => r.window === w).length);
  const refused = reads.filter((r) => r.status === 429).length;
  await expect.poll(() => ledgerPaid(rig, wallets), { timeout: 60_000, intervals: [2_000] }).toBe(wallets.length * AMOUNT);
  const paidTotal = wallets.length * AMOUNT;
  for (const page of [d1, d2, d3]) {
    await expect.poll(async () => { const s = await sample(page); return [s.paid, s.confirmedRows]; }, { timeout: 40_000, intervals: [1_000] }).toEqual([paidTotal, wallets.length]);
  }
  testInfo.annotations.push({ type: 'three devices, organizer reads in the claim minute', description: `${perDevice.join(' + ')} = ${claimMinute.length} (HTTP 429 in the whole run so far: ${refused}); ${statuses.length} claims` });
  await devices[2].context.close();

  // Phase B (H1): device 1 ends the event.
  const left = (POOL - wallets.length) * AMOUNT;
  await d1.getByTestId('end-event').click();
  await d1.getByTestId('end-event-confirm').click();
  await expect(d1.getByTestId('event-window-badge')).not.toHaveAttribute('data-state', 'open');
  const ended = Date.now();
  await expect(d2.getByTestId('event-window-badge'), 'device 2 shows the End made on device 1').not.toHaveAttribute('data-state', 'open', { timeout: 20_000 });
  const endSeenAfter = Math.round((Date.now() - ended) / 1000);
  await expect(d2.getByTestId('refund-unspent')).toHaveText(new RegExp(`Take back ${left}(\\.0+)? XLM`));

  // Device 1 takes the money back; device 2 presses Take back before its next reading if it still offers it.
  await d1.getByTestId('refund-unspent').click();
  await d1.getByTestId('refund-confirm').click();
  await expect(d1.getByTestId('refund-status')).toBeVisible();
  const refunded = Date.now();
  let refusal = 'device 2 had already read the refund before it could press';
  if (await d2.getByTestId('refund-unspent').isVisible()) {
    await d2.getByTestId('refund-unspent').click();
    await d2.getByTestId('refund-confirm').click();
    await expect(d2.getByTestId('refund-unspent'), 'after the refusal, device 2 reads again at once').toHaveCount(0, { timeout: 5_000 });
    refusal = `device 2 pressed Take back; refused ("${((await d2.getByRole('alert').first().textContent()) ?? '').slice(0, 90)}"), then showed the refund ${Math.round((Date.now() - refunded) / 1000)} s after it was asked`;
  }
  await expect(d2.getByTestId('studio-refunded')).toHaveText(new RegExp(`^\\s*${left}(\\.0+)?\\s*XLM\\s*$`), { timeout: 40_000 });
  await expect(d2.getByTestId('studio-available')).toHaveText(/^\s*0(\.0+)?\s*XLM\s*$/);
  await expect(d2.getByTestId('refund-unspent')).toHaveCount(0);
  await expect(d2.getByTestId('refund-status')).toBeVisible();

  // The refund confirms on the ledger; device 2 shows it, then says its figures are final.
  await expect.poll(async () => (await api.payouts(event.projectId)).filter((p) => p.kind === 'REFUND').map((p) => p.status), { timeout: 90_000, intervals: [3_000] }).toEqual(['confirmed']);
  const confirmed = Date.now();
  await expect(d2.getByTestId('refund-status')).toHaveAttribute('data-status', 'confirmed', { timeout: 45_000 });
  await expect(d2.getByTestId('money-as-of').first()).toHaveAttribute('data-final', 'true', { timeout: 45_000 });
  const finalAfter = Math.round((Date.now() - confirmed) / 1000);
  const last = await sample(d2);
  notes.push(last.stale ?? 'no note');
  testInfo.annotations.push({ type: 'H1', description: `End seen on device 2 after ${endSeenAfter} s; ${refusal}; "Final figures" on device 2 ${finalAfter} s after the refund confirmed; note at the end: ${notes.join(' | ')}` });
  for (const note of testInfo.annotations) console.log(`[${note.type}]\n${note.description}`);

  const refunds = (await api.payouts(event.projectId)).filter((p) => p.kind === 'REFUND');
  expect(refunds, 'exactly one refund').toHaveLength(1);
  expect(refused, 'no organizer read refused').toBe(0);
  expect(claimMinute.length, 'three separate devices stay well inside the 100-a-minute allowance').toBeLessThanOrEqual(50);
  expect(last.paid).toBe(paidTotal);
  expect(last.stale).toBeNull();
  for (const d of devices.slice(0, 2)) await d.context.close();
});
