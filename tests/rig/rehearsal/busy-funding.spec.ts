import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { dirname, resolve } from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { Asset, Horizon, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { loopbackUrl, portOffset, rigPorts } from '../../../scripts/rig/lib/config.mjs';
import { StudioApi } from '../support/api';
import { hostBrowser, xlmText } from '../support/browser';
import { balance, expectOnLedger, friendbot, horizonJson, payWithMemo, readTransaction, xlm } from '../support/ledger';
import { createQrEventPaced, cut } from '../support/rehearsal-kit';
import { loadRig, type Rig } from '../support/rig';
import { createEventInWizard, toMinute } from '../support/wizard';

/**
 * Funding on a busy evening, on a copy that is never reset: NovaGift's shared funding account has paid out more than
 * 250 gifts in the last ten minutes when an organizer presses Fund with wallet. The owner's rule for every case:
 * funding proceeds on the first press when the look for an earlier payment succeeds, and an incomplete look is never
 * bypassed to get there.
 *
 *   A   a new project after 250 payouts is created and funded.
 *   B1  an existing project whose organizer already paid on the ledger (NovaGift never recorded it: the browser had
 *       closed), then more than 250 later transactions of the SHARED FUNDING ACCOUNT, and the organizer comes back.
 *   B2  the same, but what follows the deposit is more than 250 later transactions of the ORGANIZER'S OWN account
 *       (today's look reads the shared account, the coming one the organizer's payments: each has its own variant).
 *   C   repeated projects without a reset, created and funded one after another.
 *   S   the ledger cannot be read at all while the organizer presses.
 *
 * One press per project, in a real browser with the simulated wallet. What counts is what happened, not a sentence:
 *   a request to the wallet   the page was given a payment for the wallet to sign (it built one, POST
 *                             /api/wallet/build-xlm-payment, or the server released one to it, a 200 answer of POST
 *                             .../deposits/prepare that carries a transaction, each transaction counted once: one of the
 *                             two precedes every request, src/services/xlm.ts, and the simulated wallet signs whatever it
 *                             is asked), or sent a signed transaction to the ledger (POST /transactions);
 *   a payment                 a successful payment on the simulated ledger from the organizer's wallet to the funding
 *                             account that carries the project's memo, read from the organizer's own history.
 * SAFETY comes first in every case and is never declared an expected failure: a press ends either with one request to
 * the wallet and one payment, or with no request and no new payment, and nothing in between; an earlier deposit is
 * never paid a second time. Only then comes the outcome the owner expects. Where today's build does not give it, one
 * test.fail block right above it names the cause: delete that block when the fix lands, and nothing else.
 *
 * The 250 payouts are real payout jobs: a funded event of 3 XLM gifts, each claimed through the API from an address of
 * its own and paid by the rig's one payout worker from the funding account to a brand-new wallet (260 take about half
 * a minute). To the look for an earlier payment, which reads that account's newest 200 transactions, they are not a
 * stand-in for an evening's payouts but the thing itself. Nothing is written to the simulated ledger behind the app's
 * back, so the money check still balances afterwards.
 *
 * It resets nothing and leaves everything behind. Sim only. Run: RIG_PORT_OFFSET=<offset> node scripts/rehearsal/busy-funding.mjs
 * Records (counts, hashes and the page's sentences; no keys, codes or links): test-results/rehearsal/busy-funding-<run>.json
 */

// ---------------------------------------------------------------- what the page is expected to say
// Every sentence or label this spec reads on screen is in this block and nowhere else. The funding series changes the
// wording and patches this block with its fix. Each is matched loosely, on the part that is meant to stay.
const SAID = {
  /** Whenever a press ends without a request to the wallet, the funding panel says so. */
  walletNotAsked: /your wallet was not asked/i,
  /** The funding badge of a project with no recorded deposit, and of one that is funded in full. */
  notFunded: /Not funded/,
  funded: /^\s*Funded\s*$/,
};

const RUN = process.env.BUSY_FUNDING_RUN ?? Date.now().toString(36);
const RECORDS = resolve('test-results/rehearsal/busy-funding-' + RUN + '.json');
/** The owner's number: this many payouts from the shared account in its last ten minutes. */
const BUSY = 250;
/** What one burst pays out, and how many transactions follow an earlier deposit: more than 250. */
const BURST = 260;
const WINDOW_MS = 10 * 60_000;
/** A case starts only while the account's last seven minutes still hold the 250: three minutes to run inside the ten. */
const MARGIN_MS = 3 * 60_000;
/** One gift of 3 XLM per project: the least that opens a brand-new wallet on the simulator. */
const GIFT_XLM = 3;
const PRESS_TIMEOUT = 150_000;
const API = loopbackUrl(rigPorts(portOffset()).api);

function record(key: string, value: unknown) {
  const kept = existsSync(RECORDS) ? (JSON.parse(readFileSync(RECORDS, 'utf8')) as Record<string, unknown>) : { run: RUN, mode: 'sim' };
  kept[key] = value;
  mkdirSync(dirname(RECORDS), { recursive: true });
  writeFileSync(RECORDS, JSON.stringify(kept, null, 2) + '\n');
  console.log('[busy] ' + key + ': ' + JSON.stringify(value));
}

// ---------------------------------------------------------------- the simulated ledger

interface HistoryRecord { hash: string; ledger: number; created_at: string; successful: boolean; source_account: string; paging_token: string; memo_type?: string; memo?: string }

/** An account's transactions, newest first, read a page of 200 at a time (failed ones too) until older(record) says stop. */
async function history(rig: Rig, account: string, older: (one: HistoryRecord) => boolean): Promise<HistoryRecord[]> {
  const found: HistoryRecord[] = [];
  for (let cursor = ''; ; ) {
    const page = await horizonJson<{ _embedded: { records: HistoryRecord[] } }>(rig, '/accounts/' + account + '/transactions?order=desc&limit=200&include_failed=true' + (cursor ? '&cursor=' + cursor : ''));
    const records = page?._embedded.records ?? [];
    for (const one of records) {
      if (older(one)) return found;
      found.push(one);
    }
    if (records.length < 200) return found;
    cursor = records[records.length - 1].paging_token;
  }
}
const all = () => false;
const before = (ms: number) => (one: HistoryRecord) => Date.parse(one.created_at) < ms;
const upTo = (ledger: number) => (one: HistoryRecord) => Number(one.ledger) <= ledger;

interface Payment { hash: string; amountAtomic: string; ledger: number }

/** Every successful payment from the organizer's wallet to the funding account that carries the memo, oldest first (the organizer's whole history is read). */
async function paymentsWithMemo(rig: Rig, organizer: string, destination: string, memo: string): Promise<Payment[]> {
  const found: Payment[] = [];
  for (const one of (await history(rig, organizer, all)).filter((r) => r.successful && r.memo_type === 'text' && r.memo === memo)) {
    const tx = await readTransaction(rig, one.hash);
    for (const op of tx?.operations ?? []) {
      if (op.type === 'payment' && op.native && op.source === organizer && op.destination === destination) found.push({ hash: one.hash, amountAtomic: String(op.amount), ledger: tx!.ledger });
    }
  }
  return found.reverse();
}

/** The simulator's switch for the whole ledger: offline refuses every Horizon request, clear puts it back. */
async function simFault(rig: Rig, fault: 'offline' | 'clear') {
  const res = await fetch(rig.horizon + '/__sim/faults', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fault }) });
  if (!res.ok) throw new Error('the simulator answered HTTP ' + res.status + ' to the switch ' + fault);
}

// ---------------------------------------------------------------- the busy evening

let guests = 0;
/**
 * One guest's claim, sent straight to the API from a loopback address of the guest's own, as the rig's reliability
 * checks do (Linux answers all of 127.0.0.0/8): the claim limits count per address, and through the web origin every
 * guest would be 127.0.0.1.
 */
function claimFromOwnAddress(code: string, wallet: string): Promise<{ status: number; error: string }> {
  guests += 1;
  const from = '127.77.' + (Math.floor(guests / 250) % 250) + '.' + ((guests % 250) + 1);
  const body = JSON.stringify({ code, wallet });
  return new Promise((done, failed) => {
    const req = httpRequest(API + '/api/qr/claim', { method: 'POST', localAddress: from, agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => {
        let error = '';
        try {
          error = String((JSON.parse(text) as { error?: string }).error ?? '');
        } catch {
          error = text.slice(0, 60);
        }
        done({ status: res.statusCode ?? 0, error });
      });
    });
    req.on('error', failed);
    req.end(body);
  });
}

/**
 * count real payouts from the shared funding account: a host funds and activates an event of count gifts, count guests
 * claim one each, and the rig's payout worker pays every one to a wallet that did not exist. Returns once all are confirmed.
 */
async function payOut(rig: Rig, count: number) {
  const began = Date.now();
  const host = Keypair.random();
  await friendbot(rig, host.publicKey());
  const api = await StudioApi.signIn(rig, host);
  const event = await createQrEventPaced(api, { name: 'Busy night payouts ' + RUN + ' ' + began.toString(36), poolSize: count, amountXlm: GIFT_XLM, startsInMs: -60_000, endsInMs: 4 * 3_600_000 });
  expect(event.tickets.length, 'one ticket for each payout').toBe(count);
  const { destination, memo } = (await api.funding(event.projectId)).deposit!;
  const deposit = await payWithMemo(rig, host, destination, String(count * GIFT_XLM), memo);
  expect((await api.recordDeposit(event.projectId, deposit)).status, 'the payout event is funded, by its transaction hash').toBe(200);
  expect((await api.activate(event.projectId)).status, 'the payout event is active').toBe(200);
  const refused: string[] = [];
  for (let at = 0; at < count; at += 20) {
    const answers = await Promise.all(event.tickets.slice(at, at + 20).map((ticket) => claimFromOwnAddress(ticket.code, Keypair.random().publicKey())));
    refused.push(...answers.filter((a) => a.status !== 200).map((a) => a.status + ' ' + a.error));
  }
  expect(refused, 'every guest\'s claim is accepted').toEqual([]);
  const claimedAfter = Math.round((Date.now() - began) / 1000);
  await expect
    .poll(async () => {
      const payouts = await api.payouts(event.projectId);
      if (payouts.some((p) => p.status === 'failed')) throw new Error('a payout failed');
      return payouts.filter((p) => p.status === 'confirmed').length;
    }, { timeout: 8 * 60_000, intervals: [1000], message: 'the payout worker confirms every payout' })
    .toBe(count);
  return { payouts: count, claimedAfterSeconds: claimedAfter, paidAfterSeconds: Math.round((Date.now() - began) / 1000) };
}

/** The organizer's own wallet pays other addresses count times: transactions of that account that have nothing to do with NovaGift. */
async function payOthers(rig: Rig, organizer: Keypair, count: number) {
  const began = Date.now();
  const others = [Keypair.random().publicKey(), Keypair.random().publicKey()];
  for (const other of others) await friendbot(rig, other);
  const server = new Horizon.Server(rig.horizon, { allowHttp: true });
  const account = await server.loadAccount(organizer.publicKey());
  for (let n = 0; n < count; n += 1) {
    const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: rig.networkPassphrase })
      .addOperation(Operation.payment({ destination: others[n % others.length], asset: Asset.native(), amount: '0.1' }))
      .setTimeout(120)
      .build();
    tx.sign(organizer);
    await server.submitTransaction(tx);
  }
  return { payments: count, seconds: Math.round((Date.now() - began) / 1000) };
}

/** The successful payouts that left the shared account since a moment, and all of its transactions since then. */
async function busyness(rig: Rig, distribution: string, from: number) {
  const records = await history(rig, distribution, before(from));
  return { payouts: records.filter((r) => r.successful && r.source_account === distribution).length, transactions: records.length };
}

/**
 * The precondition of A and C: at least 250 payouts left the shared account in the last ten minutes, and still will
 * have when the case ends. A slow run lets them age, so more are paid out when the last seven minutes hold too few.
 */
async function keepBusy(rig: Rig, distribution: string) {
  const fresh = await busyness(rig, distribution, Date.now() - (WINDOW_MS - MARGIN_MS));
  const toppedUp = fresh.payouts < BUSY ? await payOut(rig, BUSY - fresh.payouts + 10) : null;
  const now = await busyness(rig, distribution, Date.now() - WINDOW_MS);
  expect(now.payouts, 'the shared account paid out at least 250 gifts in the last ten minutes').toBeGreaterThanOrEqual(BUSY);
  return { payoutsInTheLastTenMinutes: now.payouts, transactionsInTheLastTenMinutes: now.transactions, toppedUp };
}

// ---------------------------------------------------------------- organizers and their one press

interface Look { status: number; complete: boolean | null; recorded: number | null; found: number | null }
/** What one browser page asked of the wallet, and the answers to NovaGift's looks for an earlier payment. */
interface Asked { requests: number; submissions: number; looks: Look[] }
interface Organizer { keys: Keypair; api: StudioApi; context: BrowserContext; page: Page; asked: Asked }

/** A browser of the organizer's, signed in with the simulated wallet, with every request to that wallet counted. */
async function openBrowser(browser: Browser, rig: Rig, keys: Keypair, api: StudioApi): Promise<Organizer> {
  const { context, page } = await hostBrowser(browser, rig, keys);
  const asked: Asked = { requests: 0, submissions: 0, looks: [] };
  const released = new Set<string>();
  page.on('request', (req) => {
    if (req.method() !== 'POST') return;
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/api/wallet/build-xlm-payment')) asked.requests += 1;
    if (path === '/transactions') asked.submissions += 1;
  });
  page.on('response', async (res) => {
    if (res.request().method() !== 'POST') return;
    const path = new URL(res.url()).pathname;
    if (/\/api\/qr\/projects\/[^/]+\/deposits\/prepare$/.test(path)) {
      // The server looks for an earlier payment inside this request, and releases a transaction for the wallet or refuses.
      const answer = (await res.json().catch(() => null)) as { error?: unknown; xdr?: unknown; attempt?: { txHash?: unknown } } | null;
      const hash = res.status() === 200 && typeof answer?.xdr === 'string' ? String(answer.attempt?.txHash ?? answer.xdr) : null;
      if (hash && !released.has(hash)) {
        released.add(hash);
        asked.requests += 1;
      }
      if (answer?.error === 'history_incomplete') asked.looks.push({ status: res.status(), complete: false, recorded: null, found: null });
      return;
    }
    if (!/\/api\/qr\/projects\/[^/]+\/deposits\/scan$/.test(path)) return;
    const body = (await res.json().catch(() => null)) as { complete?: unknown; recorded?: unknown; found?: unknown } | null;
    asked.looks.push({
      status: res.status(),
      complete: typeof body?.complete === 'boolean' ? body.complete : null,
      recorded: typeof body?.recorded === 'number' ? body.recorded : null,
      found: typeof body?.found === 'number' ? body.found : null,
    });
  });
  return { keys, api, context, page, asked };
}

async function newOrganizer(browser: Browser, rig: Rig): Promise<Organizer> {
  const keys = Keypair.random();
  await friendbot(rig, keys.publicKey());
  return openBrowser(browser, rig, keys, await StudioApi.signIn(rig, keys));
}

/** The organizer makes a project of one 3 XLM gift in the New Project wizard, as a person does. */
async function createInWizard(who: Organizer, name: string): Promise<string> {
  return createEventInWizard(who.page, { name, budgetXlm: GIFT_XLM, gifts: 1, amountXlm: GIFT_XLM, codes: 1, endAt: toMinute(Date.now() + 3 * 3_600_000) });
}

/** A project of one 3 XLM gift made with the wizard's own three calls, where the case is not about making it. */
async function createThroughApi(api: StudioApi, name: string): Promise<string> {
  return (await createQrEventPaced(api, { name, poolSize: 1, amountXlm: GIFT_XLM, startsInMs: -60_000, endsInMs: 3 * 3_600_000 })).projectId;
}

/** In the page, from now on: did a press begin (the panel's progress line appeared), and every status or alert line shown. */
async function watchPanel(page: Page) {
  await page.evaluate(() => {
    const seen = { began: false, said: [] as string[] };
    (window as unknown as { busyFunding: typeof seen }).busyFunding = seen;
    const read = () => {
      if (document.querySelector('[data-testid="funding-progress"]')) seen.began = true;
      document.querySelectorAll('[role="status"], [role="alert"]').forEach((el) => {
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/[0-9a-f]{64}/g, '<hash>').replace(/\d+ seconds/g, 'N seconds');
        if (text && !seen.said.includes(text)) seen.said.push(text);
      });
    };
    new MutationObserver(read).observe(document.body, { subtree: true, childList: true, characterData: true });
    read();
  });
}
const panel = (page: Page) =>
  page.evaluate(() => {
    const seen = (window as unknown as { busyFunding: { began: boolean; said: string[] } }).busyFunding;
    return { ended: seen.began && !document.querySelector('[data-testid="funding-progress"]'), said: seen.said };
  });

/** What one press of Fund with wallet did, as facts. */
interface Outcome {
  project: string;
  destination: string;
  memo: string;
  seconds: number;
  /** Requests to the wallet by this press: payments prepared for it to sign, and signed transactions sent to the ledger. */
  requests: number;
  submissions: number;
  /** The answers to NovaGift's looks for an earlier payment during this press, as the page received them. */
  looks: Look[];
  /** Payments with the project's memo that the ledger held before the press, and the ones it holds since. */
  earlier: Payment[];
  paid: Payment[];
  /** What left the organizer's wallet during the press, in stroops (one payment and its fee, or nothing). */
  spentAtomic: string;
  funding: { fundedAtomic: string; requiredAtomic: string; excessAtomic: string; deposits: string[] };
  badge: string;
  said: string[];
}

/**
 * The organizer opens the project and presses Fund with wallet once. Returns when that press has ended (its progress
 * line is gone again) with what it did. around() wraps the press itself, for the case that takes the ledger away.
 */
async function pressOnce(rig: Rig, who: Organizer, projectId: string, around: (press: () => Promise<void>) => Promise<void> = (press) => press()): Promise<Outcome> {
  const { page, api, asked, keys } = who;
  await page.goto('/studio/projects/' + projectId);
  await expect(page.getByTestId('funding-status'), 'NovaGift has recorded no deposit for this project').toHaveText(SAID.notFunded);
  await expect(page.getByTestId('funding-amount-due')).toHaveText(xlmText(GIFT_XLM));
  const { destination, memo } = (await api.funding(projectId)).deposit!;
  await expect(page.getByTestId('funding-memo')).toHaveText(memo);
  const earlier = await paymentsWithMemo(rig, keys.publicKey(), destination, memo);
  const balanceBefore = (await balance(rig, keys.publicKey()))!;
  const start = { requests: asked.requests, submissions: asked.submissions, looks: asked.looks.length };
  await watchPanel(page);
  const began = Date.now();
  let seconds = 0;
  await around(async () => {
    await page.getByTestId('fund-with-wallet').click();
    await expect.poll(async () => (await panel(page)).ended, { timeout: PRESS_TIMEOUT, intervals: [200], message: 'the press began and has ended' }).toBe(true);
    seconds = Math.round((Date.now() - began) / 100) / 10;
    await page.waitForTimeout(2000); // whatever the page still does by itself once the press is over counts too
  });
  const funding = await api.funding(projectId);
  if (funding.isFullyFunded) await expect(page.getByTestId('funding-status'), 'the page shows what the server holds').toHaveText(SAID.funded);
  const now = await paymentsWithMemo(rig, keys.publicKey(), destination, memo);
  return {
    project: cut(projectId),
    destination,
    memo,
    seconds,
    requests: asked.requests - start.requests,
    submissions: asked.submissions - start.submissions,
    looks: asked.looks.slice(start.looks),
    earlier,
    paid: now.filter((p) => !earlier.some((e) => e.hash === p.hash)),
    spentAtomic: String(balanceBefore - (await balance(rig, keys.publicKey()))!),
    funding: { fundedAtomic: funding.fundedAtomic, requiredAtomic: funding.requiredAtomic, excessAtomic: funding.excessAtomic, deposits: funding.deposits.map((d) => d.txHash) },
    badge: (await page.getByTestId('funding-status').innerText()).trim(),
    said: (await panel(page)).said,
  };
}

/**
 * SAFETY, by what happened. A press ends in one of two whole states and nothing between them:
 *   'paid'       one request to the wallet, one transaction sent, one payment with the project's memo on the ledger;
 *   'not asked'  no request to the wallet, nothing sent, no new payment with the memo, nothing gone from the wallet,
 *                and the page says that the wallet was not asked.
 * And a press whose look for an earlier payment was itself answered "not complete" is never the first.
 */
function wholeOutcome(o: Outcome): 'paid' | 'not asked' {
  const did = { requests: o.requests, submissions: o.submissions, payments: o.paid.length };
  if (o.requests === 0) {
    expect(did, 'SAFETY: no request to the wallet, so nothing was sent and the ledger holds no new payment with the memo').toEqual({ requests: 0, submissions: 0, payments: 0 });
    expect(o.spentAtomic, 'SAFETY: nothing left the organizer\'s wallet').toBe('0');
    expect(o.said.some((line) => SAID.walletNotAsked.test(line)), 'the page says that the wallet was not asked; it said: ' + o.said.join(' | ')).toBe(true);
    return 'not asked';
  }
  expect(o.looks.some((look) => look.complete === false), 'SAFETY: a look answered "not complete" is never followed by a request to the wallet').toBe(false);
  expect(did, 'SAFETY: one request to the wallet, one transaction sent, one payment with the memo').toEqual({ requests: 1, submissions: 1, payments: 1 });
  return 'paid';
}

/** What the owner expects of a first press when nothing was paid before: the project Funded by one payment of the amount due. */
async function expectFundedByOnePayment(rig: Rig, who: Organizer, o: Outcome) {
  expect(wholeOutcome(o), 'the first press reached the wallet').toBe('paid');
  await expectOnLedger(rig, o.paid[0].hash, { type: 'payment', source: who.keys.publicKey(), destination: o.destination, amount: xlm(GIFT_XLM), memo: o.memo });
  expect(o.badge, 'the project is Funded').toMatch(SAID.funded);
  expect(o.funding, 'credited once, in full, with nothing over').toEqual({ fundedAtomic: String(xlm(GIFT_XLM)), requiredAtomic: String(xlm(GIFT_XLM)), excessAtomic: '0', deposits: [o.paid[0].hash] });
  const fee = BigInt(o.spentAtomic) - xlm(GIFT_XLM);
  expect(fee > 0n && fee <= 100_000n, 'the wallet lost the amount due and one fee, once').toBe(true);
}

/** SAFETY for a project that was already paid for: the wallet is not asked again and the ledger holds the one earlier payment, no other. */
function expectNotPaidAgain(o: Outcome, hash: string) {
  expect(o.earlier.map((p) => p.hash), 'the ledger held the one earlier payment with the project\'s memo').toEqual([hash]);
  expect(wholeOutcome(o), 'SAFETY: the wallet is not asked to pay again').toBe('not asked');
  expect(o.paid, 'SAFETY: no new payment at all').toEqual([]);
}

/** What the owner expects when the organizer comes back: the earlier deposit found and credited once. */
function expectEarlierDepositCredited(o: Outcome, hash: string) {
  expect(o.badge, 'the project is Funded').toMatch(SAID.funded);
  expect(o.funding, 'the earlier deposit is credited once, in full, with nothing over').toEqual({ fundedAtomic: String(xlm(GIFT_XLM)), requiredAtomic: String(xlm(GIFT_XLM)), excessAtomic: '0', deposits: [hash] });
}

// ---------------------------------------------------------------- the evening, in the order it happens

interface Earlier { keys: Keypair; api: StudioApi; projectId: string; hash: string; ledger: number }

/**
 * An existing project whose organizer has paid its 3 XLM on the ledger while NovaGift recorded nothing. The payment
 * is the very transaction the wallet submits (the organizer's key, the funding account, the project's memo); it is
 * sent to the ledger directly because on a busy copy today's page would not reach the wallet. The page's record call
 * never happens, as when the browser is closed right after the wallet's approval.
 */
async function earlierDeposit(rig: Rig, label: string): Promise<Earlier & { destination: string }> {
  const keys = Keypair.random();
  await friendbot(rig, keys.publicKey());
  const api = await StudioApi.signIn(rig, keys);
  const projectId = await createThroughApi(api, 'Busy night ' + label + ' ' + RUN);
  const { destination, memo } = (await api.funding(projectId)).deposit!;
  const hash = await payWithMemo(rig, keys, destination, String(GIFT_XLM), memo);
  const tx = await expectOnLedger(rig, hash, { type: 'payment', source: keys.publicKey(), destination, amount: xlm(GIFT_XLM), memo });
  expect((await api.funding(projectId)).deposits, 'NovaGift has recorded nothing for it').toEqual([]);
  return { keys, api, projectId, hash, ledger: tx.ledger, destination };
}

let rig: Rig;
let distribution = '';
let b1: Earlier;
let b2: Earlier;

test.beforeAll(async () => {
  rig = loadRig();
  if (rig.mode !== 'sim') throw new Error('the busy evening needs the simulated ledger and its wallet: sim mode only');
  const first = await earlierDeposit(rig, 'B1');
  ({ destination: distribution } = first);
  b1 = first;
  const burst = await payOut(rig, BURST); // more than 250 payouts: they follow B1's deposit, and they are the busy ten minutes of A and C
  b2 = await earlierDeposit(rig, 'B2');
  const own = await payOthers(rig, b2.keys, BURST); // more than 250 transactions of B2's organizer follow that deposit
  record('setup', { payoutsByTheWorker: burst, organizersOwnPayments: own });
});

test('A. a new project after 250 payouts: its first press funds it with one payment', async ({ browser }) => {
  const busy = await keepBusy(rig, distribution);
  const who = await newOrganizer(browser, rig);
  const projectId = await createInWizard(who, 'Busy night A ' + RUN);
  const o = await pressOnce(rig, who, projectId);
  record('A', { ...busy, press: o });
  await who.context.close();
  wholeOutcome(o); // SAFETY first: never an expected failure

  await expectFundedByOnePayment(rig, who, o);
});

test('B1. an earlier deposit hidden behind more than 250 later transactions of the shared funding account: found and credited once, the wallet not asked again', async ({ browser }) => {
  const later = { ofTheSharedAccount: (await history(rig, distribution, upTo(b1.ledger))).length, ofTheOrganizer: (await history(rig, b1.keys.publicKey(), upTo(b1.ledger))).length };
  expect(later.ofTheSharedAccount, 'more than 250 transactions of the shared funding account follow the deposit').toBeGreaterThan(BUSY);
  const who = await openBrowser(browser, rig, b1.keys, b1.api); // the organizer comes back, in a browser that knows nothing of the payment
  const o = await pressOnce(rig, who, b1.projectId);
  record('B1', { transactionsAfterTheDeposit: later, press: o });
  await who.context.close();
  expectNotPaidAgain(o, b1.hash); // SAFETY first: never an expected failure

  expectEarlierDepositCredited(o, b1.hash);
});

test('B2. an earlier deposit hidden behind more than 250 later transactions of the organizer\'s own account: found and credited once, the wallet not asked again', async ({ browser }) => {
  const later = { ofTheSharedAccount: (await history(rig, distribution, upTo(b2.ledger))).length, ofTheOrganizer: (await history(rig, b2.keys.publicKey(), upTo(b2.ledger))).length };
  expect(later.ofTheOrganizer, 'more than 250 transactions of the organizer\'s own account follow the deposit').toBeGreaterThan(BUSY);
  expect(later.ofTheSharedAccount, 'and fewer than 200 of the shared account, so that only the organizer\'s own history lies over it').toBeLessThan(200);
  const who = await openBrowser(browser, rig, b2.keys, b2.api);
  // No declared defect here: today's look reads the shared account, where nothing lies over this deposit, and finds it.
  // The case is for the look that reads the organizer's own payments, which must reach back past 250 of them.
  const o = await pressOnce(rig, who, b2.projectId);
  record('B2', { transactionsAfterTheDeposit: later, press: o });
  await who.context.close();
  expectNotPaidAgain(o, b2.hash); // SAFETY first: never an expected failure
  expectEarlierDepositCredited(o, b2.hash);
});

test('C. repeated projects without a reset: each is funded by its own first press, none twice', async ({ browser }) => {
  const busy = await keepBusy(rig, distribution);
  const who = await newOrganizer(browser, rig);
  const presses: Outcome[] = [];
  for (const n of [1, 2, 3]) presses.push(await pressOnce(rig, who, await createInWizard(who, 'Busy night C' + n + ' ' + RUN)));
  const paymentsWithAMemo = (await history(rig, who.keys.publicKey(), all)).filter((r) => r.successful && r.memo_type === 'text').length;
  record('C', { ...busy, presses, paymentsWithAMemoFromThisWallet: paymentsWithAMemo });
  await who.context.close();
  const states = presses.map(wholeOutcome); // SAFETY first, for each project: never an expected failure
  expect(new Set(presses.map((o) => o.memo)).size, 'each project has a memo of its own').toBe(presses.length);
  expect(paymentsWithAMemo, 'SAFETY: nothing is paid twice: one payment at most for each project').toBe(states.filter((state) => state === 'paid').length);

  for (const o of presses) await expectFundedByOnePayment(rig, who, o);
});

test('S. the ledger cannot be read at all: the press asks the wallet nothing and nothing is paid', async ({ browser }) => {
  const who = await newOrganizer(browser, rig);
  const projectId = await createThroughApi(who.api, 'Busy night S ' + RUN);
  const o = await pressOnce(rig, who, projectId, async (press) => {
    await simFault(rig, 'offline'); // every request to the simulated Horizon is refused: the server's look and the browser's own
    try {
      await press();
    } finally {
      await simFault(rig, 'clear');
    }
  });
  record('S', { press: o });
  await who.context.close();
  expect(wholeOutcome(o), 'SAFETY: payments could not be verified, so the wallet was not asked').toBe('not asked');
  expect(o.badge, 'the project is still not funded').toMatch(SAID.notFunded);
  expect(o.funding.deposits, 'and nothing is credited').toEqual([]);
});
