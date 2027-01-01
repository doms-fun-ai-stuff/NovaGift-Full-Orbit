import { expect, test, type Browser, type Page } from '@playwright/test';
import { StudioApi, guest, type Funding } from '../support/api';
import { confirmedOnPage, downloadTicketPng, expectCounters, guestBrowser, hostBrowser, ticketRow, xlmText } from '../support/browser';
import { moveClockPast, resetClock } from '../support/clock';
import { pressToCreate } from '../support/creations';
import { expectArrived, expectOnLedger, expectSpent, xlm } from '../support/ledger';
import { listMail, waitForOneMail } from '../support/mail';
import { decodeQrPng } from '../support/qr';
import { loadRig, type Rig } from '../support/rig';
import { createEventInWizard, toMinute } from '../support/wizard';
import { balanceOf, completionPct, cut, expectReceipt, gotoClaim, newPayment, paymentsInto, pngFacts, preparePeople, receiptHash, recordDialogs, redactUrl, reloadClaim, retry429, ticketFacts, watchReceipts } from '../support/rehearsal-kit';
import { openRunEvidence } from '../support/rehearsal-evidence';

/**
 * The persona rehearsal: real people in separate browser contexts on one rig.
 * A host makes an event of two 3 XLM gifts, funds it and exports both QR images
 * through the page's own download control; the decoded image bytes are what the
 * guests open. Guest B saves a spot first, guest C competes for B's ticket and
 * fails, guest A still claims; B closes the browser and comes back through the
 * real reminder email. Every claim is then repeated, rescanned and refreshed.
 * Then roles swap: guest A hosts a 1 XLM gift through a new QR code, and A and B
 * send each other a front-door gift. Payouts are read back from the ledger.
 * Sim now; RIG_MODE=testnet runs the same steps in real time later.
 */

const MINUTE = 60_000;
const HASH = /^[0-9a-f]{64}$/;
/** Sim: an hour, then the test clock jumps past it. Testnet: real time, long enough for B, C and A to act. */
const EVENT_ENDS_AFTER_MS = { sim: 60 * MINUTE, testnet: 7 * MINUTE } as const;
/** Network fees one payment may cost on top of the amount (the app caps a fee at 10,000 stroops). */
const MAX_FEES = 10_000n;

/**
 * Claims and Save My Spot need the event still open; on Testnet a slow ledger could outrun the window. A deposit needs
 * more than that: nothing is paid into an event that would end before its guests have acted.
 */
function expectWindowOpen(endAt: Date, action: string, needMs = 20_000) {
  expect(endAt.getTime() - Date.now(), `${action} needs the event still open; raise EVENT_ENDS_AFTER_MS if Testnet is slow`).toBeGreaterThan(needMs);
}

const balanced = (f: Funding) =>
  BigInt(f.paidAtomic) + BigInt(f.reservedAtomic) + BigInt(f.availableAtomic) + BigInt(f.excessAtomic) + BigInt(f.refundedAtomic) === BigInt(f.fundedAtomic);
const tokenOf = (link: string) => new URL(link).pathname.split('/').pop()!;

/** Save My Spot as a guest's browser asks for it (no session). */
async function saveSpotApi(rig: Rig, body: { projectId: string; code: string; email: string }) {
  const res = await fetch(`${rig.web}/api/qr/passes/issue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, error: ((await res.json().catch(() => ({}))) as { error?: string }).error };
}

/** The front door with the sender's wallet connected (the dev wallet holds that person's key). */
async function openFrontDoor(page: Page) {
  await page.goto('/create');
  const connect = page.getByTestId('gift-connect');
  const send = page.getByTestId('gift-send');
  const another = page.getByRole('button', { name: 'Send another gift' });
  await expect(connect.or(send).or(another)).toBeVisible();
  if (await another.isVisible()) await another.click();
  if (await connect.isVisible()) await connect.click();
  await expect(send).toBeVisible();
}

test('Persona journey: host, guests A, B (saves and returns) and C (competes), then roles swap', async ({ browser }, testInfo) => {
  const rig = loadRig();
  const testnet = rig.mode === 'testnet';
  test.setTimeout((testnet ? 35 : 14) * MINUTE);
  const run = Date.now().toString(36);
  const people = await preparePeople(rig);
  const A = people.guestA.publicKey();
  const B = people.guestB.publicKey();
  const C = people.guestC;
  const inbox = { a: `persona-a-${run}@inbox.test`, b: `persona-b-${run}@inbox.test`, c: `persona-c-${run}@inbox.test` };
  const dialogs: Array<{ type: string; message: string }> = [];
  const note = (type: string, description: string) => testInfo.annotations.push({ type, description });
  const open = async (who: string, phone = false) => {
    const g = await guestBrowser(browser as Browser, rig, phone);
    recordDialogs(g.page, dialogs);
    note('fresh context', who);
    return { ...g, polled: watchReceipts(g.page) };
  };

  // REHEARSAL_EVIDENCE: the run file the wallet tester's audit reads (nothing is written when unset).
  const evidence = await openRunEvidence(rig, 'persona', { host: people.host.publicKey(), guestA: A, guestB: B, guestC: C });
  const giftId = (name: string) => `persona-${run}-${name}`;
  if (!testnet) resetClock(rig);
  const api = await StudioApi.signIn(rig, people.host);
  const studio = await hostBrowser(browser, rig, people.host);
  const hostPage = studio.page;
  recordDialogs(hostPage, dialogs);
  const endAt = toMinute(Date.now() + EVENT_ENDS_AFTER_MS[rig.mode]);
  let projectId = '';
  let distribution = '';
  let studioUrl = '';
  const decoded: string[] = [];
  let ticketA = '';
  let ticketB = '';
  let spotSavedAt = new Date();
  let spotSavedLink = '';
  let reminderLink = '';
  let aBefore = 0n;
  let hashA = '';
  let hashB = '';
  let hashSwap = '';
  const hostPark = () => hostPage.goto('about:blank');

  try {
    await test.step('1. the host creates an event of two 3 XLM gifts in the wizard and funds it', async () => {
      projectId = await createEventInWizard(hostPage, { name: `Volunteer Night ${run}`, budgetXlm: 6, gifts: 2, amountXlm: 3, codes: 2, endAt });
      studioUrl = `/studio/projects/${projectId}`;
      await hostPage.goto(studioUrl);
      await expect(hostPage.getByTestId('funding-status')).toHaveText(/Not funded/);
      await expect(hostPage.getByTestId('progress-not-open')).toBeVisible();
      distribution = (await api.funding(projectId)).deposit!.destination;
      expectWindowOpen(endAt, 'the host\'s deposit', 5 * MINUTE);
      await hostPage.getByTestId('fund-with-wallet').click();
      await expect(hostPage.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 90_000 });
      await hostPage.getByTestId('activate-project').click();
      await expect(hostPage.getByText('Event active')).toBeVisible();
      await expectCounters(hostPage, { funded: 6, paid: 0, reserved: 0, available: 6 });
      const funding = await api.funding(projectId);
      expect([funding.fundedAtomic, funding.excessAtomic, funding.deposits.length]).toEqual([String(xlm(6)), '0', 1]);
      await retry429(() => expectOnLedger(rig, funding.deposits[0].txHash, { type: 'payment', source: people.host.publicKey(), destination: distribution, amount: xlm(6), memo: funding.deposit!.memo }));
      await evidence.tx(funding.deposits[0].txHash, { label: 'host funds Volunteer Night, 6 XLM with the event memo', kind: 'gift-funding' });
      expect(balanced(funding)).toBe(true);
      await hostPage.reload();
      expect(await completionPct(hostPage), 'no progress before any claim').toBe(0);
    });

    await test.step('2. both QR images come from the page\'s PNG buttons and decode to two different tickets of this event', async () => {
      const rows = hostPage.getByTestId('ticket-row');
      await expect(rows).toHaveCount(2);
      const codesOnPage = await rows.evaluateAll((list) => list.map((r) => r.getAttribute('data-code') ?? ''));
      for (const [i, code] of codesOnPage.entries()) {
        const png = testInfo.outputPath(`persona-ticket-${i + 1}.png`);
        await downloadTicketPng(hostPage, code, png);
        const facts = pngFacts(png);
        expect(facts.signature, 'the download is a real PNG file').toBe(true);
        expect(facts.width).toBeGreaterThanOrEqual(200);
        decoded.push(decodeQrPng(png)); // the exported file's own pixels, never a QR rebuilt from data
        note('decoded ticket', `${i + 1}: ${redactUrl(decoded[i])} (${facts.bytes} bytes, ${facts.width}x${facts.height})`);
      }
      const facts = decoded.map(ticketFacts);
      const web = new URL(rig.web).origin;
      expect(facts.map((f) => [f.origin, f.route, f.params.join(',')])).toEqual([[web, '/qr-claim', 'code'], [web, '/qr-claim', 'code']]);
      expect(facts[0].code === facts[1].code, 'the two images carry different tickets').toBe(false);
      expect(facts.map((f) => f.code === codesOnPage[facts.indexOf(f)]), 'each image carries the code of its own row').toEqual([true, true]);
      for (const f of facts) {
        const t = await guest.ticket(rig, f.code);
        const body = t.body as unknown as { projectId?: string; eventName?: string; status: string; amount?: string };
        expect([t.status, body.projectId, body.eventName, body.status], `ticket ${cut(f.code)} belongs to this event`).toEqual([200, projectId, `Volunteer Night ${run}`, 'ACTIVE']);
      }
      [ticketA, ticketB] = facts.map((f) => f.code);
      evidence.gift({ id: giftId('ticket-1'), label: `Volunteer Night ticket 1 (${cut(ticketA)}), guest A's`, amountStroops: xlm(3), recipient: A, refusedClaimants: [C] });
      evidence.gift({ id: giftId('ticket-2'), label: `Volunteer Night ticket 2 (${cut(ticketB)}), guest B's saved spot`, amountStroops: xlm(3), recipient: B, refusedClaimants: [C] });
      await hostPark();
    });

    await test.step('3. guest B scans B\'s image first, while A\'s ticket is still free, saves a spot and closes the browser', async () => {
      expectWindowOpen(endAt, 'Save My Spot');
      spotSavedAt = new Date();
      const b = await open('guest B (first visit)', true);
      await gotoClaim(b.page, decoded[1]);
      await expect(b.page.getByTestId('claim-amount')).toHaveText(xlmText(3));
      expect((await guest.ticket(rig, ticketA)).body).toMatchObject({ status: 'ACTIVE', reserved: false });
      expect(await api.payouts(projectId), 'opening a ticket pays nothing').toEqual([]);
      await b.page.getByTestId('save-my-spot').click();
      await b.page.getByTestId('save-my-spot-email').fill(inbox.b);
      await b.page.getByTestId('save-my-spot-submit').click();
      await expect(b.page.getByTestId('spot-saved')).toBeVisible();
      await b.context.close(); // B closes the browser
      const confirmation = await waitForOneMail(rig, { to: inbox.b, subject: /spot is saved/i, since: spotSavedAt });
      spotSavedLink = confirmation.links.find((l) => l.includes('/claim-pass/')) ?? '';
      expect(spotSavedLink, 'the confirmation carries a Claim Pass link').not.toBe('');
      expect((await guest.ticket(rig, ticketB)).body).toMatchObject({ reserved: true });
      expect((await guest.ticket(rig, ticketA)).body, 'A\'s ticket stays free').toMatchObject({ status: 'ACTIVE', reserved: false, active: true });
      const funding = await api.funding(projectId);
      expect([funding.reservedAtomic, funding.availableAtomic, funding.paidAtomic]).toEqual([String(xlm(3)), String(xlm(3)), '0']);
    });

    await test.step('4. guest C competes for B\'s ticket: the page holds it, a claim and a second Save My Spot are refused', async () => {
      const c = await open('guest C', true);
      await gotoClaim(c.page, decoded[1]);
      await expect(c.page.getByTestId('ticket-reserved')).toBeVisible();
      await expect(c.page.getByTestId('claim-confirm')).toHaveCount(0);
      await expect(c.page.getByTestId('save-my-spot')).toHaveCount(0);
      await c.context.close();
      const claim = await guest.claim(rig, ticketB, C);
      expect([claim.status, claim.body.error]).toEqual([409, 'code_reserved']);
      const steal = await saveSpotApi(rig, { projectId, code: ticketB, email: inbox.c });
      note('C Save My Spot on B\'s ticket', `HTTP ${steal.status} ${steal.error ?? ''}`);
      expect([steal.status, steal.error], 'a second Save My Spot on a held ticket is refused').toEqual([409, 'code_reserved']);
      expect(await balanceOf(rig, C)).toBeNull();
      expect(await listMail(rig, { to: inbox.c })).toHaveLength(0);
      evidence.gift({ id: giftId('c-takes-held-ticket-2'), label: 'guest C claims, then saves a spot on, B\'s held ticket 2: refused, never paid', amountStroops: xlm(3), recipient: C, expectedPayouts: 0 });
    });

    await test.step('5. guest A scans A\'s image and is paid exactly 3 XLM, once; Studio shows 50%', async () => {
      expectWindowOpen(endAt, 'guest A\'s claim');
      aBefore = (await balanceOf(rig, A))!;
      const a = await open('guest A', true);
      await gotoClaim(a.page, decoded[0]);
      await expect(a.page.getByTestId('claim-amount')).toHaveText(xlmText(3));
      await a.page.getByTestId('wallet-address-input').fill(A);
      await a.page.getByTestId('claim-confirm').dblclick(); // a double tap is one claim
      await expect(a.page.getByTestId('claim-success')).toBeVisible();
      await confirmedOnPage(a.page);
      await expectArrived(rig, A, aBefore + xlm(3));
      const paid = await newPayment(rig, A, distribution, [], evidence.sinceLedger, await receiptHash(a.page));
      expect([paid.type, paid.amount]).toEqual(['payment', xlm(3)]);
      hashA = paid.hash;
      await evidence.tx(hashA, { label: 'payout of ticket 1 to guest A', kind: 'gift-payout', giftId: giftId('ticket-1') });
      await expectReceipt(a.page, hashA, a.polled); // the ticket view, as claimed
      await reloadClaim(a.page);
      await expect(a.page.getByTestId('ticket-used')).toBeVisible();
      await expectReceipt(a.page, hashA, a.polled); // the ticket view, refreshed
      await a.context.close();
      const payouts = await api.payouts(projectId);
      expect(payouts.map((p) => [p.status, p.destination, p.amountAtomic, p.txHash])).toEqual([['confirmed', A, String(xlm(3)), hashA]]);
      await retry429(() => expectOnLedger(rig, hashA, { type: 'payment', source: distribution, destination: A, amount: xlm(3) }));
      expect((await guest.ticket(rig, ticketB)).body, 'B\'s spot is still held').toMatchObject({ reserved: true });

      await hostPage.goto(studioUrl);
      await expectCounters(hostPage, { funded: 6, paid: 3, reserved: 3, available: 0 });
      expect(await completionPct(hostPage), 'progress after one payment').toBe(50);
      await expect(await ticketRow(hostPage, ticketA)).toHaveAttribute('data-status', 'used');
      await expect(await ticketRow(hostPage, ticketB)).toHaveAttribute('data-status', 'reserved');
      await hostPark();
    });

    await test.step('6. after the event the real scheduler reminds B once; B returns in a fresh context and is paid 3 XLM, once', async () => {
      if (!testnet) moveClockPast(rig, endAt);
      const untilEndMs = Math.max(0, endAt.getTime() - Date.now());
      const notSpotSaved = /^(?!.*spot is saved)/i;
      const reminder = await waitForOneMail(rig, { to: inbox.b, subject: notSpotSaved, since: spotSavedAt }, untilEndMs + 90_000);
      reminderLink = reminder.links.find((l) => l.includes('/claim-pass/')) ?? '';
      expect(reminderLink, 'the reminder carries a Claim Pass link').not.toBe('');
      note('reminder link', redactUrl(reminderLink));
      await hostPage.waitForTimeout(3 * rig.reminderIntervalMs + 2000);
      expect(await listMail(rig, { to: inbox.b, subject: notSpotSaved, since: spotSavedAt }), 'one reminder, several scheduler runs later').toHaveLength(1);

      const b = await open('guest B (returns from the reminder)');
      await gotoClaim(b.page, reminderLink);
      await expect(b.page.getByTestId('claim-amount')).toHaveText(xlmText(3));
      await b.page.getByTestId('wallet-address-input').fill(B);
      await b.page.getByTestId('claim-confirm').click();
      await expect(b.page.getByTestId('claim-success')).toBeVisible();
      await confirmedOnPage(b.page);
      await expectArrived(rig, B, xlm(3));
      const paid = await newPayment(rig, B, distribution, [], evidence.sinceLedger, await receiptHash(b.page));
      expect([paid.type, paid.amount]).toEqual(['create_account', xlm(3)]);
      hashB = paid.hash;
      await evidence.tx(hashB, { label: 'payout of ticket 2 to guest B (creates the account)', kind: 'gift-payout', giftId: giftId('ticket-2') });
      await expectReceipt(b.page, hashB, b.polled); // the Claim Pass view, as claimed
      await reloadClaim(b.page);
      await expectReceipt(b.page, hashB, b.polled); // the Claim Pass view, refreshed
      await expect(b.page.getByTestId('claim-error')).toHaveCount(0);
      await expect(b.page.getByText(/Oops/)).toHaveCount(0);
      await b.context.close();

      const payouts = await api.payouts(projectId);
      expect(payouts).toHaveLength(2);
      expect(payouts.every((p) => p.status === 'confirmed' && HASH.test(p.txHash ?? '') && p.amountAtomic === String(xlm(3)))).toBe(true);
      expect(payouts.find((p) => p.destination === B)!.txHash).toBe(hashB);
      await retry429(() => expectOnLedger(rig, hashB, { type: 'create_account', source: distribution, destination: B, amount: xlm(3) }));

      await hostPage.goto(studioUrl);
      await expectCounters(hostPage, { funded: 6, paid: 6, reserved: 0, available: 0 });
      expect(await completionPct(hostPage), 'progress after two payments').toBe(100);
      await expect(hostPage.getByTestId('payout-row')).toHaveCount(2);
      await hostPark();
    });

    await test.step('7. rescans, refreshes and repeated claims pay nothing more, and every page tells the truth', async () => {
      // A rescans A's image, then refreshes.
      const a = await open('guest A (rescan)', true);
      await gotoClaim(a.page, decoded[0]);
      for (const pass of ['scan', 'refresh']) {
        if (pass === 'refresh') await reloadClaim(a.page);
        await expect(a.page.getByTestId('ticket-used'), `A's ticket after a ${pass}`).toBeVisible();
        await expectReceipt(a.page, hashA, a.polled);
        await expect(a.page.getByTestId('claim-confirm')).toHaveCount(0);
        await expect(a.page.getByTestId('claim-error')).toHaveCount(0);
      }
      await a.context.close();
      // B rescans B's image, and reopens both emails.
      const b = await open('guest B (rescan and both emails)', true);
      await gotoClaim(b.page, decoded[1]);
      await expect(b.page.getByTestId('ticket-used')).toBeVisible();
      await expect(b.page.getByTestId('claim-confirm')).toHaveCount(0);
      // The ticket the Claim Pass paid shows that payment's receipt too (GET /api/qr/:code looks up the pass's payout).
      await expectReceipt(b.page, hashB, b.polled);
      note('B\'s ticket view after the Claim Pass paid it', 'shows the receipt');
      const pages: Record<string, string> = {};
      for (const [label, link] of [['reminder', reminderLink], ['confirmation', spotSavedLink]] as const) {
        await gotoClaim(b.page, link);
        await reloadClaim(b.page);
        await expect(b.page.getByTestId('claim-confirm')).toHaveCount(0);
        await expect(b.page.getByText(/Oops/)).toHaveCount(0);
        const receipt = await b.page.getByTestId('claim-receipt').getAttribute('data-status', { timeout: 10_000 }).catch(() => null);
        const error = await b.page.getByTestId('claim-error').count();
        pages[label] = `receipt=${receipt ?? 'none'} error=${error}`;
        if (receipt === 'confirmed') await expectReceipt(b.page, hashB, b.polled);
      }
      note('B reopens its emails after being paid', JSON.stringify(pages));
      await b.context.close();
      expect(pages, 'a paid Claim Pass shows its receipt and no error page').toEqual({ reminder: 'receipt=confirmed error=0', confirmation: 'receipt=confirmed error=0' });

      // Repeated claims, by the owners and by C, straight at the API.
      // One after the other: a repeat that is not refused as it should be ends the journey before the next one is sent.
      const repeats: Array<[name: string, repeat: () => Promise<{ status: number; body: { error?: string } }>, refusal: string]> = [
        ['aAgain', () => guest.claim(rig, ticketA, A), '400 code_already_used'],
        ['bTicketByB', () => guest.claim(rig, ticketB, B), '400 code_already_used'],
        ['cOnA', () => guest.claim(rig, ticketA, C), '400 code_already_used'],
        ['cOnB', () => guest.claim(rig, ticketB, C), '400 code_already_used'],
        ['reminderAgain', () => guest.redeemPass(rig, tokenOf(reminderLink), B), '400 token_used'],
        ['confirmationAgain', () => guest.redeemPass(rig, tokenOf(spotSavedLink), B), '400 already_redeemed'],
        ['reminderByC', () => guest.redeemPass(rig, tokenOf(reminderLink), C), '400 token_used'],
      ];
      for (const [name, repeat, refusal] of repeats) {
        const answer = await repeat();
        const said = `${answer.status} ${answer.body.error ?? ''}`.trim();
        note('repeated claim', `${name}: ${said}`);
        expect(said, `${name} is refused with its exact status and reason`).toBe(refusal);
      }

      evidence.gift({ id: giftId('c-repeats-on-used-tickets'), label: 'guest C repeats claims on both used tickets and replays B\'s reminder: refused, never paid', amountStroops: xlm(3), recipient: C, expectedPayouts: 0 });
      await hostPage.waitForTimeout(2 * rig.reminderIntervalMs); // let the payout worker run again
      expect([await balanceOf(rig, A), await balanceOf(rig, B), await balanceOf(rig, C)]).toEqual([aBefore + xlm(3), xlm(3), null]);
      expect((await paymentsInto(rig, A, distribution, evidence.sinceLedger)).map((p) => [p.type, p.amount, p.hash])).toEqual([['payment', xlm(3), hashA]]);
      expect((await paymentsInto(rig, B, distribution, evidence.sinceLedger)).map((p) => [p.type, p.amount, p.hash])).toEqual([['create_account', xlm(3), hashB]]);
      const funding = await api.funding(projectId);
      expect([funding.paidAtomic, funding.reservedAtomic, funding.availableAtomic]).toEqual([String(xlm(6)), '0', '0']);
      expect(balanced(funding)).toBe(true);
      expect(await api.payouts(projectId)).toHaveLength(2);
    });

    // Business time back to real time: the swapped host's new event starts now.
    if (!testnet) resetClock(rig);

    await test.step('8. roles swap: guest A hosts a 1 XLM gift through a new QR code; guest B claims it, exactly 1 XLM', async () => {
      const aApi = await StudioApi.signIn(rig, people.guestA);
      // Below the 1 XLM minimum the API refuses an event outright.
      const tooSmall = await aApi.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: `Too small ${run}`, assetCode: 'XLM', budget: '1' });
      expect(tooSmall.status, 'a draft project for the below-minimum check').toBe(200);
      const below = await aApi.raw('POST', '/api/qr/events', {
        projectId: tooSmall.body.project.id, startAt: new Date().toISOString(), endAt: new Date(Date.now() + 30 * MINUTE).toISOString(),
        eventType: 'POOL', poolSize: 1, amount: '0.5', graceMinutes: 0, redemptionDays: 5, redemptionMode: 'AFTER_EVENT',
      });
      note('0.5 XLM event', `HTTP ${below.status} ${below.body.error ?? ''}`);
      expect([below.status, below.body.error], 'a 0.5 XLM gift is refused').toEqual([400, 'amount_below_minimum']);
      expect((await aApi.raw('DELETE', `/api/qr/projects/${tooSmall.body.project.id}`)).status).toBe(200);
      const aStudio = await hostBrowser(browser, rig, people.guestA);
      recordDialogs(aStudio.page, dialogs);
      const aHostBefore = (await balanceOf(rig, A))!;
      const swapEnd = toMinute(Date.now() + EVENT_ENDS_AFTER_MS[rig.mode]);
      const swapId = await createEventInWizard(aStudio.page, { name: `A hosts ${run}`, budgetXlm: 1, gifts: 1, amountXlm: 1, codes: 1, endAt: swapEnd });
      await aStudio.page.goto(`/studio/projects/${swapId}`);
      expectWindowOpen(swapEnd, 'guest A\'s deposit', 5 * MINUTE);
      await aStudio.page.getByTestId('fund-with-wallet').click();
      await expect(aStudio.page.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 90_000 });
      await aStudio.page.getByTestId('activate-project').click();
      await expect(aStudio.page.getByText('Event active')).toBeVisible();
      const spent = await expectSpent(rig, A, aHostBefore, xlm(1));
      expect(spent >= xlm(1) && spent <= xlm(1) + MAX_FEES, `A paid 1 XLM once to fund it (spent ${spent} stroops)`).toBe(true);
      const swapFunding = await aApi.funding(swapId);
      expect(swapFunding.deposits.length).toBe(1);
      await evidence.tx(swapFunding.deposits[0].txHash, { label: 'guest A, now a host, funds a 1 XLM gift with its event memo', kind: 'gift-funding' });

      const row = aStudio.page.getByTestId('ticket-row');
      await expect(row).toHaveCount(1);
      const code = (await row.getAttribute('data-code'))!;
      const png = testInfo.outputPath('persona-swap-ticket.png');
      await downloadTicketPng(aStudio.page, code, png);
      expect(pngFacts(png).signature).toBe(true);
      const swapUrl = decodeQrPng(png);
      const facts = ticketFacts(swapUrl);
      expect([facts.origin, facts.route]).toEqual([new URL(rig.web).origin, '/qr-claim']);
      expect([ticketA, ticketB].includes(facts.code), 'a new QR code, not one of the first event\'s').toBe(false);
      expect((await guest.ticket(rig, facts.code)).body).toMatchObject({ projectId: swapId, status: 'ACTIVE' });
      evidence.gift({ id: giftId('role-swap-ticket'), label: `guest A's role-swap ticket (${cut(facts.code)})`, amountStroops: xlm(1), recipient: B });
      await aStudio.page.goto('about:blank');

      const bBefore = (await balanceOf(rig, B))!;
      const b = await open('guest B (claims A\'s gift)', true);
      await gotoClaim(b.page, swapUrl);
      await expect(b.page.getByTestId('claim-amount')).toHaveText(xlmText(1));
      await b.page.getByTestId('wallet-address-input').fill(B);
      await b.page.getByTestId('claim-confirm').click();
      await confirmedOnPage(b.page);
      await expectArrived(rig, B, bBefore + xlm(1));
      const paid = await newPayment(rig, B, distribution, [hashB], evidence.sinceLedger, await receiptHash(b.page));
      expect([paid.type, paid.amount]).toEqual(['payment', xlm(1)]);
      hashSwap = paid.hash;
      await evidence.tx(hashSwap, { label: 'payout of the role-swap ticket to guest B', kind: 'gift-payout', giftId: giftId('role-swap-ticket') });
      await expectReceipt(b.page, hashSwap, b.polled); // the ticket view, as claimed
      await reloadClaim(b.page);
      await expect(b.page.getByTestId('ticket-used')).toBeVisible();
      await expectReceipt(b.page, hashSwap, b.polled); // the ticket view, refreshed
      await expect(b.page.getByTestId('claim-error')).toHaveCount(0);
      await b.context.close();
      const again = await guest.claim(rig, facts.code, B);
      expect([again.status, again.body.error]).toEqual([400, 'code_already_used']);
      const payouts = await aApi.payouts(swapId);
      expect(payouts.map((p) => [p.status, p.destination, p.amountAtomic, p.txHash])).toEqual([['confirmed', B, String(xlm(1)), hashSwap]]);
      await retry429(() => expectOnLedger(rig, hashSwap, { type: 'payment', source: distribution, destination: B, amount: xlm(1) }));
      await aStudio.page.goto(`/studio/projects/${swapId}`);
      await expectCounters(aStudio.page, { funded: 1, paid: 1, reserved: 0, available: 0 });
      expect(await completionPct(aStudio.page)).toBe(100);
      await aStudio.context.close();
    });

    await test.step('9. reciprocal front-door gifts: A sends B 1 XLM in a Blue Seal with a note, then B sends A 1 XLM', async () => {
      const legs = [
        { from: people.guestA, to: B, toInbox: `persona-b2-${run}@inbox.test`, name: 'Guest A', note: `Thanks for the help, B (${run})` },
        { from: people.guestB, to: A, toInbox: `persona-a2-${run}@inbox.test`, name: 'Guest B', note: `And back to you, A (${run})` },
      ];
      const knownInto: Record<string, string[]> = { [A]: [hashA], [B]: [hashB, hashSwap] };
      for (const leg of legs) {
        const senderApi = await StudioApi.signIn(rig, leg.from);
        const sender = await hostBrowser(browser, rig, leg.from);
        recordDialogs(sender.page, dialogs);
        const senderBefore = (await balanceOf(rig, leg.from.publicKey()))!;
        const toBefore = (await balanceOf(rig, leg.to))!;
        await openFrontDoor(sender.page);
        await sender.page.getByTestId('gift-amount').fill('1');
        await sender.page.getByTestId('gift-email').fill(leg.toInbox);
        await sender.page.getByTestId('gift-sender-name').fill(leg.name);
        await sender.page.getByTestId('gift-note').fill(leg.note);
        const blueSeal = sender.page.getByRole('group', { name: 'Gift type' }).getByRole('button', { name: 'Blue Seal' });
        await blueSeal.click();
        await expect(blueSeal).toHaveAttribute('aria-pressed', 'true');
        const since = new Date();
        await pressToCreate(sender.page, () => sender.page.getByTestId('gift-send').click());
        await expect(sender.page.getByTestId('gift-sent')).toBeVisible({ timeout: 120_000 });
        const giftProject = ((await sender.page.getByTestId('gift-studio-link').getAttribute('href')) ?? '').split('/').pop()!;
        await sender.context.close();
        const spent = await expectSpent(rig, leg.from.publicKey(), senderBefore, xlm(1));
        expect(spent >= xlm(1) && spent <= xlm(1) + MAX_FEES, `${leg.name} paid 1 XLM once (spent ${spent} stroops)`).toBe(true);
        const giftFunding = await senderApi.funding(giftProject);
        expect(giftFunding.deposits.length).toBe(1);
        const legId = giftId(`front-door-${leg.name === 'Guest A' ? 'a-to-b' : 'b-to-a'}`);
        await evidence.tx(giftFunding.deposits[0].txHash, { label: `${leg.name} pays for a 1 XLM front-door gift (Blue Seal)`, kind: 'gift-funding' });
        evidence.gift({ id: legId, label: `front-door gift from ${leg.name}`, amountStroops: xlm(1), recipient: leg.to, refusedClaimants: [C] });

        const mail = await waitForOneMail(rig, { to: leg.toInbox, subject: new RegExp(`^${leg.name} sent you a gift$`), since });
        const link = mail.links.find((l) => l.includes('/claim-pass/')) ?? '';
        expect(link).not.toBe('');
        const pass = await guest.pass(rig, tokenOf(link));
        expect([pass.body.kind, pass.body.note, pass.body.presentation?.wrap]).toEqual(['GIFT', leg.note, 'wax']);

        const recipient = await open(`recipient of ${leg.name}'s gift`, true);
        await gotoClaim(recipient.page, link);
        await expect(recipient.page.locator('.nv-stage').first()).toHaveAttribute('data-wrap', 'wax');
        await expect(recipient.page.getByText(leg.note).first()).toBeVisible();
        await expect(recipient.page.getByTestId('claim-amount')).toHaveText(xlmText(1));
        expect(await senderApi.payouts(giftProject), 'opening the Blue Seal pays nothing').toEqual([]);
        expect(await balanceOf(rig, leg.to)).toBe(toBefore);
        await recipient.page.getByTestId('wallet-address-input').fill(leg.to);
        await recipient.page.getByTestId('claim-confirm').click();
        await confirmedOnPage(recipient.page);
        await expectArrived(rig, leg.to, toBefore + xlm(1));
        const paid = await newPayment(rig, leg.to, distribution, knownInto[leg.to], evidence.sinceLedger, await receiptHash(recipient.page));
        expect([paid.type, paid.amount]).toEqual(['payment', xlm(1)]);
        knownInto[leg.to].push(paid.hash);
        await evidence.tx(paid.hash, { label: `payout of the front-door gift from ${leg.name}`, kind: 'gift-payout', giftId: legId });
        await expectReceipt(recipient.page, paid.hash, recipient.polled); // the Claim Pass view, as claimed
        await reloadClaim(recipient.page);
        await expectReceipt(recipient.page, paid.hash, recipient.polled); // the Claim Pass view, refreshed
        await expect(recipient.page.getByTestId('claim-error')).toHaveCount(0);
        await recipient.context.close();
        const replay = await guest.redeemPass(rig, tokenOf(link), C);
        expect([replay.status, replay.body.error]).toEqual([400, 'already_redeemed']);
        evidence.gift({ id: `${legId}-replayed-by-c`, label: `guest C replays the front-door link from ${leg.name}: refused, never paid`, amountStroops: xlm(1), recipient: C, expectedPayouts: 0 });
        const payouts = await senderApi.payouts(giftProject);
        expect(payouts.map((p) => [p.kind, p.status, p.destination, p.amountAtomic, p.txHash])).toEqual([['GIFT', 'confirmed', leg.to, String(xlm(1)), paid.hash]]);
        await retry429(() => expectOnLedger(rig, paid.hash, { type: 'payment', source: distribution, destination: leg.to, amount: xlm(1) }));
      }
    });

    await test.step('final: the ledger holds exactly the payouts the people were promised, and nothing for C', async () => {
      expect((await paymentsInto(rig, A, distribution, evidence.sinceLedger)).map((p) => [p.type, p.amount])).toEqual([['payment', xlm(3)], ['payment', xlm(1)]]);
      expect((await paymentsInto(rig, B, distribution, evidence.sinceLedger)).map((p) => [p.type, p.amount])).toEqual([['create_account', xlm(3)], ['payment', xlm(1)], ['payment', xlm(1)]]);
      expect(await balanceOf(rig, C)).toBeNull();
      note('browser dialogs', dialogs.length ? JSON.stringify(dialogs) : 'none');
      expect(dialogs, 'no alert, confirm or prompt dialog appeared on the persona path').toEqual([]);
    });
  } finally {
    if (!testnet) resetClock(rig);
    await studio.context.close();
    await evidence.finish(); // end balances, even after a failure, so the audit can reconcile what did happen
  }
});
