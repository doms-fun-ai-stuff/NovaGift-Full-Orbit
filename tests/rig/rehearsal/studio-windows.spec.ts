import { expect, test, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from '../support/api';
import { hostBrowser } from '../support/browser';
import { balance, payWithMemo, waitForTransaction } from '../support/ledger';
import { createQrEventPaced, expectApiHealthy, preparePeople } from '../support/rehearsal-kit';
import { loadRig } from '../support/rig';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

/**
 * Studio left open on a live event while guests claim, first in one window and then in three windows of the
 * same browser (correction R1). Guests claim through the API, one ticket every few seconds, for four minutes.
 * The spec counts the host's organizer reads (the routes the API's fixed organizer budget covers) and their
 * HTTP 429 answers per minute and per window, and samples what each window shows every two seconds.
 *
 * It passes when:
 *  - every refused organizer read leaves its window saying the figures are not current (data-testid="money-stale");
 *  - no window shows a Paid figure that disagrees with its own confirmed payout rows, twice in a row, without that marker;
 *  - no window shows figures older than 30 s without that marker;
 *  - one window needs well under half of the 47 organizer reads a minute measured on 7fd0186, and three windows
 *    together cost about what one costs;
 *  - at the end every window equals the ledger.
 * Sim only. No ticket code, claim link or key is printed.
 */

const AMOUNT = 3;
const POOL = 50;
const CLAIM_EVERY_MS = 5_000;
const ONE_WINDOW_MS = 60_000;
const THREE_WINDOWS_MS = 180_000;
const SAMPLE_EVERY_MS = 2_000;
const BEFORE = 47; // organizer reads a minute for one window on 7fd0186 (integration review, file 04, C7)

const ORGANIZER = [/^\/api\/qr\/projects(?:\/[\w-]+(?:\/(?:funding|claim-passes))?)?\/?$/, /^\/api\/outbox\/projects\/[\w-]+\/payouts\/?$/];

type Read = { t: number; window: number; route: string; status: number };
type Sample = { t: number; window: number; paid: number | null; rows: number; confirmedRows: number; stale: boolean; asOf: number | null };

function routeOf(path: string): string {
  if (path.endsWith('/funding')) return 'funding';
  if (path.endsWith('/claim-passes')) return 'saved-spots';
  if (path.endsWith('/payouts')) return 'payouts';
  return /^\/api\/qr\/projects\/?$/.test(path) ? 'project-list' : 'project';
}

function watchReads(page: Page, window: number, into: Read[]) {
  page.on('response', (response) => {
    const request = response.request();
    if (request.method() !== 'GET') return;
    const path = new URL(request.url()).pathname;
    if (ORGANIZER.some((re) => re.test(path))) into.push({ t: Date.now(), window, route: routeOf(path), status: response.status() });
  });
}

async function openStudio(page: Page, projectId: string) {
  await answerPrivacyNotice(page);
  await page.goto(`/studio/projects/${projectId}`);
  await expect(page.getByTestId('studio-funded')).toHaveText(/\d/, { timeout: 60_000 });
}

/** What one window shows right now: Paid, its payout rows, and whether it says its figures are not current. */
function sample(page: Page, window: number): Promise<Sample> {
  return page.evaluate((w) => {
    const visible = (el: Element) => (el as HTMLElement).offsetParent !== null;
    const paidText = document.querySelector('[data-testid="studio-paid"]')?.textContent ?? '';
    const paid = /([\d.]+)\s*XLM/.exec(paidText);
    const rows = [...document.querySelectorAll('[data-testid="payout-row"]')];
    const asOf = document.querySelector('[data-testid="money-as-of"]')?.getAttribute('data-at');
    return {
      t: Date.now(),
      window: w,
      paid: paid ? Number(paid[1]) : null,
      rows: rows.length,
      confirmedRows: rows.filter((r) => r.getAttribute('data-status') === 'confirmed').length,
      stale: [...document.querySelectorAll('[data-testid="money-stale"]')].some(visible),
      asOf: asOf ? Number(asOf) : null,
    };
  }, window);
}

test('Studio in three windows during a busy event: no figure looks current while it is not, and reads stay within the organizer budget', async ({ browser }, testInfo) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'Uses the local simulated ledger only');
  test.setTimeout(14 * 60_000);
  await expectApiHealthy(rig);
  const { host } = await preparePeople(rig, { freshGuestB: false });
  const api = await StudioApi.signIn(rig, host);
  const event = await createQrEventPaced(api, { name: `Three windows ${Date.now().toString(36)}`, poolSize: POOL, amountXlm: AMOUNT, startsInMs: -60_000, endsInMs: 2 * 60 * 60_000 });
  const { deposit } = await api.funding(event.projectId);
  const depositHash = await payWithMemo(rig, host, deposit!.destination, String(POOL * AMOUNT), deposit!.memo);
  await waitForTransaction(rig, depositHash);
  expect((await api.recordDeposit(event.projectId, depositHash)).status).toBe(200);
  expect((await api.activate(event.projectId)).status).toBe(200);

  const reads: Read[] = [];
  const samples: Sample[] = [];
  const ledgerAt: Array<{ t: number; paid: number }> = [];
  const studio = await hostBrowser(browser, rig, host);
  const pages: Page[] = [studio.page];
  watchReads(studio.page, 1, reads);
  await openStudio(studio.page, event.projectId);

  const wallets: string[] = [];
  const claimStatuses: number[] = [];
  const start = Date.now();
  let stop = false;
  // Guests claim through the API, the way the claim page does, one ticket every CLAIM_EVERY_MS.
  const claiming = (async () => {
    for (const ticket of event.tickets) {
      if (Date.now() - start >= ONE_WINDOW_MS + THREE_WINDOWS_MS) break;
      const wallet = Keypair.random().publicKey();
      const res = await fetch(`${rig.web}/api/qr/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: ticket.code, wallet }) });
      claimStatuses.push(res.status);
      if (res.status === 200) wallets.push(wallet);
      await new Promise((done) => setTimeout(done, CLAIM_EVERY_MS));
    }
  })();
  const ledgerPaid = async () => {
    let total = 0n;
    for (const wallet of [...wallets]) total += (await balance(rig, wallet)) ?? 0n;
    return Number(total / 10_000_000n);
  };
  const sampling = (async () => {
    let nextLedger = 0;
    while (!stop) {
      for (const [i, page] of pages.entries()) samples.push(await sample(page, i + 1));
      if (Date.now() >= nextLedger) {
        ledgerAt.push({ t: Date.now(), paid: await ledgerPaid() });
        nextLedger = Date.now() + 10_000;
      }
      await new Promise((done) => setTimeout(done, SAMPLE_EVERY_MS));
    }
  })();

  // Phase 1: one window for a minute. Phase 2: two more windows of the same browser for three minutes.
  await new Promise((done) => setTimeout(done, ONE_WINDOW_MS - (Date.now() - start)));
  for (const window of [2, 3]) {
    const page = await studio.context.newPage();
    watchReads(page, window, reads);
    await openStudio(page, event.projectId);
    pages.push(page);
  }
  await claiming;
  const claimsEnded = Date.now();

  // Every accepted claim lands on the ledger, then every window must show exactly that.
  await expect.poll(ledgerPaid, { timeout: 120_000, intervals: [2_000] }).toBe(wallets.length * AMOUNT);
  const truth = wallets.length * AMOUNT;
  ledgerAt.push({ t: Date.now(), paid: truth });
  const settled = Date.now();
  const finalProblems: string[] = [];
  for (const [i, page] of pages.entries()) {
    const deadline = Date.now() + 60_000;
    let shown = await sample(page, i + 1);
    while (Date.now() < deadline && !(shown.paid === truth && shown.confirmedRows === wallets.length && shown.rows === wallets.length && !shown.stale)) {
      await page.waitForTimeout(1_000);
      shown = await sample(page, i + 1);
    }
    if (!(shown.paid === truth && shown.confirmedRows === wallets.length && shown.rows === wallets.length && !shown.stale)) {
      const error = (await page.locator('main p').first().textContent().catch(() => null)) ?? '';
      finalProblems.push(`window ${i + 1}: Paid ${shown.paid} XLM, ${shown.confirmedRows} of ${shown.rows} rows confirmed, stale marker ${shown.stale}; ledger ${truth} XLM, ${wallets.length} payouts${shown.paid === null ? `; page says: ${error.slice(0, 120)}` : ''}`);
    }
  }
  const ended = Date.now();
  stop = true;
  await sampling;

  // Per minute (from the first claim): organizer reads and 429s, per window and in all.
  const minutes = Math.ceil((claimsEnded - start) / 60_000);
  const table: string[] = ['minute | windows | organizer reads (w1, w2, w3) | total | HTTP 429 | paid shown (w1, w2, w3) | ledger'];
  const perMinute: Array<{ minute: number; total: number; refused: number }> = [];
  for (let m = 0; m < minutes; m++) {
    const from = start + m * 60_000;
    const to = Math.min(from + 60_000, claimsEnded);
    const inMinute = reads.filter((r) => r.t >= from && r.t < to);
    const byWindow = [1, 2, 3].map((w) => inMinute.filter((r) => r.window === w).length);
    const refused = inMinute.filter((r) => r.status === 429).length;
    const last = [1, 2, 3].map((w) => samples.filter((s) => s.window === w && s.t < to).at(-1)?.paid ?? '-');
    const ledger = ledgerAt.filter((l) => l.t < to).at(-1)?.paid ?? '-';
    perMinute.push({ minute: m + 1, total: inMinute.length, refused });
    table.push(`${m + 1} | ${m === 0 ? 1 : 3} | ${byWindow.join(', ')} | ${inMinute.length} | ${refused} | ${last.join(', ')} | ${ledger}`);
  }
  const byRoute = Object.entries(reads.reduce<Record<string, number>>((acc, r) => ({ ...acc, [`${r.route}:${r.status}`]: (acc[`${r.route}:${r.status}`] ?? 0) + 1 }), {}));
  testInfo.annotations.push({ type: 'organizer reads per minute', description: table.join('\n') });
  testInfo.annotations.push({ type: 'organizer reads by route and status', description: byRoute.map(([k, v]) => `${k}=${v}`).join(', ') });
  testInfo.annotations.push({ type: 'claims', description: `${claimStatuses.length} claims, statuses ${[...new Set(claimStatuses)].join('/')}; settled on the ledger ${Math.round((settled - claimsEnded) / 1000)} s after the last claim; every window equal to it ${Math.round((ended - settled) / 1000)} s later` });

  // Truthfulness: a refused read must leave its window saying so, and no stale or contradictory figure may look current.
  const violations: string[] = [];
  for (const refused of reads.filter((r) => r.status === 429)) {
    const shown = samples.some((s) => s.window === refused.window && s.t >= refused.t && s.t <= refused.t + 8_000 && s.stale);
    if (!shown) violations.push(`window ${refused.window}: ${refused.route} refused (429) at +${Math.round((refused.t - start) / 1000)} s, no stale marker within 8 s`);
  }
  for (const w of [1, 2, 3]) {
    const mine = samples.filter((s) => s.window === w);
    for (let i = 1; i < mine.length; i++) {
      const [a, b] = [mine[i - 1], mine[i]];
      const disagree = (s: Sample) => s.paid !== null && s.paid !== s.confirmedRows * AMOUNT && !s.stale;
      if (disagree(a) && disagree(b)) violations.push(`window ${w}: Paid ${b.paid} XLM beside ${b.confirmedRows} confirmed rows (${b.confirmedRows * AMOUNT} XLM) at +${Math.round((b.t - start) / 1000)} s, no stale marker`);
      if (b.asOf !== null && b.t - b.asOf > 30_000 && !b.stale) violations.push(`window ${w}: figures from ${Math.round((b.t - b.asOf) / 1000)} s earlier at +${Math.round((b.t - start) / 1000)} s, no stale marker`);
    }
  }
  testInfo.annotations.push({ type: 'violations', description: violations.length ? `${violations.length}: ${violations.slice(0, 12).join(' | ')}` : 'none' });
  for (const note of testInfo.annotations) console.log(`[${note.type}]\n${note.description}`);

  testInfo.annotations.push({ type: 'at the end, each window against the ledger', description: finalProblems.length ? finalProblems.join(' | ') : 'every window equals the ledger' });
  console.log(`[at the end]\n${finalProblems.join('\n') || 'every window equals the ledger'}`);
  const oneWindow = perMinute[0].total;
  const threeWindows = perMinute.slice(2).map((m) => m.total);
  expect(claimStatuses.every((s) => s === 200), 'every claim accepted').toBe(true);
  expect(violations, 'no figure looks current while it is not').toEqual([]);
  expect(finalProblems, 'at the end every window equals the ledger').toEqual([]);
  expect(oneWindow, `one window needs well under half of the ${BEFORE} organizer reads a minute measured before`).toBeLessThanOrEqual(Math.floor(BEFORE / 2));
  for (const total of threeWindows) expect(total, 'three windows of one browser together cost about what one costs').toBeLessThanOrEqual(oneWindow + 6);
  await studio.context.close();
});
