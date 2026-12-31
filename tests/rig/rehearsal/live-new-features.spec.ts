import { expect, test } from '@playwright/test';
import { StudioApi, guest, type Payout } from '../support/api';
import { RECEIPT_TIMEOUT, confirmedOnPage, downloadTicketPng, guestBrowser, xlmText } from '../support/browser';
import { confirmedReceipt, count, expectGenericPage, expectPrivateGift, GENERIC, openPerson, openSignedOut, sendToWallet } from '../support/bound-gift';
import { resetClock } from '../support/clock';
import { expectArrived, expectOnLedger, xlm } from '../support/ledger';
import { listMail, mailSays, waitForOneMail } from '../support/mail';
import { SENDER_NAME } from '../support/personas';
import { decodeQrPng } from '../support/qr';
import { openRunEvidence } from '../support/rehearsal-evidence';
import { cut, expectReceipt, gotoClaim, newPayment, paymentsInto, preparePeople, receiptHash, reloadClaim, retry429, sentBy, settledView, ticketFacts, watchReceipts } from '../support/rehearsal-kit';
import { loadRig } from '../support/rig';
import { createEventInWizard, toMinute } from '../support/wizard';
import { bellPanel, claimGift, notifications, openBell, sendGift, thankYouRow, tokenOf, watchThanks } from './thanks-kit';

/**
 * The features that are newer than the persona journey, on the simulator and on Stellar Testnet (rehearsal:testnet, step
 * newfeatures). Three people, each in a browser of their own; every wallet that is paid exists already, so 1 XLM is enough.
 *
 *   1. The host sends 1 XLM to guest A's wallet. Guest B opens the link and is refused. Guest A signs in, collects once
 *      and thanks the host, who reads it in the gift's record and in the bell.
 *   2. The host makes an event with one 1 XLM ticket. Guest A collects from the QR picture and thanks the host once: one
 *      alert, which opens and names the event.
 *   3. The host emails 1 XLM. Guest A collects it and exactly one receipt email arrives.
 *
 * Every payment is read back from the ledger and listed for scripts/rehearsal/audit.mjs. The host pays in 3 XLM, at most
 * ever 10. Needs RIG_BOUND_GIFTS=1 and usernames off, which is how they stay on Testnet. Real time in both modes: no
 * test clock is moved, no fault is set, and on Testnet no wallet is made or funded.
 */

const MINUTE = 60_000;
const EACH = xlm(1);
const HOST_PAYS = xlm(3);
const LIMIT = xlm(10);
const RECEIPT_MAIL = /^Receipt: your gift/;

test('Newer features: a gift to a wallet, an event guest\'s thank-you and the receipt email, 1 XLM each', async ({ browser }, testInfo) => {
  const rig = loadRig();
  const testnet = rig.mode === 'testnet';
  test.setTimeout((testnet ? 20 : 10) * MINUTE);
  const settings = (await guest.settings(rig)).body as { boundGifts?: boolean; verifiedNames?: boolean };
  test.skip(settings.boundGifts !== true || settings.verifiedNames !== false, 'needs a rig started with RIG_BOUND_GIFTS=1 and without RIG_VERIFIED_NAMES');

  const run = Date.now().toString(36);
  const people = await preparePeople(rig, { freshGuestB: false });
  const [HOST, A, B] = [people.host, people.guestA, people.guestB].map((keys) => keys.publicKey());
  const evidence = await openRunEvidence(rig, 'new-features', { host: HOST, guestA: A, guestB: B });
  if (!testnet) resetClock(rig); // an earlier spec may have left the clock ahead; it is not moved here
  const { balances: atStart } = await settledView(rig, [HOST, A, B]);
  const start = { host: atStart[HOST]!, a: atStart[A]!, b: atStart[B] };

  /** The hashes the host's page and the guests' receipts gave, in order: compared with the whole ledger at the end. */
  const deposits: string[] = [];
  const payouts: string[] = [];
  let distribution = '';
  // A sign-in lasts fifteen minutes: each part starts with a fresh one for the checks made through the API.
  let api = await StudioApi.signIn(rig, people.host);

  /** The host paid in 1 XLM for this project, once: what Studio counts is what the ledger holds. */
  const proveDeposit = async (projectId: string, label: string) => {
    const funding = await api.funding(projectId);
    expect(funding.deposits.length, 'the host paid once').toBe(1);
    const { txHash } = funding.deposits[0];
    deposits.push(txHash);
    await evidence.tx(txHash, { label, kind: 'gift-funding' });
    const { destination, memo } = funding.deposit!;
    distribution ||= destination;
    expect([destination, funding.deposits[0].source, funding.fundedAtomic, funding.excessAtomic]).toEqual([distribution, HOST, String(EACH), '0']);
    await retry429(() => expectOnLedger(rig, txHash, { type: 'payment', source: HOST, destination: distribution, amount: EACH, memo }));
  };

  /** Guest A was paid 1 XLM for this gift, once: the payment the receipt names is the only new one, and the project's books close. */
  const provePayout = async (projectId: string, kind: Payout['kind'], gift: string, label: string, receipt: string): Promise<string> => {
    await expectArrived(rig, A, start.a + EACH * BigInt(payouts.length + 1), 'guest A has been paid 1 XLM for each gift so far');
    const paid = await newPayment(rig, A, distribution, payouts, evidence.sinceLedger, receipt);
    payouts.push(paid.hash);
    await evidence.tx(paid.hash, { label, kind: 'gift-payout', giftId: gift });
    expect([paid.type, paid.amount]).toEqual(['payment', EACH]);
    await retry429(() => expectOnLedger(rig, paid.hash, { type: 'payment', source: distribution, destination: A, amount: EACH }));
    await expectPaidOnce(projectId, kind, paid.hash);
    return paid.hash;
  };
  const expectPaidOnce = async (projectId: string, kind: Payout['kind'], hash: string) => {
    expect((await api.payouts(projectId)).map((p) => [p.kind, p.status, p.destination, p.amountAtomic, p.txHash])).toEqual([[kind, 'confirmed', A, String(EACH), hash]]);
    const f = await api.funding(projectId);
    expect([f.fundedAtomic, f.paidAtomic, f.reservedAtomic, f.availableAtomic, f.excessAtomic, f.refundedAtomic]).toEqual([String(EACH), String(EACH), '0', '0', '0', '0']);
  };

  // The host has a history on Testnet: a thank-you is new when its id was not there at the start.
  const thankYous = async () => (await notifications(api)).recentNotifications.filter((n) => n.type === 'thank_you');
  const known = new Set((await thankYous()).map((n) => n.id));
  const newThanks = async () => (await thankYous()).filter((n) => !known.has(n.id));

  const host = await openPerson(browser, rig, 'the host', people.host);
  const stranger = await openPerson(browser, rig, 'guest B', people.guestB);
  const recipient = await openSignedOut(browser, rig, 'guest A', people.guestA, { viewport: { width: 1440, height: 960 } });
  const phone = await guestBrowser(browser, rig, true);
  const polled = watchReceipts(phone.page);
  /** What the phone's page asked to be paid: every claim of a ticket and every collection of an emailed gift, as it left the page. */
  const claims: string[] = [];
  phone.context.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === 'POST' && /^\/api\/qr\/(claim|passes\/[^/]+\/redeem)$/.test(pathname)) claims.push(pathname.endsWith('/claim') ? 'claim' : 'redeem');
  });

  /** Exactly one alert is new. The host opens it in the bell and reads these words; the alert is then read, and it is no longer new. */
  const readInBell = async (words: string, projectId: string) => {
    await expect.poll(async () => (await newThanks()).length, { message: 'one new alert', timeout: 30_000 }).toBe(1);
    const [notice] = await newThanks();
    expect([notice.message, notice.read]).toEqual(['You received a thank-you', false]);
    const { page } = host;
    await page.goto('/activity');
    await openBell(page);
    await expect(thankYouRow(page)).toBeVisible();
    expect(await bellPanel(page).innerText(), 'the bell itself does not show a word of it').not.toContain(words);
    await thankYouRow(page).click();
    await expect(page.getByTestId('thank-you-text')).toHaveText(words);
    await expect(page.getByTestId('thank-you-gift')).toHaveText('For your gift of 1 XLM');
    await expect(page.getByTestId('thank-you-view-gift')).toHaveAttribute('href', '/studio/projects/' + projectId);
    await expect.poll(async () => (await newThanks()).map((n) => [n.id, n.read]), { message: 'the alert that was opened is this one' }).toEqual([[notice.id, true]]);
    known.add(notice.id);
  };

  let finished = false;
  try {
    // ------------------------------------------------------------------------------------------ 1. a gift to a wallet
    const walletGift = `new-features-${run}-wallet`;
    const wallet = await test.step('1. the host sends 1 XLM to guest A\'s wallet and pays once', async () => {
      const sent = await sendToWallet(host, { wallet: A, note: `For the bound part of ${run}`, amount: '1' });
      evidence.gift({ id: walletGift, label: 'a gift to guest A\'s wallet', amountStroops: EACH, recipient: A, refusedClaimants: [B] });
      await proveDeposit(sent.projectId, 'host pays for a 1 XLM gift to a wallet');
      return sent;
    });

    await test.step('1. guest B, signed in, sees the generic page, and a collection from that wallet is refused', async () => {
      await stranger.page.goto(wallet.link);
      await expectGenericPage(stranger.page, wallet, people.guestA);
      await expect(stranger.page.getByTestId('bound-gift-other-wallet')).toHaveText('Sign in with another wallet');
      await stranger.page.waitForTimeout(2000); // long enough for a second question, if the page had one
      const asked = stranger.calls.filter((call) => call.includes('/api/bound-gifts'));
      expect([...new Set(asked)], 'the page asked for the link and nothing else').toEqual([`GET /api/bound-gifts/${wallet.locator}`]);
      expect(stranger.giftAnswers.map((body) => JSON.parse(body)), 'every answer is the generic one').toEqual(asked.map(() => GENERIC));
      const refused = await (await StudioApi.signIn(rig, people.guestB)).raw('POST', `/api/bound-gifts/${wallet.locator}/collect`, {});
      expect([refused.status, refused.body.error]).toEqual([401, 'sign_in_required']);
      expect(await api.payouts(wallet.projectId), 'nothing was booked').toEqual([]);
      evidence.gift({ id: `${walletGift}-refused`, label: 'guest B tries to collect the gift to guest A\'s wallet: refused, never paid', amountStroops: EACH, recipient: B, expectedPayouts: 0 });
    });

    await test.step('1. guest A signs in, collects once and is paid 1 XLM; collecting again pays nothing', async () => {
      const { page } = recipient;
      await page.goto(wallet.link);
      await expectGenericPage(page, wallet, people.guestA);
      await page.getByTestId('connect-wallet').click();
      await expectPrivateGift(page, wallet, people.guestA);
      await page.getByTestId('bound-gift-collect').dblclick();
      const shown = await confirmedReceipt(page);
      expect(count(recipient, 'POST', '/collect'), 'the double press asked once').toBe(1);
      await provePayout(wallet.projectId, 'GIFT', walletGift, 'payout of the gift to guest A\'s wallet', shown);

      await page.reload();
      expect(await confirmedReceipt(page)).toBe(shown);
      expect(count(recipient, 'POST', '/collect'), 'the reload asked for nothing').toBe(1);
      await recipient.answersRead();
      const confirmed = recipient.giftAnswers.map((body) => (JSON.parse(body) as { payout?: { status: string; txHash: string | null } | null }).payout).filter((payout) => payout?.status === 'confirmed');
      expect(confirmed.length, 'the page was answered with a confirmed payment, before and after the reload').toBeGreaterThan(1);
      expect([...new Set(confirmed.map((payout) => payout!.txHash))], 'every one of those answers names the same payment').toEqual([shown]);
      const again = await (await StudioApi.signIn(rig, people.guestA)).raw<{ payout?: { txHash?: string } }>('POST', `/api/bound-gifts/${wallet.locator}/collect`, {});
      expect([again.status, again.body.payout?.txHash], 'asked again, the same payment').toEqual([200, shown]);
      await expectPaidOnce(wallet.projectId, 'GIFT', shown);
    });

    await test.step('1. guest A thanks the host once, who reads it in the gift\'s record and in the bell', async () => {
      const words = `Collected, thank you (${run})`;
      const { page } = recipient;
      await page.getByTestId('thanks-open').click();
      await page.getByRole('button', { name: 'Write my own' }).click();
      await page.getByTestId('thanks-note').fill(words);
      await page.getByTestId('thanks-send').dblclick();
      await expect(page.getByTestId('thanks-sent')).toContainText(`Thank-you sent to ${SENDER_NAME}`);
      expect(count(recipient, 'POST', '/reply')).toBe(1);
      await host.page.goto(`/studio/projects/${wallet.projectId}`);
      const record = host.page.getByTestId('bound-record');
      await expect(record.getByTestId('bound-record-status')).toHaveText('Collected and paid', { timeout: 60_000 });
      await expect(record.getByTestId('bound-record-reply')).toContainText(words);
      await readInBell(words, wallet.projectId);
    });

    // ------------------------------------------------------------------------------------------ 2. an event guest's thank-you
    api = await StudioApi.signIn(rig, people.host);
    const event = `Live evening ${run}`;
    const ticketGift = `new-features-${run}-ticket`;
    let eventId = '';
    let ticketLink = '';
    let ticketCode = '';
    await test.step('2. the host makes an event with one 1 XLM ticket, funds it and exports the QR picture', async () => {
      const { page } = host;
      eventId = await createEventInWizard(page, { name: event, budgetXlm: 1, gifts: 1, amountXlm: 1, codes: 1, endAt: toMinute(Date.now() + 60 * MINUTE) });
      await page.goto(`/studio/projects/${eventId}`);
      await page.getByTestId('fund-with-wallet').click();
      await expect(page.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 90_000 });
      await proveDeposit(eventId, 'host funds an event with one 1 XLM ticket');
      await page.getByTestId('activate-project').click();
      await expect(page.getByText('Event active')).toBeVisible();
      const tickets = await api.tickets(eventId);
      expect(tickets.length).toBe(1);
      ticketCode = tickets[0].code;
      const png = testInfo.outputPath('new-features-ticket.png');
      await downloadTicketPng(page, ticketCode, png);
      ticketLink = decodeQrPng(png); // the exported picture's own pixels
      const facts = ticketFacts(ticketLink);
      expect([facts.origin, facts.route, facts.params.join(','), facts.code === ticketCode]).toEqual([new URL(rig.web).origin, '/qr-claim', 'code', true]);
      evidence.gift({ id: ticketGift, label: `the event's one ticket (${cut(ticketCode)}), guest A's`, amountStroops: EACH, recipient: A });
      await page.goto('about:blank');
    });

    await test.step('2. guest A scans the picture and is paid 1 XLM; the ticket pays no second time', async () => {
      const { page } = phone;
      await gotoClaim(page, ticketLink);
      await expect(page.getByTestId('claim-amount')).toHaveText(xlmText(1));
      await page.getByTestId('wallet-address-input').fill(A);
      await page.getByTestId('claim-confirm').dblclick();
      await confirmedOnPage(page);
      const hash = await provePayout(eventId, 'QR', ticketGift, 'payout of the event ticket to guest A', await receiptHash(page));
      await expectReceipt(page, hash, polled);
      await reloadClaim(page);
      await confirmedOnPage(page);
      await expectReceipt(page, hash, polled); // every confirmed answer so far, the one after the reload included
      expect(claims, 'the double press claimed once, and the reload not at all').toEqual(['claim']);
      const again = await guest.claim(rig, ticketCode, A);
      expect([again.status, again.body.error]).toEqual([400, 'code_already_used']);
      await expectPaidOnce(eventId, 'QR', hash);
    });

    await test.step('2. guest A thanks the host once: one alert in the bell, which opens and names the event', async () => {
      const words = `What an evening (${run})`;
      const { page } = phone;
      const calls = watchThanks(page);
      await page.getByTestId('event-thanks-open').click();
      await page.getByRole('button', { name: 'Write my own' }).click();
      await page.getByTestId('event-thanks-note').fill(words);
      await page.getByTestId('event-thanks-send').dblclick();
      await expect(page.getByTestId('event-thanks-sent')).toContainText('Thank-you sent to the host of ' + event);
      expect(calls.map(({ method, status }) => [method, status]), 'the double press sent one').toEqual([['POST', 200]]);
      await reloadClaim(page);
      await expect(page.getByTestId('event-thanks-sent')).toContainText('Thank-you sent to the host of ' + event);
      await expect(page.getByTestId('event-thanks-open')).toHaveCount(0);
      await readInBell(words, eventId);
      await expect(host.page.getByTestId('thank-you-detail').getByRole('heading')).toHaveText(`A guest at ${event} sent you a thank-you`);
    });

    // ------------------------------------------------------------------------------------------ 3. the receipt email
    api = await StudioApi.signIn(rig, people.host);
    await test.step('3. the host emails 1 XLM; guest A collects it, and exactly one receipt email arrives', async () => {
      const emailGift = `new-features-${run}-email`;
      const since = new Date();
      const gift = await sendGift({ key: people.host, context: host.context, page: host.page, api }, rig, { amount: '1', email: `new-features-${run}@inbox.test`, senderName: 'Jules', note: `By email (${run})` });
      evidence.gift({ id: emailGift, label: 'an emailed gift, collected by guest A', amountStroops: EACH, recipient: A, refusedClaimants: [B] });
      await proveDeposit(gift.projectId, 'host pays for a 1 XLM emailed gift');
      expect(await listMail(rig, { to: gift.email, subject: RECEIPT_MAIL }), 'no receipt before it is collected').toHaveLength(0);

      polled.length = 0;
      claims.length = 0;
      await claimGift(phone.page, gift, A);
      const hash = await provePayout(gift.projectId, 'GIFT', emailGift, 'payout of the emailed gift to guest A', await receiptHash(phone.page));
      await expectReceipt(phone.page, hash, polled);
      await reloadClaim(phone.page);
      await confirmedOnPage(phone.page);
      await expectReceipt(phone.page, hash, polled);
      expect(claims, 'the page collected once').toEqual(['redeem']);
      const replay = await guest.redeemPass(rig, tokenOf(gift.link), B);
      expect([replay.status, replay.body.error]).toEqual([400, 'already_redeemed']);
      await expectPaidOnce(gift.projectId, 'GIFT', hash);

      const receipt = await waitForOneMail(rig, { to: gift.email, subject: RECEIPT_MAIL, since }, RECEIPT_TIMEOUT);
      expect(receipt.subject).toBe('Receipt: your gift from Jules');
      // This payment and no other: its hash, its amount and its wallet as every page shortens it. Compared in memory.
      expect(await mailSays(rig, receipt, { hash, amount: /(^|[^\d.])1 XLM\b/, wallet: `${A.slice(0, 4)}…${A.slice(-4)}` })).toEqual({ hash: true, amount: true, wallet: true });
      // Several runs of the job that writes them later there is still one, beside the gift itself.
      await host.page.waitForTimeout(3 * rig.reminderIntervalMs + 2000);
      expect((await listMail(rig, { to: gift.email, since })).map((mail) => RECEIPT_MAIL.test(mail.subject)).sort()).toEqual([false, true]);
    });

    await test.step('final: the ledger holds three payments of 1 XLM from the host and three to guest A, and nothing for guest B', async () => {
      const { balances: atEnd } = await settledView(rig, [HOST, A, B]); // nothing is under way for these three any more
      const sent = await sentBy(rig, HOST, evidence.sinceLedger);
      expect(sent.map(({ type, asset, amount, to, hash }) => [type, asset, amount, to, hash])).toEqual(deposits.map((hash) => ['payment', 'native', EACH, distribution, hash]));
      const total = sent.reduce((sum, { amount }) => sum + amount, 0n);
      expect(total, 'what the host paid in, read from the ledger').toBe(HOST_PAYS);
      expect(total <= LIMIT, 'at most 10 XLM').toBe(true);
      const fees = sent.reduce((sum, { fee }) => sum + fee, 0n);
      expect(atEnd[HOST], 'the host is down by that and the fees, and nothing else').toBe(start.host - total - fees);

      const paid = await paymentsInto(rig, A, distribution, evidence.sinceLedger);
      expect(paid.map(({ type, amount, hash }) => [type, amount, hash])).toEqual(payouts.map((hash) => ['payment', EACH, hash]));
      expect([payouts.length, new Set(payouts).size]).toEqual([3, 3]);
      expect(atEnd[A]).toBe(start.a + xlm(3));

      expect(await paymentsInto(rig, B, distribution, evidence.sinceLedger), 'guest B was never paid').toEqual([]);
      expect(atEnd[B]).toBe(start.b);
      expect(await newThanks(), 'no further alert: the emailed gift was not thanked').toEqual([]);
      testInfo.annotations.push({ type: 'paid in by the host', description: `${total} stroops in ${sent.length} payments, fees ${fees} stroops` });
    });
    finished = true;
  } finally {
    // After a failure, what the host had already paid is listed all the same, so that the run's own check and the audit see it.
    if (!finished) {
      for (const { hash } of await sentBy(rig, HOST, evidence.sinceLedger).catch(() => [])) {
        await evidence.tx(hash, { label: 'a payment of the host, listed after the run failed', kind: 'gift-funding' }).catch(() => {});
      }
    }
    for (const { context } of [host, stranger, recipient, phone]) await context.close();
    await evidence.finish(); // end balances, even after a failure, so the audit can reconcile what did happen
  }
});
