import { appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { redactClaimLinks } from '../../support/claim-links';
import { friendbot, xlm } from '../../support/ledger';
import { resetClock } from '../../support/clock';
import type { Rig } from '../../support/rig';
import { createEventInWizard, toMinute } from '../../support/wizard';
import { Organizer, type MadeEvent } from './api';
import { EVIDENCE, openBooks, plantHost, setFault, submissionCounts, writeEvidence, writeFixture, type Books, type HostOptions, type UsdcHost } from './fixture';
import { localRig } from './local';
import { assertLocalRig } from './loopback.mjs';
import { roomForReads } from './pace';
import { watchWire, type Wire } from './watch';
import { answerPrivacyNotice } from '../../../../scripts/rehearsal/lib/privacy-notice.mjs';

/**
 * What the USDC funding journeys share: an organizer with an event of three-XLM gifts, their browsers, and the
 * presses a person makes. Every rig of these journeys runs with the simulated wallet's window on
 * (tests/rig/usdc/run.mjs), so each approval is a press on Approve and each refusal a press on Decline.
 *
 * What happened to the money is never taken from here: see support/money.ts.
 */
const GIFT_XLM = 3;

// ---------------------------------------------------------------- evidence

/** The contract's milestone names, as scripts/optc/observations.mjs reads them. */
export type Milestone =
  | 'quote' | 'swap' | 'checking-swap' | 'ready' | 'declined-swap' | 'deposit' | 'checking-deposit' | 'declined-deposit' | 'resume' | 'funded' | 'active'
  | 'paid' | 'all-paid' | 'saved' | 'closed' | 'expired' | 'refunded' | 'over-cap' | 'account-changed';

const scrub = (text: string) =>
  redactClaimLinks(text)
    .replace(/\bS[A-Z2-7]{55}\b/g, '<seed>')
    .replace(/\bG[A-Z2-7]{55}\b/g, '<account>')
    .replace(/\b[0-9a-f]{64}\b/g, '<hash>')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<token>')
    .replace(/\bG[A-Z2-7]{3,5}(…|\.\.\.)[A-Z2-7]{4,6}\b/g, '<account, shortened>')
    .replace(/\bNG-[A-Z2-9]{6,}\b/g, '<memo>');

/** One case's evidence: timed steps, notes, milestones and what the funding card said. No accounts, hashes or links. */
export class Record {
  private readonly started = Date.now();
  private last = 0;
  readonly seconds: { [step: string]: number } = {};
  readonly notes: string[] = [];
  /** Told of each milestone as it is written (support/seen.ts). */
  onMilestone: ((name: Milestone) => void) | null = null;

  constructor(readonly name: string) {
    mkdirSync(resolve(EVIDENCE, name), { recursive: true });
    for (const file of ['milestones.jsonl', 'wording.md']) rmSync(resolve(EVIDENCE, name, file), { force: true });
  }
  async step<T>(what: string, body: () => Promise<T>): Promise<T> {
    const began = Date.now();
    try {
      return await test.step(what, body);
    } finally {
      this.seconds[what] = Math.round((Date.now() - began) / 100) / 10;
    }
  }
  note(text: string) {
    this.notes.push(scrub(text));
    console.log(`[usdc] ${this.name}: ${scrub(text)}`);
  }
  milestone(name: Milestone, seen: 'screen' | 'api') {
    this.last = Math.max(Date.now(), this.last);
    appendFileSync(resolve(EVIDENCE, this.name, 'milestones.jsonl'), `${JSON.stringify({ t: new Date(this.last).toISOString(), name, seen })}\n`);
    this.onMilestone?.(name);
  }
  /** What a part of the screen says, for the wording review. Never the tickets table. */
  async words(title: string, target: Locator) {
    const text = scrub(await target.innerText().catch(() => '(not on screen)')).split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
    appendFileSync(resolve(EVIDENCE, this.name, 'wording.md'), `### ${title}\n\n\`\`\`text\n${text}\n\`\`\`\n\n`);
  }
  finish(extra: { [key: string]: unknown }) {
    writeEvidence(this.name, 'timings.json', { case: this.name, totalSeconds: Math.round((Date.now() - this.started) / 100) / 10, steps: this.seconds, notes: this.notes, ...extra });
  }
}

// ---------------------------------------------------------------- browsers

/** One page of the organizer. Two tabs share a context (storage, session, payment lock); two devices share nothing. */
export interface Window {
  context: BrowserContext;
  page: Page;
  wire: Wire;
  /** Hosts of requests that tried to leave this machine (each was refused). */
  outside: string[];
  /** Console errors of the page, scrubbed. */
  problems: string[];
}

export interface WindowOptions {
  /** The rig is restarted under this open page: the dev server's reload message must not reach it. */
  acrossRestart?: boolean;
}

async function newPage(context: BrowserContext, rig: Rig, outside: string[], opened?: Page): Promise<Window> {
  const page = opened ?? (await context.newPage());
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(scrub(message.text()).slice(0, 200));
  });
  const wire = await watchWire(page, rig);
  await answerPrivacyNotice(page);
  return { context, page, wire, outside, problems };
}

/** A browser of the organizer with storage of its own: another device. The dev wallet signs with the key planted here. */
export async function device(browser: Browser, rig: Rig, host: Keypair, { acrossRestart = false }: WindowOptions = {}): Promise<Window> {
  assertLocalRig(rig);
  const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 960 }, timezoneId: 'UTC' });
  await context.addInitScript((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), host.secret());
  const outside: string[] = [];
  await context.route(
    (url) => /^https?:/.test(url.protocol) && url.hostname !== '127.0.0.1',
    (route) => {
      outside.push(new URL(route.request().url()).host);
      return route.abort();
    },
  );
  if (acrossRestart) {
    // The dev server tells every open page to load itself again when it comes back. For this browser its socket is
    // answered by a stand-in that never says anything; every request still goes to the rig.
    await context.routeWebSocket(
      (url) => url.host === new URL(rig.web).host,
      () => {},
    );
  }
  return newPage(context, rig, outside);
}

/** Another tab of the same browser. */
export const anotherTab = (window: Window, rig: Rig): Promise<Window> => newPage(window.context, rig, window.outside);
/**
 * The same tab once more, as the browser's own Duplicate makes it: it begins with a copy of what the tab keeps for
 * itself (sessionStorage), the key its transactions were prepared under with it. Any other new tab begins without.
 */
export async function duplicateOf(of: Window, rig: Rig): Promise<Window> {
  const [opened] = await Promise.all([of.context.waitForEvent('page'), of.page.evaluate(() => void globalThis.open('about:blank'))]);
  return newPage(of.context, rig, of.outside, opened);
}

// ---------------------------------------------------------------- a case

export interface Case {
  rig: Rig;
  record: Record;
  who: UsdcHost;
  api: Organizer;
  event: MadeEvent;
  projectId: string;
  gifts: number;
  /** One gift, in XLM: 3 unless the case says otherwise. */
  giftXlm: number;
  /** What the event costs. */
  dueXlm: number;
  books: Books;
  /** One wallet for each ticket, in ticket order. None has an account yet, but the first when the case asked for it. */
  guestWallets: string[];
  /** How often each transaction had been handed to the ledger before this case. */
  handedBefore: { [hash: string]: number };
  /** Every page of the organizer in this case, the first one first. */
  windows: Window[];
  page: Page;
}

export interface CaseOptions extends WindowOptions {
  /** 'wizard': made on screen, as an organizer does. 'api': the wizard's own three calls (default). */
  through?: 'wizard' | 'api';
  host?: HostOptions;
  giftXlm?: number;
  /** The first guest's wallet exists already; the others' accounts are created by their gifts. */
  firstGuestExists?: boolean;
  /** Reads of the organizer's pages this case makes, at most (support/pace.ts). */
  reads?: number;
}

const newWallets = (count: number) => Array.from({ length: count }, () => Keypair.random().publicKey());

/** An organizer with 100 XLM and 250 USDC, a new unfunded event of `gifts` gifts of three XLM, and its page open. */
export async function start(browser: Browser, name: string, gifts: number, { through = 'api', acrossRestart, host, giftXlm = GIFT_XLM, firstGuestExists, reads = 45 }: CaseOptions = {}): Promise<Case> {
  const rig = localRig();
  resetClock(rig);
  const record = new Record(name);
  const waited = await roomForReads(reads);
  if (waited > 1_000) record.note(`waited ${Math.round(waited / 1000)} s before starting, for the server's limit of 100 reads of the organizer's pages a minute`);
  const who = await plantHost(rig, host);
  const api = await Organizer.signIn(rig, who.host);
  const window = await device(browser, rig, who.host, { acrossRestart });
  let event: MadeEvent;
  if (through === 'wizard') {
    const startAt = toMinute(Date.now());
    const endAt = toMinute(Date.now() + 3_600_000);
    const projectId = await createEventInWizard(window.page, { name: 'Volunteer Night', budgetXlm: gifts * giftXlm, gifts, amountXlm: giftXlm, codes: gifts, endAt });
    event = { projectId, startAt, endAt, tickets: await api.tickets(projectId) };
  } else {
    event = await api.createEvent('Volunteer Night', gifts, giftXlm);
    await window.page.goto(`/studio/projects/${event.projectId}`);
  }
  const dueXlm = gifts * giftXlm;
  await expect(window.page.getByTestId('funding-amount-due')).toHaveText(`${dueXlm} XLM`, { timeout: 30_000 });
  await expect(window.page.getByTestId('fund-with-wallet')).toBeEnabled();
  const guestWallets = newWallets(gifts);
  if (firstGuestExists) await friendbot(rig, guestWallets[0]);
  const books = await openBooks(rig, api, who, event.projectId);
  writeFixture(name, rig, who, books, { projectId: event.projectId });
  return { rig, record, who, api, event, projectId: event.projectId, gifts, giftXlm, dueXlm, books, guestWallets, handedBefore: await submissionCounts(rig), windows: [window], page: window.page };
}

/** Another unfunded event of the same organizer, open on a device of its own. Made before anything is quoted, so its books open with the first event's. */
export async function anotherEvent(browser: Browser, c: Case, name: string, gifts: 2 | 3): Promise<Case> {
  const event = await c.api.createEvent('Garden Day', gifts, GIFT_XLM);
  const window = await device(browser, c.rig, c.who.host);
  const other: Case = {
    ...c, record: new Record(name), event, projectId: event.projectId, gifts, giftXlm: GIFT_XLM, dueXlm: gifts * GIFT_XLM,
    books: await openBooks(c.rig, c.api, c.who, event.projectId), guestWallets: newWallets(gifts), handedBefore: await submissionCounts(c.rig), windows: [window], page: window.page,
  };
  await window.page.goto(`/studio/projects/${event.projectId}`);
  await expect(window.page.getByTestId('funding-amount-due')).toHaveText(`${other.dueXlm} XLM`, { timeout: 30_000 });
  return other;
}

/** Another device, another tab of the first window, or that very tab duplicated, on this case's event. `before`: what is set up in the new page before it opens the event. */
export async function open(browser: Browser, c: Case, how: 'device' | 'tab' | 'duplicate', { before, ...options }: WindowOptions & { before?: (page: Page) => Promise<void> } = {}): Promise<Window> {
  const window = how === 'tab' ? await anotherTab(c.windows[0], c.rig) : how === 'duplicate' ? await duplicateOf(c.windows[0], c.rig) : await device(browser, c.rig, c.who.host, options);
  c.windows.push(window);
  await before?.(window.page);
  await window.page.goto(`/studio/projects/${c.projectId}`);
  await expect(card(window.page)).toBeVisible({ timeout: 30_000 });
  return window;
}

/** Closes the case's browsers, whatever happened, and leaves the clock and the ledger's faults as they were. */
export async function finish(c: Case): Promise<void> {
  resetClock(c.rig);
  await setFault(c.rig, 'clear');
  c.record.finish({ outside: [...new Set(c.windows.flatMap((w) => w.outside))], windows: c.windows.map((w) => ({ requests: w.wire.requests, walletAsked: w.wire.asked, handedToTheLedger: w.wire.handed.length, problems: w.problems })) });
  for (const context of new Set(c.windows.map((w) => w.context))) await context.close().catch(() => {});
  expect(c.windows.flatMap((w) => w.outside), 'no request left 127.0.0.1').toEqual([]);
}

// ---------------------------------------------------------------- the wallet's window

export const prompt = (page: Page) => page.getByTestId('dev-wallet-prompt');
/** The preparation before a payment may wait out the server's pace of one look at the ledger in 15 seconds. */
export const PROMPT_TIMEOUT = 45_000;

export async function walletAsks(page: Page, kind: 'conversion' | 'payment'): Promise<void> {
  await expect(prompt(page), `the wallet asks about a ${kind}`).toBeVisible({ timeout: PROMPT_TIMEOUT });
  await expect(prompt(page)).toHaveAttribute('data-kind', kind);
}
export async function approve(page: Page): Promise<void> {
  // Approve answers nothing for the first half second (a double click cannot approve).
  const button = prompt(page).getByRole('button', { name: 'Approve' });
  await expect(button).toHaveAttribute('aria-disabled', 'false');
  await button.click();
  await expect(prompt(page)).toHaveCount(0);
}
export async function decline(page: Page): Promise<void> {
  await prompt(page).getByRole('button', { name: 'Decline' }).click();
  await expect(prompt(page)).toHaveCount(0);
}
/**
 * The wallet's answer is dealt with in this window: its own button can be pressed again. Until then the page is asking
 * the server what became of the request, and keeps the browser's one payment lock: a press in another tab is told that a
 * payment is in progress here (two-tabs.spec.ts has a test of that moment).
 */
export async function finishedHere(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="usdc-ask-again"], [data-testid="fund-with-wallet"], [data-testid="usdc-fund-event"], [data-testid="usdc-resume-funding"]').first()).toBeEnabled({ timeout: 45_000 });
}
/** What the wallet says it is about to sign, read from the transaction by the wallet. */
export async function promptWords(page: Page) {
  const part = async (id: string) => (await prompt(page).getByTestId(id).innerText()).replace(/\s+/g, ' ').trim();
  return { summary: await part('dev-wallet-summary'), what: await part('dev-wallet-what'), memo: await part('dev-wallet-memo'), fee: await part('dev-wallet-fee'), account: await part('dev-wallet-account') };
}

/**
 * Of several windows that pressed, the one whose wallet asks. The others may be waiting out the server's pace, so a
 * second window's request is not excluded here but by the count of requests at the end of the case.
 */
export async function theOneAsking(windows: Window[]): Promise<{ asking: Window; waiting: Window[] }> {
  const open = async () => (await Promise.all(windows.map((w) => prompt(w.page).count()))).map((n) => n > 0);
  await expect.poll(async () => (await open()).filter(Boolean).length, { message: 'a wallet asks in one of the windows', timeout: 60_000 }).toBeGreaterThan(0);
  await windows[0].page.waitForTimeout(3_000);
  const now = await open();
  expect(now.filter(Boolean).length, 'one wallet is asked, not two').toBe(1);
  return { asking: windows[now.indexOf(true)], waiting: windows.filter((_, i) => !now[i]) };
}

// ---------------------------------------------------------------- the funding card

export const card = (page: Page) => page.locator('section').filter({ has: page.getByTestId('funding-status') }).last();
/** Whatever button pays the event in the state the card is in: Fund with wallet, Fund event or Resume funding. */
export const payButton = (page: Page) => page.locator('[data-testid="fund-with-wallet"], [data-testid="usdc-fund-event"], [data-testid="usdc-resume-funding"]').first();
export const refusal = (page: Page) => page.getByTestId('usdc-refusal');
export const notice = (page: Page) => page.getByTestId('usdc-notice');
export const converted = (page: Page) => page.locator('[data-testid="usdc-converted"], [data-testid="usdc-resume"]').first();

/** The page tells how to pay from another wallet app: where to, and with which memo. */
export async function transferByHandShown(c: Case, page: Page): Promise<void> {
  await expect(page.getByTestId('funding-destination')).toContainText(c.books.distribution);
  await expect(page.getByTestId('funding-memo')).toContainText(c.books.memo);
}
/**
 * While a conversion or a payment of the event may still land, nobody is told how to make another by hand: no
 * destination and no memo, on the card or anywhere else on the page (the wallet's window is not part of the page).
 */
export async function noTransferByHand(c: Case, page: Page): Promise<void> {
  await expect(page.getByTestId('funding-amount-due'), 'what is due stays on screen').toHaveText(xlmText(c.dueXlm));
  for (const id of ['funding-destination', 'funding-memo']) await expect(page.getByTestId(id), id).toHaveCount(0);
  for (const detail of [c.books.memo, c.books.distribution]) await expect(page.locator('#root'), 'nor as text').not.toContainText(detail);
}

/** Chooses USDC and presses for a quote; the card shows its terms. */
export async function getQuote(page: Page): Promise<void> {
  await page.getByTestId('funding-source-usdc').check();
  await page.getByTestId('usdc-get-quote').click();
  await expect(page.getByTestId('usdc-quote')).toBeVisible({ timeout: PROMPT_TIMEOUT });
}
/** Presses for a quote and returns the server's answer to it (after its pace was waited out), as far as money goes. */
export async function pressForQuote(page: Page) {
  const answer = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/funding/conversions/quote') && r.status() !== 429, { timeout: PROMPT_TIMEOUT });
  await page.getByTestId('funding-source-usdc').check();
  await page.getByTestId('usdc-get-quote').click();
  const response = await answer;
  const body = (await response.json()) as { error?: string; recorded?: number; otherProjectId?: string | null; quoteExpiresAt?: string; attempt?: { expiresAt: string } };
  return { status: response.status(), error: body.error, recorded: body.recorded, otherProjectId: body.otherProjectId, quoteExpiresAt: body.quoteExpiresAt, expiresAt: body.attempt?.expiresAt };
}
/** Convert in my wallet: the first approval is asked for. */
export async function askConversion(page: Page): Promise<void> {
  await page.getByTestId('usdc-convert').click();
  await walletAsks(page, 'conversion');
}
/** The first approval, from a quote to the converted XLM in the organizer's wallet. */
export async function convert(page: Page): Promise<void> {
  await getQuote(page);
  await askConversion(page);
  await approve(page);
  await expect(converted(page)).toBeVisible({ timeout: 60_000 });
}
/** The payment's approval is asked for, by whichever button the card offers. */
export async function askPayment(page: Page): Promise<void> {
  await payButton(page).click();
  await walletAsks(page, 'payment');
}
export const funded = (page: Page) => expect(page.getByTestId('funding-status')).toHaveText('Funded', { timeout: 60_000 });
/** The payment, approved, to the event shown as funded. */
export async function pay(page: Page): Promise<void> {
  await askPayment(page);
  await approve(page);
  await funded(page);
}
/**
 * Once the event is funded these windows say so and nothing else: no sentence is left of a press that was refused while
 * another window was asking. Read again with the page's own Refresh; loading the page would take such a sentence away anyway.
 */
export async function onlyFundedIsSaid(windows: Window[]): Promise<void> {
  for (const { page } of windows) {
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await funded(page);
    for (const said of [refusal(page), page.getByTestId('funding-error')]) await expect(said, 'nothing in red beside "Funded"').toHaveCount(0);
  }
}
/** Reads the event again, as someone does who comes back to it. */
export async function comeBack(c: Case, window: Window): Promise<void> {
  await window.page.goto(`/studio/projects/${c.projectId}`);
  await expect(card(window.page)).toBeVisible({ timeout: 30_000 });
}
export async function activate(page: Page): Promise<void> {
  await page.getByTestId('activate-project').click();
  await expect(page.getByText('Event active')).toBeVisible({ timeout: 30_000 });
}

/**
 * From now on this page's transaction reaches the ledger and lands, and the page never hears so: it is closed
 * first (a crash, a closed laptop). Set up before the approval; `landed` resolves once both have happened.
 */
export async function closeOnceLanded(window: Window, rig: Rig): Promise<{ landed: Promise<void> }> {
  const horizon = new URL(rig.horizon).host;
  let answered!: (status: number) => void;
  const answer = new Promise<number>((done) => (answered = done));
  await window.page.route(
    (url) => url.host === horizon && url.pathname === '/transactions',
    // Handed on to the ledger; its answer is kept from the page.
    async (route) => answered(await route.fetch().then((response) => response.status(), () => 0)),
  );
  const landed = answer.then(async (status) => {
    await window.wire.releases(); // what this page was handed is read before it goes
    await window.context.close();
    expect(status, 'the ledger took the transaction').toBe(200);
  });
  return { landed };
}

/** An answer of the server that is kept from a page. */
export interface Held {
  /** The server has answered, and the page does not know it. */
  answered: Promise<void>;
  letGo: () => void;
}
const ROUTES = {
  /** What became of the conversion: asked by the page itself every few seconds while it is not known. */
  'conversion/confirm': /\/funding\/conversions\/[^/]+\/confirm$/,
  'conversion/prepare': /\/funding\/conversions\/[^/]+\/prepare$/,
  'payment/prepare': /\/deposits\/prepare$/,
} as const;
/**
 * The next answer with this status on this route is kept back until it is let go. The server has done its part by then.
 * Any other answer goes to the page as it is: with 200 that is above all "wait a few seconds" (429), after which the
 * page asks again by itself.
 */
export async function holdAnswer(page: Page, route: keyof typeof ROUTES, status: 200 | 429 = 200): Promise<Held> {
  let reached!: () => void;
  let letGo!: () => void;
  const answered = new Promise<void>((done) => (reached = done));
  const released = new Promise<void>((done) => (letGo = done));
  let holding = false;
  await page.route(ROUTES[route], async (request) => {
    if (holding) return request.fallback();
    const response = await request.fetch();
    if (!holding && response.status() === status) {
      holding = true;
      reached();
      await released;
    }
    await request.fulfill({ response }).catch(() => {}); // the page may have been closed meanwhile
  });
  return { answered, letGo };
}

export const xlmText = (whole: number) => `${whole} XLM`;
export { xlm };
