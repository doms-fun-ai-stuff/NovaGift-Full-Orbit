import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test';
import { readOffset } from '../../../../scripts/rig/clock.mjs';
import { moveClockPast } from '../../support/clock';
import { prompt, type Case, type Window } from './kit';
import * as screens from './screens.mjs';
import type { ApiRequest } from './watch';

/**
 * What the pages of a case showed and sent, written down while it is played: browser.json, which the exporter
 * (scripts/optc/browser.mjs) compares with the ledger and the database, figure for figure. Nothing in it is an expected
 * value, and nothing is left out silently: a figure that is not on screen in the expected words fails the case.
 *
 * It holds full addresses, hashes and the memo, so it stays in the private evidence folder. A guest's words and keys
 * are never read here: of a thank-you only when it was sent, whose page sent it and what the server answered.
 */
type Sent = { by: string; t: number; until: number; status: number | null; created: boolean };
type Step = { name: string; requests: ApiRequest[]; asked: number; handed: number };
type EventPage = {
  deposits: ReturnType<typeof screens.depositRow>[];
  payouts: ReturnType<typeof screens.payoutRow>[];
  refund: Omit<screens.RefundLine, 'ledger'> | null;
  budget: { [name: string]: string };
};
const BUDGET = { fundedXlm: 'studio-funded', paidXlm: 'studio-paid', reservedXlm: 'studio-reserved', availableXlm: 'studio-available', refundedXlm: 'studio-refunded' };

export const guestName = (n: number) => (n === 0 ? 'maya' : `guest-${n + 1}`);
const value = (page: Page, row: string) => page.getByTestId(row).locator('dd').innerText();
/** The server's code for a refusal; anything longer is left out. */
const code = (error: unknown) => {
  const said = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : error;
  return typeof said === 'string' && /^\w{1,40}$/.test(said) ? said : null;
};

/** A request as the evidence has it. One about another project says so, and stands for nothing of this case. */
export const evidenceOf = ({ method, path, project, status, error }: ApiRequest, own: string) => ({
  method,
  path: project !== null && project !== own ? path.replace('/projects/<id>', '/projects/<other>') : path,
  status,
  error: code(error),
});

export class Seen {
  private readonly clock: Array<{ t: number; offsetMs: number }> = [];
  private readonly quotes: screens.QuoteTerms[] = [];
  private readonly wallet: Array<screens.WindowTerms & { answer: 'approved' | 'declined'; tx: string }> = [];
  private readonly receipts: screens.Receipt[] = [];
  private readonly steps: Step[] = [];
  private readonly sent: Sent[] = [];
  private readonly reading: Array<Promise<void>> = [];
  /** How much of each page's record belongs to the steps before. */
  private readonly told = new Map<Window, { requests: number; asked: number; handed: number }>();
  private readonly before: { handed: number; asked: number };

  /** Made when the observation opens: what the pages did before it is the setup's. */
  constructor(private readonly c: Case) {
    for (const w of c.windows) this.told.set(w, { requests: w.wire.requests.length, asked: w.wire.asked.length, handed: w.wire.handed.length });
    this.before = { handed: c.windows.reduce((n, w) => n + w.wire.handed.length, 0), asked: c.windows.reduce((n, w) => n + w.wire.asked.length, 0) };
    c.record.onMilestone = (name) => this.step(name);
  }

  /** The requests, the wallet's openings and the submissions since the last milestone, of every page of the organizer. */
  private step(name: string) {
    const step: Step = { name, requests: [], asked: 0, handed: 0 };
    for (const w of this.c.windows) {
      const from = this.told.get(w) ?? { requests: 0, asked: 0, handed: 0 };
      step.requests.push(...w.wire.requests.slice(from.requests));
      step.asked += w.wire.asked.length - from.asked;
      step.handed += w.wire.handed.length - from.handed;
      this.told.set(w, { requests: w.wire.requests.length, asked: w.wire.asked.length, handed: w.wire.handed.length });
    }
    this.steps.push(step);
  }

  /** Moves the copy's clock and writes down from when on it reads what. */
  moveClock(target: Date, marginMs?: number) {
    moveClockPast(this.c.rig, target, marginMs);
    this.clock.push({ t: Date.now(), offsetMs: readOffset(this.c.rig.clockFile) });
  }

  private readQuote = async (page: Page) =>
    screens.quoteTerms({
      receive: await value(page, 'usdc-receive'),
      estimate: await value(page, 'usdc-estimate'),
      max: await value(page, 'usdc-max'),
      fee: await value(page, 'usdc-fee'),
      depositFee: await value(page, 'usdc-deposit-fee'),
    });
  async quote(page: Page) {
    this.quotes.push(await this.readQuote(page));
  }
  /** The same quote shown again: after a reload, or in another tab. */
  async sameQuote(page: Page) {
    expect(await this.readQuote(page), 'the same quote, figure for figure').toEqual(this.quotes.at(-1));
  }

  /** What the wallet's window says, read while it is open and before anybody answers it. */
  async window(page: Page, answer: 'approved' | 'declined') {
    const part = async (id: string) => prompt(page).getByTestId(id).innerText();
    const kind = (await prompt(page).getAttribute('data-kind')) as 'conversion' | 'payment';
    const words = screens.walletWindow({
      kind,
      summary: await part('dev-wallet-summary'),
      destination: kind === 'payment' ? await part('dev-wallet-destination') : '',
      memo: await part('dev-wallet-memo'),
      fee: await part('dev-wallet-fee'),
      account: await part('dev-wallet-account'),
    });
    // The window is about the transaction this page was handed last.
    const { wire } = this.c.windows.find((w) => w.page === page)!;
    const released = (await wire.releases()).filter((r) => r.is === kind).at(-1);
    if (!released) throw new Error(`the wallet asks about a ${kind} that the server released to no page`);
    this.wallet.push({ ...words, answer, tx: released.hash });
  }

  async conversion(page: Page) {
    this.receipts.push(screens.conversionReceipt({ received: await value(page, 'usdc-received'), spent: await value(page, 'usdc-spent'), fee: await value(page, 'usdc-fee-charged'), tx: await value(page, 'usdc-tx') }));
  }
  /** The notice of a verified deposit, when the page gives one: somebody who comes back is told in words without a hash. */
  async deposit(page: Page): Promise<boolean> {
    const notice = page.getByTestId('funding-verified');
    if (!(await notice.waitFor({ state: 'visible', timeout: 3_000 }).then(() => true, () => false))) return false;
    // As with a refund: the notice has to name this copy's ledger, and the evidence has no field for the name.
    const receipt: screens.Receipt & { ledger?: unknown } = screens.depositReceipt(await notice.innerText(), this.ledger);
    delete receipt.ledger;
    this.receipts.push(receipt);
    return true;
  }
  /** The receipt on the page of the nth guest. */
  async gift(page: Page, n: number) {
    this.receipts.push(screens.giftReceipt(guestName(n), await page.getByTestId('claim-receipt').innerText()));
  }

  /** From now on every thank-you a page of this guest's browser sends is noted: when, and what the server answered. */
  follow(context: BrowserContext, n: number) {
    const calls = new Map<Request, Sent>();
    const thanks = (request: Request) => request.method() === 'POST' && new URL(request.url()).pathname === '/api/thanks/event';
    context.on('request', (request) => {
      if (!thanks(request)) return;
      const call: Sent = { by: guestName(n), t: Date.now(), until: Date.now(), status: null, created: false };
      calls.set(request, call);
      this.sent.push(call);
    });
    context.on('response', (response) => {
      const call = calls.get(response.request());
      if (!call) return;
      Object.assign(call, { until: Date.now(), status: response.status() });
      this.reading.push(response.json().then((body: { created?: unknown }) => void (call.created = body.created === true), () => {}));
    });
  }

  /** The ledger this copy runs on, as the readers of a screen call it. */
  private get ledger(): 'simulation' | 'testnet' {
    return this.c.rig.mode === 'sim' ? 'simulation' : 'testnet';
  }

  /** The line of a refund. It has to name the ledger of this copy; the name itself is no field of the evidence, which allows no other. */
  private async readRefund(refund: Locator): Promise<EventPage['refund']> {
    const { status, amountXlm } = screens.refundLine((await refund.getAttribute('data-status')) ?? '', await refund.innerText(), this.ledger);
    return { status, amountXlm };
  }

  /** The event's page as it stands: its lists, its refund and its five figures. Null when another account looks at it. */
  private async readEventPage(page: Page): Promise<EventPage | null> {
    if (await page.getByTestId('project-forbidden').isVisible()) return null;
    const rows = page.getByTestId('payout-row');
    const [texts, statuses] = [await rows.allInnerTexts(), await rows.evaluateAll((all) => all.map((row) => row.getAttribute('data-status') ?? ''))];
    const refund = page.getByTestId('refund-status');
    return {
      deposits: (await page.locator('div:text-is("Verified deposits") + ul > li').allInnerTexts()).map(screens.depositRow),
      payouts: texts.map((text, i) => screens.payoutRow(statuses[i], text)),
      refund: (await refund.count()) ? await this.readRefund(refund) : null,
      budget: Object.fromEntries(await Promise.all(Object.entries(BUDGET).map(async ([name, id]) => [name, screens.amount(name, await page.getByTestId(id).innerText(), 'XLM')]))),
    };
  }
  /** The page refreshes itself every few seconds: it is given a minute to show what the API says, and is then taken as it is. */
  private async settledPage(page: Page): Promise<EventPage | null> {
    const { api, projectId } = this.c;
    const [funding, payouts] = [await api.funding(projectId), await api.payouts(projectId)];
    const stroops = (xlm: string) => { const [whole, rest = ''] = xlm.split('.'); return BigInt(whole + rest.padEnd(7, '0')); };
    const want = [funding.fundedAtomic, funding.paidAtomic, funding.reservedAtomic, funding.availableAtomic, funding.refundedAtomic].map(BigInt).join();
    let read: EventPage | null = null;
    for (const deadline = Date.now() + 60_000; ; await page.waitForTimeout(1_000)) {
      let trouble: unknown = null;
      read = await this.readEventPage(page).catch((error: unknown) => ((trouble = error), null));
      if (!trouble && !read) return null;
      const level = read && Object.values(read.budget).map(stroops).join() === want && read.payouts.length === payouts.length && read.deposits.length === funding.deposits.length && read.payouts.every((p) => p.status === 'confirmed');
      if (level) return read;
      if (Date.now() > deadline) {
        if (trouble) throw trouble;
        return read;
      }
    }
  }

  /** Written once, when the journey is over and before the exporter closes the case. */
  async write(dir: string, page: Page) {
    const { windows, gifts, giftXlm, projectId } = this.c;
    // A receipt that is still on the event's page at the end is read as well.
    if (await page.getByTestId('usdc-tx').isVisible()) await this.conversion(page);
    const eventPage = await this.settledPage(page);
    await Promise.all(this.reading);
    const asked = windows.flatMap((w) => w.wire.asked).slice(this.before.asked);
    const handed: { [hash: string]: number } = {};
    for (const { hash } of windows.flatMap((w) => w.wire.handed).slice(this.before.handed)) handed[hash] = (handed[hash] ?? 0) + 1;
    const count = (kind: string) => asked.filter((k) => k === kind).length;
    writeFileSync(
      resolve(dir, 'browser.json'),
      `${JSON.stringify({
        schema: 1,
        event: { gifts, giftXlm: String(giftXlm) },
        clock: this.clock,
        quotes: this.quotes,
        wallet: this.wallet,
        asked: { conversions: count('conversion'), payments: count('payment'), other: count('other') },
        handed,
        receipts: this.receipts,
        eventPage,
        thanks: { sent: this.sent, opened: windows.flatMap((w) => w.wire.messages.opened), markedAllRead: windows.reduce((n, w) => n + w.wire.messages.markedAllRead, 0) },
        network: this.steps.map(({ requests, ...step }) => ({ ...step, requests: requests.map((r) => evidenceOf(r, projectId)) })),
      }, null, 2)}\n`,
      { mode: 0o600, flag: 'wx' },
    );
  }
}
