import { join } from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { DUE, GIFT, SWAP_BACK_USDC, SWAP_XLM, judgePlan, untilStopped, type JudgePlan } from '../../../scripts/rehearsal/lib/judge-plan.mjs';
import { conversionReceipt, deliveredRow, depositReceipt, quoteTerms, refundLine, usdcRecord } from '../usdc/support/screens.mjs';
import { appStarted, confirmedOnPage, expectCounters, guestBrowser, hostBrowser, openMenu } from './browser';
import { capture, describeCapture, finishCapture } from './capture';
import { OUTCOME, type FoundByJourney } from './capture-folder.mjs';
import { gotoClaim, reloadClaim, withClaimLinksRedacted } from './claim-links';
import type { JudgeVariant } from './judge-variant';
import { SETTLE_MS, balance, toStroops, waitForTransaction, xlm } from './ledger';
import { distributionOf, guardByPlan } from './ledger-guard';
import { waitForOneMail } from './mail';
import { latestLedger, readTx, receiptHash, sentBy, settledView } from './rehearsal-kit';
import type { Rig } from './rig';
import { SENT, linesOnDisk } from './sent-lines.mjs';
import { HALTED, haltedWord } from '../judge-testnet/halt.mjs';
import { usdcAsset, usdcBalance } from './usdc';
import { fillEventWizard, toMinute } from './wizard';

/**
 * What one judge does, by clicks and typing alone, from browsers that were never here before: an event for two guests is
 * paid from USDC, one guest follows the invitation in their inbox and receives the gift as USDC, the other saves a spot that is
 * released again, and what is left comes back. No key is planted: the app makes each wallet itself.
 *
 * The same clicks on the simulation (tests/rig/usdc/judge-journey.spec.ts) and on Stellar Testnet
 * (tests/rig/judge-testnet/judge-journey.spec.ts). Where the two differ is in judge-variant.ts; what the browsers may send to
 * a ledger is in scripts/rehearsal/lib/judge-plan.mjs, on both. On Testnet the run is given the numbers of the read-only look
 * that was made right before it (tests/rig/judge-testnet/step0.mjs).
 *
 * Before a transaction or a faucet request leaves, a line about it is on the disk (sent-lines.mjs): after a kill that file says
 * what may be on the ledger.
 *
 * outcome.json holds what the pages said and what the ledger says, apart: beside the pictures when they are taken
 * (RIG_CAPTURE_DIR, see capture.ts), else with the runner's evidence. It is searched for a code, a link, a token and a key
 * before it is written, and nothing that holds one is kept.
 */

const TITLE = 'One judge: an event paid from USDC, a gift received as USDC';
const STEPS = {
  a: 'A. A new wallet and a new event',
  b: 'B. The organizer pays the event from USDC',
  c: 'C. Guest 1 receives the gift as USDC',
  d: 'D. The organizer sees it without a reload',
  e: 'E. Guest 2 saves a spot, and the organizer releases it',
  f: 'F. The event ends, and what is left comes back',
};

/** What a page said, word for word. A line that is nothing but a transaction hash is called one. */
type Said = { step: string; who: string; what: string; at: string } & ({ text: string } | { hash: string });
type Moved = { amount: string; asset: string } | null;
/** One transaction as the ledger holds it, amounts exact. */
interface OnLedger {
  what: string;
  hash: string;
  ledger: number;
  at: string;
  account: string;
  operation: string;
  to: string | null;
  gave: Moved;
  got: Moved;
  memo: string | null;
  feeXlm: string;
  /** Its page at the public explorer. The simulation has none. */
  explorer?: string;
}
type Holdings = { xlm: bigint | null; usdc: bigint | null };
/** What the read-only look before a run on Testnet found, as far as the journey counts on it. */
export interface FromTheLook {
  leastUsdc: string;
  leastXlmBack: string;
  /** NovaGift's account as the look saw it: nothing may have moved it since. */
  distribution: { account: string; xlm: string; sequence: string };
  at: string;
}

const HASH = /\b[0-9a-f]{64}\b/;
const explorerOf = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
/** The code in a ticket's link. It is compared, and never written anywhere. */
const codeIn = (link: string) => new URL(link).searchParams.get('code') ?? '';
/** How long the public faucet is left alone after an answer that failed, before it is asked once more. */
const FAUCET_PAUSE_MS = 20_000;
const fixed7 = (stroops: bigint) => `${stroops / 10_000_000n}.${(stroops % 10_000_000n).toString().padStart(7, '0')}`;
/** An amount as a page writes it ("1.5"), as the ledger writes it ("1.5000000"). */
const exact = (amount: string | null | undefined) => fixed7(toStroops((amount ?? '').replace(/,/g, '')));
/** As the wallet's line writes an amount: exact, without the zeros at its end. */
const trimmed = (stroops: bigint) => fixed7(stroops).replace(/\.?0+$/, '');
/** As a list writes a transaction's number. */
const shortHash = (hash: string) => `${hash.slice(0, 6)}…${hash.slice(-6)}`;
/** As a list writes an account. */
const shortAccount = (account: string) => `${account.slice(0, 4)}…${account.slice(-4)}`;
/** One of NovaGift's own payments, as the organizer's list has to show it: its amounts exactly as they are on the ledger. */
const asItIs = (kind: 'Ticket' | 'Refund to you', tx: OnLedger) => ({
  kind,
  status: 'confirmed',
  amountXlm: tx.gave!.amount,
  to: shortAccount(tx.to!),
  tx: shortHash(tx.hash),
  deliveredUsdc: tx.got!.asset === 'XLM' ? null : tx.got!.amount,
});
const SPOT_ROW = '[data-testid="saved-spot-row"][data-status="issued"]';
/**
 * "Release spot" is whole on the screen without moving the table sideways. The row is brought to the middle up and down only
 * (inline: 'nearest' leaves a row that is wider than its frame where it is): a scroll to the button itself would hide a cut.
 */
async function releaseInSight(row: Locator): Promise<void> {
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await row.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
  await expect(row.getByTestId('saved-spot-release'), '"Release spot" is not cut off').toBeInViewport({ ratio: 1 });
}
const usdcRow = (page: Page, testId: string) => page.getByTestId(testId).locator('dd');

/** The journey so far: who is in it, what was said, and what is on the ledger. */
class Journey {
  step = STEPS.a;
  organizer = '';
  guest = '';
  readonly startedAt = new Date().toISOString();
  /** The browsers that are still open. */
  readonly open = new Set<BrowserContext>();
  readonly said: Said[] = [];
  /** The event's ticket codes, read from the organizer's page: in memory only, to know them again where they may not be. */
  readonly codes = new Set<string>();
  readonly transactions: OnLedger[] = [];
  readonly balances: Record<string, { xlm: string | null; usdc: string | null }> = {};
  readonly usdc: string;

  constructor(
    readonly rig: Rig,
    readonly variant: JudgeVariant,
    readonly plan: JudgePlan,
    readonly novagift: string,
    readonly issuer: string,
    /** Nothing before this ledger belongs to the journey. */
    readonly since: number,
  ) {
    this.usdc = `USDC:${issuer}`;
  }

  /** Closes a person's browser: their part is over, and their video ends here. */
  async leave(context: BrowserContext): Promise<void> {
    this.open.delete(context);
    await context.close();
  }

  /**
   * A press that makes somebody pay: a wallet of the journey, or NovaGift's own server, which no guard in front of a browser
   * sees. The first refusal of the guard, or Horizon's "too many requests", ends the journey here at the latest.
   */
  async pay(button: Locator, what: string, wait?: { timeout: number }): Promise<void> {
    await button.click({ trial: true, ...wait }); // only waits until it could be pressed: the plan is asked after that wait
    this.plan.goOn(what);
    await button.click(wait);
  }

  /** Reads a line off a page, for the record. */
  async read(who: string, what: string, where: Locator): Promise<string> {
    const text = (await where.innerText()).replace(/\s+/g, ' ').trim();
    const line = HASH.exec(text)?.[0] === text ? { hash: text } : { text };
    this.said.push({ step: this.step, who, what, at: new Date().toISOString(), ...line });
    return text;
  }

  /** A row of the organizer's payouts, its amounts written as the ledger writes them. */
  async payoutSaid(what: string, row: Locator) {
    const said = deliveredRow((await row.getAttribute('data-status')) ?? '', await this.read('organizer', what, row));
    return { ...said, amountXlm: exact(said.amountXlm), deliveredUsdc: said.deliveredUsdc === null ? null : exact(said.deliveredUsdc) };
  }

  shot(page: Page, name: string, caption: string, at?: Locator): Promise<void> {
    return capture(page, name, { step: this.step, caption, at });
  }

  /** The transaction that a page or a history names, as the ledger holds it: successful, with one operation. */
  async onLedger(what: string, hash: string): Promise<OnLedger> {
    await waitForTransaction(this.rig, hash, SETTLE_MS);
    const read = (await readTx(this.rig, hash))!;
    const tx = read.tx as typeof read.tx & { created_at: string };
    expect([tx.successful, read.ops.length], `${what}: one successful operation`).toEqual([true, 1]);
    const op = read.ops[0] as Record<string, string | undefined> & { type: string; asset_balance_changes?: Record<string, string>[] };
    const moved = (amount: string | undefined, prefix = ''): Moved =>
      amount === undefined ? null : { amount, asset: op[`${prefix}asset_type`] === 'native' ? 'XLM' : `${op[`${prefix}asset_code`]}:${op[`${prefix}asset_issuer`]}` };
    // A swap is a contract's work: Horizon lists what it moved.
    const change = (side: 'from' | 'to'): Moved => {
      const one = op.asset_balance_changes?.find((entry) => entry[side] === tx.source_account);
      return one ? { amount: one.amount, asset: one.asset_type === 'native' ? 'XLM' : `${one.asset_code}:${one.asset_issuer}` } : null;
    };
    const contract = op.type === 'invoke_host_function';
    const entry: OnLedger = {
      what,
      hash: tx.hash,
      ledger: Number(tx.ledger),
      at: tx.created_at,
      account: tx.source_account,
      operation: op.type,
      to: op.to ?? null,
      gave: contract ? change('from') : op.source_amount === undefined ? moved(op.amount) : moved(op.source_amount, 'source_'),
      got: contract ? change('to') : moved(op.amount),
      memo: tx.memo ?? null,
      feeXlm: fixed7(BigInt(tx.fee_charged)),
      ...(this.variant.explorer ? { explorer: explorerOf(tx.hash) } : {}),
    };
    this.transactions.push(entry);
    return entry;
  }

  /** Something the journey itself saw that stands on no page, for the record. */
  noted(who: string, what: string, text: string): void {
    this.said.push({ step: this.step, who, what, at: new Date().toISOString(), text });
  }

  /**
   * The wallet that a page made is on the ledger. When the faucet's answer to the page failed, the page is loaded once more after
   * a pause, and the app asks by itself for the account it misses: the plan lets that one further request pass, and no third.
   */
  async accountMade(role: string, account: string, loadAgain: () => Promise<void>): Promise<void> {
    const { account: limit } = this.variant.waits;
    let until = Date.now() + limit;
    for (let loaded = false; (await balance(this.rig, account)) === null; ) {
      if (this.plan.stopped()) throw new Error(`the run was stopped: ${this.plan.stopped()}`);
      if (this.plan.faucetFailedOnce(role) && !loaded) {
        loaded = true;
        this.noted(role, 'the faucet', 'its answer to the first request failed: the page is loaded once more');
        await new Promise((done) => setTimeout(done, this.variant.explorer ? FAUCET_PAUSE_MS : 0));
        await loadAgain();
        until = Date.now() + limit;
      }
      if (Date.now() > until) throw new Error(`the wallet of ${role} is not on the ledger ${limit / 1000} seconds after its page asked the faucet`);
      await new Promise((done) => setTimeout(done, 2_000));
    }
  }

  /** What an account holds now, noted under a name when it is given one. */
  async holds(account: string, as?: string): Promise<Holdings> {
    const now = { xlm: await balance(this.rig, account), usdc: await usdcBalance(this.rig, account, this.issuer) };
    if (as) this.balances[as] = { xlm: now.xlm === null ? null : fixed7(now.xlm), usdc: now.usdc === null ? null : fixed7(now.usdc) };
    return now;
  }

  /** The transactions this account sent, once there are as many as there should be. One too many fails at once. */
  async sent(account: string, count: number) {
    const until = Date.now() + SETTLE_MS;
    for (;;) {
      const sent = await sentBy(this.rig, account, this.since);
      if (sent.length >= count || Date.now() > until) {
        expect(sent.map(({ type }) => type), `${count} transaction(s) of ${account}`).toHaveLength(count);
        return sent;
      }
      await new Promise((done) => setTimeout(done, 2_000));
    }
  }

  /**
   * The wallet's line on the funding card comes to say, by itself, exactly what the ledger says. The page reads it as a change
   * is confirmed and once more six seconds later (useBalances.ts), so for that long it may be behind: this waits, and every
   * picture that shows the line is taken after it. No payment depends on it: a line that stays behind is noted here and fails
   * the journey at its end, not between two payments.
   */
  async walletLine(page: Page, when: string): Promise<void> {
    await page.bringToFront();
    const [xlmShown, usdcShown] = [page.getByTestId('funding-wallet-xlm'), page.getByTestId('funding-wallet-usdc')];
    for (const until = Date.now() + this.variant.waits.feed; ; ) {
      const now = await this.holds(this.organizer, `organizer, ${when}`);
      const held = [`${trimmed(now.xlm ?? 0n)} XLM`, now.usdc === null ? 'no USDC line for the USDC NovaGift accepts' : `${trimmed(now.usdc)} USDC`];
      const shown = [...(await xlmShown.allInnerTexts()), ...(await usdcShown.allInnerTexts())];
      if (shown.join() === held.join() || Date.now() > until) {
        expect.soft(shown, `the wallet's line ${when}`).toEqual(held);
        break;
      }
      await new Promise((done) => setTimeout(done, 2_000));
    }
    await this.read('organizer', `the wallet's line, ${when}`, page.getByTestId('funding-wallet'));
  }

  /** On Testnet the transaction is a link to its page at the public explorer; on the simulation there is none, and no link. */
  async explorerLink(link: Locator, hash: string): Promise<void> {
    if (!this.variant.explorer) return expect(link).toHaveCount(0);
    await expect(link).toHaveAttribute('href', explorerOf(hash));
  }

  /** What each account held first and last, side by side. */
  beforeAndAfter() {
    return Object.fromEntries(
      ['organizer', 'guest 1', 'novagift'].map((who) => [who, { before: this.balances[`${who}, at the start`] ?? null, after: this.balances[`${who}, at the end`] ?? null }]),
    );
  }

  /** What was said and what is on the ledger, side by side and never mixed, for people who were not there. problems: why it may not be shown. */
  found(result: 'passed' | 'failed', problems: string[]): FoundByJourney {
    return {
      schema: 1,
      journey: TITLE,
      ledger: this.variant.mark,
      build: process.env.USDC_BUILD ?? 'unknown',
      startedAt: this.startedAt,
      finishedAt: new Date().toISOString(),
      result,
      problems,
      accounts: { organizer: this.organizer || null, guest1: this.guest || null, novagift: this.novagift, usdcIssuer: this.issuer },
      whatThePagesSaid: this.said,
      whatTheLedgerSays: { afterLedger: this.since, transactions: this.transactions, beforeAndAfter: this.beforeAndAfter(), balances: this.balances },
      whatTheGuardLetThrough: this.plan.report(),
    };
  }
}

/**
 * Plays the journey once. Nothing in it is tried a second time: a press that spends is pressed once. look: on Testnet, what the
 * read-only look before the run found; without it there is no run there.
 */
export async function judgeJourney(browser: Browser, rig: Rig, variant: JudgeVariant, look: FromTheLook | null = null): Promise<void> {
  test.setTimeout(variant.minutes * 60_000);
  const { issuer, usdcPerXlm } = await usdcAsset(rig);
  const novagift = distributionOf(rig);
  // That nothing has moved NovaGift's account since the look is compared before (judge-journey.spec.ts there).
  if (rig.mode === 'testnet' && look?.distribution.account !== novagift) throw new Error('on Testnet the journey needs what step 0 found about the account of this copy');
  // The simulation has both files beside the runner's evidence, so that a stop in the middle can be rehearsed there.
  const [sent, halted] = rig.mode === 'testnet' ? [SENT, HALTED] : [test.info().outputPath('sent.jsonl'), test.info().outputPath('halted.json')];
  const plan = judgePlan({
    mode: rig.mode,
    distribution: novagift,
    issuer,
    note: linesOnDisk(sent),
    halted: () => haltedWord(halted),
    ...(rig.mode === 'sim' ? { horizon: rig.horizon } : { leastUsdc: look!.leastUsdc, leastXlmBack: look!.leastXlmBack }),
  });
  guardByPlan(plan);
  describeCapture({ title: TITLE, ledger: variant.ledger, mark: variant.mark, build: process.env.USDC_BUILD ?? 'unknown' });
  const journey = new Journey(rig, variant, plan, novagift, issuer, await latestLedger(rig));
  let result: 'passed' | 'failed' = 'failed';
  try {
    // A stop ends the journey in that moment, not at its next press: its browsers are closed and nobody is asked anything more.
    await untilStopped(plan, () => withClaimLinksRedacted(() => play(browser, journey, usdcPerXlm, look)));
    result = test.info().errors.length === 0 ? 'passed' : 'failed'; // what was only noted on the way (expect.soft) counts as well
  } finally {
    // The browsers first: a video is whole, and gets its name, once its browser is closed.
    for (const context of journey.open) await journey.leave(context).catch(() => {});
    await variant.grant?.(true).catch(() => {});
    const elsewhere = process.env.USDC_EVIDENCE ? join(process.env.USDC_EVIDENCE, OUTCOME) : test.info().outputPath(OUTCOME);
    const problems = finishCapture(result, (ended, known) => journey.found(ended, known), { codes: journey.codes, elsewhere });
    expect.soft(problems, 'the record, the pictures and the video of the journey may be kept').toEqual([]);
  }
}

async function play(browser: Browser, journey: Journey, usdcPerXlm: number | null, look: FromTheLook | null): Promise<void> {
  const { rig, variant, plan, novagift } = journey;
  const { waits } = variant;
  const join = <T extends { context: BrowserContext }>(person: T): T => {
    journey.open.add(person.context);
    return person;
  };

  // A. A browser that was never here, at the address the start command prints. There is no wallet to connect: the app makes
  // a throwaway one, asks the faucet for its account and signs in with it, all by itself.
  await variant.grant?.(true);
  const { page } = join(await hostBrowser(browser, rig, null, { name: 'organizer', label: 'The organizer' }));
  await page.goto('/studio/projects');
  await expect(page.getByTestId('projects-empty'), 'signed in, with no project yet').toBeVisible({ timeout: waits.step });
  await journey.shot(page, '01-first-visit', 'The first visit: the app has made a throwaway wallet by itself, and its address stands at the upper right. There is no project yet');
  await expect.poll(() => plan.account('organizer'), { message: 'the page asked the faucet for a wallet of its own', timeout: waits.account }).not.toBeNull();
  journey.organizer = plan.account('organizer')!;
  await journey.accountMade('organizer', journey.organizer, async () => {
    await page.reload();
    await expect(page.getByTestId('projects-empty')).toBeVisible({ timeout: waits.step });
  });
  const opening = await journey.holds(journey.organizer, 'organizer, at the start');
  const novagiftAtFirst = (await journey.holds(novagift, 'novagift, at the start')).xlm!;
  // On the simulation the wallet starts with XLM and 250 USDC; on Testnet with XLM alone.
  expect(opening).toEqual({ xlm: xlm(10_000), usdc: variant.grant ? xlm(250) : null });
  // From here on a new wallet comes without USDC, as it would anywhere else: guest 1 has to let the wallet hold it first.
  await variant.grant?.(false);
  // The header asks for the points two seconds after the page has signed in: until then it still says "Sign in".
  await expect(page.getByTestId('aura-points'), 'the header shows that the page has signed in').toBeVisible({ timeout: waits.step });
  await journey.shot(page, '02-signed-in', 'A moment later the app has signed in with that wallet, also by itself: the header counts its points and gifts');
  const swaps = look ? await swapBothWays(page, journey, look) : null;

  const endAt = toMinute(Date.now() + 90 * 60_000);
  await fillEventWizard(page, { name: 'Volunteer Night', budgetXlm: 6, gifts: 2, amountXlm: 3, codes: 2, endAt }, () =>
    journey.shot(page, '07-new-event', 'A new event, Volunteer Night: two gifts of 3 XLM and two tickets'),
  );
  const status = page.getByTestId('funding-status');
  await expect(status).toHaveText('Not funded');

  // B. The event is paid from USDC: a quote, the conversion, the deposit.
  journey.step = STEPS.b;
  await expect(page.getByTestId('funding-memo'), 'no earlier payment is looked for any more').toBeVisible({ timeout: waits.step });
  expect(await journey.read('organizer', 'amount due', page.getByTestId('funding-amount-due'))).toBe('6 XLM');
  expect(await journey.read('organizer', 'where the deposit goes', page.getByTestId('funding-destination'))).toBe(novagift);
  const memo = await journey.read('organizer', "the event's memo", page.getByTestId('funding-memo'));
  await expect(page.getByTestId('funding-wallet'), 'the event belongs to the wallet that the app made').toContainText(shortAccount(journey.organizer), { timeout: waits.step });
  await journey.walletLine(page, 'before the conversion');
  await journey.shot(page, '08-amount-due', 'What is due for the event, and what the wallet holds in XLM and in USDC', page.getByTestId('funding-wallet'));
  await page.getByTestId('funding-source-usdc').click();
  await page.getByTestId('usdc-get-quote').click();
  await expect(page.getByTestId('usdc-quote')).toBeVisible({ timeout: waits.step });
  const terms = quoteTerms({
    receive: await journey.read('organizer', 'the quote: you receive', usdcRow(page, 'usdc-receive')),
    estimate: await journey.read('organizer', 'the quote: about', usdcRow(page, 'usdc-estimate')),
    max: await journey.read('organizer', 'the quote: at most', usdcRow(page, 'usdc-max')),
    fee: await journey.read('organizer', 'the quote: network fee', usdcRow(page, 'usdc-fee')),
    depositFee: await journey.read('organizer', 'the quote: fee of the deposit afterwards', usdcRow(page, 'usdc-deposit-fee')),
  });
  expect(toStroops(terms.receiveXlm), 'exactly what is due').toBe(DUE);
  expect(toStroops(terms.maxUsdc) >= toStroops(terms.estimateUsdc), 'the maximum covers the estimate').toBe(true);
  if (usdcPerXlm !== null) expect(Number(terms.estimateUsdc), "the simulation's own price").toBeCloseTo(variant.quotedUsdc ?? 6 * usdcPerXlm, 4);
  await journey.shot(page, '09-usdc-quote', 'The quote: exactly 6 XLM, about how much USDC, and the most it can cost', page.getByTestId('usdc-quote'));

  await journey.pay(page.getByTestId('usdc-convert'), 'Convert in my wallet');
  await expect(page.getByTestId('usdc-converted')).toBeVisible({ timeout: waits.step });
  const paid = conversionReceipt({
    received: await journey.read('organizer', 'the conversion: you received', usdcRow(page, 'usdc-received')),
    spent: await journey.read('organizer', 'the conversion: you spent', usdcRow(page, 'usdc-spent')),
    fee: await journey.read('organizer', 'the conversion: network fee', usdcRow(page, 'usdc-fee-charged')),
    tx: HASH.exec(await journey.read('organizer', 'the conversion: transaction', usdcRow(page, 'usdc-tx')))?.[0] ?? '',
  });
  const conversion = await journey.onLedger('the conversion', paid.tx);
  expect(conversion).toMatchObject({
    account: journey.organizer, operation: 'path_payment_strict_receive', to: journey.organizer, memo: null, feeXlm: exact(paid.feeXlm),
    gave: { amount: exact(paid.spentUsdc), asset: journey.usdc }, got: { amount: exact(paid.amountXlm), asset: 'XLM' },
  });
  expect([toStroops(conversion.got!.amount), toStroops(conversion.gave!.amount) <= toStroops(terms.maxUsdc)], 'exactly what was due, for no more than the quote named').toEqual([DUE, true]);
  await journey.explorerLink(page.getByTestId('usdc-tx-link'), paid.tx);
  await journey.walletLine(page, 'after the conversion');
  await journey.shot(page, '10-converted', 'The receipt of the conversion. The 6 XLM are still in the organizer\'s own wallet', page.getByTestId('usdc-converted'));

  await journey.pay(page.getByTestId('usdc-fund-event'), 'Fund event');
  await expect(status).toHaveText('Funded', { timeout: waits.step });
  const verified = page.getByTestId('funding-verified');
  const deposited = depositReceipt(await journey.read('organizer', 'the deposit', verified), variant.ledger);
  const deposit = await journey.onLedger('the deposit for the event', deposited.tx);
  expect(deposit).toMatchObject({ account: journey.organizer, operation: 'payment', to: novagift, memo, got: { amount: fixed7(DUE), asset: 'XLM' } });
  // Two of the notice's three sentences name no amount: there the record below is what has to be right.
  if (deposited.amountXlm !== null) expect(exact(deposited.amountXlm), 'the notice names what the ledger moved').toBe(deposit.got!.amount);
  await journey.explorerLink(verified.getByRole('link'), deposited.tx);
  await expectCounters(page, { funded: 6, paid: 0, reserved: 0, available: 6 }, { timeout: waits.feed });
  await journey.walletLine(page, 'after the deposit');
  const record = page.getByTestId('usdc-history-item');
  await expect(record).toHaveCount(1, { timeout: waits.feed });
  const recorded = await journey.read('organizer', 'the lasting record', record);
  const { spentUsdc, boughtXlm, depositedXlm, ...both } = usdcRecord(recorded);
  expect([spentUsdc, boughtXlm, depositedXlm].map(exact), 'the record names what the ledger moved').toEqual([conversion.gave!.amount, fixed7(DUE), fixed7(DUE)]);
  expect(both, 'and both transactions').toEqual({ conversionTx: shortHash(paid.tx), depositTx: shortHash(deposited.tx) });
  await journey.shot(page, '11-paid-from-usdc', 'Funded, with the verified deposit and the record "Paid from USDC"', page.getByTestId('usdc-history'));

  // C. The event begins; guest 1 opens a ticket on a phone and takes the gift as USDC.
  journey.step = STEPS.c;
  await page.getByTestId('activate-project').click();
  await expect(page.getByTestId('event-window-state')).toContainText('Event active', { timeout: 30_000 });
  await journey.shot(page, '12-event-active', 'The event is active. The ticket codes on this page are hidden in the pictures', page.getByTestId('event-window-state'));
  const tickets = page.getByTestId('ticket-row');
  await expect(tickets).toHaveCount(2);
  // As a person would copy them: from the page. They stay in this process and are never printed.
  const links = await tickets.evaluateAll((rows) => rows.map((row) => `${location.origin}/qr-claim?code=${encodeURIComponent(row.getAttribute('data-code') ?? '')}`));
  for (const link of links) journey.codes.add(codeIn(link));
  const loadedAt = await page.evaluate(() => performance.timeOrigin);
  const notReloaded = async () => expect(await page.evaluate(() => performance.timeOrigin), 'the organizer\'s page was not loaded again').toBe(loadedAt);

  // The organizer emails the first ticket. The mail goes to the inbox of this copy, which forwards nothing, and the guest follows
  // the link that arrived there. The ticket is chosen by its id, which the list's own page knows: a code in a failure would be printed.
  const inbox = `guest-1-${Date.now().toString(36)}@inbox.test`;
  const choice = page.getByTestId('invite-ticket-select');
  const first = await choice.evaluate((list, code) => Array.from((list as HTMLSelectElement).options).find((one) => one.textContent?.trim() === code)?.value ?? null, codeIn(links[0]));
  expect(first, 'the first ticket is offered for an invitation').not.toBeNull();
  await choice.selectOption(first!);
  await page.getByTestId('invite-email-input').fill(inbox);
  await journey.shot(page, '13-invitation', 'The organizer emails the first ticket to guest 1. Which ticket it is, is hidden in the picture', page.getByTestId('invite-send'));
  await page.getByTestId('invite-send').click();
  await expect(page.getByTestId('invite-email-input'), 'the page took the invitation').toHaveValue('', { timeout: 30_000 });
  const mail = await waitForOneMail(rig, { to: inbox }, waits.feed);
  journey.noted('guest 1', 'the invitation in the inbox of this copy', `to ${inbox}, "${mail.subject}"`);
  const invitation = mail.links.find((link) => link.includes('/qr-claim?'));
  expect(Boolean(invitation) && new URL(invitation!).origin === new URL(rig.web).origin && codeIn(invitation!) === codeIn(links[0]), 'the invitation leads to the first ticket on this copy').toBe(true);

  const { context: firstGuest, page: phone } = join(await guestBrowser(browser, rig, true, { name: 'guest-1', label: 'Guest 1, on a phone' }));
  await gotoClaim(phone, invitation!);
  await expect(phone.getByTestId('claim-amount')).toHaveText(/3 XLM/, { timeout: 30_000 });
  await journey.shot(phone, '14-ticket', 'Guest 1 opens the link from the email on a phone');
  await phone.getByRole('button', { name: 'Use my connected wallet' }).click();
  const address = phone.getByTestId('wallet-address-input');
  await expect(address).toHaveValue(/^G[A-Z2-7]{55}$/, { timeout: waits.step });
  journey.guest = await address.inputValue();
  await expect.poll(() => plan.account('guest-1'), { message: 'the address is the one this page asked the faucet for', timeout: waits.account }).toBe(journey.guest);
  await journey.accountMade('guest-1', journey.guest, async () => {
    await reloadClaim(phone);
    await phone.getByRole('button', { name: 'Use my connected wallet' }).click();
    await expect(address).toHaveValue(journey.guest, { timeout: waits.step });
  });
  const openLine = phone.getByTestId('receive-usdc-open-line');
  await expect(openLine).toBeVisible({ timeout: waits.account });
  const guestAtFirst = await journey.holds(journey.guest, 'guest 1, at the start');
  expect(guestAtFirst.usdc, 'the wallet cannot hold USDC yet').toBeNull();
  await journey.shot(phone, '15-no-usdc-yet', 'This new wallet cannot hold USDC yet, and the page offers to change that', openLine);
  await journey.pay(phone.getByTestId('receive-usdc-open-line'), 'Let this wallet hold USDC');
  await expect(phone.getByTestId('receive-asset-usdc')).toBeVisible({ timeout: waits.step });
  await expect(phone.getByTestId('receive-asset-xlm'), 'nothing was chosen for the guest').toBeChecked();
  const [opened] = await journey.sent(journey.guest, 1);
  const line = await journey.onLedger('guest 1 lets the wallet hold USDC', opened.hash);
  expect(line).toMatchObject({ account: journey.guest, operation: 'change_trust', memo: null });
  expect(await usdcBalance(rig, journey.guest, journey.issuer), 'an empty line').toBe(0n);

  await phone.getByTestId('receive-asset-usdc').click();
  await expect(phone.getByTestId('claim-usdc-issuer')).toContainText(journey.issuer);
  await journey.shot(phone, '16-usdc-chosen', 'USDC is chosen: about how much, and at least how much', phone.getByTestId('receive-asset'));
  // Read last, right before the press: the page asks for a new quote from time to time.
  const offered = await journey.read('guest 1', 'estimate and minimum', phone.getByTestId('receive-estimate'));
  const [, about, least] = /about (\S+) USDC, at least (\S+) USDC/.exec(offered) ?? [];
  expect([about, least].every(Boolean), `an estimate and a minimum: "${offered}"`).toBe(true);
  if (usdcPerXlm !== null) expect(Number(about), "the simulation's own price").toBeCloseTo(3 * usdcPerXlm, 4);
  await journey.pay(phone.getByTestId('claim-confirm'), 'Claim 3 XLM as USDC');
  await expect(phone.getByTestId('claim-success')).toBeVisible({ timeout: 30_000 });
  await journey.shot(phone, '17-claimed', 'The claim is accepted, and the payment is on its way', phone.getByTestId('claim-receipt'));
  await confirmedOnPage(phone);
  await expect(phone.getByTestId('receipt-usdc-fallback'), 'the gift was not paid in XLM instead').toHaveCount(0);
  const delivered = await journey.read('guest 1', 'what arrived', phone.getByTestId('receipt-delivered'));
  const arrived = /^3 XLM delivered as (\S+) USDC$/.exec(delivered)?.[1];
  expect(arrived, `the gift arrived as USDC: "${delivered}"`).toBeTruthy();
  const gift = await journey.onLedger('the gift to guest 1', await receiptHash(phone));
  expect(gift).toMatchObject({
    account: novagift, operation: 'path_payment_strict_send', to: journey.guest,
    gave: { amount: fixed7(GIFT), asset: 'XLM' }, got: { amount: exact(arrived), asset: journey.usdc },
  });
  expect(toStroops(gift.got!.amount) >= toStroops(least), 'at least what the page promised').toBe(true);
  const guestNow = { xlm: guestAtFirst.xlm! - toStroops(line.feeXlm), usdc: toStroops(gift.got!.amount) };
  await expect.poll(() => journey.holds(journey.guest, 'guest 1, with the gift'), { message: 'the gift in USDC, and its XLM less one small fee', timeout: SETTLE_MS }).toEqual(guestNow);
  await journey.explorerLink(phone.getByTestId('claim-receipt').getByRole('link', { name: /Stellar Expert/ }), gift.hash);
  // Only for the record: this page reads the wallet once, as the payment is confirmed, and says nothing when it cannot.
  const holdsNow = phone.getByTestId('receipt-wallet');
  if (await holdsNow.isVisible()) await journey.read('guest 1', 'what the wallet holds, on the receipt', holdsNow);
  await journey.shot(phone, '18-received-as-usdc', 'The receipt: 3 XLM delivered as USDC', phone.getByTestId('claim-receipt'));
  await journey.leave(firstGuest);

  // D. The organizer's page has been open all the time.
  journey.step = STEPS.d;
  await page.bringToFront();
  await expectCounters(page, { funded: 6, paid: 3, reserved: 0, available: 3 }, { timeout: waits.feed });
  await journey.read('organizer', 'paid', page.getByTestId('studio-paid'));
  await journey.read('organizer', 'available', page.getByTestId('studio-available'));
  await journey.shot(page, '19-gift-paid', 'The organizer\'s page moved by itself: 3 XLM paid, 3 XLM available', page.getByTestId('studio-paid'));
  const payouts = page.getByTestId('payout-row');
  await expect(payouts).toHaveCount(1, { timeout: waits.feed });
  await expect(payouts).toHaveAttribute('data-status', 'confirmed', { timeout: waits.feed });
  expect(await journey.payoutSaid('the payout to guest 1', payouts), 'the list names what the ledger moved').toEqual(asItIs('Ticket', gift));
  await journey.shot(page, '20-payout', 'The payout to guest 1, confirmed', payouts);
  await notReloaded();

  // E. Guest 2 keeps the second gift for later, with an email address and no wallet; the organizer gives that spot free again.
  journey.step = STEPS.e;
  const { context: secondGuest, page: other } = join(await guestBrowser(browser, rig, true, { name: 'guest-2', label: 'Guest 2, on a phone' }));
  await gotoClaim(other, links[1]);
  await other.getByTestId('save-my-spot').click({ timeout: 30_000 });
  await other.getByTestId('save-my-spot-email').fill(`guest-2-${Date.now().toString(36)}@inbox.test`);
  await journey.shot(other, '21-save-my-spot', 'Guest 2 has no wallet and asks to save the spot', other.getByTestId('save-my-spot-email'));
  await other.getByTestId('save-my-spot-submit').click();
  await expect(other.getByTestId('spot-saved')).toBeVisible({ timeout: 30_000 });
  await journey.shot(other, '22-spot-saved', 'The spot is saved');
  await journey.leave(secondGuest);
  await page.bringToFront();
  await expectCounters(page, { funded: 6, paid: 3, reserved: 3, available: 0 }, { timeout: waits.feed });
  await journey.read('organizer', 'reserved', page.getByTestId('studio-reserved'));
  await journey.shot(page, '23-spot-reserved', 'The organizer\'s page shows it by itself: 3 XLM reserved', page.getByTestId('studio-reserved'));
  const spot = page.locator(SPOT_ROW);
  await expect(spot).toHaveCount(1, { timeout: waits.feed });
  await releaseInSight(spot);
  // And for a person whose window is 1,280 wide, where this button was once cut off: a second window of the organizer's. Only on
  // the simulation, because every page asks the ledger, and only when nothing is filmed, because a window that closes ends a film.
  if (variant.grant && !process.env.RIG_CAPTURE_DIR) {
    const narrow = await page.context().newPage();
    await narrow.setViewportSize({ width: 1280, height: 800 });
    await narrow.goto(page.url());
    await appStarted(narrow);
    await releaseInSight(narrow.locator(SPOT_ROW));
    await narrow.close();
    await page.bringToFront();
  }
  await spot.getByTestId('saved-spot-release').click();
  const release = page.getByTestId('saved-spot-release-confirm');
  await journey.read('organizer', 'before a spot is released', page.getByTestId('saved-spot-release-confirm-text'));
  await journey.shot(page, '24-release-spot', 'Guest 2 will not come: the organizer releases the spot', release);
  await release.click();
  await expectCounters(page, { funded: 6, paid: 3, reserved: 0, available: 3 }, { timeout: waits.feed });
  await journey.read('organizer', 'available after the release', page.getByTestId('studio-available'));
  await journey.shot(page, '25-spot-released', '3 XLM are available again', page.getByTestId('studio-available'));
  await notReloaded();

  // F. The event ends, and the organizer takes back what nobody received.
  journey.step = STEPS.f;
  await page.getByTestId('end-event').click();
  await journey.shot(page, '26-end-event', 'The organizer ends the event', page.getByTestId('end-event-confirm'));
  await page.getByTestId('end-event-confirm').click();
  const takeBack = page.getByTestId('refund-unspent');
  await expect(takeBack).toHaveText('Take back 3 XLM', { timeout: waits.feed });
  await takeBack.click();
  await journey.read('organizer', 'before the money is taken back', page.getByRole('alertdialog', { name: 'Take back unspent funds?' }));
  await journey.shot(page, '27-take-back', 'What is left goes back to the organizer\'s own wallet', page.getByTestId('refund-confirm'));
  await journey.pay(page.getByTestId('refund-confirm'), 'Send 3 XLM back');
  const refund = page.getByTestId('refund-status');
  await expect(refund).toBeVisible({ timeout: 30_000 });
  await journey.read('organizer', 'the refund at first', refund);
  await journey.shot(page, '28-refund-on-its-way', 'The refund is on its way', refund);
  await confirmedOnPage(page, 'refund-status');
  const returned = refundLine('confirmed', (await journey.read('organizer', 'the refund at last', refund)).replace(HASH, '').trim(), variant.ledger);
  expect(toStroops(returned.amountXlm)).toBe(GIFT);
  const bySide = await journey.sent(novagift, variant.transactions.novagift);
  expect(bySide[0].hash, 'the gift came first').toBe(gift.hash);
  const back = await journey.onLedger('the money taken back', bySide[1].hash);
  expect(back).toMatchObject({ account: novagift, operation: 'payment', to: journey.organizer, got: { amount: fixed7(GIFT), asset: 'XLM' } });
  await journey.explorerLink(refund.getByRole('link'), back.hash);
  await expectCounters(page, { funded: 6, paid: 3, reserved: 0, available: 0, refunded: 3 }, { timeout: waits.feed });
  await notReloaded();
  await journey.walletLine(page, 'after the refund');
  await journey.shot(page, '29-refund-confirmed', 'The refund is confirmed, and the wallet\'s line has changed with it', page.getByTestId('funding-wallet'));

  // The one reload of the journey: everything is still there.
  await page.reload();
  await appStarted(page);
  await expect(record).toHaveCount(1, { timeout: 30_000 });
  await expect(payouts).toHaveCount(2);
  await expect(refund).toHaveAttribute('data-status', 'confirmed');
  await expectCounters(page, { funded: 6, paid: 3, reserved: 0, available: 0, refunded: 3 });
  expect(await journey.read('organizer', 'the lasting record, after a reload', record), 'word for word as before').toBe(recorded);
  const rows = [];
  for (const row of await payouts.all()) rows.push(await journey.payoutSaid('a payout, after a reload', row));
  expect(rows.sort((a, b) => a.kind.localeCompare(b.kind)), 'both rows name what the ledger moved').toEqual([asItIs('Refund to you', back), asItIs('Ticket', gift)]);
  await journey.walletLine(page, 'after a reload');
  await journey.shot(page, '30-record-after-reload', 'After a reload: the record "Paid from USDC" is still there', page.getByTestId('usdc-history'));
  await journey.shot(page, '31-payouts-after-reload', 'After a reload: the gift and the refund', payouts.first());

  // The whole of it on the ledger: these transactions and no others, and every account holds what they leave.
  const mine = await journey.sent(journey.organizer, variant.transactions.organizer);
  const theirs = await journey.sent(journey.guest, variant.transactions.guest);
  expect([...mine, ...theirs].map(({ hash }) => hash), 'what the guard let through is what is on the ledger').toEqual(plan.report().sent.map(({ hash }) => hash));
  expect(journey.transactions.map(({ hash }) => hash).sort(), 'and each was compared above').toEqual([...mine, ...theirs, ...bySide].map(({ hash }) => hash).sort());
  const fees = (account: string) => journey.transactions.filter((one) => one.account === account).reduce((sum, one) => sum + toStroops(one.feeXlm), 0n);
  const { balances } = await settledView(rig, [journey.organizer, journey.guest, novagift]);
  expect(balances).toEqual({
    [journey.organizer]: opening.xlm! - (swaps ? toStroops(swaps.there.gave!.amount) - toStroops(swaps.back.got!.amount) : 0n) + GIFT - fees(journey.organizer),
    [journey.guest]: guestNow.xlm,
    [novagift]: novagiftAtFirst + DUE - GIFT - GIFT - fees(novagift),
  });
  const atLast = await journey.holds(journey.organizer, 'organizer, at the end');
  expect(atLast.usdc, 'the USDC that the conversion left').toBe((opening.usdc ?? 0n) + (swaps ? toStroops(swaps.there.got!.amount) - toStroops(swaps.back.gave!.amount) : 0n) - toStroops(conversion.gave!.amount));
  expect(await journey.holds(journey.guest, 'guest 1, at the end')).toEqual(guestNow);
  await journey.holds(novagift, 'novagift, at the end');
  // The same signed bytes once more are the same transaction: for the record, and no reason to call a paid run failed.
  for (const { step, at } of plan.report().sentAgain) journey.noted('the guard', 'the same transaction handed over once more', `${step}, at ${at}: the ledger has it once`);
}

/**
 * Testnet only: the organizer gets test USDC the way a judge can, on the app's own Swap page, and swaps a little of it back into
 * XLM. When the network's answer is lost, that page says so and goes on looking by itself ("Check again" is only sooner), and it
 * signs nothing more meanwhile: so the journey waits for it and presses nothing there twice.
 */
async function swapBothWays(page: Page, journey: Journey, look: FromTheLook): Promise<{ there: OnLedger; back: OnLedger }> {
  const { step: wait } = journey.variant.waits;
  await openMenu(page);
  await page.getByRole('link', { name: 'Swap', exact: true }).first().click();
  await expect(page.getByTestId('swap-testnet-note')).toBeVisible();
  await journey.pay(page.getByTestId('swap-add-trustline'), 'Add USDC to my wallet', { timeout: wait });
  const nothingYet = page.getByText('Balance: 0 USDC', { exact: true });
  await expect(nothingYet).toBeVisible({ timeout: wait });
  const [opened] = await journey.sent(journey.organizer, 1);
  const line = await journey.onLedger('the organizer lets the wallet hold USDC', opened.hash);
  expect(line).toMatchObject({ account: journey.organizer, operation: 'change_trust', memo: null });

  const there = await swapOnce(page, journey, { gives: SWAP_XLM, from: 'XLM', to: 'USDC', least: look.leastUsdc, pictures: () => journey.shot(page, '03-swap-quote', 'Test USDC from the app\'s own Swap page: the quote') });
  await expect(nothingYet, 'the page shows the new balance').toHaveCount(0, { timeout: wait });
  await journey.shot(page, '04-swapped', 'The swap is done: the wallet holds test USDC');

  // The other way, on the same page: its button turns the two around, and puts the first receipt away.
  await page.getByRole('button', { name: 'Switch tokens' }).click();
  await expect(page.getByTestId('swap-result-hash'), 'the first receipt is put away').toHaveCount(0);
  const back = await swapOnce(page, journey, { gives: SWAP_BACK_USDC, from: 'USDC', to: 'XLM', least: look.leastXlmBack, pictures: () => journey.shot(page, '05-swap-back-quote', 'The other way: 5 test USDC back into XLM, the quote') });
  await journey.shot(page, '06-swapped-back', 'That swap is done as well');
  await openMenu(page);
  await page.getByRole('link', { name: /Studio Projects/ }).first().click();
  return { there, back };
}

/** One swap of an exact amount on the Swap page, which stands on the right pair already. least: what the run was given; the guard holds the transaction to it too. */
async function swapOnce(page: Page, journey: Journey, { gives, from, to, least: needed, pictures }: { gives: string; from: 'XLM' | 'USDC'; to: 'XLM' | 'USDC'; least: string; pictures: () => Promise<void> }): Promise<OnLedger> {
  const { step: wait } = journey.variant.waits;
  const named = `the swap of ${from} for ${to}`;
  const asset = (code: 'XLM' | 'USDC') => (code === 'XLM' ? 'XLM' : journey.usdc);
  await page.getByTestId('swap-amount').fill(gives);
  const minimum = page.getByTestId('swap-min-received');
  await expect(minimum).toBeVisible({ timeout: wait });
  await pictures();
  // Read last, right before the press: the page asks for a new quote every 15 seconds.
  const promised = await journey.read('organizer', `${named}: at least`, minimum);
  const least = new RegExp(`Guaranteed minimum (\\S+) ${to}\\b`).exec(promised)?.[1].replace(/,/g, '');
  // Before anything is spent: with less than this the rest of the run could not be made, and the guard would refuse it.
  expect(toStroops(least ?? '0') >= toStroops(needed), `${gives} ${from} buy at least ${needed} ${to}: ${least ?? 'no figure'}`).toBe(true);
  const press = page.getByTestId('swap-submit');
  await expect(press).toHaveText(`Swap ${from} for ${to}`);
  await journey.pay(press, `Swap ${from} for ${to}`);
  const result = page.getByTestId('swap-result-hash');
  await expect(result).toBeVisible({ timeout: wait });
  const swap = await journey.onLedger(`the organizer swaps ${from} for ${to}`, HASH.exec(await journey.read('organizer', `${named}: transaction`, result))?.[0] ?? '');
  expect(swap).toMatchObject({ account: journey.organizer, operation: 'invoke_host_function', gave: { amount: exact(gives), asset: asset(from) }, got: { asset: asset(to) } });
  expect(toStroops(swap.got!.amount) >= toStroops(least!), 'at least what the page promised').toBe(true);
  // "at least" stands there only when the network's answer did not name the amount to the page.
  const said = await journey.read('organizer', `${named}: receipt`, page.getByText(new RegExp(`^Swapped \\S+ ${from} for`)));
  const [, atLeast, received] = new RegExp(`^Swapped \\S+ ${from} for (at least )?(\\S+) ${to}$`).exec(said) ?? [];
  expect.soft(atLeast ? toStroops(swap.got!.amount) >= toStroops((received ?? '0').replace(/,/g, '')) : exact(received) === swap.got!.amount, 'the receipt names what arrived').toBe(true);
  await journey.explorerLink(result, swap.hash);
  await expect(page.getByTestId('swap-result-balances')).toHaveText('Your balances above now include this swap.', { timeout: wait });
  return swap;
}
