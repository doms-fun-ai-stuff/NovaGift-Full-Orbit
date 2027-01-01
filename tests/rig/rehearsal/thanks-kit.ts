import { mkdirSync } from 'node:fs';
import { expect, type Browser, type BrowserContext, type Page, type Request, type Route } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from '../support/api';
import { RECEIPT_TIMEOUT, confirmedOnPage, guestBrowser, hostBrowser } from '../support/browser';
import { pressToCreate } from '../support/creations';
import { friendbot } from '../support/ledger';
import { guardLedger } from '../support/ledger-guard';
import { waitForOneMail } from '../support/mail';
import { gotoClaim } from '../support/rehearsal-kit';
import type { Rig } from '../support/rig';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

/**
 * Helpers for the thank-you probes (tests/rig/rehearsal/thanks-*.spec.ts). Sim only.
 * A gift is always made the way a person makes it: at the front door, in a browser.
 * Claim links and credentials stay in memory; nothing here prints one.
 */

export { RECEIPT_TIMEOUT };
export const SENT_TIMEOUT = 120_000;
const SHOTS = 'test-results/thanks-shots';

export interface Sender {
  key: Keypair;
  context: BrowserContext;
  page: Page;
  api: StudioApi;
}

export interface Gift {
  projectId: string;
  /** The emailed claim link (secret: never printed). */
  link: string;
  email: string;
  amount: string;
  senderName: string;
}

/** A funded sender with the dev wallet planted, and the same wallet's API session for cross-checks. */
export async function newSender(browser: Browser, rig: Rig): Promise<Sender> {
  const key = Keypair.random();
  await friendbot(rig, key.publicKey());
  const { context, page } = await hostBrowser(browser, rig, key);
  return { key, context, page, api: await StudioApi.signIn(rig, key) };
}

/** The front door with the sender's wallet connected. */
export async function openFrontDoor(page: Page) {
  await page.goto('/create');
  const connect = page.getByTestId('gift-connect');
  const send = page.getByTestId('gift-send');
  const another = page.getByRole('button', { name: 'Send another gift' });
  await expect(connect.or(send).or(another)).toBeVisible();
  if (await another.isVisible()) await another.click();
  if (await connect.isVisible()) await connect.click();
  await expect(send).toBeVisible();
}

export async function fillGift(page: Page, gift: { amount: string; email: string; senderName: string; note?: string }) {
  await page.getByTestId('gift-amount').fill(gift.amount);
  await page.getByTestId('gift-email').fill(gift.email);
  await page.getByTestId('gift-sender-name').fill(gift.senderName);
  await page.getByTestId('gift-note').fill(gift.note ?? '');
}

let serial = 0;
/** A recipient address no other run uses. */
export const inbox = (who: string) => `${who}+${Date.now().toString(36)}${(serial += 1)}@inbox.test`;

/** Sends one gift at the front door and reads its link from the captured email. */
export async function sendGift(sender: Sender, rig: Rig, gift: { amount?: string; email?: string; senderName?: string; note?: string } = {}): Promise<Gift> {
  const full = { amount: gift.amount ?? '3', email: gift.email ?? inbox('friend'), senderName: gift.senderName ?? 'Jules', note: gift.note ?? 'For the garden.' };
  const since = new Date();
  await openFrontDoor(sender.page);
  await fillGift(sender.page, full);
  await pressToCreate(sender.page, () => sender.page.getByTestId('gift-send').click());
  await expect(sender.page.getByTestId('gift-sent')).toBeVisible({ timeout: SENT_TIMEOUT });
  const href = (await sender.page.getByTestId('gift-studio-link').getAttribute('href')) ?? '';
  const mail = await waitForOneMail(rig, { to: full.email, since });
  const link = mail.links.find((l) => l.includes('/claim-pass/')) ?? '';
  expect(link !== '', 'the email carries the gift link').toBe(true);
  return { projectId: href.split('/').pop() ?? '', link, email: full.email, amount: full.amount, senderName: full.senderName };
}

export const tokenOf = (link: string) => new URL(link).pathname.split('/').pop()!;

/** A recipient's browser (a phone by default, as in the judged journey). */
export const recipientBrowser = (browser: Browser, rig: Rig, phone = true) => guestBrowser(browser, rig, phone);

/** Opens the emailed link and claims to `wallet`; waits for the receipt to say confirmed. */
export async function claimGift(page: Page, gift: Gift, wallet = Keypair.random().publicKey()): Promise<string> {
  await gotoClaim(page, gift.link);
  await page.getByTestId('wallet-address-input').fill(wallet);
  await page.getByTestId('claim-confirm').click();
  await confirmedOnPage(page);
  return wallet;
}

export interface ThanksCall {
  method: string;
  kind: 'gift' | 'open';
  status: number | null;
  body: string | null;
  /** The Authorization scheme only (GiftReply, Bearer, ClaimPass, none): never the value. */
  scheme: string;
  /** True when the URL carried a query string (a recipient call never should). */
  query: boolean;
}

/**
 * Which requests of a page named the page they came from (a Referer header), as the browser really sent them
 * (review T5). The gift page's address is the gift's credential, so a recipient's thank-you request must carry
 * none; `others` are the page's other same-origin API requests, as the control that the header is visible here.
 */
export function watchReferrers(page: Page): { thanks: Array<{ method: string; sent: boolean }>; others: boolean[]; settled: () => Promise<void> } {
  const seen = { thanks: [] as Array<{ method: string; sent: boolean }>, others: [] as boolean[], settled: async () => void (await Promise.all(reads)) };
  const reads: Array<Promise<void>> = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (!path.startsWith('/api/')) return;
    reads.push(
      request.allHeaders().then(
        (headers) => {
          const sent = typeof headers.referer === 'string' && headers.referer !== '';
          if (path.startsWith('/api/thanks/')) seen.thanks.push({ method: request.method(), sent });
          else seen.others.push(sent);
        },
        () => {}, // the page went away before the request left
      ),
    );
  });
  return seen;
}

/** Every thank-you request a page makes (method, path with the id cut, status when answered, how it was authorised). */
export function watchThanks(page: Page): ThanksCall[] {
  const seen: Array<ThanksCall & { request: Request }> = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/thanks/')) return;
    const scheme = (request.headers().authorization ?? '').split(' ')[0] || 'none';
    seen.push({ method: request.method(), kind: url.pathname.includes('/gifts/') ? 'gift' : 'open', status: null, body: request.postData(), scheme, query: url.search !== '', request });
  });
  page.on('response', (response) => {
    const entry = seen.find((s) => s.request === response.request());
    if (entry) entry.status = response.status();
  });
  return seen;
}

const REPLY_KEY = /^[0-9a-f]{64}$/;

/**
 * What a browser keeps for the reply key (contract revision 2, section 3), without the key itself:
 * the storage names that hold a key, whether a key is anywhere in sessionStorage or the address
 * bar, and whether the email credential (the link's token) appears in any storage name or value.
 */
export async function replyKeyFootprint(page: Page, token: string) {
  return page.evaluate(
    ([pattern, credential]) => {
      const isKey = (value: string | null) => new RegExp(pattern).test(value ?? '');
      const local = Object.keys(localStorage);
      const session = Object.keys(sessionStorage);
      const everything = JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
      const key = local.map((name) => localStorage.getItem(name)).find(isKey) ?? '';
      return {
        keyNames: local.filter((name) => isKey(localStorage.getItem(name))).map((name) => name.replace(/[0-9a-f]{64}/, '<digest>')),
        keyInSessionStorage: session.some((name) => isKey(sessionStorage.getItem(name))),
        keyInAddress: key !== '' && location.href.includes(key),
        credentialStored: everything.includes(credential),
      };
    },
    [REPLY_KEY.source, token] as const,
  );
}

/** The reply key a browser holds, for a direct request the page itself would never make. Kept in memory; never printed. */
export async function replyKeyOf(page: Page): Promise<string> {
  const key = await page.evaluate((pattern) => Object.keys(localStorage).map((name) => localStorage.getItem(name) ?? '').find((value) => new RegExp(pattern).test(value)) ?? '', REPLY_KEY.source);
  expect(key !== '', 'this browser holds a reply key (needs the revision 2 server)').toBe(true);
  return key;
}

/** A thank-you request made directly, with whatever Authorization the caller chooses. Returns the status and error code only. */
export async function directThanks(rig: Rig, payoutId: string, authorization: string, text?: string): Promise<{ status: number; error: string | null; reply: { createdAt: string } | null; hasText: boolean }> {
  const response = await fetch(`${rig.web}/api/thanks/gifts/${encodeURIComponent(payoutId)}`, {
    method: text === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', authorization },
    body: text === undefined ? undefined : JSON.stringify({ text }),
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string; reply?: { createdAt: string; text?: string } | null };
  return { status: response.status, error: body.error ?? null, reply: body.reply ? { createdAt: body.reply.createdAt } : null, hasText: typeof body.reply?.text === 'string' };
}

/** Opens a thank-you as its owner, through the API: the words the server holds for it. */
export async function noteHeldFor(api: StudioApi, notificationId: string): Promise<string> {
  const answer = await api.raw<{ text: string }>('POST', `/api/thanks/notifications/${encodeURIComponent(notificationId)}/open`, {});
  expect(answer.status).toBe(200);
  return answer.body.text;
}

/** The bell button in the header (its accessible name carries the unread count, or "signed out"). */
export const bell = (page: Page) => page.locator('button[aria-label^="Notifications, "]');

/** The open notifications panel (portaled to the body). */
export const bellPanel = (page: Page) => page.locator('div.max-h-80', { has: page.getByRole('heading', { name: 'Notifications' }) });

/** Opens the bell's panel unless it is already open (the bell button is a toggle). */
export async function openBell(page: Page) {
  if (!(await bellPanel(page).isVisible())) await bell(page).click();
  await expect(bellPanel(page)).toBeVisible();
}

export async function bellUnread(page: Page): Promise<number> {
  const name = (await bell(page).getAttribute('aria-label')) ?? '';
  return Number(/(\d+) unread/.exec(name)?.[1] ?? NaN);
}

export interface Notice {
  id: string;
  type: string;
  title: string;
  message: string;
  read: boolean;
  timestamp: number;
}

/** The server's view of the same wallet's notifications (its fifty newest; no sender here has more). */
export async function notifications(api: StudioApi) {
  const answer = await api.raw<{ data: { totalUnread: number; recentNotifications: Notice[] } }>('GET', '/api/notifications?limit=50');
  expect(answer.status).toBe(200);
  return answer.body.data;
}

/** What a sender's paid gifts unlock, by the gift that crosses the threshold: ten Aura Points a gift, server/src/config/skins.ts. */
const UNLOCKED_BY: ReadonlyArray<readonly [gift: number, title: string]> = [
  [1, 'Holo Blue unlocked'],
  [3, 'Cameo unlocked'],
  [5, 'Emerald unlocked'],
  [5, 'Sunset unlocked'],
  [7, 'Starlight unlocked'],
  [10, 'Aurora unlocked'],
  [25, 'Solar Flare unlocked'],
  [50, 'Lumen Beam unlocked'],
  [100, 'Obsidian Gold unlocked'],
];
/** The unlock alerts that stand beside the thank-yous of a sender with this many paid gifts. */
export const unlocksAfter = (paidGifts: number) => UNLOCKED_BY.filter(([gift]) => gift <= paidGifts).map(([, title]) => title);

type Seen = 'read' | 'unread';
export const seenOf = ({ read }: { read: boolean }): Seen => (read ? 'read' : 'unread');
/**
 * The whole bell of a sender, as the server holds it. Thank-yous are compared by their kind: exactly these, newest first,
 * each read or unread as given. Every other row must be the alert of a design that this many paid gifts unlock, one for
 * each and unread, so a missing unlock and a thank-you too many are two failures and never one right total.
 * Gives the thank-yous back, newest first.
 */
export async function expectBell(api: StudioApi, { paidGifts, thanks }: { paidGifts: number; thanks: Seen[] }): Promise<Notice[]> {
  const { totalUnread, recentNotifications } = await notifications(api);
  const isThanks = (n: Notice) => n.type === 'thank_you';
  const thankYous = recentNotifications.filter(isThanks);
  const others = recentNotifications.filter((n) => !isThanks(n)).map((n) => [n.type, n.title, seenOf(n)].join(' · '));
  const unlocks = unlocksAfter(paidGifts);
  expect({ thanks: thankYous.map((n) => [n.title, n.message, seenOf(n)]), others: others.sort(), totalUnread }).toEqual({
    thanks: thanks.map((seen) => ['Thank-you', 'You received a thank-you', seen]),
    others: unlocks.map((title) => `system · ${title} · unread`).sort(),
    totalUnread: thanks.filter((seen) => seen === 'unread').length + unlocks.length,
  });
  return thankYous;
}

/** The rows of the open bell in their order, as a person reads them: "Thank-you, unread", "Holo Blue unlocked". */
export const bellRows = (page: Page) =>
  page.getByTestId('bell-item').evaluateAll((rows) =>
    rows.map((row) => {
      const title = row.querySelector('b')?.textContent?.trim() ?? '';
      const unread = [...row.querySelectorAll('.sr-only')].some((words) => words.textContent?.trim() === 'unread');
      return unread ? `${title}, unread` : title;
    }),
  );
/** One of the thank-yous in the open bell, by its place among them (0 is the newest), whatever else is listed there. */
export const thankYouRow = (page: Page, nth = 0) => bellPanel(page).getByTestId('bell-item').filter({ hasText: 'You received a thank-you' }).nth(nth);

/** A screenshot for the tester's own eyes (kept in the working copy, never quoted). Claim pages do not print their link. */
export async function shot(page: Page, name: string, fullPage = true) {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage }).catch(() => {});
}

/** n code points: a mix of letters, an emoji with a ZWJ sequence, and a combining mark. */
export function noteOf(points: number): string {
  const seed = Array.from('Thank you 💙 so much 👩‍👩‍👧 café é — ');
  const out: string[] = [];
  while (out.length < points) out.push(seed[out.length % seed.length]);
  // Never end or start on a space (the note is trimmed before counting).
  if (out[out.length - 1] === ' ') out[out.length - 1] = '!';
  return out.join('');
}

/**
 * Setup only, for probes of the sender's side: the recipient claims and replies through the same
 * API calls their page makes (the page itself is driven in thanks-exchange and thanks-recipient-people).
 * Revision 2: the reply is authorised by the key the redeem answer carries, so this needs the
 * revision 2 server; the key stays in this function.
 */
export async function claimAndThank(rig: Rig, gift: Gift, text: string): Promise<void> {
  const token = tokenOf(gift.link);
  const json = { 'content-type': 'application/json' };
  const redeem = await fetch(`${rig.web}/api/qr/passes/${token}/redeem`, { method: 'POST', headers: json, body: JSON.stringify({ wallet: Keypair.random().publicKey() }) });
  expect(redeem.status, 'setup: the gift was claimed').toBe(200);
  const replyKey = String(((await redeem.json()) as { replyKey?: unknown }).replyKey ?? '');
  expect(REPLY_KEY.test(replyKey), 'setup: the redeem answer carries a reply key (needs the revision 2 server)').toBe(true);
  let payoutId = '';
  await expect
    .poll(async () => {
      const pass = (await (await fetch(`${rig.web}/api/qr/passes/${token}`)).json()) as { payout?: { id: string; status: string } | null };
      payoutId = pass.payout?.id ?? '';
      return pass.payout?.status;
    }, { timeout: RECEIPT_TIMEOUT, message: 'setup: the payout was confirmed' })
    .toBe('confirmed');
  const reply = await fetch(`${rig.web}/api/thanks/gifts/${encodeURIComponent(payoutId)}`, { method: 'POST', headers: { ...json, authorization: `GiftReply ${replyKey}` }, body: JSON.stringify({ text }) });
  expect(reply.status, 'setup: the thank-you was saved').toBe(200);
}

/**
 * A sender's browser whose dev wallet can be switched: the key is planted only when none is there,
 * so a test can put another key in place and connect again, as a second person at the same screen.
 */
export async function switchableSender(browser: Browser, rig: Rig, options: Parameters<Browser['newContext']>[0] = {}): Promise<Sender> {
  const key = Keypair.random();
  await friendbot(rig, key.publicKey());
  const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 960 }, timezoneId: 'UTC', ...options, serviceWorkers: 'block' });
  await guardLedger(context, rig, key);
  await context.addInitScript((secret) => {
    if (!localStorage.getItem('novagift_dev_wallet_secret')) localStorage.setItem('novagift_dev_wallet_secret', secret);
  }, key.secret());
  const page = await context.newPage();
  await answerPrivacyNotice(page);
  return { key, context, page, api: await StudioApi.signIn(rig, key) };
}

/** The header's wallet button: "Disconnect wallet" when connected, "Connect wallet" when not. */
export const walletButton = (page: Page, connected: boolean) => page.locator(`button[aria-label="${connected ? 'Disconnect wallet' : 'Connect wallet'}"]`);

/**
 * Keeps a page signed out until the person signs in. When only the session ends and the wallet stays connected, the
 * simulation's wallet signs in by itself at the bell's next look, about a second later (signInQuietly in
 * src/hooks/useNotifications.ts); a real wallet never does. A check of the signed-out page, and the press on "Sign in",
 * would race with that. Call this before the session ends, and the function it gives right before the press: it waits
 * until the page's own attempt was turned away (the next one is 30 seconds off) and lets the person's sign-in through.
 * One attempt asks twice, a second apart, when its first request gets no answer (src/lib/auth.ts), so both are waited for.
 * Not needed after a sign-out or a change of wallet, here or in another tab: no wallet is connected then.
 */
export async function keepSignedOut(page: Page): Promise<() => Promise<void>> {
  const signIn = '**/auth/sep10/**';
  let turnedAway = 0;
  const refuse = (route: Route) => {
    turnedAway += 1;
    return route.abort();
  };
  await page.route(signIn, refuse);
  return async () => {
    await expect.poll(() => turnedAway, { message: 'the page tried to sign in by itself and was turned away', timeout: 35_000 }).toBeGreaterThan(1);
    await page.unroute(signIn, refuse);
  };
}

/** Records, inside the page, every moment an element with this test id is in the document after `mark()` was called. */
export async function watchFor(page: Page, testId: string) {
  await page.evaluate((id) => {
    const w = window as unknown as { __seen: Record<string, number>; __armed: Record<string, boolean> };
    w.__seen = { ...(w.__seen ?? {}), [id]: 0 };
    w.__armed = { ...(w.__armed ?? {}), [id]: false };
    new MutationObserver(() => {
      if (w.__armed[id] && document.querySelector(`[data-testid="${id}"]`)) w.__seen[id] += 1;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, testId);
  return {
    arm: () => page.evaluate((id) => void ((window as unknown as { __armed: Record<string, boolean> }).__armed[id] = true), testId),
    seen: () => page.evaluate((id) => (window as unknown as { __seen: Record<string, number> }).__seen[id], testId),
  };
}
