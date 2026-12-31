import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { gotoClaim } from '../../support/claim-links';
import { friendbot, xlm } from '../../support/ledger';
import type { Rig } from '../../support/rig';
import { Organizer } from '../support/api';
import { fixed7, pathRequests } from '../support/fixture';
import { activate, card, convert, finish, open, pay, start, type Case } from '../support/kit';
import { expectFacts, fundedFromUsdc, fundedInXlm } from '../support/money';
import { paymentsBy, writeFigures } from './figures.mjs';
import { Phones, guestOf, type Guest, type GuestRequest } from './phones';
import { APP_REQUEST_COLUMNS, appRequestsSince, guestAddressesSince, readDatabase, readLedger, saveJson, saveTable } from './records.mjs';

/**
 * One crowd run: an event of CROWD_GUESTS gifts of 3 XLM, funded with plain XLM or from USDC, and that many guests
 * with a ticket and a wallet each. Started by tests/rig/usdc/crowd/run.mjs from a wiped rig, and only by it.
 *
 *   together   every guest has opened the ticket and typed the address; then all press Claim at once
 *   paced      one guest arrives every eight seconds, opens, types and presses
 *
 * Nothing is decided here: what was seen goes into the run's folder, and figures.mjs works the figures out from it.
 */
const folder = process.env.CROWD_FOLDER ?? '';
const RUN = process.env.CROWD_RUN ?? '';
const GUESTS = Number(process.env.CROWD_GUESTS ?? 0);
const EVERY_MS = Number(process.env.CROWD_EVERY_SECONDS ?? 8) * 1000;
const [route, arrival] = RUN.split('-');
/** How many open their page at the same time while everybody gets ready: that part is not measured against anything. */
const OPEN_AT_ONCE = 25;
const SENDERS = ['api', 'worker', 'scheduler', 'browser', 'other'] as const;

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const iso = (time?: number | null) => (time ? new Date(time).toISOString() : '');
interface Counter {
  bySender: { [name in (typeof SENDERS)[number]]: { requests: number; peakSecond: number; byKind: { [kind: string]: number } } };
  total: { requests: number; peakSecond: number };
}

/** The simulated ledger's own count of the requests it received, by who sent them. */
async function counter(rig: Rig, reset = false): Promise<Counter> {
  const res = await fetch(rig.horizon + '/__sim/requests', reset ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"reset":true}' } : undefined);
  if (!res.ok) throw new Error('the simulator did not answer for its request counter: HTTP ' + res.status);
  return (await res.json()) as Counter;
}
/** Reads that counter about once a second until stopped. */
function sampleCounter(rig: Rig) {
  const rows: Array<{ [column: string]: string | number }> = [];
  let going = true;
  const loop = (async () => {
    while (going) {
      const now = await counter(rig).catch(() => null);
      if (now) rows.push({ at: new Date().toISOString(), ...Object.fromEntries(SENDERS.map((name) => [name, now.bySender[name].requests])), total: now.total.requests, worker_submit: now.bySender.worker.byKind.submit });
      await pause(1_000);
    }
  })();
  return { rows, stop: () => ((going = false), loop) };
}

/** A used ticket, presented again in a fresh browser: what the page says, and what the server answers to its claim by the same and by another wallet. */
async function presentAgain(browser: Browser, c: Case, index: number, guest: Guest) {
  const other = Keypair.random().publicKey();
  const context = await browser.newContext({ baseURL: c.rig.web });
  try {
    const page = await context.newPage();
    await gotoClaim(page, guest.url);
    const saysUsed = await page.getByTestId('ticket-used').waitFor({ timeout: 60_000 }).then(() => true, () => false);
    const answers: string[] = [];
    for (const wallet of [guest.address, other]) {
      const res = await page.request.post('/api/qr/claim', { data: { code: c.event.tickets[index].code, wallet } });
      answers.push(res.status() + ' ' + (((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'accepted'));
    }
    return { ticket: guest.ticket, pageSaysUsed: saysUsed, sameWallet: answers[0], otherWallet: answers[1], refused: saysUsed && answers.every((a) => a === '400 code_already_used'), moneyMoved: false, other };
  } finally {
    await context.close();
  }
}

/**
 * Look for a missing payment, pressed by the organizer on another device once everything is over: what the page says,
 * word for word, and what the server answered. Nothing is missing here. The server reads one page of the paying
 * account's history, so after a large crowd the look may not reach back to the event's own deposit: whether the page
 * says so is what is written down, not judged.
 */
async function lookForMissing(browser: Browser, c: Case) {
  const { page } = await open(browser, c, 'device');
  const answer = page.getByText(/Found and recorded|No unrecorded payment for this event was found/);
  const later = page.getByText(/NovaGift looked for payments a moment ago\. Try again in \d+ seconds\./);
  const pressed = async () => {
    const answered = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/deposits/scan'), { timeout: 30_000 });
    await page.getByTestId('deposit-scan').click();
    const response = await answered;
    await answer.or(later).or(page.getByTestId('funding-error')).first().waitFor({ timeout: 30_000 });
    return response;
  };
  const cardSaid = (await card(page).getByTestId('funding-status').innerText()).trim();
  let response = await pressed();
  const toldToWait = await later.isVisible();
  if (toldToWait) {
    await pause((Number(/in (\d+) seconds/.exec(await later.innerText())![1]) + 1) * 1000);
    response = await pressed();
  }
  const { recorded, found, refused, complete } = (await response.json().catch(() => ({}))) as { recorded?: number; found?: number; refused?: number; complete?: boolean };
  const says = (await answer.or(page.getByTestId('funding-error')).allInnerTexts()).map((text) => text.trim()).join(' | ');
  return {
    at: new Date().toISOString(), cardSaid, fundingClosed: (await page.getByTestId('funding-closed').count()) > 0, toldToWait, says, saysOnlyRecentPayments: says.includes('Only recent payments could be checked.'),
    server: { status: response.status(), recorded, found, refused, readBackToTheStart: complete },
    transactionsOfThePayingAccount: readLedger().transactions.filter((tx: { source: string; operations: Array<{ to: string | null }> }) => tx.source === c.books.distribution || tx.operations.some((op) => op.to === c.books.distribution)).length,
  };
}

test('crowd ' + RUN + ' with ' + GUESTS + ' guests', async ({ browser }) => {
  test.skip(!folder || !GUESTS || !['xlm', 'usdc'].includes(route) || !['together', 'paced'].includes(arrival), 'started by npm run test:usdc:crowd only');
  test.setTimeout(80 * 60_000);
  const run = JSON.parse(readFileSync(join(folder, 'run.json'), 'utf8')) as { [key: string]: unknown };
  const began = Date.now();
  const c = await start(browser, RUN, GUESTS, { host: { xlm: xlm(GUESTS * 3 + 100) } });
  const { rig, page } = c;
  // Every second guest has a wallet on the ledger already; the others' accounts are created by their gifts.
  const guests = c.event.tickets.map((ticket, i) => guestOf(ticket, c.guestWallets[i], i + 1, i % 2 === 0));
  for (const guest of guests.filter((g) => g.existed)) await friendbot(rig, guest.address);

  const opening = readLedger();
  const named: Array<[string, string]> = [['host', c.who.host.publicKey()], ['distribution', c.books.distribution], ['market', opening.market], ...guests.map((g): [string, string] => [g.wallet, g.address])];
  const before = new Map(named.map(([alias, address]) => [alias, opening.holds(address)]));
  Object.assign(run, { openingLedger: opening.newest, giftXlm: '3.0000000', accounts: { host: c.who.host.publicKey(), distribution: c.books.distribution, usdcIssuer: c.who.issuer }, eventId: c.books.eventId, projectId: c.projectId, depositMemo: c.books.memo });
  await counter(rig, true);
  const samples = sampleCounter(rig);
  const phones = await Phones.start(rig);
  const requests: GuestRequest[] = phones.requests;
  const counted: { funding?: Counter; crowd?: Counter } = {};

  /** Everything seen so far, into the run's folder: called at the end, and also when something stopped the run. */
  const save = async () => {
    const closing = readLedger();
    const amounts = named.map(([alias, address]) => {
      const [then, now] = [before.get(alias), closing.holds(address)];
      return { account: alias, address, xlm_before: then?.xlm ?? '', xlm_after: now?.xlm ?? '', usdc_before: then?.usdc ?? '', usdc_after: now?.usdc ?? '' };
    });
    const prices = await pathRequests(rig);
    saveTable(folder, 'balances.csv', ['account', 'address', 'xlm_before', 'xlm_after', 'usdc_before', 'usdc_after'], amounts);
    saveJson(folder, 'transactions.json', closing.transactions);
    saveJson(folder, 'submissions.json', closing.submissions);
    saveJson(folder, 'database.json', await readDatabase(c.books.eventId, c.projectId));
    saveTable(
      folder, 'guests.csv',
      ['ticket', 'ticket_id', 'wallet', 'address', 'wallet_existed', 'opened_at', 'ready_at', 'asked_at', 'presses', 'request_sent_at', 'request_answered_at', 'answer', 'told_to_wait', 'answer_on_screen_at', 'confirmed_on_screen_at', 'page_says_usdc', 'problem'],
      guests.map((g) => ({
        ticket: g.ticket, ticket_id: g.ticketId, wallet: g.wallet, address: g.address, wallet_existed: g.existed ? 'yes' : 'no', opened_at: iso(g.openedAt), ready_at: iso(g.readyAt), asked_at: iso(g.pressedAt), presses: g.presses,
        request_sent_at: iso(g.sentAt), request_answered_at: iso(g.answeredAt), answer: g.answer, told_to_wait: g.toldToWait.join(' | '), answer_on_screen_at: iso(g.onScreenAt), confirmed_on_screen_at: iso(g.confirmedAt), page_says_usdc: g.saysUsdc ? 'yes' : 'no', problem: g.problem,
      })),
    );
    saveTable(folder, 'guest-requests.csv', ['ticket', 'kind', 'method', 'sent_at', 'answered_at', 'status', 'error', 'message', 'limit'], [...requests].sort((a, b) => a.sentAt - b.sentAt).map((r) => ({ ...r, sent_at: iso(r.sentAt), answered_at: iso(r.answeredAt) })));
    saveTable(folder, 'ledger-requests.csv', ['at', ...SENDERS, 'total', 'worker_submit'], samples.rows);
    saveTable(folder, 'app-requests.csv', APP_REQUEST_COLUMNS, appRequestsSince(began));
    Object.assign(run, { ledgerCounter: counted, priceRequests: { host: prices['strict-receive'], guests: prices['strict-send'] }, guestAddresses: guestAddressesSince(began), outside: [...phones.outside] });
    saveJson(folder, 'run.json', run);
  };

  try {
    const funding = Date.now();
    if (route === 'usdc') await convert(page);
    await pay(page);
    run.fundingSeconds = Math.round((Date.now() - funding) / 10) / 100;
    await activate(page);
    // From here on the organizer looks at nothing: every request that is counted is a guest's or the app's own.
    await page.goto('about:blank');
    const funded = route === 'usdc' ? fundedFromUsdc : fundedInXlm;
    await expectFacts(c, funded(c), 'funded once, before any guest came');
    counted.funding = await counter(rig);
    await counter(rig, true);

    if (arrival === 'together') {
      for (let i = 0; i < guests.length; i += OPEN_AT_ONCE) await Promise.all(guests.slice(i, i + OPEN_AT_ONCE).map((g) => phones.guard(g, () => phones.open(g))));
      console.log('[crowd] ' + guests.filter((g) => g.readyAt).length + ' guests ready after ' + Math.round((Date.now() - guests[0].openedAt!) / 1000) + ' s');
      await Promise.all(guests.filter((g) => g.readyAt).map((g) => phones.guard(g, () => phones.claim(g))));
    } else {
      const first = Date.now();
      await Promise.all(guests.map(async (g, i) => {
        await pause(Math.max(0, first + i * EVERY_MS - Date.now()));
        await phones.guard(g, async () => {
          await phones.open(g);
          await phones.claim(g);
        });
        if (i % 25 === 24) console.log('[crowd] guest ' + (i + 1) + ' is through after ' + Math.round((Date.now() - first) / 1000) + ' s');
      }));
    }
    // Queued is not paid: nobody is left waiting, or ten minutes have passed. Asked of the database, so no request is added.
    for (const until = Date.now() + 10 * 60_000; Date.now() < until; await pause(2_000)) {
      if ((await readDatabase(c.books.eventId, c.projectId)).payouts.every((p: { confirmedAt: string | null; failedAt: string | null }) => p.confirmedAt || p.failedAt)) break;
    }
    counted.crowd = await counter(rig);
    await phones.readTimes(guests);

    const paid = new Set(paymentsBy(c.books.distribution, readLedger().transactions, opening.newest).map((p: { to: string }) => p.to));
    const again = [];
    for (const [i, guest] of [...guests.entries()].filter(([, g]) => paid.has(g.address)).slice(0, 5)) again.push(await presentAgain(browser, c, i, guest));
    await pause(12_000); // six looks of the payout worker
    const after = readLedger();
    const payments = paymentsBy(c.books.distribution, after.transactions, opening.newest);
    run.usedTicketsAgain = again.map(({ other, ...said }) => ({ ...said, moneyMoved: after.holds(other) !== null || payments.filter((p: { to: string }) => p.to === guests.find((g) => g.ticket === said.ticket)!.address).length !== 1 }));

    // The organizer's sign-in of the start may have run out by now.
    c.api = await Organizer.signIn(rig, c.who.host);
    const spent = BigInt(payments.length) * 100n;
    const left = xlm(c.dueXlm) - xlm(3) * BigInt(payments.length) - spent;
    await expectFacts(c, funded(c, { event: { gained: left < 0n ? '-' + fixed7(-left) : fixed7(left) } }), 'the guests changed nothing for the organizer');
    run.finished = true;
    // Before the money check, which must agree after this look as well.
    run.missingPaymentLook = await lookForMissing(browser, c).catch((error: Error) => ({ problem: String(error.message).split('\n')[0].slice(0, 200) }));
  } finally {
    if (!run.finished) await phones.readTimes(guests).catch(() => {});
    counted.crowd ??= await counter(rig);
    await samples.stop();
    await save();
    await phones.close();
    await finish(c);
  }
  const figures = writeFigures(folder);
  expect(figures.problems, 'what is not as it should be').toEqual([]);
});
