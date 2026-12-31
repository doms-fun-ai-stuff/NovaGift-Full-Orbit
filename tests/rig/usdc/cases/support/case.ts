import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { expect, test, type Browser, type Locator, type Page, type TestInfo } from '@playwright/test';
import { downloadTicketPng, guestBrowser, submitDepositHash } from '../../../support/browser';
import { gotoClaim } from '../../../support/claim-links';
import { decodeQrPng } from '../../../support/qr';
import { EVIDENCE, FEE, STROOPS, fixed7, fixtureOf, openBooks, payFromOutside, submissionCounts, type HostOptions } from '../../support/fixture';
import * as kit from '../../support/kit';
import { expectFacts, releasesOf, type Facts } from '../../support/money';
import type { Case, Milestone, Window } from '../../support/kit';
import { writeOpening } from '../../support/records.mjs';
import { Seen, guestName } from '../../support/seen';

/**
 * One scripted case of the owner's Studio kit, played through the real screens on the simulated ledger, with the
 * evidence the exporter asks for (scripts/optc/README.md) in <USDC_EVIDENCE>/<case>: fixture.json, milestones.jsonl,
 * browser.json (what the pages showed and sent) and the exporter's own --open, --active and --close checkpoints. Started by cases/run.mjs, never by hand.
 *
 * Rules kept here:
 *  - Nothing in this folder reads the kit's cases.json. What a case expects of the money is the port's own account of
 *    it (../../support/money.ts), read from ledger, wallet, wire and API; the exporter reads ledger and database again.
 *  - A milestone is written when it is observed, never from a list. `swap` and `deposit` need the browser's own
 *    submission, seen on the wire, after a press on Approve in the wallet's window.
 *  - `checking-swap` and `checking-deposit` are the wait for the outcome of something that was submitted: a "Checking"
 *    screen that is still there HELD_MS after it came up. The rule is the same in every case, wanted or not.
 *  - Every figure a page or the wallet's window shows about the money is read into browser.json (../../support/seen.ts).
 *    The exporter compares all of it with the ledger and the database at --close; nothing is compared here only.
 *  - Accounts, balances and the price are arranged before --open. After it only the organizer and the guests act.
 */
const HELD_MS = 2_000;
const RECEIPT_TIMEOUT = 90_000;

export type CaseMilestone = Milestone | 'replied' | 'read' | 'no-route' | 'blocked-issuer' | 'blocked-fee';

export interface Setup {
  /** Gifts of 3 XLM (default 2). */
  gifts?: number;
  host?: HostOptions;
  /** How many of the guests act in this case: the exporter follows their accounts and tickets. */
  guests?: number;
  /** The first guest's account exists before the gift. */
  firstGuestExists?: boolean;
  /** XLM of this event, paid from another wallet app and verified on the page before the observation begins. */
  priorXlm?: number;
  /** Everything that should have happened to the money, once the case is over. */
  facts: (c: Case) => Facts;
}

/** What a case works with: the port's own Case, and what its screens said. */
export class Stage {
  c!: Case;
  /** What the pages show and send, from the opening on. */
  seen!: Seen;
  readonly dir: string;
  readonly trace: CaseMilestone[] = [];
  /** What this build cannot do yet: the case ends as failed for exactly these reasons, after its evidence is closed. */
  readonly missing: string[] = [];

  constructor(readonly id: string, readonly browser: Browser, readonly info: TestInfo) {
    this.dir = resolve(EVIDENCE, id);
  }
  get page(): Page {
    return this.c.page;
  }
  mark(name: CaseMilestone) {
    this.trace.push(name);
    this.c.record.milestone(name as Milestone, 'screen');
    console.log(`[${this.id}] milestone ${name}`);
  }
  note = (text: string) => this.c.record.note(text);
  step = <T>(what: string, body: () => Promise<T>) => this.c.record.step(what, body);
  words = (title: string, target: Locator = kit.card(this.page)) => this.c.record.words(title, target);

  /** The exporter's own checkpoint: it reads ledger and database itself. A refusal is kept word for word and fails the case. */
  async checkpoint(action: 'open' | 'active' | 'close') {
    const { code, text } = await new Promise<{ code: number; text: string }>((done) =>
      execFile(process.execPath, ['scripts/optc/export-evidence.mjs', EVIDENCE, `--${action}`, this.id], { env: process.env, timeout: 120_000 }, (error, stdout, stderr) =>
        done({ code: error ? Number(error.code ?? 1) : 0, text: `${stdout}${stderr}`.split('\n').filter((l) => l.startsWith('[optc]')).join(' | ') }),
      ),
    );
    this.note(`exporter --${action}: exit ${code} ${text}`);
    if (code !== 0) throw new Error(`the exporter refused --${action} for ${this.id}: ${text}`);
  }
  /** Transactions the organizer's pages have handed to the ledger so far. */
  handed = () => this.c.windows.reduce((sum, w) => sum + w.wire.handed.length, 0);
}

// ---------------------------------------------------------------- the organizer

const text = async (page: Page, id: string) => (await page.getByTestId(id).innerText()).replace(/\s+/g, ' ').trim();
const figure = (line: string, unit: 'XLM' | 'USDC') => new RegExp(`(\\d+(?:\\.\\d+)?) ${unit}`).exec(line)?.[1] ?? '';

/** Chooses USDC, presses for a quote and reads it. */
export async function quote(s: Stage) {
  await s.step('a quote', async () => {
    await kit.getQuote(s.page);
    s.mark('quote');
    await s.seen.quote(s.page);
    s.note(`on screen: ${await text(s.page, 'usdc-receive')}; ${await text(s.page, 'usdc-estimate')}; ${await text(s.page, 'usdc-max')}; ${await text(s.page, 'usdc-countdown')}`);
    await s.words('Quote');
  });
}

/** Approve in the wallet, and the browser hands the transaction to the ledger: the submission milestone. */
export async function approve(s: Stage, kind: 'swap' | 'deposit', page = s.page) {
  const before = s.handed();
  await s.seen.window(page, 'approved');
  await kit.approve(page);
  await expect.poll(s.handed, { message: 'the browser hands the approved transaction to the ledger', timeout: 30_000, intervals: [25] }).toBeGreaterThan(before);
  s.mark(kind);
}

/** Decline in the wallet's window, once it was read. */
export async function decline(s: Stage) {
  await s.seen.window(s.page, 'declined');
  await kit.decline(s.page);
}

/** Waits for the outcome of a submission. A "Checking" screen that stays meanwhile is a milestone of its own, once for each submission. */
async function outcome(s: Stage, kind: 'swap' | 'deposit', page: Page, done: () => Promise<boolean>, timeout = 90_000) {
  const checking = page.locator(kind === 'swap' ? '[data-testid="usdc-checking"][data-stage="checking"]' : '[data-testid="usdc-checking-deposit"][data-stage="checking"], [data-testid="funding-pending"]').first();
  const began = Date.now();
  let since: number | null = null;
  let held = s.trace.at(-1) === `checking-${kind}`; // somebody who comes back finds it still being checked
  await expect.poll(async () => {
    if (await done()) return true;
    since = (await checking.isVisible()) ? (since ?? Date.now()) : null;
    if (!held && since !== null && Date.now() - since >= HELD_MS) {
      held = true;
      s.mark(kind === 'swap' ? 'checking-swap' : 'checking-deposit');
      await s.words(kind === 'swap' ? 'Checking conversion' : 'Checking event funding', kit.card(page));
    }
    return false;
  }, { message: `the outcome of the ${kind} is on screen`, timeout, intervals: [50] }).toBe(true);
  s.note(`the outcome of the ${kind} was on screen ${((Date.now() - began) / 1000).toFixed(1)} s after it was submitted`);
}

/** After a submission whose answer is lost: the page says that it is checking, and goes on saying so. */
export const checkingHeld = (s: Stage, kind: 'swap' | 'deposit') => outcome(s, kind, s.page, async () => s.trace.at(-1) === `checking-${kind}`, 30_000);

/** The card says that the XLM arrived: with its receipt, or, for someone who comes back, beside Resume funding. */
export async function ready(s: Stage, page = s.page) {
  await outcome(s, 'swap', page, () => kit.converted(page).isVisible());
  await expect(kit.converted(page)).toContainText('arrived in your wallet');
  s.mark('ready');
  if (await page.getByTestId('usdc-converted').isVisible()) await s.seen.conversion(page);
  await expect(page.getByTestId('usdc-heading')).toContainText('Your event still needs funding.');
  await expect(page.getByTestId('activate-project'), 'converted is not funded').toBeDisabled();
  await s.words('Converted', kit.card(page));
}

export async function convert(s: Stage) {
  await s.step('the first approval: convert', async () => {
    await kit.askConversion(s.page);
    await approve(s, 'swap');
    await ready(s);
  });
}

/** The card says Funded, and the API says so too. */
export async function funded(s: Stage, page = s.page) {
  await outcome(s, 'deposit', page, async () => (await page.getByTestId('funding-status').innerText({ timeout: 1_000 }).catch(() => '')) === 'Funded');
  expect((await s.c.api.funding(s.c.projectId)).isFullyFunded, 'the API agrees that the event is funded').toBe(true);
  s.mark('funded');
  if (!(await s.seen.deposit(page))) s.note('the page names this deposit by its shortened hash only, in its list');
  await s.words('Funded', kit.card(page));
}

export async function fund(s: Stage) {
  await s.step('the second approval: fund the event', async () => {
    await kit.askPayment(s.page);
    await approve(s, 'deposit');
    await funded(s);
  });
}

export async function activate(s: Stage, page = s.page) {
  await kit.activate(page);
  s.mark('active');
}

/** Ends the event early with its own button and question. */
export async function endEarly(s: Stage) {
  await s.page.getByTestId('end-event').click();
  await s.page.getByTestId('end-event-confirm').click();
  await expect(s.page.getByTestId('funding-closed')).toBeVisible({ timeout: 30_000 });
  s.mark('closed');
  await s.words('Ended early');
}

/** The five figures of the gift budget, once the page (which refreshes itself) shows them. */
export async function budget(s: Stage, want: { funded: number; paid: number; reserved: number; available: number; refunded: number }) {
  const shown = async () => Object.fromEntries(await Promise.all(Object.keys(want).map(async (name) => [name, Number(figure(await text(s.page, `studio-${name}`), 'XLM'))])));
  await expect.poll(shown, { message: 'the gift budget on the page', timeout: 90_000, intervals: [500] }).toEqual(want);
}

/** What is left in the funding account of what the event brought in, after `transactions` payments out of `paidXlm` XLM in all, each with its fee. */
export const left = (c: Case, paidXlm: number, transactions: number) => {
  const stroops = BigInt(c.dueXlm - paidXlm) * STROOPS - BigInt(transactions) * FEE;
  return stroops < 0n ? `-${fixed7(-stroops)}` : fixed7(stroops);
};

// ---------------------------------------------------------------- the guests

export type Guest = Awaited<ReturnType<typeof guestBrowser>>;

/** The link of a ticket as its downloaded picture carries it, decoded from the pixels. */
export async function scan(s: Stage, n: number): Promise<string> {
  const file = s.info.outputPath(`ticket-${n + 1}.png`);
  await downloadTicketPng(s.page, s.c.event.tickets[n].code, file);
  const link = decodeQrPng(file);
  expect(link === s.c.event.tickets[n].url, 'the picture opens that ticket').toBe(true);
  return link;
}

/** Nothing about how the organizer paid shows on a guest's page. */
export async function seesNoFunding(s: Stage, page: Page) {
  const body = await page.locator('body').innerText();
  expect([/USDC/i.test(body), body.includes(s.c.who.host.publicKey()), body.includes(s.c.books.distribution)], 'USDC, the organizer\'s account or the funding account on a guest\'s page').toEqual([false, false, false]);
}

/**
 * The guest of the nth ticket opens its link on a phone, enters the address and confirms. When the page asks to wait
 * (HTTP 429), the guest waits as it says and confirms again; how often is returned. The browser stays open.
 */
export async function claim(s: Stage, n: number, link: string, press: (button: Locator) => Promise<void> = (b) => b.click()): Promise<Guest & { waits: number }> {
  const guest = await guestBrowser(s.browser, s.c.rig, true);
  s.seen.follow(guest.context, n);
  const { page } = guest;
  await gotoClaim(page, link);
  await expect(page.getByTestId('claim-amount')).toContainText(kit.xlmText(s.c.giftXlm), { timeout: 60_000 });
  await page.getByTestId('wallet-address-input').fill(s.c.guestWallets[n]);
  await seesNoFunding(s, page);
  const receipt = page.getByTestId('claim-receipt');
  const wait = page.getByTestId('claim-retry');
  for (let waits = 0; ; waits += 1) {
    await press(page.getByTestId('claim-confirm'));
    await expect(receipt.or(wait).first()).toBeVisible({ timeout: 60_000 });
    if (await receipt.isVisible()) return { ...guest, waits };
    await expect(wait, 'the page lets the guest go on').toHaveCount(0, { timeout: 330_000 });
  }
}

/** The receipt on the nth guest's own page says that the gift was paid, and is read. */
export async function paid(s: Stage, page: Page, n = 0, timeout = RECEIPT_TIMEOUT) {
  await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout });
  await s.seen.gift(page, n);
}

/** Maya scans ticket 1, gives her address and is paid. */
export async function mayaCollects(s: Stage, press?: (button: Locator) => Promise<void>): Promise<Guest & { link: string }> {
  return s.step('Maya collects her gift', async () => {
    const link = await scan(s, 0);
    const maya = await claim(s, 0, link, press);
    await paid(s, maya.page);
    s.mark('paid');
    await seesNoFunding(s, maya.page);
    await s.words('Maya\'s receipt', maya.page.locator('main, #root').first());
    return { ...maya, link };
  });
}

/** Every payout of the event is on the ledger or has failed for good: nothing is still on its way. */
const settled = (s: Stage) =>
  expect.poll(async () => (await s.c.api.payouts(s.c.projectId)).filter((p) => p.status === 'queued' || p.status === 'submitted').length, { message: 'payouts still on their way', timeout: 120_000, intervals: [1_000, 2_500] }).toBe(0);

// ---------------------------------------------------------------- a case

async function setUp(s: Stage, { gifts = 2, host, guests = 0, firstGuestExists, priorXlm = 0 }: Setup) {
  // start() is typed for the journeys' two sizes; the wizard and everything after it take any number of gifts.
  const c = (s.c = await kit.start(s.browser, s.id, gifts as 2, { through: 'wizard', host, firstGuestExists }));
  if (priorXlm) {
    await submitDepositHash(c.page, await payFromOutside(c.rig, c.who.host, c.books.distribution, priorXlm, c.books.memo));
    await expect.poll(async () => (await c.api.funding(c.projectId)).fundedAtomic, { message: 'the earlier payment is verified', timeout: 30_000 }).toBe(String(priorXlm * 10_000_000));
    c.dueXlm -= priorXlm;
  }
  const fixture: Partial<ReturnType<typeof fixtureOf>> = fixtureOf(s.id, c.rig, c.who, c.books, { projectId: c.projectId });
  delete fixture.opening; // the exporter's own reading: --open adds it
  const acting = Array.from({ length: guests }, (_, i) => i);
  const wallets = Object.fromEntries(acting.map((i) => [guestName(i), c.guestWallets[i]]));
  const tickets = Object.fromEntries(acting.map((i) => [String(i + 1), c.event.tickets[i].id]));
  writeFileSync(resolve(s.dir, 'fixture.json'), `${JSON.stringify({ ...fixture, identities: { ...fixture.identities, ...wallets }, ...(guests ? { tickets } : {}) }, null, 2)}\n`);
  await s.checkpoint('open');
  writeOpening(EVIDENCE); // the same moment once more, straight from the ledger's file (../../support/records.mjs)
  c.books = await openBooks(c.rig, c.api, c.who, c.projectId);
  c.handedBefore = await submissionCounts(c.rig);
  s.seen = new Seen(c);
}

/**
 * Defines one case: setup and --open, the journey, what the pages showed, --close, then the money.
 * `afterwards` runs once the evidence is closed, when nothing can change the row any more.
 */
export function rehearse(id: string, setup: Setup, journey: (s: Stage) => Promise<void>, afterwards?: (s: Stage) => Promise<void>) {
  test(`case ${id}`, async ({ browser }, info) => {
    test.setTimeout(25 * 60_000);
    if (!process.env.USDC_EVIDENCE) throw new Error('the cases are started with tests/rig/usdc/cases/run.mjs');
    const s = new Stage(id, browser, info);
    let outcomeOf = 'failed';
    let journeyMs = 0;
    try {
      await setUp(s, setup);
      const began = Date.now();
      await journey(s);
      await settled(s);
      journeyMs = Date.now() - began;
      // When the exporter refuses the case, the money is still looked at: the failure then says both.
      const refused = await s.seen.write(s.dir, s.page).then(() => s.checkpoint('close')).then(() => null, (error: unknown) => error);
      await expectFacts(s.c, setup.facts(s.c), 'all that happened to the money');
      if (afterwards) await afterwards(s);
      if (refused) throw refused;
      expect(s.missing, 'what this build cannot do yet').toEqual([]);
      if (info.errors.length === 0) outcomeOf = 'ran';
    } catch (error) {
      s.c?.record.note(`stopped: ${stripVTControlCharacters(String((error as Error)?.message ?? error)).slice(0, 1_500)}`);
      if (s.c) await s.words('Where it stopped', s.page.locator('body')).catch(() => {});
      throw error;
    } finally {
      if (s.c) {
        const milestones = (() => {
          try {
            return readFileSync(resolve(s.dir, 'milestones.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { t: string; name: string });
          } catch {
            return [];
          }
        })();
        writeFileSync(resolve(s.dir, 'run.json'), `${JSON.stringify({ case: id, outcome: outcomeOf, trace: s.trace, missing: s.missing, journeyMs, seconds: s.c.record.seconds, milestones, notes: s.c.record.notes, walletAsked: s.c.windows.map((w: Window) => w.wire.asked), released: (await releasesOf(s.c).catch(() => [])).map((r) => ({ is: r.is, window: r.window })) }, null, 2)}\n`);
        await kit.finish(s.c);
      }
    }
  });
}
