import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { StudioApi, guest, type CreatedEvent, type Funding, type Ticket } from './support/api';
import { RECEIPT_TIMEOUT, confirmedOnPage, downloadTicketPng, expectCounters, guestBrowser, hostBrowser, sendInvite, submitDepositHash, ticketRow, xlmText } from './support/browser';
import { prepareCast } from './support/cast';
import { moveClockPast, resetClock } from './support/clock';
import { evidenceTx, writeTestnetEvidence } from './support/evidence';
import { balance, expectArrived, expectOnLedger, horizonJson, payWithMemo, toStroops, waitForTransaction, xlm, type LedgerTx } from './support/ledger';
import { listMail, waitForOneMail } from './support/mail';
import { decodeQrPng } from './support/qr';
import { gotoClaim, redactClaimLinks, reloadClaim } from './support/claim-links';
import { loadRig, type Rig } from './support/rig';
import { sectionWith, snap } from './support/screenshots';
import { expectUsdcArrived, faucetUsdc, openUsdcWallet, readPathPayment, usdcAsset, type PathPayment } from './support/usdc';
import { createEventInWizard, toMinute } from './support/wizard';

/**
 * The six-check Volunteer Night demo, end to end against a running rig: real
 * browser, API, payout worker and reminder scheduler, captured mail, and either
 * the simulated ledger with its test clock (sim) or real Stellar Testnet in real
 * time (testnet, with the disposable wallets from npm run wallets).
 */

const MINUTE = 60_000;
const HASH = /^[0-9a-f]{64}$/;

/**
 * When Volunteer Night ends, from the moment the host opens the wizard. Sim: an
 * hour ahead, and the test clock skips past it. Testnet: real time, so the event
 * only has to stay open through steps 1 to 4 (38 s of Testnet payments and
 * browser work on 2026-12-20, before a deposit was reserved on the server first;
 * reading the fee float alone may take 45 s, and a receipt up to 150 s); 6 to 7
 * minutes, because a run that misses the end has paid its 10 XLM and is not
 * repeated. The wizard sets grace to 0, so the reminder is due at the end.
 */
const EVENT_ENDS_AFTER_MS = { sim: 60 * MINUTE, testnet: 7 * MINUTE } as const;
/** A supporting event whose memo the misdirected deposit carries; its one ticket is later taken as USDC. */
const OTHER_EVENT_WINDOW = { startsInMs: -5 * MINUTE, endsInMs: 30 * MINUTE };

/** Every stroop the event was funded with is paid, reserved, available, excess or refunded. */
function expectBalanced(f: Funding) {
  const parts = BigInt(f.paidAtomic) + BigInt(f.reservedAtomic) + BigInt(f.availableAtomic) + BigInt(f.excessAtomic) + BigInt(f.refundedAtomic);
  expect(parts).toBe(BigInt(f.fundedAtomic));
}

async function expectActivationRefused(page: Page, api: StudioApi, projectId: string) {
  await expect(page.getByTestId('activate-project')).toBeDisabled();
  const refusal = await api.activate(projectId);
  expect(refusal.status).toBe(409);
  expect(refusal.body.error).toBe('funding_required');
}

/** Stellar's base reserve per ledger entry, in stroops. */
const BASE_RESERVE = 5_000_000n;

/**
 * The fee float Studio shows equals the distribution account's balance read from
 * Horizon here, minus the liabilities the API reports, minus the base reserve
 * computed here from the account's entries. The API caches the float for up to
 * 30 s, so it is read until its balance matches the ledger's.
 */
async function expectFeeFloat(rig: Rig, api: StudioApi, page: Page, projectId: string, distribution: string) {
  const account = await horizonJson<{ balances: Array<{ asset_type: string; balance: string }>; subentry_count: number; num_sponsoring?: number; num_sponsored?: number }>(
    rig,
    `/accounts/${distribution}`,
  );
  expect(account, 'the distribution account exists').not.toBeNull();
  const onLedger = toStroops(account!.balances.find((b) => b.asset_type === 'native')!.balance);
  const reserve = (2n + BigInt(account!.subentry_count) + BigInt(account!.num_sponsoring ?? 0) - BigInt(account!.num_sponsored ?? 0)) * BASE_RESERVE;
  let float: NonNullable<Funding['float']> | null = null;
  await expect
    .poll(async () => {
      float = (await api.funding(projectId)).float ?? null;
      return float?.balanceAtomic;
    }, { timeout: 45_000, intervals: [2000] })
    .toBe(String(onLedger));
  const reported = float! as NonNullable<Funding['float']>;
  expect(reported.reserveAtomic).toBe(String(reserve));
  const expected = onLedger - BigInt(reported.liabilitiesAtomic) - reserve;
  expect(reported.feeFloatAtomic).toBe(String(expected));
  expect(expected >= 0n, 'the fee float is not negative').toBe(true);
  await page.reload();
  const whole = expected / 10_000_000n;
  const fraction = (expected % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  const text = fraction ? `${whole}\\.${fraction}` : String(whole);
  await expect(page.getByTestId('studio-fee-float')).toHaveText(new RegExp(`^\\s*${text}\\s*XLM\\s*$`));
}

/** Opening a ticket only reads it: the ticket stays ACTIVE and no payout job exists. */
async function expectNothingMoved(rig: Rig, api: StudioApi, event: CreatedEvent, ticket: Ticket) {
  expect((await guest.ticket(rig, ticket.code)).body).toMatchObject({ status: 'ACTIVE', active: true, reserved: false });
  expect(await api.payouts(event.projectId)).toEqual([]);
}

/** The local mail inbox as a person sees it (a README screenshot; sim data only). */
async function snapInbox(rig: Rig, context: BrowserContext) {
  if (process.env.RIG_SCREENSHOTS !== '1' || rig.mode !== 'sim') return;
  const inbox = await context.newPage();
  await inbox.goto(`${rig.mailSink}/`);
  await snap(rig, inbox, 'mail-inbox');
  await inbox.close();
}

/**
 * Claims and Save My Spot need the event still open; on Testnet a slow ledger could outrun the window. A deposit needs
 * more than that: nothing is paid into an event that would end before its guests have acted.
 */
function expectWindowOpen(event: CreatedEvent, action: string, needMs = 15_000) {
  const leftMs = event.endAt.getTime() - Date.now();
  expect(leftMs, `${action} needs the event still open; raise EVENT_ENDS_AFTER_MS if the network is slow`).toBeGreaterThan(needMs);
}

test('Volunteer Night: fund, invite, scan, save a spot, remind, claim', async ({ browser }, testInfo) => {
  const rig = loadRig();
  const testnet = rig.mode === 'testnet';
  test.setTimeout((testnet ? 25 : 8) * MINUTE);
  const startedAt = new Date();
  const run = startedAt.getTime().toString(36);
  const inboxA = `guest-a-${run}@inbox.test`;
  const inboxB = `guest-b-${run}@inbox.test`;
  const cast = await prepareCast(rig);
  const { host } = cast;
  const stepSeconds: Record<string, number> = {};
  const step = async (name: string, body: () => Promise<void>) => {
    const began = Date.now();
    await test.step(name, body);
    stepSeconds[name] = Math.round((Date.now() - began) / 1000);
  };

  if (!testnet) resetClock(rig);
  const api = await StudioApi.signIn(rig, host);
  const studio = await hostBrowser(browser, rig, host);
  const hostPage = studio.page;
  const createdAt = Date.now();
  const endAt = toMinute(createdAt + EVENT_ENDS_AFTER_MS[rig.mode]);
  const projectId = await createEventInWizard(hostPage, { name: 'Volunteer Night', budgetXlm: 6, gifts: 2, amountXlm: 3, codes: 2, endAt });
  const event: CreatedEvent = { projectId, endAt, tickets: await api.tickets(projectId) };
  expect(event.tickets).toHaveLength(2);
  const [ticketA, ticketB] = event.tickets;
  const studioUrl = `/studio/projects/${event.projectId}`;
  // The host's Studio page polls; it is parked while guests act, as a host would put the phone away.
  const parkStudio = () => hostPage.goto('about:blank');

  let memo = '';
  let distribution = '';
  const deposits: LedgerTx[] = [];
  let refusedDeposit: LedgerTx | undefined;
  let other: CreatedEvent | undefined;
  let usdcPayout: (PathPayment & { hash: string; minReceiveAtomic: string; issuer: string }) | undefined;
  let guestABefore: bigint | null = null;
  let reminderAt: Date | undefined;

  try {
    await step('1. activation waits for this event\'s own verified 6 XLM', async () => {
      await hostPage.goto(studioUrl);
      await expect(hostPage.getByTestId('funding-status')).toHaveText(/Not funded/);
      await expectActivationRefused(hostPage, api, event.projectId);
      await snap(rig, sectionWith(hostPage, 'funding-status'), 'studio-funding-before');

      const funding = await api.funding(event.projectId);
      ({ destination: distribution, memo } = funding.deposit!);
      await expect(hostPage.getByTestId('funding-destination')).toHaveText(distribution);
      await expect(hostPage.getByTestId('funding-memo')).toHaveText(memo);
      await expect(hostPage.getByTestId('funding-amount-due')).toHaveText(xlmText(6));

      // A partial deposit with the right memo counts, but does not unlock the event.
      expectWindowOpen(event, 'The first deposit', 5 * MINUTE);
      const partial = await payWithMemo(rig, host, distribution, '2', memo);
      await waitForTransaction(rig, partial);
      await submitDepositHash(hostPage, partial);
      await expect(hostPage.getByTestId('funding-status')).toHaveText(/Partially funded/, { timeout: 60_000 });
      await expectActivationRefused(hostPage, api, event.projectId);

      // A deposit made for another event is refused here, and stays that event's money.
      const otherEvent = await api.createQrEvent({ name: `Other Night ${run}`, poolSize: 1, amountXlm: 3, ...OTHER_EVENT_WINDOW });
      other = otherEvent;
      const otherMemo = (await api.funding(otherEvent.projectId)).deposit!.memo;
      expectWindowOpen(event, 'The deposit for the other event', 4 * MINUTE);
      const misdirected = await payWithMemo(rig, host, distribution, '4', otherMemo);
      refusedDeposit = await expectOnLedger(rig, misdirected, { type: 'payment', source: host.publicKey(), destination: distribution, amount: xlm(4), memo: otherMemo });
      await submitDepositHash(hostPage, misdirected);
      await expect(hostPage.getByTestId('funding-error')).toBeVisible({ timeout: 60_000 });
      expect((await api.recordDeposit(event.projectId, misdirected)).body.error).toBe('deposit_memo_mismatch');
      expect((await api.recordDeposit(otherEvent.projectId, misdirected)).status).toBe(200);
      const reused = await api.recordDeposit(event.projectId, misdirected);
      expect([reused.status, reused.body.error]).toEqual([409, 'deposit_already_used']);
      await expect(hostPage.getByTestId('funding-status')).toHaveText(/Partially funded/);
      await expectActivationRefused(hostPage, api, event.projectId);

      // The host's browser wallet pays the shortfall with the event memo; that unlocks activation.
      expectWindowOpen(event, 'The deposit that completes the event', 3.5 * MINUTE);
      await hostPage.getByTestId('fund-with-wallet').click();
      await expect(hostPage.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 90_000 });
      await hostPage.getByTestId('activate-project').click();
      await expect(hostPage.getByText('Event active')).toBeVisible();
      await expectCounters(hostPage, { funded: 6, paid: 0, reserved: 0, available: 6 });
      // The operator's fee float is reported apart from the gift budget: the distribution account's
      // balance on the ledger, minus what it owes events, minus its base reserve.
      await expectFeeFloat(rig, api, hostPage, event.projectId, distribution);
      await snap(rig, sectionWith(hostPage, 'funding-status'), 'studio-funding-after');

      const funded = await api.funding(event.projectId);
      expect([funded.fundedAtomic, funded.requiredAtomic, funded.excessAtomic]).toEqual([String(xlm(6)), String(xlm(6)), '0']);
      expectBalanced(funded);
      // Both recorded deposits are on the ledger: from the host, to the distribution account, carrying this event's memo.
      expect(funded.deposits.map((d) => d.amountAtomic).sort()).toEqual([String(xlm(2)), String(xlm(4))]);
      for (const d of funded.deposits) {
        deposits.push(await expectOnLedger(rig, d.txHash, { type: 'payment', source: host.publicKey(), destination: distribution, amount: BigInt(d.amountAtomic), memo }));
      }
    });

    await step('2. an emailed invitation and two distinct QR tickets', async () => {
      const decoded: string[] = [];
      for (const [i, ticket] of event.tickets.entries()) {
        const png = testInfo.outputPath(`ticket-${i + 1}.png`); // a neutral name: no ticket code in the file name
        await downloadTicketPng(hostPage, ticket.code, png);
        decoded.push(decodeQrPng(png));
      }
      // Compared without printing them: a failed equality would show both complete claim links in its diff.
      const ticketUrls = event.tickets.map((t) => t.url);
      expect(
        decoded.length === ticketUrls.length && decoded.every((url, i) => url === ticketUrls[i]),
        `each downloaded ticket image decodes to its own ticket link (decoded ${redactClaimLinks(decoded.join(', '))}; expected ${redactClaimLinks(ticketUrls.join(', '))})`,
      ).toBe(true);
      expect(new Set(decoded).size).toBe(2);
      await snap(rig, hostPage.getByTestId('ticket-row').first().locator('xpath=ancestor::table'), 'studio-tickets');

      // Ticket A's PNG was downloaded above (Studio records it as exported) and given to nobody, so the host says so.
      await sendInvite(hostPage, ticketA.id, inboxA, { alreadyExported: true });
      const invite = await waitForOneMail(rig, { to: inboxA, subject: /Volunteer Night/ });
      const link = invite.links.find((l) => l.includes(`code=${ticketA.code}`));
      expect(link === ticketA.url, `the invitation links to ticket A (found ${redactClaimLinks(String(link))})`).toBe(true);

      // Following the link opens the right event and holds nothing.
      const reader = await guestBrowser(browser, rig);
      await gotoClaim(reader.page, link!);
      await expect(reader.page.getByText('Volunteer Night').first()).toBeVisible();
      await expect(reader.page.getByTestId('claim-amount')).toHaveText(xlmText(3));
      await reader.context.close();
      await expectNothingMoved(rig, api, event, ticketA);
      await expect(await ticketRow(hostPage, ticketA.code)).toHaveAttribute('data-status', /^active$/i);
      expect((await api.funding(event.projectId)).reservedAtomic).toBe('0');
      await parkStudio();
    });

    await step('3. guest A scans on a phone and is paid exactly 3 XLM, once', async () => {
      expectWindowOpen(event, 'Guest A\'s claim');
      const before = (guestABefore = await balance(rig, cast.guestA));
      const phone = await guestBrowser(browser, rig, true);
      await gotoClaim(phone.page, ticketA.url);
      await expect(phone.page.getByTestId('claim-amount')).toHaveText(xlmText(3));
      await expectNothingMoved(rig, api, event, ticketA);
      await snap(rig, phone.page, 'guest-ticket-phone');

      await phone.page.getByTestId('wallet-address-input').fill(cast.guestA);
      await phone.page.getByTestId('claim-confirm').click();
      await expect(phone.page.getByTestId('claim-success')).toBeVisible();
      await confirmedOnPage(phone.page);
      await snap(rig, phone.page, 'guest-receipt-phone');
      await expectArrived(rig, cast.guestA, before! + xlm(3));

      // Scanning again shows the receipt and pays nothing.
      await gotoClaim(phone.page, ticketA.url);
      await expect(phone.page.getByTestId('ticket-used')).toBeVisible();
      await expect(phone.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(phone.page.getByTestId('claim-confirm')).toHaveCount(0);
      const replay = await guest.claim(rig, ticketA.code, cast.guestA);
      expect([replay.status, replay.body.error]).toEqual([400, 'code_already_used']);
      await phone.context.close();
      await hostPage.waitForTimeout(2 * rig.reminderIntervalMs); // let the worker run again
      expect(await balance(rig, cast.guestA)).toBe(before! + xlm(3));
    });

    let spotSavedAt = new Date();
    let spotSavedLink = '';
    await step('4. guest B saves a spot; the ticket is held for B alone', async () => {
      expectWindowOpen(event, 'Save My Spot');
      spotSavedAt = new Date();
      const b = await guestBrowser(browser, rig);
      await gotoClaim(b.page, ticketB.url);
      await b.page.getByTestId('save-my-spot').click();
      await b.page.getByTestId('save-my-spot-email').fill(inboxB);
      await b.page.getByTestId('save-my-spot-submit').click();
      await expect(b.page.getByTestId('spot-saved')).toBeVisible();
      await b.context.close(); // B closes the browser

      const third = await guestBrowser(browser, rig, true);
      await gotoClaim(third.page, ticketB.url);
      await expect(third.page.getByTestId('ticket-reserved')).toBeVisible();
      await expect(third.page.getByTestId('claim-confirm')).toHaveCount(0);
      await third.context.close();
      const taken = await guest.claim(rig, ticketB.code, cast.thirdGuest);
      expect([taken.status, taken.body.error]).toEqual([409, 'code_reserved']);

      const spotSaved = await waitForOneMail(rig, { to: inboxB, subject: /spot is saved/i, since: spotSavedAt });
      spotSavedLink = spotSaved.links.find((l) => l.includes('/claim-pass/')) ?? '';
      expect(spotSavedLink, 'the confirmation carries the Claim Pass link').not.toBe('');
      await hostPage.goto(studioUrl);
      await expectCounters(hostPage, { funded: 6, paid: 3, reserved: 3, available: 0 });
      await snap(rig, sectionWith(hostPage, 'studio-funded'), 'studio-counters-mid');
      await snapInbox(rig, studio.context);
      await expect(await ticketRow(hostPage, ticketA.code)).toHaveAttribute('data-status', /^used$/i);
      await expect(await ticketRow(hostPage, ticketB.code)).toHaveAttribute('data-status', /^reserved$/i);
      await parkStudio();
    });

    await step('4b. a guest whose wallet holds USDC takes Other Night\'s ticket as USDC; that event pays exactly 3 XLM', async () => {
      const usdc = await usdcAsset(rig);
      // Sim: the simulator's fixed market (1 XLM = 0.25 USDC) and its own issuer; this test leaves the market alone.
      if (!testnet) expect(usdc.usdcPerXlm, 'the simulated market is at its default rate').toBe(0.25);
      const wallet = await openUsdcWallet(rig, usdc.issuer);
      const fromFaucet = await faucetUsdc(rig); // 0, or what a running npm run demo gives each new account
      await expectUsdcArrived(rig, wallet.publicKey(), usdc.issuer, fromFaucet);
      const otherEvent = other!;
      expect((await api.activate(otherEvent.projectId)).status).toBe(200);
      const [ticket] = otherEvent.tickets;

      const phone = await guestBrowser(browser, rig, true);
      await gotoClaim(phone.page, ticket.url);
      await expect(phone.page.getByTestId('claim-amount')).toHaveText(xlmText(3));
      await phone.page.getByTestId('wallet-address-input').fill(wallet.publicKey());
      await phone.page.getByTestId('receive-asset-usdc').click();
      await expect(phone.page.getByTestId('receive-estimate')).toHaveText(testnet ? /about [\d.]+ USDC, at least [\d.]+ USDC/ : /about 0\.75 USDC, at least 0\.7425 USDC/);
      await phone.page.getByTestId('claim-confirm').click();
      await expect(phone.page.getByTestId('claim-success')).toBeVisible();
      await confirmedOnPage(phone.page);
      await expect(phone.page.getByTestId('receipt-delivered')).toHaveText(testnet ? /3 XLM delivered as [\d.]+ USDC/ : /3 XLM delivered as 0\.75 USDC/);
      await snap(rig, phone.page, 'guest-receipt-usdc-phone');
      await phone.context.close();

      // The payout record: asked for USDC, delivered USDC, never less than the minimum promised.
      const payouts = await api.payouts(otherEvent.projectId);
      expect(payouts).toHaveLength(1);
      const [payout] = payouts;
      expect([payout.status, payout.destination, payout.amountAtomic, payout.requestedAsset, payout.deliveredAsset]).toEqual(['confirmed', wallet.publicKey(), String(xlm(3)), 'USDC', 'USDC']);
      expect(payout.txHash).toMatch(HASH);
      const delivered = BigInt(payout.deliveredAmountAtomic!);
      const minimum = BigInt(payout.minReceiveAtomic!);
      expect(delivered >= minimum, `delivered ${delivered} is at least the promised ${minimum}`).toBe(true);
      if (!testnet) expect([delivered, minimum]).toEqual([7_500_000n, 7_425_000n]); // 0.75 USDC, at least 0.7425

      // On the ledger: one path payment from the distribution account, exactly 3 XLM in, that USDC out.
      let path: PathPayment | null = null;
      await expect.poll(async () => (path = await readPathPayment(rig, payout.txHash!)) !== null, { timeout: RECEIPT_TIMEOUT }).toBe(true);
      const onLedger = path! as PathPayment;
      expect([onLedger.successful, onLedger.type, onLedger.source, onLedger.destination]).toEqual([true, 'path_payment_strict_send', distribution, wallet.publicKey()]);
      expect([onLedger.sentXlm, onLedger.delivered, onLedger.assetCode, onLedger.assetIssuer]).toEqual([xlm(3), delivered, 'USDC', usdc.issuer]);
      await expectUsdcArrived(rig, wallet.publicKey(), usdc.issuer, fromFaucet + delivered);
      usdcPayout = { ...onLedger, hash: payout.txHash!, minReceiveAtomic: payout.minReceiveAtomic!, issuer: usdc.issuer };

      // The event is debited exactly the ticket's 3 XLM, whatever the guest received.
      const funding = await api.funding(otherEvent.projectId);
      expect(funding.paidAtomic).toBe(String(xlm(3)));
      expectBalanced(funding);
    });

    await step('5. after the event the scheduler reminds B once; B claims from the inbox', async () => {
      // Sim jumps past the end with the test clock; Testnet waits for the real end.
      if (!testnet) moveClockPast(rig, event.endAt);
      const notSpotSaved = /^(?!.*spot is saved)/i;
      const untilEndMs = Math.max(0, event.endAt.getTime() - Date.now());
      const reminder = await waitForOneMail(rig, { to: inboxB, subject: notSpotSaved, since: spotSavedAt }, untilEndMs + 90_000);
      reminderAt = new Date(reminder.receivedAt);
      const claimLink = reminder.links.find((l) => l.includes('/claim-pass/'));
      expect(claimLink, 'reminder carries a Claim Pass link').toBeTruthy();
      const passToken = (link: string) => new URL(link).pathname.split('/').pop()!;

      // Several scheduler intervals later there is still exactly one reminder.
      await hostPage.waitForTimeout(3 * rig.reminderIntervalMs + 2000);
      expect(await listMail(rig, { to: inboxB, subject: notSpotSaved, since: spotSavedAt })).toHaveLength(1);

      const b = await guestBrowser(browser, rig);
      await gotoClaim(b.page, claimLink!);
      await b.page.getByTestId('wallet-address-input').fill(cast.guestB);
      await b.page.getByTestId('claim-confirm').click();
      await expect(b.page.getByTestId('claim-success')).toBeVisible();
      await confirmedOnPage(b.page);
      await reloadClaim(b.page); // a refresh shows the receipt, not an error
      await expect(b.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(b.page.getByTestId('claim-error')).toHaveCount(0);
      await b.context.close();
      await expectArrived(rig, cast.guestB, xlm(3));

      // A replayed link pays nothing, to anyone: the reminder link is spent and the pass is redeemed.
      const replayedReminder = await guest.redeemPass(rig, passToken(claimLink!), cast.thirdGuest);
      expect([replayedReminder.status, replayedReminder.body.error]).toEqual([400, 'token_used']);
      const replayedConfirmation = await guest.redeemPass(rig, passToken(spotSavedLink), cast.thirdGuest);
      expect([replayedConfirmation.status, replayedConfirmation.body.error]).toEqual([400, 'already_redeemed']);
      expect(await balance(rig, cast.thirdGuest)).toBeNull();
      expect(await balance(rig, cast.guestB)).toBe(xlm(3));
    });

    await step('final: two wallets paid, two receipts, 6 XLM out, nothing left over', async () => {
      await hostPage.goto(studioUrl);
      await expectCounters(hostPage, { funded: 6, paid: 6, reserved: 0, available: 0 });
      await snap(rig, hostPage, 'studio-final');
      const payouts = await api.payouts(event.projectId);
      expect(payouts).toHaveLength(2);
      expect(payouts.every((p) => p.status === 'confirmed' && HASH.test(p.txHash ?? '') && p.amountAtomic === String(xlm(3)))).toBe(true);
      expect(new Set(payouts.map((p) => p.destination))).toEqual(new Set([cast.guestA, cast.guestB]));
      await expect(hostPage.getByTestId('payout-row')).toHaveCount(2);
      for (const row of await hostPage.getByTestId('payout-row').all()) await expect(row).toHaveAttribute('data-status', 'confirmed');

      // On the ledger: a payment to guest A and a create-account for guest B, both from the distribution account.
      const hashFor = (destination: string) => payouts.find((p) => p.destination === destination)!.txHash!;
      const payoutA = await expectOnLedger(rig, hashFor(cast.guestA), { type: 'payment', source: distribution, destination: cast.guestA, amount: xlm(3) });
      const payoutB = await expectOnLedger(rig, hashFor(cast.guestB), { type: 'create_account', source: distribution, destination: cast.guestB, amount: xlm(3) });

      const funding = await api.funding(event.projectId);
      expect([funding.paidAtomic, funding.reservedAtomic, funding.availableAtomic]).toEqual([String(xlm(6)), '0', '0']);
      expectBalanced(funding);
      expect(await listMail(rig, { to: inboxA })).toHaveLength(1);

      if (!testnet) return;
      const finishedAt = new Date();
      writeTestnetEvidence({
        mode: 'testnet',
        network: rig.networkPassphrase,
        horizon: rig.horizon,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        durationSeconds: Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000),
        stepSeconds,
        event: {
          name: 'Volunteer Night',
          memo,
          createdInWizardAt: new Date(createdAt).toISOString(),
          endAt: event.endAt.toISOString(),
          minutesFromWizardToEnd: Math.round((event.endAt.getTime() - createdAt) / 6000) / 10,
          graceMinutes: 0,
          reminderReceivedAt: reminderAt!.toISOString(),
          reminderSecondsAfterEnd: Math.round((reminderAt!.getTime() - event.endAt.getTime()) / 1000),
        },
        accounts: { host: host.publicKey(), distribution, guestA: cast.guestA, guestB: cast.guestB },
        deposits: deposits.map((tx) => evidenceTx(tx.operations[0].amount === xlm(2) ? 'partial deposit, pasted hash' : 'Fund with wallet', tx)),
        refusedDeposit: evidenceTx('deposit made for another event, refused for Volunteer Night', refusedDeposit!),
        payouts: [evidenceTx('guest A, existing account', payoutA), evidenceTx('guest B, account created by the payout', payoutB)],
        usdcPayout: usdcPayout && {
          label: "Other Night's ticket taken as USDC by a wallet with a USDC trustline",
          hash: usdcPayout.hash,
          ledger: usdcPayout.ledger,
          source: usdcPayout.source,
          operation: usdcPayout.type,
          destination: usdcPayout.destination,
          sent: `${Number(usdcPayout.sentXlm) / 1e7} XLM`,
          delivered: `${Number(usdcPayout.delivered) / 1e7} USDC`,
          minimumPromised: `${Number(usdcPayout.minReceiveAtomic) / 1e7} USDC`,
          usdcIssuer: usdcPayout.issuer,
          explorer: `https://stellar.expert/explorer/testnet/tx/${usdcPayout.hash}`,
        },
        balances: { guestABefore: guestABefore, guestAAfter: await balance(rig, cast.guestA), guestBAfter: await balance(rig, cast.guestB) },
      });
    });
  } finally {
    if (!testnet) resetClock(rig);
    await studio.context.close();
  }
});
