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
 * Round 6, R1c (hands-on finding H2). Two windows of one browser on a busy event; the reading window (the first one
 * opened) is frozen with the debugger for 60 s. The other window must read for itself within about 30 s, say only what
 * is true while it waits ("may be out of date. NovaGift is reading them again." and then reads), never show Paid
 * beside rows that disagree without a note, and at the end both windows equal the ledger. Sim only.
 */
test('Studio: when the reading window freezes, the other window reads for itself and says only what is true', async ({ browser }, testInfo) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'Uses the local simulated ledger only');
  test.setTimeout(10 * 60_000);
  await expectApiHealthy(rig);
  const { host, event } = await liveEvent(rig, 30, 'Frozen reader');
  const studio = await hostBrowser(browser, rig, host);
  const reads: Read[] = [];
  const first = studio.page;
  watchReads(first, 1, reads);
  await openStudio(first, event.projectId);
  const second = await studio.context.newPage();
  watchReads(second, 2, reads);
  await openStudio(second, event.projectId);

  const wallets: string[] = [];
  const claiming = claimFor(rig, event.tickets, 5_000, 110_000, wallets);
  await new Promise((done) => setTimeout(done, 20_000));
  const secondBefore = reads.filter((r) => r.window === 2).length;
  const cdp = await studio.context.newCDPSession(first);
  await cdp.send('Debugger.enable');
  await cdp.send('Debugger.pause');
  const paused = Date.now();
  const samples: Sample[] = [];
  while (Date.now() - paused < 60_000) {
    samples.push(await sample(second));
    await new Promise((done) => setTimeout(done, 2_000));
  }
  await cdp.send('Debugger.resume');
  await cdp.detach();
  const duringPause = reads.filter((r) => r.window === 2 && r.t >= paused && r.t < paused + 60_000);
  const firstOwnRead = duringPause[0] ? Math.round((duringPause[0].t - paused) / 1000) : null;
  await claiming;
  await expect.poll(() => ledgerPaid(rig, wallets), { timeout: 60_000, intervals: [2_000] }).toBe(wallets.length * AMOUNT);
  const truth = wallets.length * AMOUNT;
  for (const page of [first, second]) {
    await expect.poll(async () => { const s = await sample(page); return [s.paid, s.confirmedRows, s.stale]; }, { timeout: 40_000, intervals: [1_000] }).toEqual([truth, wallets.length, null]);
  }

  const notes = [...new Set(samples.map((s) => s.stale).filter((n): n is string => !!n).map((n) => n.replace(/\d{1,2}:\d{2}:\d{2}\s?[AP]M/g, '<time>')))];
  const silentDisagreement = samples.filter((s, i) => i > 0 && s.paid !== s.confirmedRows * AMOUNT && !s.stale && samples[i - 1].paid !== samples[i - 1].confirmedRows * AMOUNT && !samples[i - 1].stale).length;
  const lastAge = samples.length ? Math.round((samples[samples.length - 1].t - (samples[samples.length - 1].asOf ?? 0)) / 1000) : null;
  testInfo.annotations.push({ type: 'H2', description: `second window: ${secondBefore} organizer reads before the freeze (opening), ${duringPause.length} during the 60 s freeze, the first ${firstOwnRead} s after it; notes shown: ${notes.join(' | ') || 'none'}; figures ${lastAge} s old at the end of the freeze; silent disagreements: ${silentDisagreement}; HTTP 429: ${reads.filter((r) => r.status === 429).length}` });
  for (const note of testInfo.annotations) console.log(`[${note.type}]\n${note.description}`);
  expect(firstOwnRead, 'the second window reads for itself within 40 s').not.toBeNull();
  expect(firstOwnRead!).toBeLessThanOrEqual(40);
  expect(duringPause.length).toBeGreaterThanOrEqual(4);
  expect(notes.every((n) => /may be out of date\. NovaGift is reading them again\./.test(n)), 'only the true note').toBe(true);
  expect(silentDisagreement).toBe(0);
  expect(lastAge!).toBeLessThanOrEqual(15);
  expect(reads.filter((r) => r.status === 429)).toHaveLength(0);
  await studio.context.close();
});
