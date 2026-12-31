import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { pressNecessaryOnly } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';
import { RECEIPT_TIMEOUT, expectCounters } from '../support/browser';
import { gotoClaim, withClaimLinksRedacted } from '../support/claim-links';
import { pressToCreate } from '../support/creations';
import { balance, toStroops, waitForTransaction } from '../support/ledger';
import { waitForOneMail } from '../support/mail';
import { listenTo } from '../support/test-browser';
import { usdcAsset, usdcBalance } from '../support/usdc';
import { localRig } from './support/local';

/**
 * The first walk of the README, "An event paid from USDC, from deposit to refund", steps 1 to 7, as somebody plays it who has
 * nothing but the README: two fresh browser profiles on the copy that npm run demo gives, with the wallets as they come. npm run
 * test:usdc:judge plays it first, before anything has changed that copy, and then the judge's journey (judge-journey.spec.ts),
 * which goes further: it follows the invitation in the email, opens the USDC line itself and compares every transaction.
 *
 * Every button, field and value that a step names in bold or gives to type is looked up in that step of the README, and is then
 * searched for on the page in those letters. So this fails when the README and a page part, whichever of the two was changed. At the
 * end none of them may be left over that was not played, except those listed in NOT_PLAYED.
 */

const HEADING = '### An event paid from USDC, from deposit to refund';
/** Where npm run demo stands. The copy of a test has other ports. */
const DEMO = 'http://127.0.0.1:25173';
/** What the README names for another case than the one that is played. */
const NOT_PLAYED = [
  '1 **Connect wallet**', // "If disconnected"
  '3 **Get a new quote**', // "If the time runs out"
  '3 **Fund with wallet**', // "To pay in XLM instead"
];

/** The walk as the README has it: what stands before the steps is 0, then its numbered steps. */
class Readme {
  private readonly steps: string[];
  private readonly played = new Set<string>(NOT_PLAYED);

  constructor(text: string) {
    const [, after = ''] = text.split(`${HEADING}\n`);
    const [before, ...steps] = after.split(/\n#/)[0].split(/^\d+\. /m);
    this.steps = [before, ...steps.map((step) => step.split('\n\n')[0])];
    expect(steps, 'the walk of the README has seven steps').toHaveLength(7);
  }

  private find(step: number, mark: string, word: string): string {
    const marked = `${mark}${word}${mark}`;
    expect(this.steps[step].includes(marked), `step ${step} of the README names ${marked}`).toBe(true);
    this.played.add(`${step} ${marked}`);
    return word;
  }
  /** A word that the page shows: the README prints it in bold. */
  word = (step: number, word: string) => this.find(step, '**', word);
  /** Something to type, as the README gives it. */
  typed = (step: number, value: string) => this.find(step, '`', value);
  /** A page of the app, by the address that the README gives, on this copy. */
  address = (step: number, path: string) => (this.find(step, '`', `${DEMO}${path}`), path);
  /** A figure or a promise in the README's plain text. */
  says(step: number, sentence: string): void {
    expect(this.steps[step].includes(sentence), `step ${step} of the README says "${sentence}"`).toBe(true);
  }

  /** What the steps print in bold or give to type, and nobody played. */
  left(): string[] {
    return this.steps.flatMap((text, step) => (step === 0 ? [] : [...text.matchAll(/\*\*[^*]+\*\*|`[^`]+`/g)].map(([marked]) => `${step} ${marked}`))).filter((one) => !this.played.has(one));
  }
}

const HASH = /\b[0-9a-f]{64}\b/;
const ACCOUNT = /\bG[A-Z2-7]{55}\b/;
/** What one press may take that waits for the simulated ledger. */
const STEP = { timeout: 60_000 };

/** So many USDC, however many zeros the page writes behind it. */
const usdc = (amount: string) => new RegExp(`(?<![\\d.,])${amount.replace('.', '\\.')}0* USDC`);
const button = (where: Page | Locator, name: string) => where.getByRole('button', { name, exact: true });

/** A browser profile that was never here, at this page, with the privacy notice answered. */
async function freshProfile(browser: Browser, web: string, path: string, readme: Readme): Promise<Page> {
  const context = await browser.newContext({ baseURL: web });
  const page = await context.newPage();
  listenTo(page);
  await page.goto(path);
  await expect(page.getByRole('heading', { name: readme.word(0, 'We respect your privacy') }), 'the notice of a new profile').toBeVisible(STEP);
  readme.word(0, 'Necessary Only');
  await pressNecessaryOnly(page);
  return page;
}

test('the first walk of the README, word by word: two fresh profiles, a typed code, a gift as USDC, a saved spot released, and the rest back', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const rig = localRig();
  const { issuer } = await usdcAsset(rig);
  const readme = new Readme(readFileSync(resolve('README.md'), 'utf8'));
  try {
    await withClaimLinksRedacted(() => walk());
  } finally {
    for (const context of browser.contexts()) await context.close(); // no page goes on asking the copy
  }
  expect(readme.left(), 'everything that the steps name was played').toEqual([]);

  async function walk() {
    const host = await freshProfile(browser, rig.web, readme.address(1, '/studio/projects'), readme);
    await test.step('1. the host makes a project', async () => {
      readme.says(1, 'The page signs in by itself.');
      await button(host, readme.word(1, 'Create your first project')).click(STEP);
      await host.getByRole('heading', { name: readme.word(1, 'QR Event'), exact: true }).click();
      await host.getByLabel(readme.word(1, 'Project Name'), { exact: true }).fill(readme.typed(1, 'Volunteer Night'));
      await host.getByLabel(readme.word(1, 'Total Budget (XLM)'), { exact: true }).fill(readme.typed(1, '6'));
      await button(host, readme.word(1, 'Next')).click();
    });

    await test.step('2. the event as the wizard proposes it', async () => {
      readme.says(2, 'The event starts now and ends in an hour.');
      const at = async (which: 'Start' | 'End') => Date.parse(`${await host.getByLabel(`${which} Date`).inputValue()}T${await host.getByLabel(`${which} Time`).inputValue()}`);
      const [start, end] = [await at('Start'), await at('End')];
      expect(Math.abs(Date.now() - start), 'it starts now').toBeLessThan(3 * 60_000);
      expect(end - start, 'and ends in an hour').toBe(60 * 60_000);
      readme.says(2, '**Pool Size** is 2 and **Amount per Claim** is 3');
      await expect(host.getByLabel(readme.word(2, 'Pool Size'), { exact: true })).toHaveValue('2');
      await expect(host.getByLabel(readme.word(2, 'Amount per Claim'), { exact: true })).toHaveValue('3');
      await button(host, readme.word(2, 'Next')).click();
      readme.says(2, '**Number of Codes to Generate Now** is 2 as well');
      await expect(host.getByLabel(readme.word(2, 'Number of Codes to Generate Now'), { exact: true })).toHaveValue('2');
      await pressToCreate(host, () => button(host, readme.word(2, 'Create Event')).click(), { count: 2 });
    });

    await test.step('3. the host pays from USDC', async () => {
      const payFrom = host.getByRole('radiogroup', { name: readme.word(3, 'Pay from'), exact: true });
      await payFrom.getByText(readme.word(3, 'USDC on Stellar'), { exact: true }).click(STEP);
      await button(host, readme.word(3, 'Get a USDC quote')).click();
      readme.says(3, 'the 6 XLM cost about 1.5 USDC');
      await expect(host.getByTestId('usdc-receive')).toContainText('6 XLM', STEP);
      await expect(host.getByTestId('usdc-estimate')).toContainText(usdc('1.5'));
      await button(host, readme.word(3, 'Convert in my wallet')).click();
      await button(host, readme.word(3, 'Fund event')).click(STEP);
      await expect(host.getByTestId('funding-status')).toHaveText(readme.word(3, 'Funded'), STEP);
      readme.says(3, 'with both transactions');
      const record = host.getByRole('list', { name: readme.word(3, 'Paid from USDC') }).getByRole('listitem');
      await expect(record).toHaveCount(1, STEP);
      await expect(record).toContainText('you spent');
      await expect(record).toContainText(usdc('1.5'));
      await expect(record).toContainText(/Conversion [0-9a-f]{6}…[0-9a-f]{6}\s*Deposit [0-9a-f]{6}…[0-9a-f]{6}/);
    });

    /** The codes as the host reads them off the page: the column of the README's name in the list of its name. */
    let codes: string[] = [];
    let guest!: Page;
    /** At /open the guest types a code. */
    const openCode = async (code: string) => {
      await guest.getByLabel('Gift link, ticket link or code').fill(code);
      await button(guest, readme.word(4, 'Open Now')).click();
    };
    await test.step('4. the event begins, and the guest types a code', async () => {
      await button(host, readme.word(4, 'Activate event')).click();
      await expect(button(host, 'Activate event')).toHaveCount(0, STEP);
      await expect(host.getByRole('heading', { name: `${readme.word(4, 'Tickets')} (2)`, exact: true })).toBeVisible();
      const table = host.getByRole('table').filter({ has: host.getByRole('columnheader', { name: readme.word(4, 'Code'), exact: true }) });
      const column = (await table.getByRole('columnheader').allInnerTexts()).findIndex((title) => title.trim().toLowerCase() === 'code');
      codes = await table.locator(`tbody tr td:nth-child(${column + 1})`).allInnerTexts();
      expect(codes.map((code) => code.trim().length > 0), 'two tickets, each with its code').toEqual([true, true]);
      guest = await freshProfile(browser, rig.web, readme.address(4, '/open'), readme);
      await openCode(codes[0]);
      await button(guest, readme.word(4, 'Use my connected wallet')).click(STEP);
    });

    let guestWallet = '';
    await test.step('5. the guest takes the gift as USDC', async () => {
      const receive = guest.getByRole('group', { name: readme.word(5, 'Receive as'), exact: true });
      await receive.getByText(readme.word(5, 'USDC'), { exact: true }).click(STEP);
      guestWallet = await guest.getByLabel('Your Stellar address').inputValue();
      await button(guest, readme.word(5, 'Claim 3 XLM as USDC')).click();
      await expect(guest.getByText(readme.word(5, 'Payment confirmed'), { exact: true }).first()).toBeVisible({ timeout: RECEIPT_TIMEOUT });
      readme.says(5, 'The receipt shows the transaction hash and, in the simulation, about 0.75 USDC.');
      const receipt = guest.getByTestId('claim-receipt');
      await expect(receipt).toContainText('3 XLM delivered as');
      await expect(receipt).toContainText(usdc('0.75'));
      const hash = HASH.exec(await receipt.innerText())?.[0] ?? '';
      expect((await waitForTransaction(rig, hash)).successful, 'the transaction of the receipt is on the ledger').toBe(true);
    });

    await test.step('6. the second ticket: a spot is saved and released', async () => {
      const email = readme.typed(6, 'guest@example.test');
      const since = new Date();
      await guest.goto('/open');
      await openCode(codes[1]);
      await guest.getByRole('button', { name: readme.word(6, 'Save My Spot') }).click(STEP);
      await guest.getByRole('dialog').getByRole('textbox').fill(email);
      await button(guest, readme.word(6, 'Send me the link')).click();
      await expect(guest.getByRole('heading', { name: 'Spot saved!' })).toBeVisible(STEP);
      const link = (await waitForOneMail(rig, { to: email, since })).links.find((one) => one.includes('/claim-pass/')) ?? '';
      const ended = guest.getByText('The host of Volunteer Night released the spot you saved, so this link cannot be used any more.');
      await gotoClaim(guest, link);
      await expect(guest.getByText('Volunteer Night').first(), 'the link works').toBeVisible(STEP);
      await expect(ended).toHaveCount(0);

      await host.bringToFront();
      await button(host, readme.word(6, 'Refresh')).click();
      readme.says(6, 'the page shows 3 XLM as reserved');
      await expectCounters(host, { funded: 6, paid: 3, reserved: 3, available: 0 }, STEP);
      await button(host, readme.word(6, 'Release spot')).click();
      await button(host.getByRole('alertdialog'), 'Release spot').click();
      readme.says(6, 'That frees them for step 7');
      await expectCounters(host, { funded: 6, paid: 3, reserved: 0, available: 3 }, STEP);
      readme.says(6, "the guest's link stops working");
      await guest.bringToFront();
      await gotoClaim(guest, link);
      await expect(ended).toBeVisible(STEP);
    });

    await test.step('7. the event ends, and the rest comes back', async () => {
      await host.bringToFront();
      await button(host, readme.word(7, 'Refresh')).click();
      const payouts = host.locator('section').filter({ has: host.getByText(readme.word(7, 'Payouts').toUpperCase(), { exact: true }) }).getByRole('listitem');
      await expect(payouts).toHaveCount(1);
      await expect(payouts).toContainText(/^3 XLM to .* · Ticket · .*Confirmed/);
      await expect(payouts).toContainText(usdc('0.75'));
      await button(host, readme.word(7, 'End event')).click();
      await button(host.getByRole('alertdialog'), 'End event').click();
      await button(host, readme.word(7, 'Take back 3 XLM')).click(STEP);
      const hostWallet = ACCOUNT.exec(await host.getByRole('alertdialog').innerText())?.[0] ?? '';
      await button(host, readme.word(7, 'Send 3 XLM back')).click();
      const refund = payouts.filter({ hasText: readme.word(7, 'Refund to you') });
      await expect(refund.getByText(readme.word(7, 'Confirmed'), { exact: true })).toBeVisible({ timeout: RECEIPT_TIMEOUT });
      await expect(refund).toContainText('3 XLM to');

      // The whole walk on the ledger, in the two wallets as the demo made them: 10,000 XLM and 250 USDC each.
      const holds = async (wallet: string) => ({ xlm: await balance(rig, wallet), usdc: await usdcBalance(rig, wallet, issuer) });
      // The host paid 1.5 USDC for 6 XLM, gave those to the event and has 3 of them back; and two network fees.
      expect(await holds(hostWallet), 'the host paid in USDC, and the rest came back in XLM').toEqual({ xlm: toStroops('10003') - 200n, usdc: toStroops('248.5') });
      expect(await holds(guestWallet), 'the guest has the gift').toEqual({ xlm: toStroops('10000'), usdc: toStroops('250.75') });
    });
  }
});
