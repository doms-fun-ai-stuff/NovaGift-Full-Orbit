import { readFileSync } from 'node:fs';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { PrismaClient } from '@prisma/client';
import { Keypair } from '@stellar/stellar-sdk';
import { parse } from 'dotenv';
import { portOffset, rigFiles } from '../../../scripts/rig/lib/config.mjs';
import { withPrisma } from '../../../scripts/rig/lib/db.mjs';
import { tab, type Person } from './bound-gift';
import { balance, friendbot } from './ledger';
import { guardLedger } from './ledger-guard';
import type { Mail } from './mail';
import { SENDER_NAME } from './personas';
import type { Rig } from './rig';
import { countStudioReads } from './studio-reads';

/**
 * The people and steps of a gift sent to a verified username (features 04 and 06 together), for
 * tests/rig/rehearsal/username-gift.spec.ts. Sim only: each person has a browser context of their own and a
 * simulated wallet. Nothing here returns or prints a key, a session or a whole claim link, and a check for private
 * words answers with what kind of thing it found, never with the text around it.
 */

/** What the public settings say about the two switches the rig was started with. */
export async function switches(rig: Rig): Promise<{ boundGifts: boolean; verifiedNames: boolean }> {
  const settings = (await (await fetch(`${rig.web}/api/qr/settings`)).json()) as { boundGifts?: boolean; verifiedNames?: boolean };
  return { boundGifts: settings.boundGifts === true, verifiedNames: settings.verifiedNames === true };
}

/** One answer the API gave a browser. The path has every token and id cut to three characters. */
export interface Answer {
  path: string;
  status: number;
  body: string;
}
export interface Guest {
  context: BrowserContext;
  page: Page;
  answers: Answer[];
}

/** Every answer the API gives this browser from now on, whatever its status. */
export function watchAnswers(context: BrowserContext): Answer[] {
  const answers: Answer[] = [];
  context.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (!pathname.startsWith('/api/')) return;
    const path = pathname.replace(/[^/]{16,}/g, (part) => `${part.slice(0, 3)}…`);
    void response.text().then((body) => answers.push({ path, status: response.status(), body })).catch(() => {});
  });
  return answers;
}

/** A browser nobody signs in on: a guest who opens a link from their mail. */
export async function openGuest(browser: Browser, rig: Rig): Promise<Guest> {
  const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 1280, height: 900 }, timezoneId: 'UTC', serviceWorkers: 'block' });
  await guardLedger(context, rig);
  const answers = watchAnswers(context);
  return { context, page: await tab(context), answers };
}

/**
 * A funded person whose browser can later be given another wallet: the dev wallet's key is planted only when none is
 * there, so a key a test puts in its place survives reloads.
 */
export async function openShared(browser: Browser, rig: Rig, name: string, keys = Keypair.random()): Promise<Person> {
  if ((await balance(rig, keys.publicKey())) === null) await friendbot(rig, keys.publicKey());
  const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 960 }, timezoneId: 'UTC', serviceWorkers: 'block' });
  await guardLedger(context, rig, keys);
  await context.addInitScript((secret) => {
    if (!localStorage.getItem('novagift_dev_wallet_secret')) localStorage.setItem('novagift_dev_wallet_secret', secret);
  }, keys.secret());
  countStudioReads(context);
  const calls: string[] = [];
  context.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/') || pathname.startsWith('/auth/')) calls.push(`${request.method()} ${pathname}`);
  });
  return { name, keys, context, page: await tab(context), calls, giftAnswers: [], answersRead: async () => {} };
}

/** The wallet and the checked status in the session this page would use, or null. The token stays in the page. */
export const sessionOf = (page: Page) =>
  page.evaluate(() => {
    try {
      const payload = localStorage.getItem('auth_token')!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const { sub, accountStatus } = JSON.parse(atob(payload)) as { sub?: string; accountStatus?: string };
      return { wallet: sub ?? '', accountStatus: accountStatus ?? '' };
    } catch {
      return null;
    }
  });

/** This page is signed in as this wallet, and the server has checked the wallet on the ledger (it does so only while usernames are on). */
export const expectSignedIn = (page: Page, keys: Keypair, accountStatus = 'active') =>
  expect.poll(() => sessionOf(page), { message: 'signed in', timeout: 60_000 }).toEqual({ wallet: keys.publicKey(), accountStatus });

/** The simulated ledger lists a second signer on this wallet from now on: the weight of its own key, of the other, and the medium threshold. */
export async function addSigner(rig: Rig, wallet: string, { own, other, medium }: { own: number; other: number; medium: number }): Promise<void> {
  const signers = [{ key: wallet, weight: own }, { key: Keypair.random().publicKey(), weight: other }];
  const res = await fetch(`${rig.horizon}/__sim/signers`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ account: wallet, signers, thresholds: { med_threshold: medium } }),
  });
  expect(res.status, 'the simulator takes the signers').toBe(200);
}

/** Settings, signed in. When the server could not check the wallet at sign-in, the page says so and is asked again, as it advises. */
export async function openNameSettings(person: Person): Promise<void> {
  const { page } = person;
  await page.goto('/settings');
  await expect(page.getByTestId('name-panel'), `${person.name} sees the username panel in Settings`).toBeVisible({ timeout: 60_000 });
  const again = page.getByRole('button', { name: 'Check wallet again' });
  await expect(async () => {
    if ((await sessionOf(page))?.accountStatus === 'active') return;
    if (await again.isVisible()) await again.click();
    expect((await sessionOf(page))?.accountStatus).toBe('active');
  }).toPass({ timeout: 60_000 });
}

/** The person reserves a username in Settings, the way the page asks for it. It starts out of sight. */
export async function reserveUsername(person: Person, username: string): Promise<void> {
  const { page } = person;
  await openNameSettings(person);
  await page.getByTestId('name-input').fill(username);
  await page.getByTestId('name-confirm').check();
  await page.getByTestId('name-reserve').click();
  await expect(page.getByTestId('your-name')).toHaveText(username, { timeout: 30_000 });
  await expect(page.getByTestId('name-lookup-switch')).not.toBeChecked();
}

/** Being found, on or off, with the switch in Settings. Returns once the page has the server's answer. */
export async function setFound(person: Person, on: boolean): Promise<void> {
  const { page } = person;
  await openNameSettings(person);
  const control = page.getByTestId('name-lookup-switch');
  await expect(control, `${person.name} has a username`).toBeVisible({ timeout: 30_000 });
  if ((await control.isChecked()) !== on) await control.click();
  await expect(page.getByText(`Full name lookup ${on ? 'on' : 'off'}`, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(control).toBeChecked({ checked: on });
}

/** What a sender types for a gift to a username on the front page, up to (not including) the lookup. */
export async function writeUsernameGift(sender: Person, gift: { typed: string; recipientName: string; note: string; amount?: string }): Promise<void> {
  const { page } = sender;
  await page.goto('/create');
  await expect(page.getByTestId('gift-send'), 'the sender is connected and has no gift under way').toBeVisible({ timeout: 60_000 });
  await expectSignedIn(page, sender.keys);
  await page.getByTestId('gift-delivery').selectOption('wallet');
  await page.getByTestId('gift-use-username').click();
  await page.getByTestId('gift-username').fill(gift.typed);
  await page.getByTestId('gift-amount').fill(gift.amount ?? '3');
  await page.getByTestId('gift-recipient-name').fill(gift.recipientName);
  await page.getByTestId('gift-sender-name').fill(SENDER_NAME);
  await page.getByTestId('gift-note').fill(gift.note);
}

/** The found username as the sender must see it before anything else: the stored spelling, the network, the whole address. */
export async function expectFound(page: Page, rig: Rig, username: string, wallet: string): Promise<void> {
  const network = rig.mode === 'sim' ? 'Local simulation' : 'Stellar Testnet';
  await expect(page.getByTestId('name-confirmation').locator('dd')).toHaveText([username, network, wallet], { timeout: 30_000 });
}

export interface Held {
  /** Settles when the request has reached the test and waits. */
  arrived: Promise<void>;
  release: () => void;
}

/** Holds the page's next request to this URL before it leaves for the server, until released. */
export async function holdNext(page: Page, url: string): Promise<Held> {
  let arrive = () => {};
  let release = () => {};
  const arrived = new Promise<void>((done) => (arrive = done));
  const released = new Promise<void>((done) => (release = done));
  await page.route(
    url,
    async (route) => {
      arrive();
      await released;
      await route.continue().catch(() => {}); // the page may have gone meanwhile
    },
    { times: 1 },
  );
  return { arrived, release };
}

/** The server gets the page's next request to this URL and acts on it; its answer waits until released (or is lost with the page). */
export async function holdNextAnswer(page: Page, url: string): Promise<Held> {
  let arrive = () => {};
  let release = () => {};
  const arrived = new Promise<void>((done) => (arrive = done));
  const released = new Promise<void>((done) => (release = done));
  await page.route(
    url,
    async (route) => {
      const response = await route.fetch();
      arrive();
      await released;
      await route.fulfill({ response }).catch(() => {}); // the page may have gone meanwhile
    },
    { times: 1 },
  );
  return { arrived, release };
}

export interface HeldSend {
  /** Settles when the page has pressed Send and its request is on its way. */
  arrived: Promise<void>;
  /** Lets that request reach the server, whether the page still exists or not, and returns the server's answer. */
  deliver: () => Promise<{ status: number; sent: unknown }>;
}

/** The page's next send stays on its way, outlives the page, and reaches the server, unchanged, only when it is delivered. */
export async function holdSend(page: Page, rig: Rig): Promise<HeldSend> {
  let arrive = () => {};
  const arrived = new Promise<void>((done) => (arrive = done));
  let onItsWay: { path: string; headers: Record<string, string>; body: string } | undefined;
  await page.route(
    '**/api/qr/projects/*/standard/send',
    async (route) => {
      const request = route.request();
      const { authorization, 'content-type': type } = await request.allHeaders();
      onItsWay = { path: new URL(request.url()).pathname, headers: { authorization, 'content-type': type }, body: request.postData() ?? '' };
      arrive(); // and no answer: the page waits until it goes away
    },
    { times: 1 },
  );
  return {
    arrived,
    deliver: async () => {
      if (!onItsWay) throw new Error('no send is on its way');
      const { path, headers, body } = onItsWay;
      const res = await fetch(`${rig.web}${path}`, { method: 'POST', headers, body });
      return { status: res.status, sent: ((await res.json()) as { sent?: unknown }).sent };
    },
  };
}

/**
 * Runs a step while the project's ledger row is locked in the rig's database, so every send of it waits at the server's
 * own lock. The step is told when that many sessions wait there. The server gives such a wait up after 5 seconds, so
 * nothing slow (a page load, a sign-in) belongs inside.
 */
export async function whileSendsWait(projectId: string, step: (waiting: (sessions: number) => Promise<void>) => Promise<void>): Promise<void> {
  const url = parse(readFileSync(rigFiles('sim', portOffset()).env)).DATABASE_URL;
  await withPrisma(url, (db: PrismaClient) =>
    db.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<unknown[]>`SELECT "id" FROM "QrEvent" WHERE "projectId" = ${projectId} FOR UPDATE`;
        expect(locked, 'the project has one ledger row').toHaveLength(1);
        await step((sessions) =>
          expect
            .poll(async () => (await tx.$queryRaw<{ n: number }[]>`SELECT count(DISTINCT pid)::int AS n FROM pg_locks WHERE NOT granted`)[0].n, {
              message: 'sends waiting at the lock', timeout: 4_000, intervals: [50],
            })
            .toBe(sessions),
        );
      },
      { maxWait: 10_000, timeout: 20_000 },
    ),
  );
}

/** Someone who must not be named to another person: the words a sender may know them by, and their wallet. */
export interface Unnamed {
  names: string[];
  wallet?: string;
}

/**
 * What a text says about this person, as the kind of thing found, or null. The wallet counts whole, as its first or
 * last four characters standing alone (the way the app shortens it, whatever stands between them), and as any six
 * characters of it in a row (a wallet has 51 such runs, of a thousand million possible ones: no page has one by chance).
 */
export function traceOf(text: string, who: Unnamed): string | null {
  const plain = text.replace(/&hellip;|&#8230;/gi, '…');
  const lower = plain.toLowerCase();
  const named = who.names.findIndex((name) => lower.includes(name.toLowerCase()));
  if (named >= 0) return `their name (number ${named + 1} of those it looked for)`;
  const { wallet } = who;
  if (!wallet) return null;
  if ([wallet.slice(0, 4), wallet.slice(-4)].some((part) => new RegExp(`(^|[^A-Za-z0-9])${part}([^A-Za-z0-9]|$)`).test(plain))) return 'their shortened wallet';
  for (let i = 0; i + 6 <= wallet.length; i += 1) if (plain.includes(wallet.slice(i, i + 6))) return `six characters of their wallet, from number ${i + 1}`;
  return null;
}

/** The whole stored message: subject and both bodies. Stays in the test, never in a report. */
export async function wholeMail(rig: Rig, mail: Mail): Promise<{ subject: string; html: string; text: string; all: string }> {
  const res = await fetch(`${rig.mailSink}/api/messages/${mail.id}`);
  if (!res.ok) throw new Error(`mail sink answered HTTP ${res.status}`);
  const { subject = '', html = '', text = '' } = (await res.json()) as { subject?: string; html?: string; text?: string };
  return { subject, html, text, all: [subject, html, text].join('\n') };
}

/** Everything a page holds that a person could see or hear: its markup with every attribute, its title, and what its fields contain. */
export async function wholePage(page: Page): Promise<string> {
  const fields = await page.evaluate(() => [...document.querySelectorAll('input, textarea')].map((field) => (field as HTMLInputElement).value));
  return [await page.content(), await page.title(), ...fields].join('\n');
}

// --- Studio: the project page and its Add recipients dialog ------------------------------------

/** Adds one recipient by wallet in the open project: the username is looked up, or the address typed; then the review, then Add. */
export async function addWalletRecipient(page: Page, rig: Rig, to: { username?: { typed: string; stored: string }; wallet: string; typedName: string; amount?: string }): Promise<void> {
  const dialog = page.getByRole('dialog');
  if (!(await dialog.isVisible())) await page.getByTestId('add-recipients').click();
  await page.getByTestId('recipients-mode-wallet').click();
  if (to.username) {
    await page.getByTestId('gift-use-username').click();
    await expect(page.getByTestId('wallet-recipient-review'), 'nothing to review before the username is found').toBeDisabled();
    await page.getByTestId('gift-username').fill(to.username.typed);
    await page.getByTestId('gift-lookup').dblclick();
    await expectFound(page, rig, to.username.stored, to.wallet);
  } else {
    await page.getByTestId('wallet-recipient-address').fill(to.wallet);
  }
  await page.getByTestId('wallet-recipient-name').fill(to.typedName);
  await page.getByTestId('wallet-recipient-amount').fill(to.amount ?? '3');
  await page.getByTestId('wallet-recipient-review').click();
  const confirm = page.getByTestId('bound-confirm');
  await expect(confirm.getByTestId('bound-confirm-wallet')).toHaveText(to.wallet);
  await expect(confirm.getByTestId('bound-confirm-name')).toHaveText(to.typedName);
  if (to.username) await expect(confirm.getByTestId('bound-confirm-verified-name')).toHaveText(to.username.stored);
  else await expect(confirm.getByTestId('bound-confirm-verified-name')).toHaveCount(0);
  await confirm.getByTestId('bound-confirm-send').dblclick();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
}

/** Adds one recipient by email, by hand, in the open project. */
export async function addEmailRecipient(page: Page, to: { name: string; email: string; amount?: string }): Promise<void> {
  const dialog = page.getByRole('dialog');
  if (!(await dialog.isVisible())) await page.getByTestId('add-recipients').click();
  await page.getByTestId('recipients-mode-manual').click();
  await page.getByTestId('manual-name').fill(to.name);
  await page.getByTestId('manual-email').fill(to.email);
  await page.getByTestId('manual-amount').fill(to.amount ?? '3');
  await page.getByTestId('manual-add').click();
  await page.getByTestId('recipients-submit').click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
}

/** Writes the gift's words, prepares the funding and pays it once from the sender's wallet (a double press, as a hurried person does). */
export async function payInStudio(page: Page, words: { note: string; senderName: string }): Promise<void> {
  await page.getByTestId('standard-note').fill(words.note);
  await page.getByTestId('standard-sender-name').fill(words.senderName);
  await page.getByTestId('standard-prepare-funding').click();
  await expect(page.getByTestId('funding-status')).toHaveText(/Not funded/, { timeout: 30_000 });
  await page.getByTestId('fund-with-wallet').dblclick();
  await expect(page.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 120_000 });
}

// --- One browser, two wallets -----------------------------------------------------------------

/** A word that belongs to one wallet alone, with a label that may be reported in its place. */
export interface OwnWord {
  owner: string;
  label: string;
  word: string;
}
export interface Sighting {
  label: string;
  owner: string;
  /** Who the header and the stored session belonged to at that moment, as first and last four characters, or "none". */
  header: string;
  session: string;
  path: string;
}
const shortKey = (publicKey: string) => publicKey.slice(0, 4) + publicKey.slice(-4);

/** Runs in the page before its scripts: at every change and every frame, which of the words are in its text or its fields. */
function watchWords(words: OwnWord[]) {
  const told = new Set<string>();
  const look = () => {
    const fields = [...document.querySelectorAll('input, textarea')].map((field) => (field as HTMLInputElement).value);
    const text = [document.body?.textContent ?? '', document.title, ...fields].join('\n');
    const found = words.filter(({ word }) => text.includes(word));
    if (!found.length) return;
    const shown = /Disconnect (G\S{3})\.\.\.(\S{4})/.exec(document.querySelector('.nova-wallet-tip')?.textContent ?? '');
    let session = 'none';
    try {
      const payload = localStorage.getItem('auth_token')?.split('.')[1];
      const sub = payload && (JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string }).sub;
      if (sub) session = sub.slice(0, 4) + sub.slice(-4);
    } catch {
      session = 'unreadable';
    }
    for (const { owner, label } of found) {
      const seen = { owner, label, header: shown ? shown[1] + shown[2] : 'none', session, path: location.pathname };
      const line = JSON.stringify(seen);
      if (told.has(line)) continue;
      told.add(line);
      void (window as unknown as { __word: (line: string) => Promise<void> }).__word(line);
    }
  };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['value'] });
  const frame = () => {
    look();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** Watches every page of this browser from its next navigation on. The returned list grows as words are seen. */
export async function watchWordsOf(context: BrowserContext, words: OwnWord[]): Promise<Sighting[]> {
  const sightings: Sighting[] = [];
  await context.exposeBinding('__word', (_source, line: string) => {
    sightings.push(JSON.parse(line) as Sighting);
  });
  await context.addInitScript(watchWords, words);
  return sightings;
}

/** Sightings of one wallet's word while the page belonged to another wallet, or to nobody: there must be none. */
export const misplaced = (sightings: Sighting[], keys: Keypair) =>
  sightings.filter((s) => {
    const own = shortKey(keys.publicKey());
    const elsewhere = [s.header, s.session].some((who) => who !== own && who !== 'none');
    return s.owner === keys.publicKey() && (elsewhere || (s.header === 'none' && s.session === 'none'));
  });

/** The header's Disconnect, another person's key, the header's Connect; ends once that person is signed in. */
export async function switchWallet(page: Page, to: Keypair): Promise<void> {
  await page.getByRole('button', { name: 'Disconnect wallet' }).click();
  const connect = page.getByRole('button', { name: 'Connect wallet', exact: true });
  await expect(connect).toBeVisible();
  await page.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), to.secret());
  await connect.click();
  await expectSignedIn(page, to);
}
