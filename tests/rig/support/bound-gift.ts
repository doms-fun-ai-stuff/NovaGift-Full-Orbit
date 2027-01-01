import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { hostBrowser } from './browser';
import { pressToCreate } from './creations';
import { StudioApi } from './api';
import { friendbot } from './ledger';
import { guardLedger } from './ledger-guard';
import { MAYA_NAME, SENDER_NAME } from './personas';
import type { Rig } from './rig';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

/**
 * The people and steps of a gift to a wallet (feature 04), for tests/rig/rehearsal/bound-gift.spec.ts. Jules sends,
 * Maya receives, Ari is a third user: each has a browser context of their own and a simulated wallet whose key the
 * dev wallet of that context signs with. Nothing here returns or prints a key; a gift's link (a locator,
 * which opens nothing without the recipient's sign-in) stays in memory and in the private hand-over file.
 *
 * Sim, except for live-new-features.spec.ts: on Testnet a person can only play a wallet whose keys the caller hands
 * over (the disposable wallets file). No wallet is made or funded there.
 */

export const ARI_NAME = 'Ari (test persona)';
export const GENERIC = { access: 'sign_in', message: 'A gift is waiting. Sign in with the wallet it was sent to.' };
export const SHARE_TEXT = 'A gift is waiting for you on NovaGift. Open the link and sign in with the wallet it was sent to.';
const CREATED_TIMEOUT = 150_000;

export interface Person {
  name: string;
  keys: Keypair;
  context: BrowserContext;
  page: Page;
  /** Every API request this person's browser made, as "METHOD /path", in order. */
  calls: string[];
  /** The body of every answer of the bound-gift routes this browser received. */
  giftAnswers: string[];
  /** Resolves once every answer received so far is in giftAnswers. */
  answersRead: () => Promise<void>;
}

/** Records what a browser asks the API, and what the bound-gift routes answer it. Attach before the first navigation. */
function watch(context: BrowserContext): Pick<Person, 'calls' | 'giftAnswers' | 'answersRead'> {
  const calls: string[] = [];
  const giftAnswers: string[] = [];
  const reads: Array<Promise<void>> = [];
  context.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/') || pathname.startsWith('/auth/')) calls.push(`${request.method()} ${pathname}`);
  });
  context.on('response', (response) => {
    if (!new URL(response.url()).pathname.startsWith('/api/bound-gifts/')) return;
    reads.push(response.text().then((body) => void giftAnswers.push(body), () => {}));
  });
  return { calls, giftAnswers, answersRead: async () => void (await Promise.all(reads)) };
}

/** Like every first visit: the privacy banner is answered with "Necessary Only" whenever it is in the way. */
export async function tab(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await answerPrivacyNotice(page);
  return page;
}

/** The keys a person signs with: a new wallet on the simulator only; anywhere else the caller has to hand them over. */
function keysOf(rig: Rig, name: string, keys: Keypair | undefined): Keypair {
  if (rig.mode !== 'sim' && !keys) throw new Error(`${name}: sim mode only without keys of the caller's own; no wallet is made on Testnet`);
  return keys ?? Keypair.random();
}

/** A person at a desktop browser whose dev wallet holds their key and connects, and signs in, by itself. */
export async function openPerson(browser: Browser, rig: Rig, name: string, handedOver?: Keypair, { funded = false } = {}): Promise<Person> {
  if (rig.mode !== 'sim' && funded) throw new Error(`${name}: sim mode only with funded; no wallet is funded on Testnet`);
  const keys = keysOf(rig, name, handedOver);
  if (funded) await friendbot(rig, keys.publicKey());
  const { context, page } = await hostBrowser(browser, rig, keys);
  return { name, keys, context, page, ...watch(context) };
}

/**
 * A browser that is signed out: the dev wallet stays disconnected in its first tab until "Sign in" is pressed there.
 * With `keys`, pressing it connects that person's wallet; without, nobody ever signs in. `options` picks the device.
 */
export async function openSignedOut(browser: Browser, rig: Rig, name: string, keys?: Keypair, options: Parameters<Browser['newContext']>[0] = {}): Promise<Person> {
  const own = keysOf(rig, name, keys);
  const context = await browser.newContext({ baseURL: rig.web, ...options, serviceWorkers: 'block' });
  await guardLedger(context, rig, keys);
  await context.addInitScript((secret) => {
    if (secret) localStorage.setItem('novagift_dev_wallet_secret', secret);
    // Once for this browser: a later reload must not sign the person out again.
    if (!localStorage.getItem('rehearsal.signedOutOnce')) {
      sessionStorage.setItem('novagift:dev-wallet-disconnected', '1');
      localStorage.setItem('rehearsal.signedOutOnce', '1');
    }
  }, keys?.secret() ?? '');
  const watched = watch(context);
  return { name, keys: own, context, page: await tab(context), ...watched };
}

export interface SentGift {
  projectId: string;
  /** The link Jules shares: <web>/gift/<locator>. */
  link: string;
  locator: string;
  note: string;
  /** In whole XLM; the gifts of bound-gift.spec.ts are all of 3. */
  amount?: string;
}

const amountOf = (gift: Pick<SentGift, 'amount'>) => gift.amount ?? '3';

/** What Jules types for a gift to a wallet, up to (not including) Send gift. */
export async function writeWalletGift(page: Page, gift: { wallet: string; recipientName: string; note: string; amount?: string }): Promise<void> {
  await page.goto('/create');
  await expect(page.getByTestId('gift-send'), 'Jules is connected').toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('gift-delivery'), 'the form offers a gift to a wallet').toBeVisible();
  await page.getByTestId('gift-delivery').selectOption('wallet');
  await page.getByTestId('gift-amount').fill(gift.amount ?? '3');
  await page.getByTestId('gift-wallet').fill(gift.wallet);
  await page.getByTestId('gift-recipient-name').fill(gift.recipientName);
  await page.getByTestId('gift-sender-name').fill(SENDER_NAME);
  await page.getByTestId('gift-note').fill(gift.note);
}

/** The link on the "Invitation created" screen, with its locator. */
export async function invitationLink(page: Page): Promise<{ link: string; locator: string }> {
  const invitation = page.getByTestId('gift-invitation');
  await expect(invitation, 'the gift is created').toBeVisible({ timeout: CREATED_TIMEOUT });
  await expect(invitation.getByRole('heading')).toHaveText('Invitation created');
  const shown = invitation.getByTestId('bound-share-link');
  await expect(shown).toHaveText(/\/gift\/[0-9a-f]{32}$/);
  const link = ((await shown.textContent()) ?? '').trim();
  return { link, locator: link.split('/').pop() ?? '' };
}

/** Jules sends one gift to a wallet the plain way: writes it, confirms the wallet once, waits for "Invitation created". */
export async function sendToWallet(jules: Person, to: { wallet: string; note: string; recipientName?: string; amount?: string }): Promise<SentGift> {
  const { page } = jules;
  await writeWalletGift(page, { wallet: to.wallet, recipientName: to.recipientName ?? MAYA_NAME, note: to.note, amount: to.amount });
  await page.getByTestId('gift-send').click();
  await expect(page.getByTestId('bound-confirm-wallet')).toHaveText(to.wallet);
  await pressToCreate(page, () => page.getByTestId('bound-confirm-send').click());
  const { link, locator } = await invitationLink(page);
  const href = (await page.getByTestId('gift-studio-link').getAttribute('href')) ?? '';
  return { projectId: href.split('/').pop() ?? '', link, locator, note: to.note, amount: to.amount };
}

/** Everything of a gift that only its recipient may see. */
export function privateTexts(gift: SentGift, maya: Keypair): string[] {
  const key = maya.publicKey();
  return [gift.note, SENDER_NAME, MAYA_NAME, key, `${key.slice(0, 4)}…${key.slice(-4)}`, `${amountOf(gift)} XLM`];
}

/** The page shows the generic sentence and nothing of the gift. */
export async function expectGenericPage(page: Page, gift: SentGift, maya: Keypair): Promise<void> {
  const generic = page.getByTestId('bound-gift-generic');
  await expect(generic).toBeVisible({ timeout: 60_000 });
  await expect(generic.getByRole('heading')).toHaveText('A gift is waiting.');
  await expect(page.getByTestId('bound-gift-waiting')).toHaveText('Sign in with the wallet it was sent to.');
  await expect(page).toHaveTitle('NovaGift');
  const text = await page.locator('body').innerText();
  for (const secret of privateTexts(gift, maya)) expect(text.includes(secret), 'nothing private is on the generic page').toBe(false);
  await expect(page.getByTestId('bound-gift-collect')).toHaveCount(0);
  await expect(page.getByTestId('claim-receipt')).toHaveCount(0);
  await expect(page.locator('.nv-stage')).toHaveCount(0);
}

/** Maya sees her gift: the design, the note, the amount, the sender, her own wallet in full, and Collect with no address field. */
export async function expectPrivateGift(page: Page, gift: SentGift, maya: Keypair): Promise<void> {
  await expect(page.getByTestId('bound-gift-collect')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.nv-stage')).toBeVisible();
  await expect(page.locator('.nv-eyebrow').first()).not.toBeEmpty();
  await expect(page.locator('.nv-message blockquote')).toHaveText(gift.note);
  await expect(page.locator('.nv-message strong')).toHaveText(new RegExp(`^\\s*${amountOf(gift)}(\\.0+)?\\s*XLM\\s*$`));
  await expect(page.getByText(`${SENDER_NAME} sent you a gift.`)).toBeVisible();
  await expect(page.getByTestId('bound-gift-expiry')).toHaveText(/Expires:/);
  await expect(page.getByTestId('bound-gift-wallet')).toHaveText(maya.publicKey());
  await expect(page.getByTestId('bound-gift-collect')).toHaveText(new RegExp(`^Collect ${amountOf(gift)} XLM$`));
  await expect(page.getByTestId('wallet-address-input')).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(page).toHaveTitle('NovaGift');
}

/** The receipt says confirmed; returns the transaction hash it shows (public). */
export async function confirmedReceipt(page: Page, timeout = 150_000): Promise<string> {
  await page.bringToFront(); // a page in the background asks more slowly or not at all
  const receipt = page.getByTestId('claim-receipt');
  await expect(receipt).toHaveAttribute('data-status', 'confirmed', { timeout });
  await expect(page.locator('.nv-reveal').getByRole('heading').first()).toHaveText('Gift received');
  await expect(page.getByTestId('bound-gift-collect')).toHaveCount(0);
  return ((await receipt.locator('p.font-mono').first().textContent()) ?? '').trim();
}

/** How many times this browser asked for something, by "METHOD /path-ending". */
export const count = (person: Person, method: string, ending: string) => person.calls.filter((call) => call.startsWith(`${method} `) && call.endsWith(ending)).length;

// --- The hand-over from the run with the feature on to the run with it off ---------------------

export interface HandOver {
  jules: string;
  maya: string;
  ari: string;
  /** Left uncollected for the run with the feature off: one to collect there, one to cancel there. */
  toCollect: SentGift;
  toCancel: SentGift;
}

/**
 * Kept beside the rig's own settings in .rig/ (private to this user, never committed): the simulated keys of the
 * three test personas and the two gifts left for the second run. Throwaway and sim only, and never printed.
 */
const handOverFile = () => resolve(`.rig/bound-gift-rehearsal-${process.env.RIG_PORT_OFFSET || 0}.json`);

export function writeHandOver(people: { jules: Keypair; maya: Keypair; ari: Keypair }, toCollect: SentGift, toCancel: SentGift): void {
  const file = handOverFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const content: HandOver = { jules: people.jules.secret(), maya: people.maya.secret(), ari: people.ari.secret(), toCollect, toCancel };
  writeFileSync(file, JSON.stringify(content), { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function readHandOver(): HandOver | null {
  const file = handOverFile();
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as HandOver) : null;
}

/** Why the hand-over is of no use on this rig, and what to run; null when both of its gifts are in this rig's database. */
export async function handOverProblem(rig: Rig, kept: HandOver): Promise<string | null> {
  const jules = await StudioApi.signIn(rig, Keypair.fromSecret(kept.jules));
  const found = await Promise.all([kept.toCollect, kept.toCancel].map(({ projectId }) => jules.raw('GET', `/api/qr/projects/${projectId}`)));
  if (found.every((answer) => answer.status !== 404)) return null;
  const spec = 'npx playwright test --config playwright.rehearsal.config.ts bound-gift.spec';
  return [
    `The two gifts kept for this part are not in this rig's database: ${relative('.', handOverFile())} belongs to another database (this one was reset, or never had them).`,
    'No case was run. Run both parts on one database, with no reset in between:',
    ...(process.env.RIG_PORT_OFFSET ? [`  export RIG_PORT_OFFSET=${process.env.RIG_PORT_OFFSET}`] : []),
    '  npm run rig:down; RIG_BOUND_GIFTS=1 npm run rig:up -- --tmux --no-reload',
    `  ${spec}`,
    '  npm run rig:down; npm run rig:up -- --tmux --no-reload',
    `  ${spec}`,
  ].join('\n');
}
