import { expect, test, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi, guest } from '../support/api';
import { confirmedOnPage, expectCounters, guestBrowser, hostBrowser, xlmText } from '../support/browser';
import { moveClockPast, resetClock } from '../support/clock';
import { expectArrived, expectOnLedger, xlm } from '../support/ledger';
import { waitForOneMail } from '../support/mail';
import { loadRig } from '../support/rig';
import { createStandardInWizard } from '../support/wizard';
import { balanceOf, createQrEventPaced, cut, expectApiHealthy, expectReceipt, gotoClaim, newPayment, preparePeople, receiptHash, recordDialogs, reloadClaim, retry429, waitForClaimUrl, watchReceipts } from '../support/rehearsal-kit';
import { openRunEvidence } from '../support/rehearsal-evidence';
import { paidGifts, qrProgress, standardProgress } from '../../../src/lib/projectProgress';

/**
 * Open and track: a Standard project emails two 3 XLM gifts to people whose
 * Stellar keys are brand new (no account). Recipient 1 finds the gift on the
 * website through /open, once with the emailed link and once with the bare
 * token; opening pays nothing and Studio still shows the gift unclaimed. The
 * claim creates the account and pays exactly once; Studio's counters, statuses,
 * progress overview and Aura Points then tell the truth, and the Activity page
 * is read for what it shows. Recipient 2's gift times out: the link and /open
 * say so, nothing is paid, Studio shows it expired and the host takes the 3 XLM
 * back exactly once. A QR ticket code typed into /open opens the ticket; wrong
 * and old-style identifiers are explained. Every payment is read back from the
 * ledger; the receipt's hash is compared with the ledger's. Sim now; Testnet
 * runs it in real time with the product's shortest expiry (the rig's demo
 * minutes) and at most 6 XLM.
 */

const MINUTE = 60_000;
/** Sim: long, then the test clock jumps past it. Testnet: long enough for recipient 1 to open and claim first, which may take 150 s to be confirmed. */
const EXPIRY_MINUTES = { sim: 30, testnet: 5 } as const;
const tokenOf = (link: string) => new URL(link).pathname.split('/').pop()!;
const rowStatuses = (page: Page) => page.getByTestId('recipient-row').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-status')).sort());
const expectStatuses = (page: Page, statuses: string[], timeout?: number) => expect.poll(() => rowStatuses(page), { timeout }).toEqual(statuses);

/** The host's Aura Points as the API reports them. */
async function auraPoints(api: StudioApi): Promise<number> {
  const answer = await api.raw<{ auraPoints?: number; aura?: { auraPoints?: number } }>('GET', '/api/aura');
  expect(answer.status).toBe(200);
  return Number(answer.body.auraPoints ?? answer.body.aura?.auraPoints);
}

type ListProject = {
  id: string;
  kind: string;
  _count?: { recipients?: number };
  expiredGifts?: number;
  paidGifts?: number;
  savedSpots?: number;
  windowStatus?: string | null;
  qrEvent?: { redeemed?: number; generated?: number; poolSize?: number; amountAtomic?: string; paidAtomic?: string } | null;
};
/** The list's per-row rule, from the same module the app uses (src/lib/projectProgress.ts), used only to take other projects out of the total. */
function listRowStats(p: ListProject) {
  const claimed = p.qrEvent?.redeemed || 0;
  if (p.kind !== 'QR_EVENT') return standardProgress({ recipients: p._count?.recipients ?? 0, paid: p.paidGifts ?? claimed, expired: p.expiredGifts ?? 0 });
  return qrProgress({
    generated: p.qrEvent?.generated || 0,
    gifts: p.qrEvent?.poolSize,
    claimed,
    paid: paidGifts(p.qrEvent?.paidAtomic, p.qrEvent?.amountAtomic, claimed),
    savedSpots: p.savedSpots ?? 0,
    windowStatus: p.windowStatus,
  });
}

/**
 * This project's share of the Gift Status Overview on the projects list. The
 * overview adds up every project of the host (on Testnet the host has others,
 * whose events may end during the run), so the other projects' rows, read from
 * the same list a moment later, are taken out.
 */
async function overview(page: Page, api: StudioApi, projectId: string) {
  await page.goto('/studio/projects');
  const read = async (key: string) => Number(/\((\d+)\)/.exec((await page.getByTestId(`overview-${key}`).innerText()) ?? '')?.[1]);
  await expect(page.getByTestId('overview-opened')).toBeVisible();
  const ui = { opened: await read('opened'), pending: await read('pending'), expired: await read('expired') };
  const list = await api.raw<{ projects: ListProject[] }>('GET', '/api/qr/projects');
  expect(list.status).toBe(200);
  const others = list.body.projects.filter((p) => p.id !== projectId).map(listRowStats);
  const sum = (key: 'opened' | 'pending' | 'expired') => others.reduce((n, s) => n + s[key], 0);
  return { opened: ui.opened - sum('opened'), pending: ui.pending - sum('pending'), expired: ui.expired - sum('expired') };
}

/** Types an identifier into /open as a person would and presses Open Now. */
async function openThrough(page: Page, identifier: string) {
  await page.goto('/open');
  await page.getByTestId('open-gift-link').fill(identifier);
  await page.getByRole('button', { name: 'Open Now' }).click();
}

/** What the projects list's Gift Status Overview showed, kept for the defect test below. */
const overviewFacts = { afterClaim: null as null | Record<string, number>, afterExpiry: null as null | Record<string, number> };

test.describe.configure({ mode: 'serial' });

test('Open and track: emailed gifts to brand-new wallets, found through /open, one claimed once, one expired and taken back', async ({ browser }, testInfo) => {
  const rig = loadRig();
  const testnet = rig.mode === 'testnet';
  test.setTimeout((testnet ? 20 : 8) * MINUTE);
  const run = Date.now().toString(36);
  const note = (type: string, description: string) => testInfo.annotations.push({ type, description });
  const people = await preparePeople(rig, { freshGuestB: false }); // the host only; recipients are new random keys
  const host = people.host;
  const r1 = Keypair.random().publicKey();
  const r2 = Keypair.random().publicKey();
  const inbox = [`open-r1-${run}@inbox.test`, `open-r2-${run}@inbox.test`];
  const evidence = await openRunEvidence(rig, 'open-and-track', { host: host.publicKey(), recipient1: r1, recipient2: r2 });
  const giftId = (name: string) => `open-and-track-${run}-${name}`;
  const dialogs: Array<{ type: string; message: string }> = [];
  if (!testnet) resetClock(rig);
  const api = await StudioApi.signIn(rig, host);
  const studio = await hostBrowser(browser, rig, host);
  const page = studio.page;
  recordDialogs(page, dialogs);
  let projectId = '';
  let distribution = '';
  let links: string[] = [];
  let before = { opened: 0, pending: 0, expired: 0 };
  let afterClaim = { opened: 0, pending: 0, expired: 0 };
  const aura0 = await auraPoints(api);

  try {
    await test.step('1. the host lists two recipients at 3 XLM (6 XLM due) and funds it with the wallet', async () => {
      projectId = await createStandardInWizard(page, { name: `Open and track ${run}`, budgetXlm: 6 });
      await page.getByTestId('recipients-mode-manual').click();
      for (const [i, email] of inbox.entries()) {
        await page.getByTestId('manual-name').fill(`Recipient ${i + 1}`);
        await page.getByTestId('manual-email').fill(email);
        await page.getByTestId('manual-amount').fill('3');
        await page.getByTestId('manual-add').click();
      }
      await page.getByTestId('recipients-submit').click();
      await expect(page.getByTestId('recipient-row')).toHaveCount(2);
      await expect(page.getByTestId('standard-total-due')).toHaveText(xlmText(6));
      await page.goto(`/studio/projects/${projectId}`);
      await page.getByTestId('standard-prepare-funding').click();
      await expect(page.getByTestId('funding-amount-due')).toHaveText(xlmText(6));
      // The gifts' time starts when they are sent, after this payment: it has to be enough for the claim before anything is paid.
      expect(EXPIRY_MINUTES[rig.mode] * MINUTE, 'opening twice and claiming need five minutes; raise EXPIRY_MINUTES before anything is paid').toBeGreaterThanOrEqual(5 * MINUTE);
      await page.getByTestId('fund-with-wallet').click();
      await expect(page.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 90_000 });
      const funding = await api.funding(projectId);
      distribution = funding.deposit!.destination;
      expect([funding.fundedAtomic, funding.excessAtomic, funding.deposits.length]).toEqual([String(xlm(6)), '0', 1]);
      await retry429(() => expectOnLedger(rig, funding.deposits[0].txHash, { type: 'payment', source: host.publicKey(), destination: distribution, amount: xlm(6), memo: funding.deposit!.memo }));
      await evidence.tx(funding.deposits[0].txHash, { label: 'host funds two 3 XLM emailed gifts, with the project memo', kind: 'gift-funding' });
      expect([await balanceOf(rig, r1), await balanceOf(rig, r2)], 'both recipients have no Stellar account yet').toEqual([null, null]);
    });

    await test.step('2. sending emails two distinct gift links with the shortest expiry', async () => {
      const sentAt = new Date();
      await page.getByTestId('standard-expiry-minutes').fill(String(EXPIRY_MINUTES[rig.mode]));
      await page.getByTestId('standard-send').click();
      await expectStatuses(page, ['issued', 'issued']);
      links = [];
      for (const to of inbox) links.push((await waitForOneMail(rig, { to, since: sentAt })).links.find((l) => l.includes('/claim-pass/')) ?? '');
      expect(links.every((l) => /^[0-9a-f]{64}$/.test(tokenOf(l))), 'each email carries a /claim-pass/ link with a 64-character token').toBe(true);
      expect(links[0] === links[1]).toBe(false);
      note('what each email shows the recipient', `a link ${new URL(links[0]).origin}/claim-pass/${cut(tokenOf(links[0]))} (no shorter gift reference)`);
      evidence.gift({ id: giftId('recipient-1'), label: 'emailed gift to recipient 1, a brand-new wallet', amountStroops: xlm(3), recipient: r1 });
      evidence.gift({ id: giftId('recipient-2-expires'), label: 'emailed gift to recipient 2, left to expire and taken back: never paid', amountStroops: xlm(3), recipient: r2, expectedPayouts: 0 });
      before = await overview(page, api, projectId);
      expect(before, 'this project in the overview after sending: two pending').toEqual({ opened: 0, pending: 2, expired: 0 });
      note('overview after sending', JSON.stringify(before));
    });

    await test.step('3. recipient 1 finds the gift through /open with the link, then with the bare token; opening pays nothing', async () => {
      const viaLink = await guestBrowser(browser, rig, true);
      await openThrough(viaLink.page, links[0]);
      await waitForClaimUrl(viaLink.page, /\/claim-pass\/[0-9a-f]{64}$/);
      expect(tokenOf(viaLink.page.url()) === tokenOf(links[0]), 'the link opens its own gift').toBe(true);
      await expect(viaLink.page.getByTestId('claim-amount')).toHaveText(xlmText(3));
      await viaLink.context.close();

      const viaToken = await guestBrowser(browser, rig, true);
      await openThrough(viaToken.page, tokenOf(links[0]));
      await waitForClaimUrl(viaToken.page, /\/claim-pass\/[0-9a-f]{64}$/);
      expect(tokenOf(viaToken.page.url()) === tokenOf(links[0]), 'the bare token opens the same gift').toBe(true);
      await expect(viaToken.page.getByTestId('claim-amount')).toHaveText(xlmText(3));
      await viaToken.context.close();

      expect(await api.payouts(projectId), 'opening pays nothing').toEqual([]);
      expect(await balanceOf(rig, r1)).toBeNull();
      await page.goto(`/studio/projects/${projectId}`);
      await expectStatuses(page, ['issued', 'issued']);
      note('viewed but not claimed', 'Studio shows recipient 1 as "issued" after two views: the product records no view (see the report)');
      await expectCounters(page, { funded: 6, paid: 0, reserved: 6, available: 0, refunded: 0 });
    });

    await test.step('4. recipient 1 claims to the brand-new key: the payout creates the account and pays exactly once', async () => {
      const ends = Date.parse((await api.recipients(projectId)).find((r) => r.email === inbox[0])!.pass!.expiresAt);
      expect(ends - Date.now(), 'the claim needs the gift still open; raise EXPIRY_MINUTES if the network is slow').toBeGreaterThan(20_000);
      const phone = await guestBrowser(browser, rig, true);
      const polled = watchReceipts(phone.page);
      await openThrough(phone.page, tokenOf(links[0]));
      await phone.page.getByTestId('wallet-address-input').fill(r1);
      await phone.page.getByTestId('claim-confirm').click();
      await confirmedOnPage(phone.page);
      await expectArrived(rig, r1, xlm(3));
      const paid = await newPayment(rig, r1, distribution, [], evidence.sinceLedger, await receiptHash(phone.page));
      expect([paid.type, paid.amount]).toEqual(['create_account', xlm(3)]);
      await evidence.tx(paid.hash, { label: 'payout of recipient 1\'s gift (creates the account)', kind: 'gift-payout', giftId: giftId('recipient-1') });
      await expectReceipt(phone.page, paid.hash, polled);
      await reloadClaim(phone.page);
      await expectReceipt(phone.page, paid.hash, polled);
      await expect(phone.page.getByTestId('claim-error')).toHaveCount(0);
      await phone.context.close();
      const replay = await guest.redeemPass(rig, tokenOf(links[0]), Keypair.random().publicKey());
      expect([replay.status, replay.body.error]).toEqual([400, 'already_redeemed']);
      const payouts = await api.payouts(projectId);
      expect(payouts.map((p) => [p.kind, p.status, p.destination, p.amountAtomic, p.txHash])).toEqual([['GIFT', 'confirmed', r1, String(xlm(3)), paid.hash]]);
      await retry429(() => expectOnLedger(rig, paid.hash, { type: 'create_account', source: distribution, destination: r1, amount: xlm(3) }));
    });

    await test.step('5. Studio tells the truth: counters, statuses, progress overview, Aura Points; the Activity page is read', async () => {
      await page.goto(`/studio/projects/${projectId}`);
      await expectCounters(page, { funded: 6, paid: 3, reserved: 3, available: 0, refunded: 0 });
      await expectStatuses(page, ['issued', 'opened']);
      await expect.poll(() => auraPoints(api), { timeout: 45_000, intervals: [3000] }).toBe(aura0 + 10);
      await page.reload();
      await expect(page.getByTestId('aura-points').first()).toHaveText(String(aura0 + 10));
      afterClaim = await overview(page, api, projectId);
      overviewFacts.afterClaim = afterClaim;
      note('overview after the claim', JSON.stringify(afterClaim));
      expect(afterClaim).toEqual({ opened: before.opened + 1, pending: before.pending - 1, expired: before.expired });
      // The Activity page: what does the host see of these gifts there?
      await page.goto('/activity');
      await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible();
      await page.waitForLoadState('networkidle');
      const body = (await page.locator('main').first().innerText()).replace(/\s+/g, ' ');
      const mentions = { projectName: body.includes(`Open and track ${run}`), threeXlm: /\b3(\.0+)? XLM\b/.test(body) };
      note('Activity page after a confirmed Studio gift', JSON.stringify(mentions) + ' ' + body.slice(0, 200));
    });

    await test.step('6. recipient 2\'s gift times out: the link and /open say so, nothing is paid, Studio shows it expired', async () => {
      const r2Pass = (await api.recipients(projectId)).find((r) => r.email === inbox[1])!.pass!;
      const expiresAt = new Date(r2Pass.expiresAt);
      if (!testnet) moveClockPast(rig, expiresAt);
      const waitMs = Math.max(0, expiresAt.getTime() - Date.now()) + 90_000;
      await expect
        .poll(async () => (await api.recipients(projectId)).find((r) => r.email === inbox[1])?.status.toLowerCase(), { timeout: waitMs, intervals: [3000] })
        .toBe('expired');
      for (const how of ['link', 'token'] as const) {
        const g = await guestBrowser(browser, rig, true);
        if (how === 'link') await gotoClaim(g.page, links[1]);
        else await openThrough(g.page, tokenOf(links[1]));
        await expect(g.page.getByText('Gift expired'), `the ${how} says the gift expired`).toBeVisible();
        await expect(g.page.getByTestId('claim-confirm')).toHaveCount(0);
        await g.context.close();
      }
      const late = await guest.redeemPass(rig, tokenOf(links[1]), r2);
      expect([late.status, late.body.error]).toEqual([400, 'pass_expired']);
      expect(await balanceOf(rig, r2), 'recipient 2 was never paid and still has no account').toBeNull();
      await page.goto(`/studio/projects/${projectId}`);
      await expectStatuses(page, ['expired', 'opened']);
      await expectCounters(page, { funded: 6, paid: 3, reserved: 0, available: 3, refunded: 0 });
      const afterExpiry = await overview(page, api, projectId);
      overviewFacts.afterExpiry = afterExpiry;
      note('overview after the expiry', JSON.stringify(afterExpiry));
      // The project page is right (above); the list's overview is checked by the last test below.
      expect(afterExpiry.opened, 'the overview still counts the claimed gift').toBe(afterClaim.opened);
    });

    await test.step('7. the host takes the unspent 3 XLM back, exactly once', async () => {
      const hostBefore = (await balanceOf(rig, host.publicKey()))!;
      await page.goto(`/studio/projects/${projectId}`);
      await page.getByTestId('refund-unspent').click();
      await page.getByTestId('refund-confirm').click();
      await confirmedOnPage(page, 'refund-status');
      await expectArrived(rig, host.publicKey(), hostBefore + xlm(3));
      const refund = await newPayment(rig, host.publicKey(), distribution, [], evidence.sinceLedger);
      expect([refund.type, refund.amount]).toEqual(['payment', xlm(3)]);
      await evidence.tx(refund.hash, { label: 'refund of recipient 2\'s expired gift to the host', kind: 'refund' });
      const shown = await page.getByTestId('refund-status').innerText();
      if (/[0-9a-f]{64}/.test(shown)) expect(/[0-9a-f]{64}/.exec(shown)![0], 'the refund hash Studio shows is the ledger\'s').toBe(refund.hash);
      const again = await api.refund(projectId);
      expect([again.status, again.body.error]).toEqual([409, 'nothing_to_refund']);
      const payouts = await api.payouts(projectId);
      expect(payouts.filter((p) => p.kind === 'REFUND').map((p) => [p.status, p.destination, p.amountAtomic, p.txHash])).toEqual([['confirmed', host.publicKey(), String(xlm(3)), refund.hash]]);
      await page.reload();
      await expectCounters(page, { funded: 6, paid: 3, reserved: 0, available: 0, refunded: 3 });
    });

    await test.step('8. /open: a ticket code opens its ticket; wrong, unknown and old-style identifiers are explained', async () => {
      const { tickets } = await createQrEventPaced(api, { name: `Open ticket ${run}`, poolSize: 1, amountXlm: 1, startsInMs: -MINUTE, endsInMs: 60 * MINUTE });
      const code = tickets[0].code;
      const g = await guestBrowser(browser, rig, true);
      recordDialogs(g.page, dialogs);
      const outcomes: Record<string, string> = {};
      await openThrough(g.page, code);
      await waitForClaimUrl(g.page, /\/qr-claim\?code=/);
      expect(new URL(g.page.url()).searchParams.get('code') === code, 'the typed ticket code opens that ticket').toBe(true);
      await expect(g.page.getByText('Event not open').or(g.page.getByTestId('claim-amount'))).toBeVisible();
      outcomes['ticket code'] = `opens /qr-claim for ticket ${cut(code)} (${(await g.page.getByText('Event not open').count()) ? 'unfunded event: "Event not open"' : 'claimable'})`;

      const cases: Array<[string, string, RegExp]> = [
        ['garbage', 'hello there!', /Paste the link from your gift email/],
        ['old envelope link', `${rig.web}/claim/ab12cd34ef`, /old gift envelope/],
        ['old short link', '/c/ab12cd34ef', /old gift envelope/],
        ['old open link', `${rig.web}/open/ab12cd34ef`, /old gift envelope/],
      ];
      for (const [label, value, explained] of cases) {
        await openThrough(g.page, value);
        await expect(g.page.getByRole('alert'), label).toHaveText(explained);
        expect(new URL(g.page.url()).pathname, `${label} stays on /open`).toBe('/open');
        outcomes[label] = (await g.page.getByRole('alert').innerText()).slice(0, 80);
      }
      // Well-formed but unknown: the gift and ticket pages explain instead of failing.
      await openThrough(g.page, 'f'.repeat(64));
      await expect(g.page.getByTestId('claim-error')).toBeVisible();
      outcomes['unknown token'] = (await g.page.getByTestId('claim-error').innerText()).slice(0, 80);
      await openThrough(g.page, 'NOPE1234');
      await expect(g.page.getByTestId('claim-error')).toBeVisible();
      outcomes['unknown ticket code'] = (await g.page.getByTestId('claim-error').innerText()).slice(0, 80);
      // A used link: the receipt, not an error.
      await openThrough(g.page, tokenOf(links[0]));
      await expect(g.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      outcomes['used link'] = 'shows the confirmed receipt';
      await g.context.close();
      note('/open outcomes', JSON.stringify(outcomes));
      expect(outcomes['unknown token']).toMatch(/not found|expired/i);
      expect(outcomes['unknown ticket code']).toMatch(/could not find|not found/i);
    });

    await test.step('final: the ledger holds one payout, one refund, nothing for recipient 2; no browser dialogs', async () => {
      expect([await balanceOf(rig, r1), await balanceOf(rig, r2)]).toEqual([xlm(3), null]);
      const funding = await api.funding(projectId);
      expect([funding.fundedAtomic, funding.paidAtomic, funding.reservedAtomic, funding.availableAtomic, funding.refundedAtomic]).toEqual([String(xlm(6)), String(xlm(3)), '0', '0', String(xlm(3))]);
      note('browser dialogs', dialogs.length ? JSON.stringify(dialogs) : 'none');
      expect(dialogs).toEqual([]);
    });
  } finally {
    if (!testnet) resetClock(rig);
    await studio.context.close();
    await evidence.finish();
  }
});

test('the projects list counts an expired Standard gift as expired, not pending, as the project page does', async () => {
  // The list used to count every unclaimed recipient as pending (expired: 0) while the project page showed the gift
  // expired; the list endpoint now sends each Standard project's expired gifts (expiredGifts) and listStats uses them.
  await expectApiHealthy(loadRig());
  expect(overviewFacts.afterClaim, 'the overview was read after the claim').not.toBeNull();
  expect(overviewFacts.afterExpiry, 'the overview was read after the expiry').not.toBeNull();
  const before = overviewFacts.afterClaim!;
  const after = overviewFacts.afterExpiry!;
  expect(after, 'overview-expired-standard-gift').toEqual({ opened: before.opened, pending: before.pending - 1, expired: before.expired + 1 });
});
