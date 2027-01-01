import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page, type Response, type Route } from '@playwright/test';
import { Asset, Horizon, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import type { PrismaClient } from '@prisma/client';
import { parse } from 'dotenv';
import { portOffset, rigFiles } from '../../../scripts/rig/lib/config.mjs';
import { withPrisma } from '../../../scripts/rig/lib/db.mjs';
import { StudioApi, guest, type Payout } from '../support/api';
import { appStarted, guestBrowser, hostBrowser, xlmText } from '../support/browser';
import { moveClockPast, resetClock } from '../support/clock';
import { pressToCreate, takeTurns } from '../support/creations';
import { friendbot, payWithMemo, xlm } from '../support/ledger';
import { listMail, waitForOneMail } from '../support/mail';
import { loadRig, type Rig } from '../support/rig';
import { balanceOf, expectReceipt, gotoClaim, horizonRead, latestLedger, newPayment, paymentsInto, reloadClaim, watchReceipts, watchWallet, withClaimLinksRedacted, type PolledPayout } from '../support/rehearsal-kit';
import { bellRows, keepSignedOut, seenOf, unlocksAfter } from './thanks-kit';

/**
 * The complete personal exchange: a sender gives, Maya claims, Maya says thank you, the sender reads it.
 *
 * ON SCREEN: composing, the wallet payment, Maya's email link, claim, receipt, the thank-you (offer, preset, own note,
 * send, skip, done), reopening, the bell, the private note, View gift, take-back. One helper per step ("screens" below).
 * APPLICATION RECORD: counts and ledger reads beside every step, so each has what they saw and what was completed.
 * APPLICATION CALLS remain for what no screen would ever send: wrong credentials, redirects, malformed notes.
 *
 * Thank-you contract, revision 2: the reply key that the redemption answer carries once is the
 * only thing that reads or sends a thank-you, and no recipient-side answer returns a saved text. The emailed link
 * collects the gift and nothing more. R holds the cases revision 2 exists for, by direct request; F is the reminder.
 * Maya always replies on her screen, except in R, W and E7, which are about the server or only need replies waiting.
 *
 * E holds one check per screen defect that was confirmed once, M the money-map defects, W two promises of revision 2,
 * P paying from two tabs of one browser.
 * A payment is prepared and reserved by the server before the wallet is asked (the deposit reservation). So "her wallet
 * was asked" is counted as a transaction the server released to her page, and "paid" as a transaction her page
 * submitted (watchWallet in ../support/rehearsal-kit); "her wallet request is open" is a released transaction that
 * the page has not been handed yet.
 * Where one still fails it calls test.fail only after its setup has worked, right before the assertion that fails today,
 * so a broken setup is a real failure and a fix flags itself.
 *
 * Links and reply keys are used only where they belong; never recorded, asserted by value or printed.
 * Records (no links, tokens, keys, seeds or mail bodies): test-results/rehearsal/first-exchange-<run>/.
 * B, E, R, W, M1, M3 and M4 run side by side, each with its own senders and counts. P comes after them. A, C, F, M2 and D run alone: they stop every
 * payment on the rig for a moment (the simulator's fault is for the whole ledger), restart the API, move the clock, or count everything.
 * Sim only. Run: RIG_PORT_OFFSET=<offset> node scripts/rehearsal/first-exchange.mjs (it restarts the API on request).
 */

const NOTE = 'Thanks for being part of launch night.';
const SENDER = 'Jules';
const PRESET = 'You made my day 💙';
const GENERIC = 'You received a thank-you';
const LIMIT = 240;
const SENT_TIMEOUT = 120_000;
const RECEIPT_TIMEOUT = 90_000;
const BELL_TIMEOUT = 45_000; // the bell asks every 4 s, and every 30 s after a failed read
const BELL_TARGET_MS = 5_000; // the owner's target: saved to visible, while both are online
const RESTART_REQUEST = resolve('test-results/rehearsal/restart-api.request');
const RUN = process.env.FIRST_EXCHANGE_RUN ?? Date.now().toString(36);
const RECORDS = resolve(`test-results/rehearsal/first-exchange-${RUN}`);
/** True when nothing else uses the rig, so that global counts are this test's own. */
const alone = () => process.env.FIRST_EXCHANGE_ALONE === '1';

/** The line over a paid gift: in the tab that made the claim, and everywhere else (a refresh, another tab, another person). */
const RECEIVED = 'You received 3 XLM';
const NEUTRAL = 'This gift was paid: 3 XLM';
/** What stands in place of her words when the page cannot say whose words were saved. */
const UNKNOWN_WORDS = 'A thank-you is saved for this gift. This page cannot tell whether its words are the ones written here.';
const STORED_NOTHING = 'A thank-you had already been saved for this gift, so this send stored nothing.';
/** All that a browser which did not collect the gift says about a thank-you. */
const ELSEWHERE = 'A thank-you can only be sent from the browser that collected this gift.';

const credentials: string[] = []; // this process's links and reply keys, only to prove that no record holds one
const replyKeys: string[] = []; // the reply keys among them
const notes: string[] = []; // every text this process sent, only to prove that no recipient-side answer returns one
function record(name: string, value: unknown) {
  const json = `${JSON.stringify(value, null, 2)}\n`;
  if (credentials.some((c) => json.includes(c))) throw new Error('a record would hold a gift credential');
  mkdirSync(RECORDS, { recursive: true });
  writeFileSync(join(RECORDS, `${name}.json`), json);
}
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- people and gifts (browser)

/** wallet.payments: transactions the server released to her page for her wallet to sign (one before every wallet request); submissions: signed transactions her page sent to the ledger. */
interface Sender { keys: Keypair; api: StudioApi; context: BrowserContext; page: Page; wallet: { payments: number; signIns: number; submissions: number } }
interface Gift { from: Sender; name: string; inbox: string; projectId: string; link: string; token: string; distribution: string; sinceLedger: number }
/** What a recipient's browser asked for, was answered and logged: a key or a saved text belongs in none of it but the redemption. */
interface Seen { urls: string[]; answers: Array<{ redeem: boolean; body: string }>; console: string[] }
/** Maya's phone: her page, the payouts it polled, and every thank-you request it made (method and outcome only). `replyKey` only where she claimed. */
interface Phone { context: BrowserContext; page: Page; polled: PolledPayout[]; thanks: Array<{ method: string; status: number | 'lost' }>; seen: Seen; replyKey?: string }
interface Claimed extends Gift { maya: Keypair; payoutId: string; txHash: string; phone: Phone; replyKey: string }

/** A sender with funds and one browser that stays open, as a person's tab would. */
async function newSender(browser: Browser, rig: Rig): Promise<Sender> {
  const keys = Keypair.random();
  await friendbot(rig, keys.publicKey());
  const { context, page } = await hostBrowser(browser, rig, keys);
  await context.addInitScript(timeTheBell);
  const watch = watchWallet(page);
  // Read where they are used, so a copy ({ ...wallet }) holds the counts of that moment.
  const wallet = {
    get payments() {
      return watch.releasedSoFar();
    },
    signIns: 0,
    get submissions() {
      return watch.submitted();
    },
  };
  page.on('request', (req) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/auth/sep10/challenge')) wallet.signIns += 1;
  });
  return { keys, api: await StudioApi.signIn(rig, keys), context, page, wallet };
}

/** BROWSER. 3 XLM in a Blue Seal with the note, one confirmation; the link is taken from the captured email only. */
async function sendGift(rig: Rig, from: Sender, name: string): Promise<Gift> {
  const inbox = `${name}+${randomBytes(5).toString('hex')}@inbox.test`; // not the time: E and E7 send to the same name, once in the same millisecond
  const sinceLedger = await latestLedger(rig);
  const since = new Date();
  const [askedBefore, sentBefore] = [from.wallet.payments, from.wallet.submissions];
  const { page } = from;
  await page.goto('/create');
  // The same tab may still show the last gift.
  const another = page.getByRole('button', { name: 'Send another gift' });
  await expect(page.getByTestId('gift-send').or(another).first()).toBeVisible();
  if (await another.isVisible()) await another.click();
  await page.getByTestId('gift-amount').fill('3');
  await page.getByTestId('gift-email').fill(inbox);
  await page.getByTestId('gift-sender-name').fill(SENDER);
  await page.getByTestId('gift-note').fill(NOTE);
  await page.getByRole('group', { name: 'Gift type' }).getByRole('button', { name: 'Blue Seal' }).click();
  await pressToCreate(page, () => page.getByTestId('gift-send').click());
  await expect(page.getByTestId('gift-sent')).toBeVisible({ timeout: SENT_TIMEOUT });
  expect(from.wallet.payments - askedBefore, 'the wallet was asked to pay once: one transaction was released to her page').toBe(1);
  expect(from.wallet.submissions - sentBefore, 'and her page sent one payment').toBe(1);
  const projectId = ((await page.getByTestId('gift-studio-link').getAttribute('href')) ?? '').split('/').pop()!;
  const mail = await waitForOneMail(rig, { to: inbox, subject: new RegExp(`^${SENDER} sent you a gift$`), since });
  const link = mail.links.find((l) => l.includes('/claim-pass/')) ?? '';
  expect(link !== '', 'the email carries the gift link').toBe(true);
  const token = new URL(link).pathname.split('/').pop()!;
  credentials.push(token);
  const distribution = (await from.api.funding(projectId)).deposit!.destination;
  return { from, name, inbox, projectId, link, token, distribution, sinceLedger };
}

async function newPhone(browser: Browser, rig: Rig): Promise<Phone> {
  const { context, page } = await guestBrowser(browser, rig, true);
  await context.addInitScript(timeTheSend);
  return watched(context, page);
}
function watched(context: BrowserContext, page: Page): Phone {
  const thanks: Phone['thanks'] = [];
  const isThanks = (url: string) => new URL(url).pathname.startsWith('/api/thanks/');
  page.on('response', (res) => isThanks(res.url()) && thanks.push({ method: res.request().method(), status: res.status() }));
  page.on('requestfailed', (req) => isThanks(req.url()) && thanks.push({ method: req.method(), status: 'lost' }));
  const seen: Seen = { urls: [], answers: [], console: [] };
  page.on('request', (req) => seen.urls.push(req.url()));
  page.on('console', (message) => seen.console.push(message.text()));
  page.on('response', async (res) => {
    const { pathname } = new URL(res.url());
    if (!pathname.startsWith('/api/')) return;
    const body = await res.text().catch(() => '');
    seen.answers.push({ redeem: res.request().method() === 'POST' && pathname.endsWith('/redeem'), body });
  });
  return { context, page, polled: watchReceipts(page), thanks, seen };
}
/** A saved text as it would stand inside a JSON answer. */
const inJson = (text: string) => JSON.stringify(text).slice(1, -1);
/**
 * Her browser carried no reply key in an address or a console line, was given it in the redemption answer only, and never
 * got a saved text back. The link belongs in the address of its own page and requests (payout-options
 * takes it as a query value), and nowhere else. A failure names
 * the kind and the place, never the value.
 */
function expectPhoneClean({ seen, page }: Phone) {
  const places: Array<[string, string]> = [
    ...[...seen.urls, page.url()].map((u): [string, string] => [`address ${u.replace(/[0-9a-f]{64}/g, '<hex>').slice(0, 90)}`, u.replace(/\/(claim-pass|passes)\/[0-9a-f]{64}/g, '/$1/<link>').replace(/(\/api\/qr\/payout-options\?.*\b(?:pass|token)=)[0-9a-f]{64}/, '$1<link>')]),
    ...seen.console.map((c): [string, string] => [`console: ${c.replace(/[0-9a-f]{64}/g, '<hex>').slice(0, 140)}`, c]),
    ...seen.answers.filter((a) => !a.redeem).map((a): [string, string] => ['an answer other than the redemption', a.body]),
  ];
  const found = places.flatMap(([place, text]) => [
    ...(replyKeys.some((k) => text.includes(k)) ? [`a reply key in ${place}`] : []),
    ...(credentials.some((c) => !replyKeys.includes(c) && text.includes(c)) ? [`the link in ${place}`] : []),
  ]);
  expect([...new Set(found)], 'the link and the reply key are only where they belong').toEqual([]);
  expect(notes.filter((n) => seen.answers.some((a) => a.body.includes(inJson(n)))).length, 'no answer to the recipient carries a saved text').toBe(0);
}
/** The reply key in a redemption answer: present, well formed, new, and not the emailed link. */
function keyIn(body: { replyKey?: unknown }): string {
  const key = String(body.replyKey ?? '');
  expect(/^[0-9a-f]{64}$/.test(key), 'the redemption answer carries one reply key').toBe(true);
  expect(credentials.includes(key), 'the key is new, and is not the link').toBe(false);
  credentials.push(key);
  replyKeys.push(key);
  return key;
}

/** BROWSER. Maya, in a clean phone browser with nothing but the link from her email, enters her address and claims. */
async function openAndClaim(browser: Browser, rig: Rig, gift: Gift, maya: Keypair, link = gift.link): Promise<Phone> {
  const phone = await newPhone(browser, rig);
  await gotoClaim(phone.page, link);
  await expect(phone.page.locator('.nv-stage').first(), 'the Blue Seal').toHaveAttribute('data-wrap', 'wax');
  await expect(phone.page.getByText(NOTE).first()).toBeVisible();
  await expect(phone.page.getByText(`${SENDER} sent you a gift.`)).toBeVisible();
  await expect(phone.page.getByTestId('claim-amount')).toHaveText(xlmText(3));
  await phone.page.getByTestId('wallet-address-input').fill(maya.publicKey());
  const answered = phone.page.waitForResponse(isRedeem);
  await phone.page.getByTestId('claim-confirm').click();
  const answer = await answered;
  expect(answer.headers()['cache-control'], 'the one answer that holds the key is never cached').toBe('private, no-store');
  phone.replyKey = keyIn((await answer.json()) as { replyKey?: unknown });
  await expect(phone.page.getByTestId('claim-success')).toBeVisible();
  return phone;
}
const isRedeem = (res: Response) => res.request().method() === 'POST' && new URL(res.url()).pathname.endsWith('/redeem');

/** The receipt says paid, and the ledger holds exactly one 3 XLM credit for Maya with that hash. */
async function confirmPaid(rig: Rig, gift: Gift, maya: Keypair, phone: Phone): Promise<Claimed> {
  await expect(phone.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
  const paid = await newPayment(rig, maya.publicKey(), gift.distribution, [], gift.sinceLedger);
  expect([paid.type, paid.amount]).toEqual(['create_account', xlm(3)]);
  await expectReceipt(phone.page, paid.hash, phone.polled);
  expect(await balanceOf(rig, maya.publicKey())).toBe(xlm(3));
  expect(phone.replyKey !== undefined, 'this is the browser that collected the gift').toBe(true);
  return { ...gift, maya, payoutId: (await payoutOf(rig, gift))!.id, txHash: paid.hash, phone, replyKey: phone.replyKey! };
}

async function sendAndClaim(browser: Browser, rig: Rig, from: Sender, name: string): Promise<Claimed> {
  const gift = await sendGift(rig, from, name);
  const maya = Keypair.random(); // her own fresh wallet: no account until the gift creates it
  const phone = await openAndClaim(browser, rig, gift, maya);
  return confirmPaid(rig, gift, maya, phone); // her page stays open on the receipt
}

/** The payout as Maya's own page reads it. */
async function payoutOf(rig: Rig, gift: Gift) {
  const pass = await withClaimLinksRedacted(() => guest.pass(rig, gift.token));
  return (pass.body as unknown as { payout: (Payout & { id: string }) | null }).payout;
}

// ---------------------------------------------------------------- screens: one helper per step a person takes

/** Runs in Maya's page: when she pressed Send, when the button answered, and when "sent" was on screen. */
function timeTheSend() {
  const w = window as unknown as { __send: { pressed?: number; feedback?: number; sent?: number }; __labels: string[] };
  w.__send = {};
  w.__labels = [];
  document.addEventListener('click', (e) => {
    if ((e.target as Element).closest?.('[data-testid=thanks-send]')) w.__send.pressed ??= performance.now();
  }, true);
  new MutationObserver(() => {
    const label = document.querySelector('[data-testid=thanks-network]')?.textContent;
    if (label && w.__labels.at(-1) !== label) w.__labels.push(label);
    if (w.__send.pressed === undefined) return;
    if (/Sending/.test(document.querySelector('[data-testid=thanks-send]')?.textContent ?? '')) w.__send.feedback ??= performance.now();
    if (document.querySelector('[data-testid=thanks-sent]')) w.__send.sent ??= performance.now();
  }).observe(document, { subtree: true, childList: true, characterData: true });
}
/** Runs in the sender's page: every number the bell shows, with the time it appeared. */
function timeTheBell() {
  const w = window as unknown as { __bell: Array<{ at: number; unread: number }> };
  w.__bell = [];
  new MutationObserver(() => {
    const unread = Number(/(\d+) unread/.exec(document.querySelector('.nova-alerts')?.getAttribute('aria-label') ?? '')?.[1] ?? -1);
    if (unread >= 0 && w.__bell.at(-1)?.unread !== unread) w.__bell.push({ at: Date.now(), unread });
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-label'] });
}

const receiptOf = (phone: Phone) => phone.page.getByTestId('claim-receipt');
const offerOf = (phone: Phone) => phone.page.getByRole('button', { name: 'Send a thank-you' });
const sendButton = (phone: Phone) => phone.page.getByTestId('thanks-send');

/**
 * Step: Maya looks at her paid gift. She sees the amount, the network and three choices. "You received" is said only in the
 * tab that made the claim, while it stays open; `reopened` (a refresh, another tab of the browser that collected) says
 * "You collected this gift" and what happened to it.
 */
async function seesPaidGift(phone: Phone, { reopened = false } = {}) {
  await expect(phone.page.getByTestId('thanks-received')).toHaveText(reopened ? NEUTRAL : RECEIVED);
  await expect(phone.page.getByRole('heading', { name: reopened ? 'You collected this gift' : 'Gift received' })).toBeVisible();
  await expect(phone.page.getByTestId('thanks-network')).toHaveText('Local simulation');
  await seesOffer(phone);
}
async function seesOffer(phone: Phone) {
  await expect(offerOf(phone)).toBeVisible();
  for (const name of ['View receipt', 'Done']) await expect(phone.page.getByRole('button', { name })).toBeVisible();
}

/** Step: Maya presses "Send a thank-you" and picks a ready-made note, or writes her own. Nothing is sent yet. */
async function composes(phone: Phone, note: { preset: string } | { own: string }) {
  await offerOf(phone).click();
  await expect(phone.page.getByText(`Send a thank-you to ${SENDER}`)).toBeVisible();
  await expect(sendButton(phone), 'nothing is chosen for her').toBeDisabled();
  if ('preset' in note) await phone.page.getByRole('button', { name: note.preset }).click();
  else {
    await phone.page.getByRole('button', { name: 'Write my own' }).click();
    await phone.page.getByLabel('Your note', { exact: true }).fill(note.own);
  }
}

/** Step: she sees it as sent: to whom, her exact words, and no second offer. */
async function seesSent(phone: Phone, text: string, timeout = 15_000) {
  const card = phone.page.getByTestId('thanks-sent');
  await expect(card).toContainText(`Thank-you sent to ${SENDER}`, { timeout });
  expect(await phone.page.getByTestId('thanks-sent-text').textContent()).toBe(text);
  await expect(offerOf(phone)).toHaveCount(0);
  await expect(sendButton(phone)).toHaveCount(0);
}

/**
 * Step: she sees that a thank-you is sent, and when, but not her words: `why` is the sentence that stands there instead.
 * Nothing she typed may be on screen, since the page cannot say that it is what was sent.
 */
async function seesSentWithoutWords(phone: Phone, typed: string, why: string, timeout = 15_000) {
  const card = phone.page.getByTestId('thanks-sent');
  await expect(card).toContainText(`Thank-you sent to ${SENDER}`, { timeout });
  await expect(card).toContainText(why);
  await expect(card.locator('time')).not.toBeEmpty();
  await expect(phone.page.getByTestId('thanks-sent-text')).toHaveCount(0);
  expect((await phone.page.evaluate(visibleWords)).includes(typed), 'words nobody can vouch for are not shown').toBe(false);
  await expect(offerOf(phone)).toHaveCount(0);
  await expect(sendButton(phone)).toHaveCount(0);
}

/** Step: she presses Send and waits. Returns what she waited, timed inside her page. */
async function sends(phone: Phone, text: string, timeout?: number) {
  await sendButton(phone).click();
  await seesSent(phone, text, timeout);
  return waited(phone);
}
const waited = (phone: Phone) => phone.page.evaluate(() => {
  const t = (window as unknown as { __send: { pressed: number; feedback?: number; sent: number } }).__send;
  return { pressToFeedbackMs: t.feedback === undefined ? null : Math.round(t.feedback - t.pressed), pressToSentMs: Math.round(t.sent - t.pressed) };
});

/** Step: she comes back to it in the browser that sent it: "Thank-you sent" and when. The words were held in memory only. */
async function seesSentLater(phone: Phone, text: string) {
  await expect(phone.page.getByTestId('thanks-sent')).toContainText('Thank-you sent');
  expect((await pageWords(phone)).includes(text), 'the words are not kept').toBe(false);
  await expect(offerOf(phone)).toHaveCount(0);
  await expect(sendButton(phone)).toHaveCount(0);
}

/** Step: Maya replies, where the journey is about what follows and not about her screen. */
async function replies(phone: Phone, note: { preset: string } | { own: string }) {
  const text = 'preset' in note ? note.preset : note.own;
  notes.push(text);
  await composes(phone, note);
  return sends(phone, text);
}

/** Step: the link is opened where the gift was not collected: the receipt, and one sentence on where a thank-you is sent from. */
async function opensElsewhere(browser: Browser, rig: Rig, gift: Gift, txHash: string, link = gift.link) {
  const phone = await newPhone(browser, rig);
  await gotoClaim(phone.page, link);
  await expect(phone.page.getByRole('heading', { name: 'This gift was collected' })).toBeVisible();
  await expectReceipt(phone.page, txHash, phone.polled);
  await phone.page.waitForTimeout(1500); // long enough for an offer to appear, if one were coming
  const words = await pageWords(phone);
  const besideTheCaption = await wordsBesideTheCaption(phone);
  await expect(phone.page.getByTestId('thanks-received')).toHaveText(NEUTRAL);
  expect(words, 'nobody here is told that the money is theirs').not.toMatch(/you received|your wallet/i);
  await expect(phone.page.getByTestId('thanks-elsewhere')).toHaveText(ELSEWHERE);
  expect(/thank/i.test(words.replaceAll(NOTE, '').replace(ELSEWHERE, '')), 'no thank-you offer, state or text beside that sentence').toBe(false);
  await expect(phone.page.getByTestId('claim-confirm')).toHaveCount(0);
  await expect(phone.page.getByTestId('wallet-address-input')).toHaveCount(0);
  expect(phone.thanks, 'without a key the page asks nothing about a thank-you').toEqual([]);
  expectPhoneClean(phone);
  await phone.context.close();
  return { words, besideTheCaption, thanksCalls: phone.thanks.length };
}

/** Hidden too: an open note covers the page, and the number behind it still counts. */
const bellOf = (page: Page) => page.getByRole('button', { name: /^Notifications, /, includeHidden: true });
/** The bell's own items: Activity lists the same words in rows of its own. */
const itemsOf = (page: Page) => page.getByTestId('bell-item').filter({ hasText: GENERIC });
const rowsOf = (page: Page) => page.getByTestId('thank-you-item');
const noteOf = (page: Page) => page.getByTestId('thank-you-detail');

/** Step: the number on the sender's open tab, which nobody touches. */
const expectBellNumber = (page: Page, unread: number, timeout = BELL_TIMEOUT) =>
  expect(bellOf(page)).toHaveAttribute('aria-label', `Notifications, ${unread} unread`, { timeout });

/** Step: the sender opens the bell. Returns the panel's whole text. */
async function opensBell(page: Page): Promise<string> {
  if ((await bellOf(page).getAttribute('aria-expanded')) !== 'true') await bellOf(page).click();
  const heading = page.getByRole('heading', { name: 'Notifications', exact: true });
  await expect(heading).toBeVisible();
  return squash(await page.locator('div.fixed').filter({ has: heading }).innerText());
}

/** Step: she presses the item and reads the private note. */
async function opensNote(page: Page, nth = 0) {
  await itemsOf(page).nth(nth).click();
  await expect(page.getByTestId('thank-you-text')).toBeVisible();
  return {
    heading: squash(await noteOf(page).getByRole('heading').innerText()),
    text: await page.getByTestId('thank-you-text').textContent(),
    gift: squash(await page.getByTestId('thank-you-gift').innerText()),
  };
}
const closesNote = async (page: Page) => {
  await noteOf(page).getByRole('button', { name: 'Close' }).click();
  await expect(noteOf(page)).toHaveCount(0);
};
const readBy = (gift: Gift, text: string) => ({ heading: `${gift.inbox} sent you a thank-you`, text, gift: 'For your gift of 3 XLM' });

/** The sender in a new browser: she has her wallet and nothing else, so she signs in (one signature, no money). */
async function signsInElsewhere(browser: Browser, rig: Rig, keys: Keypair) {
  const fresh = await hostBrowser(browser, rig, keys);
  await fresh.context.addInitScript(timeTheBell);
  await fresh.page.goto('/studio/projects');
  await appStarted(fresh.page);
  await expect.poll(() => fresh.page.evaluate(() => !!localStorage.getItem('auth_token')), { message: 'signed in' }).toBe(true);
  return { ...fresh, signedInAt: Date.now() };
}

/** Saved reply (database time) to the number on an open tab (page time); both clocks are this machine's. */
async function savedToBell(gift: Gift, page: Page, unread: number): Promise<number> {
  await expectBellNumber(page, unread);
  const at = await page.evaluate((n) => (window as unknown as { __bell: Array<{ at: number; unread: number }> }).__bell.filter((b) => b.unread === n).at(-1)!.at, unread);
  const [reply] = await db((p) => p.giftThankYou.findMany({ where: { claimPass: { is: { projectId: gift.projectId } } }, select: { createdAt: true } }));
  const ms = at - reply.createdAt.getTime();
  expect.soft(ms, 'an online sender sees it within the target').toBeLessThanOrEqual(BELL_TARGET_MS);
  return ms;
}
const timing = (gift: Gift, values: Record<string, unknown>) => record(`timing-${gift.name}`, { rigToItself: alone(), ...values });

// ---------------------------------------------------------------- application calls: what no screen would send, and independent reads

interface Answer { status: number; body: { error?: string; senderName?: string | null; reply?: { createdAt: string } | null; created?: boolean } }
interface BellItem { id: string; type: string; title: string; message: string; timestamp: number; read: boolean }
interface Bell { totalUnread: number; recentNotifications: BellItem[] }

/** One recipient call. Whatever it was, its answer never holds a text anyone sent. */
async function recipientCall(rig: Rig, method: 'GET' | 'POST', payoutId: string, authorization: string | null, body?: unknown): Promise<Answer> {
  const res = await fetch(`${rig.web}/api/thanks/gifts/${encodeURIComponent(payoutId)}`, {
    method,
    headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
  expect(res.headers.get('cache-control'), 'a private answer is never cached').toBe('private, no-store');
  const answer = (await res.json()) as Answer['body'];
  expect(notes.filter((n) => JSON.stringify(answer).includes(inJson(n))).length, 'no answer to the recipient carries a saved text').toBe(0);
  return { status: res.status, body: answer };
}
/** What revision 1 sent, and all that a person holding only the emailed link has. */
const claimPass = (gift: Gift) => `ClaimPass ${gift.token}`;
const giftReply = (key: string) => `GiftReply ${key}`;
/** The saved reply, read without the screen. */
const checkReply = (rig: Rig, gift: Claimed) => recipientCall(rig, 'GET', gift.payoutId, giftReply(gift.replyKey));
const callSend = (rig: Rig, gift: Claimed, text: string) => {
  const kept = text.trim();
  if (kept.length > 3) notes.push(kept);
  return recipientCall(rig, 'POST', gift.payoutId, giftReply(gift.replyKey), { text });
};
/** She sends, and the answer never reaches her: the server has answered, and nothing of the answer is read. */
async function callSendLosingTheAnswer(rig: Rig, gift: Claimed, text: string): Promise<void> {
  notes.push(text);
  await new Promise<void>((lost, failed) => {
    const req = httpRequest(`${rig.web}/api/thanks/gifts/${gift.payoutId}`, { method: 'POST', headers: { authorization: giftReply(gift.replyKey), 'content-type': 'application/json' } }, () => {
      req.destroy();
      lost();
    });
    req.on('error', failed);
    req.end(JSON.stringify({ text }));
  });
}

/** The emailed link alone neither reads nor sends, under its own scheme or passed off as a reply key. */
async function expectLinkPowerless(rig: Rig, payoutId: string, token: string) {
  for (const authorization of [`ClaimPass ${token}`, giftReply(token)]) {
    for (const method of ['GET', 'POST'] as const) {
      expectRefused(await recipientCall(rig, method, payoutId, authorization, { text: 'Only had the link' }), 401, 'invalid_credential');
    }
  }
}

/** An answer without section 6's `created`, which may differ between a first and a repeated send. */
function settled(answer: Answer) {
  const { created, ...body } = answer.body;
  expect(['undefined', 'boolean']).toContain(typeof created);
  return { status: answer.status, body };
}
const SAVED = { status: 200, body: { senderName: SENDER, reply: { createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) } } };

/** The sender's summary, read without the screen (reading it changes nothing). */
async function readBell(api: StudioApi): Promise<Bell> {
  const answer = await api.raw<{ data: Bell }>('GET', '/api/notifications');
  expect(answer.status).toBe(200);
  return answer.body.data;
}
/** Opening by call marks it read: used for people who must be refused, and after the screen has already opened it. */
const callOpen = (api: StudioApi, notificationId: string) =>
  api.raw<{ text: string; recipientLabel: string; createdAt: string; read: boolean }>('POST', `/api/thanks/notifications/${notificationId}/open`, {});

// ---------------------------------------------------------------- what the application completed

const db = <T>(read: (prisma: PrismaClient) => Promise<T>): Promise<T> =>
  withPrisma(parse(readFileSync(rigFiles('sim', portOffset()).env)).DATABASE_URL, read);

/** What the application has recorded: for one sender, or (without one) in all. */
async function completed(owner?: string) {
  const project = { ...(owner ? { ownerWallet: owner } : {}), qrEvent: { is: { eventType: 'DIRECT' as const } } };
  return db(async (p) => {
    const ids = (await p.project.findMany({ where: project, select: { id: true } })).map((g) => g.id);
    const payouts = { type: 'QR_PAYOUT', OR: ids.map((id) => ({ payload: { path: ['projectId'], equals: id } })) };
    const mine = owner ? { walletAddress: owner } : {};
    return {
      gifts: ids.length,
      deposits: await p.eventDeposit.count({ where: { qrEvent: { is: { project } } } }),
      payoutJobs: await p.outbox.count({ where: payouts }),
      payoutsConfirmed: await p.outbox.count({ where: { ...payouts, confirmedAt: { not: null } } }),
      claims: await p.claimPass.count({ where: { project, status: 'REDEEMED' } }),
      replies: await p.giftThankYou.count({ where: { claimPass: { is: { project } } } }),
      notifications: await p.notification.count({ where: { ...mine, type: 'THANK_YOU' } }),
      reads: await p.notification.count({ where: { ...mine, type: 'THANK_YOU', read: true } }),
    };
  });
}

/** Everything a payment, an approval or a new job would change: the sender's side always, the whole rig when alone. */
async function moneyTrail(rig: Rig, gift: Gift) {
  const owner = gift.from.keys.publicKey();
  const { gifts, deposits, payoutJobs, payoutsConfirmed, claims } = await completed(owner);
  const history = await horizonRead<{ _embedded: { records: unknown[] } }>(rig, `/accounts/${owner}/transactions?limit=200&include_failed=true`);
  const mine = {
    gifts, deposits, payoutJobs, payoutsConfirmed, claims,
    senderBalance: String(await balanceOf(rig, owner)),
    senderTransactions: history!._embedded.records.length,
    emails: (await listMail(rig, { to: gift.inbox })).length,
    wallet: { ...gift.from.wallet },
  };
  if (!alone()) return mine;
  const { ledger, transactions, accounts } = (await (await fetch(`${rig.horizon}/health`)).json()) as { ledger: number; transactions: number; accounts: number };
  return { ...mine, ledger, transactions, accounts, distribution: String(await balanceOf(rig, gift.distribution)), outboxRows: await db((p) => p.outbox.count()) };
}

/**
 * All that stands in the sender's bell beside her thank-yous: one alert for each design that her paid gifts unlock, and
 * nothing else. Her bell is read first, because an alert is made when the bell is read.
 */
async function besideTheThanks(from: Sender) {
  await readBell(from.api);
  const { payoutsConfirmed } = await completed(from.keys.publicKey());
  const rows = await db((p) => p.notification.findMany({ where: { walletAddress: from.keys.publicKey(), type: { not: 'THANK_YOU' } }, select: { id: true, type: true, title: true }, orderBy: { id: 'asc' } }));
  expect(rows.map((n) => [n.type, n.title].join(' ')).sort(), 'beside the thank-yous only the designs her paid gifts unlock').toEqual(unlocksAfter(payoutsConfirmed).map((title) => `SYSTEM ${title}`).sort());
  return rows;
}

/**
 * The emailed receipt of a paid gift follows its payment by some seconds. It belongs to that payment and not to what a test
 * does next, so it is in before anything is counted: one for each confirmed payment, and none for a gift that is not paid.
 */
async function receiptsAreIn(rig: Rig, gift: Gift) {
  const paid = { type: 'QR_PAYOUT', confirmedAt: { not: null } };
  const isGift = { payload: { path: ['sponsorType'], equals: 'GIFT' } };
  await expect.poll(async () => {
    const [ofThisGift, ofAll, made] = await db((p) => Promise.all([
      p.outbox.count({ where: { ...paid, AND: [isGift, { payload: { path: ['projectId'], equals: gift.projectId } }] } }),
      p.outbox.count({ where: { ...paid, ...isGift } }),
      p.outbox.count({ where: { dedupeKey: { startsWith: 'receipt:' } } }),
    ]));
    const received = (await listMail(rig, { to: gift.inbox, subject: /^Receipt: / })).length;
    return { missing: ofThisGift - received, missingOnTheRig: alone() ? ofAll - made : 0 };
  }, { timeout: 60_000, message: 'one emailed receipt for each paid gift' }).toEqual({ missing: 0, missingOnTheRig: 0 });
}

/** Runs reply steps and proves that no payment, signature, spending request or job came with them, and no notification but thank-yous. */
async function withoutMoney<T>(rig: Rig, gift: Gift, steps: () => Promise<T>, signIns = 0): Promise<T> {
  await receiptsAreIn(rig, gift);
  const others = await besideTheThanks(gift.from);
  const before = await moneyTrail(rig, gift);
  before.wallet.signIns += signIns; // only where the step itself is a person signing in
  const result = await steps();
  expect(await moneyTrail(rig, gift), 'no payment, signature, spending request or job').toEqual(before);
  expect(await besideTheThanks(gift.from), 'no notification but thank-yous').toEqual(others);
  return result;
}

/** A refusal is the bare error: nothing about the gift, and nothing that reads as success. */
function expectRefused(answer: { status: number; body: unknown }, status: number, error: string) {
  expect([answer.status, answer.body]).toEqual([status, { error }]);
}

/** One gift's replies, notifications and reads, whoever else uses the rig. */
const repliesOf = (gift: Gift) => db(async (p) => {
  const rows = await p.giftThankYou.findMany({ where: { claimPass: { is: { projectId: gift.projectId } } }, select: { notification: { select: { read: true } } } });
  const notifications = await p.notification.count({ where: { walletAddress: gift.from.keys.publicKey(), type: 'THANK_YOU' } });
  return { replies: rows.length, notifications, reads: rows.filter((r) => r.notification.read).length };
});

/** Reopening a gift reads and never sends. The dev server's React StrictMode runs that first read twice. */
function onlyRead(phone: Phone, status: number) {
  expect(phone.thanks.length).toBeLessThanOrEqual(2);
  expect([...new Set(phone.thanks.map((t) => `${t.method} ${t.status}`))], 'reopening only reads').toEqual([`GET ${status}`]);
}
const evened = (text: string) => squash(text).replace(/[0-9a-f]{64}/g, (h) => `${h.slice(0, 3)}…`);
const pageWords = async (phone: Phone) => evened(await phone.page.locator('body').innerText());
/**
 * The page's words, for comparing two openings of one page: all of them but the caption of the 3D gift. That caption says
 * whether the machine drew the model within 6 seconds ("3D preview" and "Drag to rotate", or else the paper's name:
 * src/components/gift/GiftStage.tsx), so it differs from one opening to the next on a busy machine. Only these words, alone in
 * their place, are left out: a caption that says anything else, or anything more, stays in, and so do the gift's own buttons.
 */
const CAPTIONS = { '.nv-stage-top > span': ['3D preview', 'Cotton paper · Champagne foil'], '.nv-controls > span': ['Drag to rotate'] };
const wordsBesideTheCaption = async (phone: Phone) =>
  evened(
    await phone.page.evaluate((captions) => {
      const known = Object.entries(captions).flatMap(([place, texts]) => [...document.querySelectorAll<HTMLElement>(place)].filter((part) => texts.includes(part.innerText.trim())));
      for (const part of known) part.style.display = 'none';
      const words = document.body.innerText;
      for (const part of known) part.style.display = '';
      return words;
    }, CAPTIONS),
  );
const storageOf = (page: Page) => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
/** Everything a person can see: the page's words and what stands in its fields. Runs in the page. */
const visibleWords = () => [document.body?.innerText ?? '', ...[...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')].map((f) => f.value)].join('\n');
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
/** Whose session the browser holds (the token's subject: a public key). */
const sessionOwner = (page: Page) => page.evaluate(() => {
  const body = localStorage.getItem('auth_token')?.split('.')[1];
  return body ? (JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string }).sub ?? null : null;
});

/** SCREEN. An unpaid gift: no offer, nothing that reads as success, and the page asked nothing about a thank-you. */
async function seesNoThanks(phone: Phone): Promise<string> {
  await phone.page.waitForTimeout(1500); // long enough for an offer to appear, if one were coming
  const words = await pageWords(phone);
  // "so nothing was paid" is what a failed payment says on a reopened link: the one true use of the word.
  expect(words.replace('did not go through, so nothing was paid', '')).not.toMatch(/you received|\bpaid\b|thank-you|view receipt|has been sent|confirmed/i);
  await expect(phone.page.getByTestId('gift-thanks')).toHaveCount(0);
  expect(phone.thanks).toEqual([]);
  return words;
}

/** The bell's rows that are no thank-you, as "Holo Blue unlocked, unread", sorted. */
const othersIn = (bell: Bell) => bell.recentNotifications.filter((n) => n.type !== 'thank_you').map((n) => `${n.type === 'system' ? '' : `${n.type}: `}${n.title}, ${seenOf(n)}`).sort();
/** The one thank-you in the bell. Beside it stands only the design that the sender's first paid gift unlocked, which nobody opens here. */
const only = (bell: Bell) => {
  expect(othersIn(bell)).toEqual(['Holo Blue unlocked, unread']);
  const thanks = bell.recentNotifications.filter((n) => n.type === 'thank_you');
  expect(thanks).toHaveLength(1);
  return thanks[0];
};

async function fault(rig: Rig, name: string, times = 1) {
  const res = await fetch(`${rig.horizon}/__sim/faults`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fault: name, times }) });
  expect(res.status).toBe(200);
}
/** Payouts are signed and sent, and never arrive, until the fault is cleared. */
const holdPayouts = (rig: Rig) => fault(rig, 'drop-before-apply', 500);

async function restartApi() {
  mkdirSync(dirname(RESTART_REQUEST), { recursive: true });
  writeFileSync(RESTART_REQUEST, '');
  await expect.poll(() => existsSync(RESTART_REQUEST), { timeout: 150_000, message: 'first-exchange.mjs restarted the API' }).toBe(false);
}

test.beforeEach(() => test.skip(loadRig().mode !== 'sim', 'sim only'));
test.afterEach(async () => {
  if (/^([BEPRW]|M[134])/.test(test.info().title)) return; // they use neither, and must not disturb the others
  await fault(loadRig(), 'clear');
  resetClock(loadRig());
});

// ---------------------------------------------------------------- the journeys

test('A. The complete exchange: gift, claim, thank-you, read, and both people come back later', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(12 * 60_000);
  const jules = await newSender(browser, rig);
  const stranger = await newSender(browser, rig);
  const maya = Keypair.random();
  const [other, gift] = await Promise.all([
    test.step('a stranger\'s own gift, claimed by someone else (for the privacy checks)', () => sendAndClaim(browser, rig, stranger, 'someone-else')),
    test.step('1. SCREEN: Jules composes a Blue Seal, 3 XLM and the note, and confirms once', () => sendGift(rig, jules, 'maya')),
  ]);
  await other.phone.context.close();
  expect(await listMail(rig, { to: gift.inbox })).toHaveLength(1);

  await test.step('CALL: before she claims there is no key, and her link cannot reply', () => expectLinkPowerless(rig, 'not-known-yet', gift.token));

  const { claimed, whilePending, receiptText } = await test.step('2. SCREEN: Maya opens it from her email and claims; no thank-you and no success until it is paid; then "You received 3 XLM"', async () => {
    await holdPayouts(rig);
    const phone = await openAndClaim(browser, rig, gift, maya);
    await expect.poll(async () => (await payoutOf(rig, gift))?.status, { timeout: 20_000 }).toBe('submitted');
    const pendingId = (await payoutOf(rig, gift))!.id;
    const pendingText = await seesNoThanks(phone);
    for (const method of ['GET', 'POST'] as const) expectRefused(await recipientCall(rig, method, pendingId, giftReply(phone.replyKey!), { text: PRESET }), 409, 'gift_unavailable');
    await expectLinkPowerless(rig, pendingId, gift.token);
    await fault(rig, 'clear');
    const paid = await confirmPaid(rig, gift, maya, phone);
    expect(paid.payoutId).toBe(pendingId);
    await seesPaidGift(phone);
    return { claimed: paid, whilePending: pendingText, receiptText: await pageWords(phone) };
  });
  const { phone } = claimed;

  const mayaSignedIn = await StudioApi.signIn(rig, maya);
  const session = async (method: string, path: string, authorization?: string) => {
    const res = await fetch(`${rig.web}${path}`, { method, headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) }, body: method === 'POST' ? '{}' : undefined });
    return { status: res.status, body: (await res.json()) as unknown };
  };

  const attempts = await test.step('CALL: nothing but this gift\'s own reply key can read or send', () => withoutMoney(rig, claimed, async () => {
    const receipt = (await withClaimLinksRedacted(() => guest.pass(rig, gift.token))).body;
    expect(credentials.some((c) => JSON.stringify(receipt).includes(c)), 'the receipt carries neither the link nor a reply key').toBe(false);
    const receiptValues = [...JSON.stringify(receipt).matchAll(/"([\x20-\x7e]{8,}?)"/g)].map((m) => m[1]);
    const wrong: Array<[string, string | null]> = [
      ['no credential', null],
      ['the emailed link', claimPass(gift)],
      ['the emailed link as a reply key', giftReply(gift.token)],
      ['another gift\'s link', claimPass(other)],
      ['another gift\'s reply key', giftReply(other.replyKey)],
      ['a made-up key', giftReply('ab'.repeat(32))],
      ['the payout ID', giftReply(claimed.payoutId)],
      ['the transaction hash', giftReply(claimed.txHash)],
      ['the wallet address', giftReply(maya.publicKey())],
      ['the key\'s stored digest', giftReply(createHash('sha256').update(claimed.replyKey).digest('hex'))],
      ['the key under the old scheme', `ClaimPass ${claimed.replyKey}`],
      ['the key under a session\'s scheme', `Bearer ${claimed.replyKey}`],
      ['the scheme in small letters', `giftreply ${claimed.replyKey}`],
      ['two spaces', `GiftReply  ${claimed.replyKey}`],
      ['the key in capitals', giftReply(claimed.replyKey.toUpperCase())],
      ['the key cut short', giftReply(claimed.replyKey.slice(0, 63))],
      ['the key and more', giftReply(`${claimed.replyKey}0`)],
      ['no scheme', claimed.replyKey],
      ...receiptValues.map((v): [string, string] => ['a value from the receipt', giftReply(v)]),
    ];
    for (const [what, authorization] of wrong) {
      for (const method of ['GET', 'POST'] as const) {
        const answer = await recipientCall(rig, method, claimed.payoutId, authorization, { text: 'Not from Maya' });
        expect([what, answer.status, answer.body]).toEqual([what, 401, { error: 'invalid_credential' }]);
      }
    }
    for (const id of [other.payoutId, claimed.txHash, maya.publicKey(), claimed.projectId]) {
      for (const method of ['GET', 'POST'] as const) expectRefused(await recipientCall(rig, method, id, giftReply(claimed.replyKey), { text: 'Wrong gift' }), 401, 'invalid_credential');
    }
    for (const extra of [{ to: stranger.keys.publicKey() }, { walletAddress: stranger.keys.publicKey() }, { ownerWallet: stranger.keys.publicKey() }, { recipientLabel: 'Someone' }]) {
      expectRefused(await recipientCall(rig, 'POST', claimed.payoutId, giftReply(claimed.replyKey), { text: 'Redirect me', ...extra }), 400, 'invalid_note');
    }
    expect((await completed(jules.keys.publicKey())).replies, 'none of that saved a reply').toBe(0);
    expect((await readBell(jules.api)).totalUnread).toBe(1);
    return { wrongCredentials: wrong.length, wrongGiftIds: 4, redirects: 4 };
  }));

  const { saved, item } = await test.step('3. SCREEN: Maya sends the preset and sees it as sent; the number appears on Jules\'s open tab', () => withoutMoney(rig, claimed, async () => {
    await expectBellNumber(jules.page, 1);
    expect(settled(await checkReply(rig, claimed)), 'CALL: she may reply, and has not').toEqual({ status: 200, body: { senderName: SENDER, reply: null } });
    notes.push(PRESET);
    await composes(phone, { preset: PRESET });
    expect(await repliesOf(claimed), 'choosing sends nothing').toEqual({ replies: 0, notifications: 0, reads: 0 });
    const wait = await sends(phone, PRESET);
    expect(phone.thanks, 'one read when it was paid, one send').toEqual([{ method: 'GET', status: 200 }, { method: 'POST', status: 200 }]);
    timing(claimed, { ...wait, savedToOpenBellMs: await savedToBell(claimed, jules.page, 2) });
    // The record beside it.
    expect(await repliesOf(claimed)).toEqual({ replies: 1, notifications: 1, reads: 0 });
    const answer = settled(await checkReply(rig, claimed));
    expect(answer, 'the recipient\'s side says when, never what').toEqual(SAVED);
    await expectLinkPowerless(rig, claimed.payoutId, gift.token);
    const found = only(await readBell(jules.api));
    expect(found).toEqual({ id: expect.any(String), type: 'thank_you', title: 'Thank-you', message: GENERIC, timestamp: expect.any(Number), read: false });
    expect(Math.abs(found.timestamp - Date.parse(answer.body.reply!.createdAt)), 'the item is timed with the reply').toBeLessThan(1000);
    expect(await storageOf(phone.page), 'her browser keeps neither the credential nor the note').not.toMatch(new RegExp(`${gift.token}|${PRESET}`));
    return { saved: answer, item: found };
  }));

  await test.step('CALL: a third wallet, Maya\'s wallet and a signed-out caller can neither list nor open it', () => withoutMoney(rig, claimed, async () => {
    const list = `/api/notifications/${jules.keys.publicKey()}`;
    const open = `/api/thanks/notifications/${item.id}/open`;
    for (const api of [stranger.api, mayaSignedIn]) {
      expect(await readBell(api)).toMatchObject(api === stranger.api ? { totalUnread: 1, recentNotifications: [{ type: 'system', title: 'Holo Blue unlocked', read: false }] } : { totalUnread: 0, recentNotifications: [] });
      expect((await api.raw('GET', list)).status, 'nobody reads a bell by naming its wallet').toBe(404);
      expectRefused(await callOpen(api, item.id), 404, 'not_found');
      expect((await api.raw('POST', `/api/notifications/${item.id}/read`)).status).toBe(404);
    }
    expectRefused(await callOpen(stranger.api, 'no-such-item'), 404, 'not_found');
    for (const [method, path] of [['GET', '/api/notifications'], ['GET', list], ['POST', open]] as const) {
      expectRefused(await session(method, path), 401, 'missing_token');
      for (const hers of [claimPass(gift), giftReply(claimed.replyKey)]) expectRefused(await session(method, path, hers), 401, 'missing_token');
      expectRefused(await session(method, path, 'Bearer not-a-session'), 401, 'invalid_token');
    }
    expect((await readBell(jules.api)).totalUnread, 'none of that marked it read').toBe(2);
    const stored = await db((p) => p.giftThankYou.findMany({ where: { claimPass: { is: { projectId: gift.projectId } } }, select: { notification: { select: { walletAddress: true } }, claimPass: { select: { projectId: true } } } }));
    expect(stored).toEqual([{ notification: { walletAddress: jules.keys.publicKey() }, claimPass: { projectId: gift.projectId } }]);
  }));

  const julesSaw = await test.step('4. SCREEN: Jules sees one generic item, reads the note, views the gift, and goes back', () => withoutMoney(rig, claimed, async () => {
    const { page } = jules;
    const panel = await opensBell(page);
    await expect(itemsOf(page)).toHaveCount(1);
    for (const secret of [PRESET, gift.inbox, '3 XLM']) expect(panel, 'the panel says nothing private').not.toContain(secret);
    expect(await repliesOf(claimed), 'looking at the bell reads nothing').toEqual({ replies: 1, notifications: 1, reads: 0 });
    const note = await opensNote(page);
    expect(note).toEqual(readBy(gift, PRESET));
    await expectBellNumber(page, 1, 5_000);
    expect(await repliesOf(claimed)).toEqual({ replies: 1, notifications: 1, reads: 1 });
    expect(await storageOf(page), 'her browser does not keep the note').not.toContain(PRESET);

    await noteOf(page).getByRole('link', { name: 'View gift' }).click();
    await expect(page).toHaveURL(new RegExp(`/studio/projects/${gift.projectId}$`));
    await expect(noteOf(page)).toHaveCount(0);
    await expect(page.getByText(gift.inbox).first()).toBeVisible();
    await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId('gift-own-note'), 'her own note to Maya').toHaveText(NOTE);
    await expect(page.getByTestId('gift-thank-you-state')).toHaveAttribute('data-state', 'arrived');
    const studio = await page.locator('main').innerText();
    expect(studio, 'the gift page says that it came, not what it says').not.toContain(PRESET);
    await page.goBack();
    await expect(page).toHaveURL(/\/create$/);
    await expectBellNumber(page, 1, 5_000);
    await opensBell(page);
    expect(await opensNote(page), 'a read note can be opened again').toEqual(readBy(gift, PRESET));
    await noteOf(page).getByRole('link', { name: 'Back to Activity' }).click();
    await expect(page).toHaveURL(/\/activity$/);
    await expect(noteOf(page)).toHaveCount(0);
    // What the page settles on, not "network idle": the app's account lookup never reads its answer's body
    // (src/lib/stellarAccount.ts), which a browser reports as a request that never finishes.
    await expect(page.locator('main')).toContainText(/No activity found|XLM/);
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(rowsOf(page), 'the list knows it was read').toContainText('Opened');
    const activity = await page.locator('main').innerText();
    for (const secret of [PRESET, gift.inbox]) expect(activity, 'the list says nothing private').not.toContain(secret);
    return { panel, note, viewGiftShows: { hersNoteToMaya: true, theThankYou: 'that it arrived, with a button to open it' }, activityListsTheGift: activity.includes('3 XLM') };
  }));

  await test.step('5. SCREEN: it stays read after a reload, and in a new browser with a new session', async () => {
    await jules.page.reload();
    await expectBellNumber(jules.page, 1, 10_000);
    const later = await signsInElsewhere(browser, rig, jules.keys);
    await later.page.reload();
    await expectBellNumber(later.page, 1, 10_000);
    await opensBell(later.page);
    await expect(itemsOf(later.page)).toHaveCount(1);
    expect(await opensNote(later.page)).toEqual(readBy(gift, PRESET));
    await later.context.close();
    expect(only(await readBell(jules.api))).toEqual({ ...item, read: true });
  });

  const reopened = await test.step('6. SCREEN: the API restarts; both people come back', async () => {
    const before = await completed(jules.keys.publicKey());
    const others = await besideTheThanks(jules);
    await restartApi();
    // The browser she sent it from: sent, and when.
    phone.thanks.length = 0;
    await reloadClaim(phone.page);
    await expect(phone.page.getByRole('heading', { name: 'You collected this gift' })).toBeVisible();
    await expectReceipt(phone.page, claimed.txHash, phone.polled);
    await expect(phone.page.getByText(NOTE).first()).toBeVisible();
    await seesSentLater(phone, PRESET);
    onlyRead(phone, 200);
    const labels = await phone.page.evaluate(() => (window as unknown as { __labels: string[] }).__labels);
    record('network-labels', { everyLabelTheReceiptShowedOnReopening: labels });
    expectPhoneClean(phone);
    await phone.context.close();
    // Another device with the same link: the receipt and nothing else.
    expect((await opensElsewhere(browser, rig, gift, claimed.txHash)).words).toContain(NOTE);
    expect(settled(await checkReply(rig, claimed)), 'CALL: the same reply').toEqual(saved);
    expect(settled(await callSend(rig, claimed, 'A second thank-you')), 'CALL: sending again changes nothing').toEqual(saved);
    await expectLinkPowerless(rig, claimed.payoutId, gift.token);
    for (const wallet of [Keypair.random().publicKey(), maya.publicKey()]) {
      const replay = await withClaimLinksRedacted(() => guest.redeemPass(rig, gift.token, wallet));
      expect([replay.status, replay.body.error, 'replyKey' in replay.body], 'a second redemption returns no key').toEqual([400, 'already_redeemed', false]);
    }
    const paged = await jules.api.raw<{ data: Bell }>('GET', '/api/notifications?type=thank_you&limit=50&offset=0');
    expect(paged.body.data.recentNotifications.map((n) => n.id), 'CALL: the thank-you filter finds it').toEqual([item.id]);

    await jules.page.reload();
    await expectBellNumber(jules.page, 1, 10_000);
    await opensBell(jules.page);
    expect(await opensNote(jules.page)).toEqual(readBy(gift, PRESET));
    expect(await completed(jules.keys.publicKey()), 'no second claim, payment, reply or notification').toEqual(before);
    expect(await besideTheThanks(jules)).toEqual(others);
    expect((await paymentsInto(rig, maya.publicKey(), gift.distribution, gift.sinceLedger)).map((p) => p.amount)).toEqual([xlm(3)]);
    return before;
  });

  record('A-complete-exchange', {
    seenByMaya: { whilePending, paid: receiptText, sent: `Thank-you sent to ${SENDER}: ${PRESET}` },
    beforeClaimHerLinkGets: '401 invalid_credential',
    beforePayoutConfirmed: { withTheReplyKey: '409 gift_unavailable', withTheLink: '401 invalid_credential' },
    seenByJules: { ...julesSaw, note: { ...julesSaw.note, heading: 'the email address, then "sent you a thank-you"' } },
    refusedAttempts: attempts,
    julesWalletAsks: jules.wallet,
    completedAtTheEnd: reopened,
  });
  await jules.context.close();
  await stranger.context.close();
});

test.describe('B. Variants, one gift and one sender each', () => {
  test.describe.configure({ mode: 'parallel' });

  /** A claimed, paid gift with Maya's receipt still open; then the reply steps, which may move no money. */
  async function variant(browser: Browser, name: string, steps: (rig: Rig, gift: Claimed, maya: Phone, jules: Page) => Promise<unknown>, signIns = 0) {
    const rig = loadRig();
    test.setTimeout(6 * 60_000);
    const jules = await newSender(browser, rig);
    const gift = await sendAndClaim(browser, rig, jules, name);
    await seesPaidGift(gift.phone);
    record(`B-${name}`, await withoutMoney(rig, gift, () => steps(rig, gift, gift.phone, jules.page), signIns));
    expectPhoneClean(gift.phone);
    await gift.phone.context.close();
    await jules.context.close();
  }
  const posts = (phone: Phone) => phone.thanks.filter((t) => t.method === 'POST');
  /** Jules's side of a variant: the number, one item, and the exact words on screen. */
  async function julesReads(gift: Claimed, page: Page, text: string): Promise<number> {
    const ms = await savedToBell(gift, page, 2);
    await opensBell(page);
    await expect(itemsOf(page)).toHaveCount(1);
    expect(await opensNote(page)).toEqual(readBy(gift, text));
    await expectBellNumber(page, 1, 5_000);
    expect(await repliesOf(gift)).toEqual({ replies: 1, notifications: 1, reads: 1 });
    return ms;
  }
  const intercept = (phone: Phone, handler: (route: Route) => Promise<void>) => phone.page.route('**/api/thanks/gifts/**', handler);

  test('B1. skip and Done: nothing is sent, the receipt is complete, the bell stays empty', ({ browser }) => variant(browser, 'maya-skip', async (rig, gift, maya, jules) => {
    await composes(maya, { own: 'I changed my mind' });
    await maya.page.getByRole('button', { name: 'Skip' }).click();
    await expect(sendButton(maya)).toHaveCount(0);
    await maya.page.getByRole('button', { name: 'View receipt' }).click();
    await expect(receiptOf(maya)).toBeInViewport();
    await maya.page.getByRole('button', { name: 'Done' }).click();
    for (const name of ['Send a thank-you', 'View receipt', 'Done']) await expect(maya.page.getByRole('button', { name })).toHaveCount(0);
    await expectReceipt(maya.page, gift.txHash, maya.polled);
    expect(maya.thanks, 'only the first read').toEqual([{ method: 'GET', status: 200 }]);
    // Coming back later, she may still change her mind; but if the page's one check is lost, no offer is made.
    await intercept(maya, (route) => route.abort());
    await reloadClaim(maya.page);
    await expect(maya.page.getByTestId('thanks-received')).toBeVisible();
    await expect(receiptOf(maya)).toHaveAttribute('data-status', 'confirmed');
    await maya.page.waitForTimeout(3_000);
    await expect(offerOf(maya)).toHaveCount(0);
    await maya.page.unroute('**/api/thanks/gifts/**');
    await reloadClaim(maya.page);
    await seesPaidGift(maya, { reopened: true });
    await jules.reload();
    await expectBellNumber(jules, 1, 10_000);
    await opensBell(jules);
    expect(await bellRows(jules), 'no thank-you: only the design the gift unlocked').toEqual(['Holo Blue unlocked, unread']);
    expect(await repliesOf(gift)).toEqual({ replies: 0, notifications: 0, reads: 0 });
    return 'receipt complete; nothing sent; no bell item; the offer is back after a reload, but not when the page\'s first check is lost';
  }));

  test('B2. own note: 241 cannot be sent, exactly 240 characters with emoji arrive intact', ({ browser }) => variant(browser, 'maya-custom', async (rig, gift, maya, jules) => {
    const start = 'Jules, thank you! 💙🎉 I danced all night, and <b>nobody</b> & nothing could stop me. ';
    const note = start + '🌟'.repeat(LIMIT - Array.from(start).length);
    expect([Array.from(note).length, note.length > LIMIT]).toEqual([LIMIT, true]);
    const box = async (text: string, count: string) => {
      await maya.page.getByLabel('Your note', { exact: true }).fill(text);
      await expect(maya.page.getByTestId('thanks-count')).toHaveText(count);
      await expect(sendButton(maya)).toBeDisabled();
    };
    await composes(maya, { own: 'x' });
    await expect(sendButton(maya)).toBeEnabled();
    await box(`${note}💙`, `241/${LIMIT} · Keep it to ${LIMIT} characters or fewer.`);
    await box('   ', `0/${LIMIT}`);
    for (const bad of [`${note}!`, `${note}💙`, '', '   ', 'null\0byte', 'half \ud83d']) expectRefused(await callSend(rig, gift, bad), 400, 'invalid_note'); // CALL: past the screen
    expect(await repliesOf(gift), 'a refused note saves nothing').toEqual({ replies: 0, notifications: 0, reads: 0 });
    await maya.page.getByLabel('Your note', { exact: true }).fill(`  ${note}\n`);
    await expect(maya.page.getByTestId('thanks-count')).toHaveText(`${LIMIT}/${LIMIT}`);
    const wait = await sends(maya, note);
    expect(await fits(maya.page), 'the sent card fits her phone').toBe(true);
    timing(gift, { ...wait, savedToOpenBellMs: await julesReads(gift, jules, note) });
    await expect(noteOf(jules).locator('b'), 'markup is shown as text').toHaveCount(0);
    return { characters: LIMIT, utf16Units: note.length, onScreen: ['241 disables Send', 'spaces disable Send'], refusedByCall: ['241 with a letter', '241 with an emoji', 'empty', 'spaces', 'NUL', 'half an emoji'] };
  }));

  test('B3. lost answers: the draft survives, the first saved words stand, one reply', ({ browser }) => variant(browser, 'maya-lost', async (rig, gift, maya, jules) => {
    const text = 'This made my whole week.';
    notes.push(text, 'Different words this time.');
    const draftKept = async (draft: string, saved: boolean) => {
      const problem = maya.page.getByTestId('thanks-problem');
      await expect(problem).toHaveText(/may have been saved|could not confirm|was not sent/i, { timeout: 25_000 });
      if (saved) await expect(problem, 'a saved note is never called unsent').not.toHaveText(/was not sent/i);
      await expect(maya.page.getByLabel('Your note', { exact: true })).toHaveValue(draft);
      await expect(maya.page.getByTestId('thanks-sent')).toHaveCount(0);
      await expect(receiptOf(maya)).toHaveAttribute('data-status', 'confirmed');
    };
    await composes(maya, { own: text });
    // 1. The message never leaves her phone.
    await intercept(maya, (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()));
    await sendButton(maya).click();
    await draftKept(text, false);
    expect(await repliesOf(gift)).toEqual({ replies: 0, notifications: 0, reads: 0 });
    // 2. It is saved, but the answer and the check after it are both lost.
    await maya.page.unroute('**/api/thanks/gifts/**');
    await intercept(maya, async (route) => {
      if (route.request().method() === 'POST') await route.fetch();
      await route.abort();
    });
    await maya.page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(async () => (await repliesOf(gift)).replies).toBe(1);
    await expect(sendButton(maya)).toHaveText('Try again');
    await draftKept(text, true);
    // 3. She edits the note before trying again: the first note stands, and neither note is called the one that was sent.
    await maya.page.unroute('**/api/thanks/gifts/**');
    await maya.page.getByLabel('Your note', { exact: true }).fill('Different words this time.');
    await expect(maya.page.getByTestId('thanks-problem'), 'editing clears the warning that the first one may be saved').toHaveCount(0);
    await sendButton(maya).click();
    await seesSentWithoutWords(maya, 'Different words this time.', UNKNOWN_WORDS); // that her edit was not sent is E13
    expect((await pageWords(maya)).includes(text), 'nor the first ones').toBe(false);
    timing(gift, { savedToOpenBellMs: await julesReads(gift, jules, text) });
    expect(posts(maya), 'the page looked first, so her changed words never left it').toHaveLength(2);
    return { afterEditingAndRetrying: 'sent and when; neither the first words nor the changed ones are shown', sends: posts(maya).length };
  }));

  test('B4. the answer is lost once: she sees "sent" and when without pressing again, and no words', ({ browser }) => variant(browser, 'maya-recovers', async (rig, gift, maya, jules) => {
    await composes(maya, { preset: 'That was so thoughtful' });
    await intercept(maya, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fetch();
      await route.abort();
    });
    await sendButton(maya).click();
    await seesSentWithoutWords(maya, 'That was so thoughtful', UNKNOWN_WORDS);
    const wait = await waited(maya);
    expect(maya.thanks.map((t) => `${t.method} ${t.status}`)).toEqual(['GET 200', 'POST lost', 'GET 200']);
    timing(gift, { lostAnswer: true, ...wait, savedToOpenBellMs: await julesReads(gift, jules, 'That was so thoughtful') });
    return 'the page looked for the saved reply by itself: sent and when, without the words';
  }));

  test('B5. the answer hangs: Send stays busy, then the page finds the saved reply', ({ browser }) => variant(browser, 'maya-hangs', async (rig, gift, maya, jules) => {
    await composes(maya, { preset: PRESET });
    await intercept(maya, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fetch(); // saved; the answer is never delivered
    });
    await sendButton(maya).click();
    await expect(sendButton(maya)).toHaveText('Sending…');
    await expect(sendButton(maya)).toBeDisabled();
    await seesSentWithoutWords(maya, PRESET, UNKNOWN_WORDS, 30_000);
    timing(gift, { hangingAnswer: true, ...(await waited(maya)), savedToOpenBellMs: await julesReads(gift, jules, PRESET) });
    return 'sent is shown after the page gives up waiting for the answer and reads the saved reply';
  }));

  test('B6. she reloads in the middle of sending, and earlier while still writing', ({ browser }) => variant(browser, 'maya-reloads', async (rig, gift, maya, jules) => {
    await composes(maya, { own: 'Half a thought' });
    await reloadClaim(maya.page);
    await seesPaidGift(maya, { reopened: true });
    await offerOf(maya).click();
    await maya.page.getByRole('button', { name: 'Write my own' }).click();
    const draftAfterReload = await maya.page.getByLabel('Your note', { exact: true }).inputValue();
    await maya.page.getByLabel('Your note', { exact: true }).fill('Sent just before I refreshed');
    let arrived = () => {};
    const reached = new Promise<void>((done) => { arrived = done; });
    await intercept(maya, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fetch();
      arrived();
    });
    await sendButton(maya).click();
    await reached;
    await reloadClaim(maya.page);
    await seesSentLater(maya, 'Sent just before I refreshed');
    timing(gift, { savedToOpenBellMs: await julesReads(gift, jules, 'Sent just before I refreshed') });
    return { unfinishedNoteAfterAReload: draftAfterReload === '' ? 'gone' : 'kept', reloadWhileSending: 'shown as sent' };
  }));

  test('B7. a double click on Send: one request, one reply', ({ browser }) => variant(browser, 'maya-double', async (rig, gift, maya, jules) => {
    await composes(maya, { preset: PRESET });
    await intercept(maya, async (route) => {
      if (route.request().method() === 'POST') await new Promise((done) => setTimeout(done, 400));
      await route.continue();
    });
    await sendButton(maya).dblclick();
    await seesSent(maya, PRESET);
    expect(posts(maya)).toEqual([{ method: 'POST', status: 200 }]);
    timing(gift, { savedToOpenBellMs: await julesReads(gift, jules, PRESET) });
    return 'one request';
  }));

  test('B8. Maya has it open in two tabs: both send at once; a third, old tab sends later', ({ browser }) => variant(browser, 'maya-tabs', async (rig, gift, maya, jules) => {
    const [second, old] = await Promise.all([0, 1].map(async () => {
      const tab = watched(maya.context, await maya.context.newPage());
      await gotoClaim(tab.page, gift.link);
      await seesPaidGift(tab, { reopened: true });
      return tab;
    }));
    await composes(maya, { own: 'From tab one' });
    await composes(second, { own: 'From tab two' });
    await composes(old, { own: 'From an old tab' });
    await Promise.all([sendButton(maya).click(), sendButton(second).click()]);
    for (const tab of [maya, second]) await expect(tab.page.getByTestId('thanks-sent')).toContainText('Thank-you sent');
    const [{ text: winner }] = await db((p) => p.giftThankYou.findMany({ where: { claimPass: { is: { projectId: gift.projectId } } }, select: { text: true } }));
    expect(winner).toMatch(/^From tab (one|two)$/);
    // The tab whose words were saved shows them; the other says that its own send stored nothing.
    const [kept, lost] = winner === 'From tab one' ? [maya, second] : [second, maya];
    await seesSent(kept, winner);
    await seesSentWithoutWords(lost, winner === 'From tab one' ? 'From tab two' : 'From tab one', STORED_NOTHING);
    expect([...posts(maya), ...posts(second)]).toEqual([{ method: 'POST', status: 200 }, { method: 'POST', status: 200 }]);
    timing(gift, { savedToOpenBellMs: await julesReads(gift, jules, winner) });
    await sendButton(old).click();
    await seesSentWithoutWords(old, 'From an old tab', STORED_NOTHING);
    expect((await readBell(gift.from.api)).totalUnread, 'a late send does not ring again').toBe(1);
    expect(await repliesOf(gift)).toEqual({ replies: 1, notifications: 1, reads: 1 });
    return 'every tab says sent; the first shows its words, the others say that their own send stored nothing';
  }));

  test('B9. Jules is offline when it arrives, comes back online, and later signs in elsewhere', ({ browser }) => variant(browser, 'jules-offline', async (rig, gift, maya, jules) => {
    await expectBellNumber(jules, 1);
    await gift.from.context.setOffline(true);
    await replies(maya, { preset: PRESET });
    await jules.waitForTimeout(31_000); // several of her tab's checks fail, and it slows down
    await expectBellNumber(jules, 1);
    await gift.from.context.setOffline(false);
    const online = Date.now();
    await expectBellNumber(jules, 2);
    const onlineToBellMs = Date.now() - online;
    const elsewhere = await signsInElsewhere(browser, rig, gift.from.keys);
    await expectBellNumber(elsewhere.page, 2);
    const signInToBellMs = Date.now() - elsewhere.signedInAt;
    await opensBell(elsewhere.page);
    expect(await opensNote(elsewhere.page)).toEqual(readBy(gift, PRESET));
    await elsewhere.context.close();
    await jules.reload();
    await expectBellNumber(jules, 1, 10_000);
    expect(await repliesOf(gift)).toEqual({ replies: 1, notifications: 1, reads: 1 });
    timing(gift, { onlineToBellMs, signInToBellMs });
    return { onlineToBellMs, signInToBellMs };
  }));

  test('B10. Jules has two tabs: read in one, and the other follows', ({ browser }) => variant(browser, 'jules-tabs', async (rig, gift, maya, jules) => {
    const second = await gift.from.context.newPage();
    await second.goto('/activity');
    await expectBellNumber(second, 1);
    const wait = await replies(maya, { preset: PRESET });
    const [one, two] = await Promise.all([savedToBell(gift, jules, 2), savedToBell(gift, second, 2)]);
    await opensBell(jules);
    await opensNote(jules);
    await expectBellNumber(jules, 1, 5_000);
    const read = Date.now();
    await expectBellNumber(second, 1);
    const readToOtherTabMs = Date.now() - read;
    await opensBell(second);
    expect(await opensNote(second), 'it can be read again in the other tab').toEqual(readBy(gift, PRESET));
    expect(await repliesOf(gift)).toEqual({ replies: 1, notifications: 1, reads: 1 });
    timing(gift, { ...wait, savedToOpenBellMs: one, savedToSecondTabMs: two, readToOtherTabMs });
    return { readToOtherTabMs };
  }));

  test('B12. Jules has the page on screen but works in another window: it comes within half a minute, and at once when she returns', ({ browser }) => variant(browser, 'jules-beside', async (rig, gift, maya, jules) => {
    // An automated browser says that every tab has the focus. Here Jules's says what a real one would.
    const focus = (has: boolean) => jules.evaluate((value) => {
      Document.prototype.hasFocus = () => value;
      window.dispatchEvent(new Event(value ? 'focus' : 'blur'));
    }, has);
    const beside = await gift.from.context.newPage(); // a second window of hers, also on screen without the focus
    await beside.addInitScript(() => { Document.prototype.hasFocus = () => false; });
    await beside.goto('/activity');
    await expectBellNumber(beside, 1);
    await focus(false);
    await jules.waitForTimeout(6_000); // longer than the pace of a window in use: from here on only the slow one runs
    await replies(maya, { preset: PRESET });
    await focus(true); // she clicks into the first one
    const back = Date.now();
    await expectBellNumber(jules, 2, BELL_TARGET_MS);
    const returnToBellMs = Date.now() - back;
    await expectBellNumber(beside, 2, 35_000);
    const at = await beside.evaluate(() => (window as unknown as { __bell: Array<{ at: number; unread: number }> }).__bell.find((b) => b.unread === 2)!.at);
    const [reply] = await db((p) => p.giftThankYou.findMany({ where: { claimPass: { is: { projectId: gift.projectId } } }, select: { createdAt: true } }));
    const savedToUnfocusedBellMs = at - reply.createdAt.getTime();
    timing(gift, { returnToBellMs, savedToUnfocusedBellMs });
    return { returnToBellMs, savedToUnfocusedBellMs };
  }));

  test('B11. another wallet signs in on Jules\'s browser: it never sees the note, who sent it, or the gift', ({ browser }) => variant(browser, 'jules-switches', async (rig, gift, maya, jules) => {
    const text = 'Only for Jules: see you at noon.';
    await replies(maya, { own: text });
    timing(gift, { savedToOpenBellMs: await julesReads(gift, jules, text) });
    await noteOf(jules).getByRole('link', { name: 'Back to Activity' }).click(); // the switch on "/create" itself is E8
    await expect(jules).toHaveURL(/\/activity$/);
    // From here on, everything the page ever shows is kept (in the test, never in a record).
    const shown: Array<{ at: string; words: string }> = [];
    await gift.from.context.exposeFunction('__shown', (at: string, words: string) => void shown.push({ at, words }));
    const watch = `(() => {
      const read = ${visibleWords.toString()};
      const tell = () => window.__shown(location.pathname, read());
      new MutationObserver(tell).observe(document, { subtree: true, childList: true, characterData: true });
      tell();
    })()`;
    await jules.getByRole('button', { name: 'Disconnect wallet' }).click();
    await expect(jules.getByRole('button', { name: 'Connect wallet' })).toBeVisible();
    await jules.evaluate(watch);
    const other = Keypair.random();
    await friendbot(rig, other.publicKey());
    await gift.from.context.addInitScript((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), other.secret());
    await jules.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), other.secret());
    await jules.getByRole('button', { name: 'Connect wallet' }).click();
    await expect(jules.getByRole('button', { name: 'Disconnect wallet' })).toBeVisible();
    await expect.poll(() => sessionOwner(jules), { message: 'the other wallet is signed in' }).toBe(other.publicKey());
    await opensBell(jules);
    expect(await itemsOf(jules).count(), 'no item of the first wallet is left').toBe(0);
    await gift.from.context.addInitScript({ content: watch });
    for (const path of ['/create', '/activity', '/studio/projects', `/studio/projects/${gift.projectId}`]) {
      await jules.goto(path);
      await expect(jules.locator('main')).toBeVisible();
      await jules.waitForTimeout(2_500); // every change meanwhile is kept
    }
    await opensBell(jules);
    await expect(itemsOf(jules)).toHaveCount(0);
    expect(shown.length).toBeGreaterThan(5);
    const leaked = Object.entries({ 'the thank-you': text, 'who sent it': gift.inbox, 'the gift\'s note': NOTE })
      .flatMap(([what, secret]) => [...new Set(shown.filter(({ words }) => words.includes(secret)).map(({ at }) => `${what} on ${at.replace(gift.projectId, ':id')}`))]);
    expect(leaked, 'nothing private was on screen, even briefly').toEqual([]);
    expect(await repliesOf(gift)).toEqual({ replies: 1, notifications: 1, reads: 1 });
    return { screensSampled: 'every change of the page from the disconnect on' };
  }, 1)); // the other wallet's own sign-in
});

test('C. Unpaid gifts offer no thank-you and claim no success: pending, failed, expired and taken back', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(12 * 60_000);
  const seen: Record<string, unknown> = {};
  const [pending, failed, expired, takenBack] = await Promise.all(['maya-pending', 'maya-failed', 'maya-expired', 'maya-taken-back'].map(async (name) => sendGift(rig, await newSender(browser, rig), name)));
  const jules = takenBack.from;
  const start = await completed();
  /** CALL. With the reply key both calls are refused with a bare error, and the link gets even less; no reply, no notification, no money. */
  const refuses = (gift: Gift, payoutId: string, replyKey: string) => withoutMoney(rig, gift, async () => {
    const answers = [await recipientCall(rig, 'GET', payoutId, giftReply(replyKey)), await recipientCall(rig, 'POST', payoutId, giftReply(replyKey), { text: PRESET })];
    await expectLinkPowerless(rig, payoutId, gift.token);
    for (const answer of answers) expectRefused(answer, 409, 'gift_unavailable');
    const { replies: r, notifications: n } = await completed();
    expect([r, n]).toEqual([start.replies, start.notifications]);
    expect(await readBell(gift.from.api)).toMatchObject({ totalUnread: 0, recentNotifications: [] });
    return answers.map((a) => `${a.status} ${a.body.error}`);
  });
  /** SCREEN. Maya opens her link on a clean phone: no offer, no success wording, no thank-you request. */
  const opensUnpaid = async (gift: Gift) => {
    const phone = await newPhone(browser, rig);
    await gotoClaim(phone.page, gift.link);
    await expect(receiptOf(phone).or(phone.page.getByRole('heading', { name: /^Gift (expired|ended)$/ })).first()).toBeVisible();
    await expect(phone.page.getByTestId('claim-confirm')).toHaveCount(0);
    const words = await seesNoThanks(phone);
    await phone.context.close();
    return words;
  };
  const [mayaP, mayaF] = [Keypair.random(), Keypair.random()];

  const paidLate = await test.step('pending: the payout was sent but has not landed; failed: it gave up', async () => {
    await holdPayouts(rig);
    const phoneP = await openAndClaim(browser, rig, pending, mayaP);
    await expect.poll(async () => (await payoutOf(rig, pending))?.status, { timeout: 20_000 }).toBe('submitted');
    seen.pending = { payout: 'submitted', sees: await seesNoThanks(phoneP), seesOnReopening: await opensUnpaid(pending), reply: await refuses(pending, (await payoutOf(rig, pending))!.id, phoneP.replyKey!) };

    const phoneF = await openAndClaim(browser, rig, failed, mayaF);
    const queued = (await payoutOf(rig, failed))!;
    expect(queued.status, 'it waits behind the first').toBe('queued');
    const whileQueued = { sees: await seesNoThanks(phoneF), reply: await refuses(failed, queued.id, phoneF.replyKey!) };
    // FIXTURE: no simulator fault makes the worker give up within minutes, so the test writes what its fifth failed
    // attempt writes (handleJobError in server/src/jobs/outbox.ts). Everything after this is the application's own.
    await expect.poll(() => db(async (p) => (await p.outbox.updateMany({
      where: { id: queued.id, confirmedAt: null, failedAt: null, lockedBy: null },
      data: { failedAt: new Date(), attempts: 5, lastError: 'first-exchange fixture' },
    })).count), { timeout: 20_000 }).toBe(1);
    expect((await payoutOf(rig, failed))!.status).toBe('failed');
    await expect(receiptOf(phoneF), 'her open page finds out by itself').toHaveAttribute('data-status', 'failed', { timeout: 45_000 });
    seen.failed = { whileQueued, sees: await seesNoThanks(phoneF), seesOnReopening: await opensUnpaid(failed), reply: await refuses(failed, queued.id, phoneF.replyKey!), how: 'fixture: the failure mark was written to the rig database' };

    await fault(rig, 'clear');
    const paidP = await confirmPaid(rig, pending, mayaP, phoneP);
    await seesPaidGift(phoneP); // the same page, once it is paid
    expect((await failed.from.api.raw('POST', `/api/outbox/${queued.id}/retry`)).status, 'CALL: the sender retries the failed payout').toBe(200);
    await expect.poll(async () => (await payoutOf(rig, failed))?.status, { timeout: RECEIPT_TIMEOUT }).toBe('confirmed');
    await reloadClaim(phoneF.page); // she comes back to it in the browser that collected it: only that one can reply
    const paidF = await confirmPaid(rig, failed, mayaF, phoneF);
    return { paidP, paidF };
  });

  await test.step('SCREEN: once the failed payout is retried and lands, she can reply', () => withoutMoney(rig, paidLate.paidF, async () => {
    const { phone } = paidLate.paidF;
    await seesPaidGift(phone, { reopened: true });
    const wait = await replies(phone, { preset: PRESET });
    timing(failed, { ...wait, savedToOpenBellMs: await savedToBell(failed, failed.from.page, 2) });
    await opensBell(failed.from.page);
    expect(await opensNote(failed.from.page)).toEqual(readBy(failed, PRESET));
  }));
  const savedInTime = settled(await checkReply(rig, paidLate.paidF));
  expect(savedInTime).toEqual(SAVED);

  await test.step('expired and taken back; and the reply window closes at the deadline, even with the note half written', async () => {
    const late = paidLate.paidP.phone;
    await composes(late, { own: 'A little too late' });
    const deadlines = await db((p) => p.claimPass.findMany({ where: { projectId: { in: [pending, failed, expired, takenBack].map((g) => g.projectId) } }, select: { expiresAt: true } }));
    resetClock(rig);
    moveClockPast(rig, new Date(Math.max(...deadlines.map((d) => d.expiresAt.getTime()))));
    for (const gift of [expired, takenBack]) {
      await expect.poll(async () => (await gift.from.api.recipients(gift.projectId))[0].status.toLowerCase(), { timeout: 60_000 }).toBe('expired');
    }
    const before = await completed();
    /** A gift nobody collected has no key at all, so all there is to try is its link. A collected one is tried with its key too. */
    const unchanged = async (gift: Gift, payoutId: string, replyKey?: string) => {
      await expectLinkPowerless(rig, payoutId, gift.token);
      const authorization = replyKey ? giftReply(replyKey) : claimPass(gift);
      const answers = [await recipientCall(rig, 'GET', payoutId, authorization), await recipientCall(rig, 'POST', payoutId, authorization, { text: PRESET })];
      for (const a of answers) expect([a.status, a.body]).toEqual(replyKey ? [409, { error: 'gift_unavailable' }] : [401, { error: 'invalid_credential' }]);
      const after = await completed();
      expect([after.replies, after.notifications]).toEqual([before.replies, before.notifications]);
      return answers.map((a) => `${a.status} ${a.body.error}`);
    };
    seen.expired = { sees: await opensUnpaid(expired), reply: await unchanged(expired, 'none-exists') };

    // SCREEN: Jules takes one back.
    const balance = (await balanceOf(rig, jules.keys.publicKey()))!;
    await jules.page.goto(`/studio/projects/${takenBack.projectId}`);
    await jules.page.getByTestId('refund-unspent').click();
    await jules.page.getByTestId('refund-confirm').click();
    await expect(jules.page.getByTestId('refund-status')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
    await expect.poll(() => balanceOf(rig, jules.keys.publicKey()), { timeout: RECEIPT_TIMEOUT }).toBe(balance + xlm(3));
    const [refund] = (await jules.api.raw<{ payouts: Array<Payout & { id: string }> }>('GET', `/api/outbox/projects/${takenBack.projectId}/payouts`)).body.payouts;
    expect([refund.kind, refund.status]).toEqual(['REFUND', 'confirmed']);
    seen.takenBack = { sees: await opensUnpaid(takenBack), reply: await unchanged(takenBack, 'none-exists'), withTheRefundsOwnId: await unchanged(takenBack, refund.id) };

    // SCREEN: paid, but the deadline passed while she was writing.
    await sendButton(late).click();
    await expect(late.page.getByTestId('thanks-closed')).toHaveText('A thank-you can no longer be sent for this gift.');
    await expect(late.page.getByTestId('thanks-sent')).toHaveCount(0);
    await expect(offerOf(late)).toHaveCount(0);
    await expectReceipt(late.page, paidLate.paidP.txHash, late.polled);
    seen.deadlinePassedWhileWriting = 'told it can no longer be sent; the receipt stays';
    await late.context.close();
    seen.paidButNoReplyByTheDeadline = await unchanged(paidLate.paidP, paidLate.paidP.payoutId, paidLate.paidP.replyKey);
    expect(seen.paidButNoReplyByTheDeadline).toEqual(['409 gift_unavailable', '409 gift_unavailable']);
    await opensElsewhere(browser, rig, pending, paidLate.paidP.txHash);
    // A reply saved in time stands after the deadline: sent and when in her own browser, nothing elsewhere, the words with Jules.
    const { phone: hers } = paidLate.paidF;
    hers.thanks.length = 0;
    await reloadClaim(hers.page);
    await expectReceipt(hers.page, paidLate.paidF.txHash, hers.polled);
    await seesSentLater(hers, PRESET);
    onlyRead(hers, 200);
    expectPhoneClean(hers);
    await hers.context.close();
    await opensElsewhere(browser, rig, failed, paidLate.paidF.txHash);
    expect(settled(await checkReply(rig, paidLate.paidF))).toEqual(savedInTime);
    expect(settled(await callSend(rig, paidLate.paidF, 'Too late to change'))).toEqual(savedInTime);
    expect((await callOpen(failed.from.api, only(await readBell(failed.from.api)).id)).body.text).toBe(PRESET);
    seen.savedReplyAfterTheDeadline = 'still confirmed as sent; unchanged';
  });
  record('C-unpaid', seen);
  await Promise.all([pending, failed, expired, takenBack].map((g) => g.from.context.close()));
});

test.describe('E. Screen defects confirmed once: E9, E13 and E14 still fail, at their last assertion', () => {
  /** One paid gift to a long email address, with Maya's note sent on screen and not yet opened by Jules. */
  const newRepliedGift = async (browser: Browser, rig: Rig) => {
    const gift = await sendAndClaim(browser, rig, await newSender(browser, rig), 'maya.with.a.rather.long.name');
    await replies(gift.phone, { preset: PRESET });
    return gift;
  };
  // The checks share a sender, but only a few in a row: with usernames on, one wallet may sign in ten times a minute, and
  // each check signs in at least once. Nobody does that by hand.
  const CHECKS_FOR_ONE_SENDER = 4;
  let shared: Promise<Claimed> | undefined;
  let taken = 0;
  const repliedGift = (browser: Browser, rig: Rig) => {
    if (!shared || taken === CHECKS_FOR_ONE_SENDER) [shared, taken] = [newRepliedGift(browser, rig), 0];
    taken += 1;
    return shared;
  };
  /** Jules signed in, in a new browser, with her bell loaded. */
  async function julesAtHerBell(browser: Browser, rig: Rig, keys: Keypair) {
    const jules = await signsInElsewhere(browser, rig, keys);
    await jules.page.reload();
    await opensBell(jules.page);
    await expect(itemsOf(jules.page).first()).toBeVisible();
    return jules;
  }
  test.beforeEach(() => test.setTimeout(8 * 60_000));

  test('E1. signing in fills the bell at once', async ({ browser }) => {
    const rig = loadRig();
    const gift = await repliedGift(browser, rig);
    expect((await readBell(gift.from.api)).totalUnread, 'one is waiting for her').toBe(2);
    const jules = await signsInElsewhere(browser, rig, gift.from.keys);
    await expectBellNumber(jules.page, 2, 5_000);
  });

  test('E2. disconnecting empties the bell at once', async ({ browser }) => {
    const rig = loadRig();
    const gift = await repliedGift(browser, rig);
    const { page } = await julesAtHerBell(browser, rig, gift.from.keys);
    await page.getByRole('button', { name: 'Disconnect wallet' }).click();
    await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('auth_token'))).toBeNull();
    await opensBell(page);
    await expect(itemsOf(page)).toHaveCount(0, { timeout: 2_000 });
  });

  test('E3. after signing out in one tab, another tab no longer opens the private note', async ({ browser }) => {
    const rig = loadRig();
    const gift = await repliedGift(browser, rig);
    const { context, page } = await julesAtHerBell(browser, rig, gift.from.keys);
    expect(await opensNote(page)).toEqual(readBy(gift, PRESET));
    // From here on, whether anything private was on screen is noted at every change of the page.
    await page.evaluate(`(() => {
      const read = ${visibleWords.toString()};
      window.__private = [];
      const look = () => { const words = read(); window.__private.push(${JSON.stringify([PRESET, gift.inbox])}.some((secret) => words.includes(secret))); };
      look();
      new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true });
    })()`);
    const second = await context.newPage();
    await second.goto('/activity');
    await second.getByRole('button', { name: 'Disconnect wallet' }).click();
    // What she sees: the note is gone, and a notice says why and how to get it back.
    const notice = page.getByTestId('thank-you-closed');
    await expect(notice).toBeVisible();
    await expect(noteOf(page)).toHaveCount(0);
    await expect(notice).toContainText('you signed out, or changed wallet, in another tab');
    await expect(notice).toContainText('Sign in with the wallet that sent this gift to read it.');
    await expect(notice).toContainText('open it again from the bell');
    expect(await page.evaluate(() => localStorage.getItem('auth_token')), 'the browser is signed out').toBeNull();
    await notice.getByRole('button', { name: 'Close' }).click();
    await expect(notice).toHaveCount(0);
    await expect(bellOf(page), 'the way back has the focus').toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('bell-signed-out')).toContainText('in another tab');
    await expect(itemsOf(page), 'nothing left to open').toHaveCount(0);
    const history = await page.evaluate(() => (window as unknown as { __private: boolean[] }).__private);
    expect(history[0], 'the watch works: the note was on screen when it began').toBe(true);
    expect(history.slice(history.indexOf(false)), 'once gone, nothing private was on screen again, even briefly').not.toContain(true);
    expect(history).toContain(false);
    // The way back: she signs in from the bell and reads it again.
    await page.getByTestId('bell-sign-in').click();
    await expect(itemsOf(page)).toHaveCount(1);
    expect(await opensNote(page)).toEqual(readBy(gift, PRESET));
  });

  test('E4. the bell item can be opened with the keyboard', async ({ browser }) => {
    const rig = loadRig();
    const gift = await repliedGift(browser, rig);
    const { page } = await julesAtHerBell(browser, rig, gift.from.keys);
    await bellOf(page).focus();
    let reached = false;
    for (let i = 0; i < 80 && !reached; i += 1) {
      await page.keyboard.press('Tab');
      reached = await page.evaluate((words) => document.activeElement !== document.body && (document.activeElement?.textContent ?? '').includes(words), GENERIC);
    }
    expect(reached, 'Tab reaches the item').toBe(true);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('thank-you-text')).toHaveText(PRESET);
    await page.keyboard.press('Escape');
    await expect(noteOf(page)).toHaveCount(0);
    await expect(itemsOf(page), 'she is back on the item she opened').toBeFocused();
  });

  test('E5. the note fits a small phone when the recipient has a long email address', async ({ browser }) => {
    const rig = loadRig();
    const gift = await repliedGift(browser, rig);
    const { page } = await julesAtHerBell(browser, rig, gift.from.keys);
    expect(await opensNote(page)).toEqual(readBy(gift, PRESET));
    await page.setViewportSize({ width: 360, height: 740 });
    const wide = await noteOf(page).evaluate((d) => d.scrollWidth - d.clientWidth);
    expect(wide).toBeLessThanOrEqual(0);
  });

  test('E6. the receipt never names the wrong network', async ({ browser }) => {
    const rig = loadRig();
    const gift = await repliedGift(browser, rig);
    const phone = await newPhone(browser, rig);
    await phone.page.route('**/api/qr/settings', (route) => route.abort()); // or merely slow: then it is wrong for that long
    await gotoClaim(phone.page, gift.link);
    await expect(phone.page.getByTestId('thanks-received')).toHaveText(NEUTRAL);
    const words = await phone.page.getByTestId('gift-thanks').innerText();
    expect(words).not.toContain('Stellar Testnet');
  });

  test('E7. with six thank-yous, the oldest can still be reached', async ({ browser }) => {
    const rig = loadRig();
    const gift = await newRepliedGift(browser, rig); // a sender of its own: the other checks open the shared one's note
    for (let i = 2; i <= 6; i += 1) { // the same sender; the replies are sent by call, only to have them waiting
      const more = await sendAndClaim(browser, rig, gift.from, `friend-${i}`);
      expect((await callSend(rig, more, `Thanks from friend ${i}`)).status).toBe(200);
      await more.phone.context.close();
    }
    const held = await readBell(gift.from.api);
    expect(held.recentNotifications.filter((n) => n.type === 'thank_you').map(seenOf), 'the server returns all six').toEqual(Array(6).fill('unread'));
    expect(othersIn(held), 'beside them the four designs that six paid gifts unlock').toEqual(['Cameo unlocked, unread', 'Emerald unlocked, unread', 'Holo Blue unlocked, unread', 'Sunset unlocked, unread']);
    const { page } = await julesAtHerBell(browser, rig, gift.from.keys);
    const shown = await bellRows(page);
    // The fifth gift unlocked two designs at the same moment: which of the two is above the other means nothing.
    expect([...shown.slice(0, 2), ...shown.slice(2, 4).sort(), ...shown.slice(4)], 'the bell shows the newest five').toEqual(['Thank-you, unread', 'Thank-you, unread', 'Emerald unlocked, unread', 'Sunset unlocked, unread', 'Thank-you, unread']);
    await page.getByRole('link', { name: 'All thank-yous' }).click();
    await expect(rowsOf(page)).toHaveCount(6);
    await expect(rowsOf(page).filter({ hasText: 'New' })).toHaveCount(6);
    await rowsOf(page).last().click();
    await expect(noteOf(page).getByRole('heading')).toHaveText(`${gift.inbox} sent you a thank-you`);
    await expect(page.getByTestId('thank-you-text')).toHaveText(PRESET);
    await closesNote(page);
    await expect(rowsOf(page).last()).toContainText('Opened');
    await expectBellNumber(page, 9, 10_000);
    // The other way in: the Activity page itself, without the bell.
    await page.goto('/create');
    await page.getByRole('link', { name: 'Activity', exact: true }).first().click();
    await expect(rowsOf(page)).toHaveCount(6);
  });

  test('E8. disconnecting on the front page clears the gift she just sent', async ({ browser }) => {
    const rig = loadRig();
    const { page } = (await repliedGift(browser, rig)).from; // the tab she sent it from, never reloaded
    await page.getByRole('button', { name: 'Disconnect wallet' }).click();
    await expect(page.getByRole('button', { name: 'Connect wallet' })).toBeVisible();
    await page.waitForTimeout(1_000);
    const words = await page.evaluate(visibleWords);
    expect({ herNote: words.includes(NOTE), theRecipient: /@inbox\.test/.test(words) }).toEqual({ herNote: false, theRecipient: false });
  });

  test('E9. the network returns just after the bell failed to load: the bell is read at once', async ({ browser }) => {
    const rig = loadRig();
    const gift = await repliedGift(browser, rig);
    const { context, page } = await julesAtHerBell(browser, rig, gift.from.keys);
    const isBell = (req: { url(): string }) => new URL(req.url()).pathname === '/api/notifications';
    let answers = 0;
    page.on('response', (res) => { if (isBell(res)) answers += 1; });
    await expect.poll(() => answers, { message: 'the bell is being read' }).toBeGreaterThan(0);
    const failed = page.waitForEvent('requestfailed', isBell);
    await context.setOffline(true);
    await failed;
    await context.setOffline(false);
    answers = 0;
    await page.waitForTimeout(BELL_TARGET_MS);
    await context.close();
    test.fail(true, 'E9: after a failed read nothing may read the bell for 30 s, not even the network coming back (allowedAt in plan, src/hooks/useNotifications.ts)');
    expect(answers, 'read again within five seconds').toBeGreaterThan(0);
  });

  test('E10. once she is signed in, the header no longer asks her to sign in', async ({ browser }) => {
    const jules = await newSender(browser, loadRig());
    const { page } = jules;
    await page.goto('/create');
    await appStarted(page);
    await expect.poll(() => sessionOwner(page), { message: 'the page signs her in by itself' }).toBe(jules.keys.publicKey());
    await expectBellNumber(page, 0, 5_000); // the bell knows it
    await page.waitForTimeout(5_000); // the chip looks every 2 s, or so it should
    const asked = await page.getByRole('button', { name: 'Sign in to see your Aura Points' }).count();
    await jules.context.close();
    expect(asked, 'the chip still says "Sign in"').toBe(0);
  });

  test('E11. Activity lists the gift she sent', async ({ browser }) => {
    const rig = loadRig();
    const gift = await repliedGift(browser, rig);
    const { page } = await julesAtHerBell(browser, rig, gift.from.keys);
    await page.goto('/activity');
    await expect(rowsOf(page), 'the page has loaded, with her thank-you').toHaveCount(1);
    await expect(page.locator('main')).toContainText(/No activity found|XLM/);
    const words = await page.locator('main').innerText();
    expect(words).not.toContain('No activity found');
  });

  test('E12. her gift in the list of projects can be opened with the keyboard', async ({ browser }) => {
    const rig = loadRig();
    const gift = await repliedGift(browser, rig);
    const { page } = await julesAtHerBell(browser, rig, gift.from.keys);
    await page.goto('/studio/projects');
    const row = page.getByRole('row').filter({ hasText: gift.inbox });
    await expect(row.or(page.getByTestId('projects-error')).first()).toBeVisible();
    await expect(page.getByTestId('projects-error'), 'the list was not refused (100 reads a minute for everyone here together)').toHaveCount(0);
    await expect(row).toHaveCount(1);
    await page.locator('main').click({ position: { x: 2, y: 2 } });
    let reached = false;
    for (let i = 0; i < 80 && !reached; i += 1) {
      await page.keyboard.press('Tab');
      reached = await row.evaluate((r) => r.contains(document.activeElement));
    }
    expect(reached, 'Tab reaches the row').toBe(true);
  });

  test('E13. after an unclear send she changes her note and presses again: she is told that the changed note was not sent', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendAndClaim(browser, rig, await newSender(browser, rig), 'maya-changed-her-note');
    const { phone } = gift;
    const [first, changed] = ['The first words', 'The words I really meant'];
    notes.push(first, changed);
    await composes(phone, { own: first });
    // The note is saved; the answer and the check after it are lost.
    await phone.page.route('**/api/thanks/gifts/**', async (route) => {
      if (route.request().method() === 'POST') await route.fetch();
      await route.abort();
    });
    await sendButton(phone).click();
    await expect(sendButton(phone)).toHaveText('Try again', { timeout: 25_000 });
    await phone.page.unrouteAll();
    await phone.page.getByLabel('Your note', { exact: true }).fill(changed);
    phone.thanks.length = 0;
    await sendButton(phone).click();
    await expect(phone.page.getByTestId('thanks-sent')).toContainText('Thank-you sent');
    expect(phone.thanks, 'the page only looked: it knows that the changed words never left it').toEqual([{ method: 'GET', status: 200 }]);
    expect((await callOpen(gift.from.api, only(await readBell(gift.from.api)).id)).body.text, 'Jules reads the first ones').toBe(first);
    const words = await phone.page.getByTestId('thanks-sent').innerText();
    await phone.context.close();
    await gift.from.context.close();
    test.fail(true, 'E13: the card says it "cannot tell whether its words are the ones written here", though this page never sent the changed note (settledByRead before sending, src/components/thanks/GiftThanks.tsx)');
    expect(words, 'told that the change was not sent').toMatch(/not sent|stored nothing|first note/i);
  });

  test('E14. the network returns some seconds after a failed read: the bell is read at once', async ({ browser }) => {
    const rig = loadRig();
    const gift = await repliedGift(browser, rig);
    const { context, page } = await julesAtHerBell(browser, rig, gift.from.keys);
    const isBell = (req: { url(): string }) => new URL(req.url()).pathname === '/api/notifications';
    const failed = page.waitForEvent('requestfailed', isBell);
    await context.setOffline(true);
    await failed;
    await page.waitForTimeout(3_000); // a lift, a tunnel: well past any guard against asking twice at once
    let answers = 0;
    page.on('response', (res) => { if (isBell(res)) answers += 1; });
    await context.setOffline(false);
    await page.waitForTimeout(BELL_TARGET_MS);
    await context.close();
    test.fail(true, 'E14: as E9, but this worked before the last round (0.01 s); now the bell stays still until 30 s after the failed read (allowedAt in plan, src/hooks/useNotifications.ts)');
    expect(answers, 'read again within five seconds').toBeGreaterThan(0);
  });

  /** The stored session, made one that the server refuses: the same wallet and times, with a signature that is not the server's. */
  const spoilSession = (page: Page) => page.evaluate(() => {
    const [head, body, signature] = localStorage.getItem('auth_token')!.split('.');
    localStorage.setItem('auth_token', [head, body, `${signature.slice(0, 5)}${signature[5] === 'A' ? 'B' : 'A'}${signature.slice(6)}`].join('.'));
  });

  test('E15. the server refuses her session while the note is open: the note goes, and she is told how to read it again', async ({ browser }) => {
    const rig = loadRig();
    const gift = await repliedGift(browser, rig);
    const { context, page } = await julesAtHerBell(browser, rig, gift.from.keys);
    expect(await opensNote(page)).toEqual(readBy(gift, PRESET));
    const refused = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/notifications' && res.status() === 401);
    const letHerSignIn = await keepSignedOut(page);
    await spoilSession(page);
    await refused;
    await expect(page.getByTestId('thank-you-text')).toHaveCount(0, { timeout: 1_000 });
    const words = await page.evaluate(visibleWords);
    for (const secret of [PRESET, gift.inbox]) expect(words.includes(secret), 'nothing private is left on screen').toBe(false);
    await expect(page.getByTestId('thank-you-denied')).toContainText(/sign in with the wallet that sent this gift/i);
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await opensBell(page);
    await expect(itemsOf(page), 'signed out: nothing left to open').toHaveCount(0);
    await letHerSignIn();
    await page.getByTestId('bell-sign-in').click();
    await expect(itemsOf(page)).toHaveCount(1);
    expect(await opensNote(page)).toEqual(readBy(gift, PRESET));
    await context.close();
  });

  test('E16. two sessions of one wallet: a late refusal of the old one leaves her signed in, and signing out in one browser leaves the other', async ({ browser }) => {
    const rig = loadRig();
    const gift = await repliedGift(browser, rig);
    const { context, page } = await julesAtHerBell(browser, rig, gift.from.keys);
    const token = () => page.evaluate(() => localStorage.getItem('auth_token'));
    const old = await token();
    let release = () => {};
    const released = new Promise<void>((done) => { release = done; });
    let held = 0;
    await page.route('**/api/notifications', async (route) => {
      if ((held += 1) > 1) return route.continue();
      await released;
      await route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"invalid_token"}' }).catch(() => {}); // the page may have given it up
    });
    await expect.poll(() => held, { message: 'a read with the old session is on its way' }).toBeGreaterThan(0);
    await page.waitForTimeout(1_100); // a session is dated to the second: the next one must differ
    const { token: newer } = (await StudioApi.signIn(rig, gift.from.keys)) as unknown as { token: string }; // never recorded
    expect(newer !== old, 'a second session of the same wallet').toBe(true);
    const second = await context.newPage(); // she signs in again in another tab
    await second.goto('/activity');
    await second.evaluate((value) => localStorage.setItem('auth_token', value), newer);
    release();
    await page.waitForTimeout(3_000);
    expect((await token()) === newer, 'the newer session is untouched').toBe(true);
    await expect(itemsOf(page), 'and her bell still shows her item').toHaveCount(1);
    // Another browser of hers signs out: this one stays signed in, and goes on reading.
    const other = await julesAtHerBell(browser, rig, gift.from.keys);
    await other.page.getByRole('button', { name: 'Disconnect wallet' }).click();
    await expect.poll(() => other.page.evaluate(() => localStorage.getItem('auth_token'))).toBeNull();
    await other.context.close();
    expect((await page.waitForResponse((res) => new URL(res.url()).pathname === '/api/notifications')).status()).toBe(200);
    expect((await token()) === newer, 'still signed in here').toBe(true);
    await context.close();
  });
});

test.describe('P. Paying from two tabs of one browser', () => {
  test.describe.configure({ mode: 'parallel' });

  /** What one tab did towards her wallet: transactions released to it to sign (her wallet was asked), and payments it sent. */
  const asksIn = (page: Page) => watchWallet(page);
  const IN_ANOTHER_PROJECT =
    'A payment from this wallet for another project is already in progress, so your wallet was not asked. Finish that payment first, or press again in a few minutes.';
  const composeOn = async (page: Page, inbox: string) => {
    await page.getByTestId('gift-amount').fill('3');
    await page.getByTestId('gift-email').fill(inbox);
    await page.getByTestId('gift-sender-name').fill(SENDER);
    await page.getByTestId('gift-note').fill(NOTE);
  };
  const newInbox = (name: string) => `${name}+${randomBytes(5).toString('hex')}@inbox.test`;
  /** What left her wallet for the funding account, on the ledger. */
  const paidBy = async (rig: Rig, jules: Sender, projectId: string, since: number) => {
    const { destination } = (await jules.api.funding(projectId)).deposit!;
    return (await paymentsInto(rig, destination, jules.keys.publicKey(), since)).map((p) => p.amount);
  };

  /**
   * Her wallet request in this tab stays open until `approve` is called. NovaGift has then reserved the payment and released
   * its transaction (the answer is taken from the server at once): the page is handed it, and so reaches her wallet, only on
   * `approve`. Well under the 30 s after which the page gives up waiting for the server. `isOpen` says when it has come to that.
   */
  async function walletStaysOpen(page: Page) {
    let approve = () => {};
    const approved = new Promise<void>((done) => { approve = done; });
    let open = false;
    await page.route('**/api/qr/projects/*/deposits/prepare', async (route) => {
      if (open) return route.continue(); // the asking after her wallet signed goes straight through
      const response = await route.fetch();
      if (response.status() !== 200) return route.fulfill({ response }); // nothing was released: there is no wallet request to hold
      open = true;
      await approved;
      await route.fulfill({ response }).catch(() => {});
    });
    return { approve, isOpen: () => open };
  }
  const projectsOf = (jules: Sender) => db((p) => p.project.findMany({ where: { ownerWallet: jules.keys.publicKey() }, select: { id: true, name: true } }));

  /** One gift, two tabs: tab one waits for her wallet, tab two may neither start over nor pay; then tab one is approved and sent. */
  async function sameGiftInTwoTabs(browser: Browser, name: string) {
    const rig = loadRig();
    test.setTimeout(6 * 60_000);
    const jules = await newSender(browser, rig);
    const since = await latestLedger(rig);
    const inbox = newInbox(name);
    const { page } = jules;
    const first = asksIn(page);
    const wallet = await walletStaysOpen(page);
    await page.goto('/create');
    await composeOn(page, inbox);
    await pressToCreate(page, () => page.getByTestId('gift-send').click());
    await expect.poll(() => wallet.isOpen(), { timeout: 30_000, message: 'her wallet request is open in the first tab' }).toBe(true);
    const tab = await jules.context.newPage();
    const second = asksIn(tab);
    await tab.goto('/create');
    await tab.getByTestId('gift-start-over').click();
    await expect(tab.getByTestId('gift-error')).toContainText('so it cannot be started over. Answer the wallet first.');
    await tab.getByTestId('gift-continue').click();
    await expect(tab.getByTestId('gift-pay-error')).toContainText('in progress in another tab or window of this browser, so your wallet was not asked here');
    wallet.approve();
    await expect(page.getByTestId('gift-sent')).toBeVisible({ timeout: SENT_TIMEOUT });
    // She forgot about the first tab. Either she presses while the button is still there, or the second tab has learned by
    // itself that the gift went out; what follows (one payment, one asking, one email) is the same for both.
    const button = tab.getByRole('button', { name: 'Approve 3 XLM in your wallet' });
    const pressed = await button.click({ timeout: 2_000 }).then(() => true, () => false);
    if (!pressed) await expect(tab.getByTestId('gift-sent'), 'no button: then the tab says that the gift was emailed').toContainText(inbox);
    console.log(`[two tabs] ${name}: ${pressed ? 'pressed in time' : 'the second tab had followed by itself'}`);
    await tab.waitForTimeout(5_000);
    return { rig, jules, tab, inbox, since, asks: async () => [await first.released(), await second.released()], sent: () => [first.submitted(), second.submitted()] };
  }

  test('P1. the same gift in two tabs: the second can neither pay nor start over, then or later; one payment, one email', async ({ browser }) => {
    const { rig, jules, tab, inbox, since, asks, sent } = await sameGiftInTwoTabs(browser, 'maya-two-tabs');
    const projects = await projectsOf(jules);
    expect(projects, 'one gift').toHaveLength(1);
    expect(await paidBy(rig, jules, projects[0].id, since), 'one payment on the ledger').toEqual([xlm(3)]);
    expect(await asks(), 'the wallet was asked once, in the first tab').toEqual([1, 0]);
    expect(sent(), 'and one payment was sent, from the first tab').toEqual([1, 0]);
    expect(await listMail(rig, { to: inbox }), 'one email').toHaveLength(1);
    await tab.reload();
    await expect(tab.locator('main'), 'after a refresh the second tab knows that it went out').toContainText(`Your last gift, 3 XLM to ${inbox}`);
    await jules.context.close();
  });

  // Changed by the deposit reservation. This used to show the first gift paid for and emailed from one tab while her
  // wallet was still asked for the second gift in the other. One wallet now has one payment in progress at a time, across
  // all its projects (two payments from one account prepared at once would carry the same sequence number, and only one
  // could land). So while her wallet is asked for the second gift, the first is not paid for: its tab says that a payment
  // for another project is in progress and asks nothing. Once she has answered, one more press pays for it. Both are
  // emailed, as before.
  test('P2. two gifts in two tabs: while her wallet is asked for one, the other is not paid for; then one press pays for it: both are emailed', async ({ browser }) => {
    const rig = loadRig();
    test.setTimeout(6 * 60_000);
    const jules = await newSender(browser, rig);
    const since = await latestLedger(rig);
    const [one, two] = [jules.page, await jules.context.newPage()];
    const inboxes = [newInbox('gift-one'), newInbox('gift-two')];
    await one.goto('/create');
    await appStarted(one);
    await expect.poll(() => sessionOwner(one), { message: 'signed in' }).toBe(jules.keys.publicKey());
    await two.goto('/create');
    await composeOn(one, inboxes[0]);
    await composeOn(two, inboxes[1]);
    const asked = [asksIn(one), asksIn(two)];
    const wallet = await walletStaysOpen(two);
    // Both turns are taken first: the second press may not wait for one while her wallet is open in the other tab.
    const turns = [await takeTurns(), await takeTurns()];
    await pressToCreate(two, () => two.getByTestId('gift-send').click(), { turns: turns[0] }); // her wallet asks; before she answers, she sends the other gift
    await expect.poll(() => wallet.isOpen(), { timeout: 30_000, message: 'her wallet request for the second gift is open' }).toBe(true);
    await pressToCreate(one, () => one.getByTestId('gift-send').click(), { turns: turns[1] });
    // The other gift is made, but not paid for: her wallet is busy with a payment for another project.
    await expect(one.getByTestId('gift-pay-error')).toHaveText(IN_ANOTHER_PROJECT, { timeout: 30_000 });
    await expect(one.getByTestId('gift-sent')).toHaveCount(0);
    expect([await asked[0].released(), asked[0].submitted()], 'her wallet was not asked for the other gift').toEqual([0, 0]);
    const projects = await projectsOf(jules);
    expect(projects).toHaveLength(2);
    const [first, second] = inboxes.map((inbox) => projects.find((p) => p.name.includes(inbox))!.id);
    expect([(await jules.api.funding(first)).fundedAtomic, await paidBy(rig, jules, first, since)], 'nothing is paid yet').toEqual(['0', []]);
    // She answers her wallet: the second gift is paid for and goes out.
    wallet.approve();
    await expect.poll(async () => (await jules.api.funding(second)).fundedAtomic, { timeout: 60_000, message: 'the second gift is paid for' }).toBe(String(xlm(3)));
    expect(await paidBy(rig, jules, first, since), 'one payment on the ledger so far').toEqual([xlm(3)]);
    expect((await jules.api.funding(first)).fundedAtomic, 'and it is not counted for the other gift').toBe('0');
    // Now her wallet is free: one more press pays for the other gift.
    await one.getByTestId('gift-pay').click();
    await expect(one.getByTestId('gift-sent')).toContainText(inboxes[0], { timeout: SENT_TIMEOUT });
    for (const id of [first, second]) await expect.poll(async () => (await jules.api.funding(id)).fundedAtomic, { timeout: 30_000, message: 'both gifts are paid for' }).toBe(String(xlm(3)));
    expect(await paidBy(rig, jules, first, since), 'two payments on the ledger').toEqual([xlm(3), xlm(3)]);
    expect([await asked[0].released(), await asked[1].released()], 'her wallet was asked once for each gift').toEqual([1, 1]);
    expect(asked.map((tab) => tab.submitted()), 'and each tab sent one payment').toEqual([1, 1]);
    await waitForOneMail(rig, { to: inboxes[0] });
    await two.waitForTimeout(8_000); // paid for; the email normally leaves within a second
    const emails = (await listMail(rig, { to: inboxes[1] })).length;
    const says = squash(await two.locator('main .nv-panel.nv-form').first().innerText());
    await two.reload();
    await expect(two.getByTestId('gift-send')).toBeVisible();
    const afterRefresh = squash(await two.locator('main').innerText());
    record('P2-two-gifts-two-tabs', { payments: 2, emailsForTheSecondGift: emails, theSecondTabSays: says.replaceAll(inboxes[1], '<second email>').replace(/[0-9a-f]{64}/g, '<hash>'), afterARefreshItNamesTheSecondGift: afterRefresh.includes(inboxes[1]) });
    await jules.context.close();
    expect(emails, 'the second gift was emailed too').toBe(1);
  });

  test('P3. the same gift in two tabs: once the first has sent it, the second says so and no longer asks for 3 XLM', async ({ browser }) => {
    const { jules, tab } = await sameGiftInTwoTabs(browser, 'maya-two-tabs-after');
    const words = squash(await tab.locator('main .nv-panel.nv-form').first().innerText());
    await expect(tab.getByTestId('gift-sent'), 'the second tab says the gift was emailed').toBeVisible();
    await jules.context.close();
    expect(words).not.toContain('Approve 3 XLM in your wallet');
  });
});

test.describe('R. Revision 2 by direct request, one gift and one sender each', () => {
  test.describe.configure({ mode: 'parallel' });

  /** A claimed, paid gift; then the reply steps, which may move no money. `words` is what the sender reads. */
  async function direct(browser: Browser, name: string, steps: (rig: Rig, gift: Claimed, words: () => Promise<string[]>) => Promise<unknown>) {
    const rig = loadRig();
    test.setTimeout(6 * 60_000);
    const jules = await newSender(browser, rig);
    const gift = await sendAndClaim(browser, rig, jules, name);
    const words = async () => [(await callOpen(jules.api, only(await readBell(jules.api)).id)).body.text];
    record(name, await withoutMoney(rig, gift, () => steps(rig, gift, words)));
    expectPhoneClean(gift.phone);
    await gift.phone.context.close();
    await jules.context.close();
  }

  test('R1. the note: six bad ones refused, 240 characters arrive intact, and the first words win even after they were read', ({ browser }) => direct(browser, 'R-note', async (rig, gift, words) => {
    const start = 'Jules, thank you! 💙🎉 I danced all night, and <b>nobody</b> & nothing could stop me. ';
    const note = start + '🌟'.repeat(LIMIT - Array.from(start).length);
    for (const bad of [`${note}!`, `${note}💙`, '', '   ', 'null\0byte', 'half \ud83d']) expectRefused(await callSend(rig, gift, bad), 400, 'invalid_note');
    expect(await repliesOf(gift), 'a refused note saves nothing').toEqual({ replies: 0, notifications: 0, reads: 0 });
    const first = settled(await callSend(rig, gift, `  ${note}\n`));
    expect(first).toEqual(SAVED);
    expect(settled(await callSend(rig, gift, 'Other words'))).toEqual(first);
    expectRefused(await callSend(rig, gift, ''), 400, 'invalid_note');
    expect((await words()).map((w) => w === note), 'the sender reads the same 240 characters').toEqual([true]);
    expect(settled(await callSend(rig, gift, 'After reading'))).toEqual(first);
    expect((await readBell(gift.from.api)).totalUnread, 'sending again after it was read does not ring again').toBe(1);
    expect(await repliesOf(gift)).toEqual({ replies: 1, notifications: 1, reads: 1 });
    return { characters: LIMIT, utf16Units: note.length, laterSends: '200 with the first time; nothing changes' };
  }));

  test('R2. the answer to Send is lost: the check says saved and when, the retry agrees, one reply', ({ browser }) => direct(browser, 'R-lost-send', async (rig, gift, words) => {
    await callSendLosingTheAnswer(rig, gift, 'This made my whole week.');
    const recovered = settled(await checkReply(rig, gift));
    expect(recovered).toEqual(SAVED);
    expect(settled(await callSend(rig, gift, 'This made my whole week.'))).toEqual(recovered);
    expect(await repliesOf(gift)).toEqual({ replies: 1, notifications: 1, reads: 0 });
    expect(await words()).toEqual(['This made my whole week.']);
    return 'the check finds it without the words; the retry changes nothing';
  }));

  test('R3. two sends at the same moment: one reply, both told the same time, neither told the words', ({ browser }) => direct(browser, 'R-two-sends', async (rig, gift, words) => {
    const pair = await Promise.all([callSend(rig, gift, 'From tab one'), callSend(rig, gift, 'From tab two')]);
    expect(settled(pair[0])).toEqual(SAVED);
    expect(settled(pair[1])).toEqual(settled(pair[0]));
    expect(await repliesOf(gift)).toEqual({ replies: 1, notifications: 1, reads: 0 });
    const kept = await words();
    expect([['From tab one'], ['From tab two']]).toContainEqual(kept);
    return { theSenderReads: kept[0] };
  }));

  test('R4. the redemption answer is lost: paid once, the receipt shows, and no thank-you is possible', async ({ browser }) => {
    const rig = loadRig();
    test.setTimeout(6 * 60_000);
    const jules = await newSender(browser, rig);
    const gift = await sendGift(rig, jules, 'R-lost-claim');
    const maya = Keypair.random();
    const phone = await newPhone(browser, rig);
    const answers: number[] = [];
    await phone.page.route((url) => url.pathname.endsWith('/redeem'), async (route) => {
      const answer = await route.fetch();
      answers.push(answer.status());
      const { replyKey } = (await answer.json()) as { replyKey?: string };
      if (replyKey) keyIn({ replyKey }); // known to the test only, to look for it afterwards
      await route.abort('connectionreset');
    });
    await gotoClaim(phone.page, gift.link);
    await phone.page.getByTestId('wallet-address-input').fill(maya.publicKey());
    await phone.page.getByTestId('claim-confirm').click();
    await expect.poll(() => answers).toEqual([200]);
    await phone.page.waitForTimeout(1500);
    const told = await pageWords(phone);
    const canPressAgain = await phone.page.getByTestId('claim-confirm').isVisible();
    if (canPressAgain) { // the same button again, as anyone would
      await phone.page.unrouteAll();
      const second = phone.page.waitForResponse(isRedeem);
      await phone.page.getByTestId('claim-confirm').click();
      const again = await second;
      expect([again.status(), 'replyKey' in ((await again.json()) as object)], 'pressing again returns no key').toEqual([400, false]);
    }
    await expect.poll(async () => (await payoutOf(rig, gift))?.status, { timeout: RECEIPT_TIMEOUT }).toBe('confirmed');
    const paid = await newPayment(rig, maya.publicKey(), gift.distribution, [], gift.sinceLedger);
    expect(paid.amount).toBe(xlm(3));
    await reloadClaim(phone.page);
    await expect(receiptOf(phone)).toHaveAttribute('data-status', 'confirmed');
    await phone.page.waitForTimeout(1500);
    await expect(offerOf(phone), 'her own browser has no key either').toHaveCount(0);
    const afterReload = await pageWords(phone);
    expectPhoneClean(phone);
    await phone.context.close();
    await opensElsewhere(browser, rig, gift, paid.hash);
    await expectLinkPowerless(rig, (await payoutOf(rig, gift))!.id, gift.token);
    const replay = await withClaimLinksRedacted(() => guest.redeemPass(rig, gift.token, maya.publicKey()));
    expect([replay.status, replay.body.error, 'replyKey' in replay.body]).toEqual([400, 'already_redeemed', false]);
    expect(await repliesOf(gift)).toEqual({ replies: 0, notifications: 0, reads: 0 });
    record('R-lost-claim', { toldAtOnce: told, claimButtonStillThere: canPressAgain, afterReload, payments: 1 });
    await jules.context.close();
  });

  test('R5. two people redeem at the same moment: one key, one payout, and only the key\'s holder can reply', async ({ browser }) => {
    const rig = loadRig();
    test.setTimeout(6 * 60_000);
    const jules = await newSender(browser, rig);
    const gift = await sendGift(rig, jules, 'R-race');
    const wallets = [Keypair.random(), Keypair.random()];
    const answers = await withClaimLinksRedacted(() => Promise.all(wallets.map((w) => guest.redeemPass(rig, gift.token, w.publicKey()))));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 400]);
    const won = answers.findIndex((a) => a.status === 200);
    expect([answers[1 - won].body.error, 'replyKey' in answers[1 - won].body]).toEqual(['already_redeemed', false]);
    const replyKey = keyIn(answers[won].body);
    await expect.poll(async () => (await payoutOf(rig, gift))?.status, { timeout: RECEIPT_TIMEOUT }).toBe('confirmed');
    const payoutId = (await payoutOf(rig, gift))!.id;
    await newPayment(rig, wallets[won].publicKey(), gift.distribution, [], gift.sinceLedger);
    expect(await balanceOf(rig, wallets[1 - won].publicKey()), 'the refused wallet holds nothing').toBeNull();
    await expectLinkPowerless(rig, payoutId, gift.token);
    notes.push('From the one who was paid');
    expect(settled(await recipientCall(rig, 'POST', payoutId, giftReply(replyKey), { text: 'From the one who was paid' }))).toEqual(SAVED);
    expect(await repliesOf(gift)).toEqual({ replies: 1, notifications: 1, reads: 0 });
    record('R-race', { statuses: answers.map((a) => a.status), keysReturned: 1, payouts: 1 });
    await jules.context.close();
  });
});

test.describe('W and M. Promises of revision 2, and the money-map defects: M3 still fails, at its last assertion', () => {
  test.describe.configure({ mode: 'parallel' });

  test('W1. `created` is true exactly once: two tabs, a retry and a later send', async ({ browser }) => {
    const rig = loadRig();
    test.setTimeout(6 * 60_000);
    const jules = await newSender(browser, rig);
    const gift = await sendAndClaim(browser, rig, jules, 'W-created');
    const tabs = ['Tab one speaking', 'Tab two speaking'];
    const answers = await Promise.all(tabs.map((t) => callSend(rig, gift, t)));
    answers.push(await callSend(rig, gift, tabs[0]), await callSend(rig, gift, 'Much later'));
    for (const a of answers) expect(settled(a)).toEqual(settled(answers[0]));
    expect(settled(answers[0])).toEqual(SAVED);
    const kept = (await callOpen(jules.api, only(await readBell(jules.api)).id)).body.text;
    await gift.phone.context.close();
    await jules.context.close();
    expect(answers.map((a) => typeof a.body.created)).toEqual(['boolean', 'boolean', 'boolean', 'boolean']);
    expect(answers.filter((a) => a.body.created)).toHaveLength(1);
    expect(tabs[answers.findIndex((a) => a.body.created)], 'the tab told "created" is the one whose words were kept').toBe(kept);
  });

  test('W3. a browser without a key makes no thank-you request', async ({ browser }) => {
    const rig = loadRig();
    test.setTimeout(6 * 60_000);
    const jules = await newSender(browser, rig);
    const gift = await sendAndClaim(browser, rig, jules, 'W-elsewhere');
    const before = await opensElsewhere(browser, rig, gift, gift.txHash);
    expect(settled(await callSend(rig, gift, 'Only Jules reads this'))).toEqual(SAVED);
    const after = await opensElsewhere(browser, rig, gift, gift.txHash);
    expect(after.besideTheCaption, 'the second browser cannot even tell that a reply was sent').toBe(before.besideTheCaption);
    await gift.phone.context.close();
    await jules.context.close();
    record('W-elsewhere', { secondBrowserShows: before.words, thankYouRequestsItMade: before.thanksCalls });
    expect(before.thanksCalls + after.thanksCalls).toBe(0);
  });

  test('M1. a second claimant who was refused is not told "You received"', async ({ browser }) => {
    const rig = loadRig();
    test.setTimeout(6 * 60_000);
    const jules = await newSender(browser, rig);
    const gift = await sendGift(rig, jules, 'M-second');
    const [first, second] = [Keypair.random(), Keypair.random()];
    const late = await newPhone(browser, rig); // opened the link and typed an address, then waited
    await gotoClaim(late.page, gift.link);
    await late.page.getByTestId('wallet-address-input').fill(second.publicKey());
    const winner = await openAndClaim(browser, rig, gift, first);
    const answered = late.page.waitForResponse(isRedeem);
    await late.page.getByTestId('claim-confirm').click();
    const refusal = await answered;
    expect([refusal.status(), 'replyKey' in ((await refusal.json()) as object)], 'refused, and no key').toEqual([400, false]);
    await expect(receiptOf(late)).toBeVisible();
    const atOnce = await pageWords(late);
    await confirmPaid(rig, gift, first, winner);
    await expect(receiptOf(late)).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
    await late.page.waitForTimeout(1500);
    expect(await balanceOf(rig, second.publicKey()), 'the second person was paid nothing').toBeNull();
    await expect(offerOf(late), 'and is offered no thank-you').toHaveCount(0);
    const words = await pageWords(late);
    record('M1-second-claimant', { paid: 0, theirScreenAtOnce: atOnce, theirScreenOncePaid: words });
    for (const phone of [winner, late]) await phone.context.close();
    await jules.context.close();
    for (const text of [atOnce, words]) expect(text, 'told what happened instead').toMatch(/this gift was already collected.*nothing was sent to the address you entered/i);
    expect(`${atOnce} ${words}`).not.toMatch(/you received|your claim was accepted/i);
  });

  test('M4. a refused second claimant who refreshes is still not told "You received"', async ({ browser }) => {
    const rig = loadRig();
    test.setTimeout(6 * 60_000);
    const jules = await newSender(browser, rig);
    const gift = await sendGift(rig, jules, 'M-second-later');
    const [first, second] = [Keypair.random(), Keypair.random()];
    const late = await newPhone(browser, rig);
    await gotoClaim(late.page, gift.link);
    await late.page.getByTestId('wallet-address-input').fill(second.publicKey());
    const won = await withClaimLinksRedacted(() => guest.redeemPass(rig, gift.token, first.publicKey()));
    expect(won.status).toBe(200);
    keyIn(won.body);
    await late.page.getByTestId('claim-confirm').click();
    await expect(late.page.getByTestId('claim-already-collected'), 'she is told at first').toBeVisible();
    await expect.poll(async () => (await payoutOf(rig, gift))?.status, { timeout: RECEIPT_TIMEOUT }).toBe('confirmed');
    await reloadClaim(late.page);
    await expect(receiptOf(late)).toHaveAttribute('data-status', 'confirmed');
    expect(await balanceOf(rig, second.publicKey()), 'she was paid nothing').toBeNull();
    // What happened to the gift, and to whom it went: the address shown is the other person's, not the one she typed.
    await expect(late.page.getByRole('heading', { name: 'This gift was collected' })).toBeVisible();
    await expect(late.page.getByTestId('thanks-received')).toHaveText(NEUTRAL);
    await expect(late.page.getByTestId('thanks-elsewhere')).toHaveText(ELSEWHERE);
    await expect(offerOf(late)).toHaveCount(0);
    const words = await pageWords(late);
    expect(words).toContain(`Sent to ${first.publicKey().slice(0, 4)}…${first.publicKey().slice(-4)}`);
    expect(words).not.toContain(second.publicKey().slice(-4));
    record('M4-second-claimant-later', { paid: 0, theirScreenAfterARefresh: words });
    await late.context.close();
    await jules.context.close();
    expect(words).not.toMatch(/you received|gift received|your wallet/i);
  });

  test('M3. a gift with a named recipient address is not paid to another wallet without a word', async () => {
    const rig = loadRig();
    test.setTimeout(6 * 60_000);
    const [owner, named, other] = [Keypair.random(), Keypair.random().publicKey(), Keypair.random().publicKey()];
    await friendbot(rig, owner.publicKey());
    const api = await StudioApi.signIn(rig, owner);
    const good = async <T>(call: Promise<{ status: number; body: T & { error?: string } }>): Promise<T> => {
      const answer = await call;
      expect([answer.status, answer.body.error]).toEqual([200, undefined]);
      return answer.body;
    };
    const inbox = `M-named+${Date.now().toString(36)}@inbox.test`;
    const { project } = await good(api.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: 'Named wallet', assetCode: 'XLM', budget: '3' }));
    await good(api.raw('POST', '/api/recipients/bulk', { projectId: project.id, recipients: [{ name: 'Maya', email: inbox, amount: '3', wallet: named }] }));
    await good(api.raw('POST', `/api/qr/projects/${project.id}/standard/prepare`, {}));
    const { deposit } = await api.funding(project.id);
    await good(api.recordDeposit(project.id, await payWithMemo(rig, owner, deposit!.destination, '3', deposit!.memo)));
    await good(api.sendGifts(project.id, 60));
    const link = (await waitForOneMail(rig, { to: inbox })).links.find((l) => l.includes('/claim-pass/')) ?? '';
    const token = new URL(link).pathname.split('/').pop()!;
    credentials.push(token);
    const pageKnows = JSON.stringify((await withClaimLinksRedacted(() => guest.pass(rig, token))).body).includes(named);
    const answer = await withClaimLinksRedacted(() => guest.redeemPass(rig, token, other));
    if (answer.status === 200) {
      keyIn(answer.body);
      await expect.poll(async () => String(await balanceOf(rig, other)), { timeout: RECEIPT_TIMEOUT }).toBe(String(xlm(3)));
      expect(await balanceOf(rig, named), 'the named wallet got nothing').toBeNull();
    }
    record('M3-named-address', { redeemToAnotherWallet: answer.status, claimPageKnowsTheNamedAddress: pageKnows });
    if (answer.status === 200 && !pageKnows) test.fail(true, 'M3: the recipient\'s Stellar address is saved (server/src/routes/recipients.ts) and never read when the gift is redeemed');
    expect(answer.status === 200 && !pageKnows, 'paid to another wallet, and nobody was told').toBe(false);
  });
});

test('F. The reminder: its link collects the gift, and neither emailed link can read or send', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(6 * 60_000);
  const jules = await newSender(browser, rig);
  const gift = await sendGift(rig, jules, 'maya-reminded');
  const { expiresAt } = (await jules.api.recipients(gift.projectId))[0].pass!;
  const known = (await listMail(rig, { to: gift.inbox })).map((m) => m.id);
  resetClock(rig);
  moveClockPast(rig, new Date(Date.parse(expiresAt) - 12 * 3_600_000)); // half a day left: the last-day reminder is due
  await expect.poll(async () => (await listMail(rig, { to: gift.inbox })).length, { timeout: 60_000, message: 'the reminder arrives' }).toBe(2);
  const reminder = (await listMail(rig, { to: gift.inbox })).find((m) => !known.includes(m.id))!;
  const link = reminder.links.find((l) => l.includes('/claim-pass/')) ?? '';
  const token = new URL(link).pathname.split('/').pop()!;
  expect(credentials.includes(token), 'the reminder carries a link of its own').toBe(false);
  credentials.push(token);
  const tokens = [gift.token, token];
  for (const t of tokens) await expectLinkPowerless(rig, 'not-known-yet', t);

  const maya = Keypair.random();
  const phone = await openAndClaim(browser, rig, gift, maya, link);
  const claimed = await confirmPaid(rig, gift, maya, phone);
  for (const t of tokens) await expectLinkPowerless(rig, claimed.payoutId, t);
  expect(settled(await checkReply(rig, claimed)), 'the key from the reminder\'s redemption works').toEqual({ status: 200, body: { senderName: SENDER, reply: null } });
  await seesPaidGift(phone);
  await replies(phone, { own: 'I nearly forgot, thank you' });
  expectPhoneClean(phone);
  await phone.context.close();
  for (const t of tokens) {
    await expectLinkPowerless(rig, claimed.payoutId, t);
    const again = await withClaimLinksRedacted(() => guest.redeemPass(rig, t, maya.publicKey()));
    expect([again.status, 'replyKey' in again.body], 'neither link gives out a key again').toEqual([400, false]);
  }
  for (const l of [gift.link, link]) await opensElsewhere(browser, rig, gift, claimed.txHash, l);
  expect((await callOpen(jules.api, only(await readBell(jules.api)).id)).body.text).toBe('I nearly forgot, thank you');
  expect((await paymentsInto(rig, maya.publicKey(), gift.distribution, gift.sinceLedger)).map((p) => p.amount)).toEqual([xlm(3)]);
  record('F-reminder', { reminderSubject: reminder.subject, linksRefused: tokens.length, keysReturned: 1 });
  await jules.context.close();
});

test('M2. a deposit that lost its memo is pointed out by the money check', async () => {
  const rig = loadRig();
  test.setTimeout(6 * 60_000);
  const owner = Keypair.random();
  await friendbot(rig, owner.publicKey());
  const api = await StudioApi.signIn(rig, owner);
  const { projectId } = await api.createQrEvent({ name: 'Memo forgotten', poolSize: 1, amountXlm: 3, startsInMs: -60_000, endsInMs: 3_600_000 });
  const { deposit } = await api.funding(projectId);
  const horizon = new Horizon.Server(rig.horizon, { allowHttp: true });
  const tx = new TransactionBuilder(await horizon.loadAccount(owner.publicKey()), { fee: '100', networkPassphrase: rig.networkPassphrase })
    .addOperation(Operation.payment({ destination: deposit!.destination, asset: Asset.native(), amount: '3' })).setTimeout(60).build();
  tx.sign(owner);
  const { hash } = await horizon.submitTransaction(tx);
  const refused = await api.recordDeposit(projectId, hash);
  expect([refused.status >= 400, refused.body.error]).toEqual([true, 'deposit_memo_mismatch']);
  expect((await api.funding(projectId)).fundedAtomic, 'the host is not credited').toBe('0');
  const report = execFileSync(process.execPath, ['scripts/rig/ledger-check.mjs'], { encoding: 'utf8', env: process.env });
  expect(report, 'a real reading, not a refusal to run').toContain('equals the expected');
  // The money check names every incoming payment that is credited to no project (it used to count this one as the
  // operator's own float, and this test was an expected failure for it: the marker went with the defect).
  const rows = report.split('\n').filter((l) => /^\s*(WARN|FAIL)/.test(l) && l.includes(hash.slice(0, 8)));
  const mentioned = rows.length > 0;
  record('M2-no-memo', { recordDeposit: refused.body.error, moneyCheckPointsAtIt: mentioned });
  expect(mentioned).toBe(true);
  expect(rows, 'one row for it').toHaveLength(1);
  expect(rows[0], 'which names the sender, the amount and that it has no memo').toMatch(new RegExp(`^\\s*WARN\\b.*credited to no project: 3 XLM from ${owner.publicKey()} in ${hash}, with no memo`));
});

test('D. Totals, every reply addressed to its own sender, and no link, reply key or saved text where it does not belong', async () => {
  const totals = await completed();
  const stored = await db((p) => p.giftThankYou.findMany({ select: { text: true, notification: { select: { walletAddress: true, type: true } }, claimPass: { select: { project: { select: { ownerWallet: true } } } } } }));
  const hashes = new Set(await db(async (p) => [...(await p.claimPass.findMany({ select: { tokenHash: true } })), ...(await p.claimPassToken.findMany({ select: { tokenHash: true } }))].map((t) => t.tokenHash)));
  expect(stored.every((r) => r.notification.type === 'THANK_YOU' && r.notification.walletAddress === r.claimPass.project.ownerWallet)).toBe(true);
  expect([totals.replies, totals.notifications]).toEqual([stored.length, stored.length]);

  const keyHashes = new Set(await db(async (p) => (await p.claimPass.findMany({ where: { replyKeyHash: { not: null } }, select: { replyKeyHash: true } })).map((c) => c.replyKeyHash!)));
  expect(keyHashes.size, 'one key for each collected personal gift').toBe(totals.claims);

  /** Counts what must not be in a place: 64-character values that hash to a link or a key, header names with a value, saved texts. */
  const lookIn = (text: string) => {
    const values = [...new Set(text.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g) ?? [])].map((hex) => createHash('sha256').update(hex).digest('hex'));
    return {
      giftLinks: values.filter((h) => hashes.has(h)).length,
      replyKeys: values.filter((h) => keyHashes.has(h)).length,
      credentialHeaders: (text.match(/(ClaimPass|GiftReply) +[a-f0-9]{16}/gi) ?? []).length,
      sessions: (text.match(/Bearer ey/g) ?? []).length,
      replyTexts: stored.filter((r) => text.includes(r.text) || text.includes(JSON.stringify(r.text).slice(1, -1))).length,
    };
  };
  const nothing = { giftLinks: 0, replyKeys: 0, credentialHeaders: 0, sessions: 0, replyTexts: 0 };

  const rig = loadRig();
  const { logs } = rigFiles('sim', portOffset());
  const logText = readdirSync(logs).filter((f) => f.endsWith('.log')).map((f) => readFileSync(join(logs, f), 'utf8')).join('\n');
  expect(logText.length > 0).toBe(true);
  const { messages } = (await (await fetch(`${rig.mailSink}/api/messages`)).json()) as { messages: Array<{ id: string }> };
  const mailText = (await Promise.all(messages.map(async (m) => (await fetch(`${rig.mailSink}/api/messages/${encodeURIComponent(m.id)}`)).text()))).join('\n');
  // Every row of every table, as text: the raw key must be stored nowhere, and a reply only in its own table.
  const rows = await db(async (p) => {
    const tables = await p.$queryRaw<Array<{ name: string }>>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
    return Promise.all(tables.map(async ({ name }) => ({ name, text: (await p.$queryRawUnsafe<Array<{ row: string }>>(`SELECT row_to_json(t)::text AS row FROM "${name.replaceAll('"', '')}" t`)).map((r) => r.row).join('\n') })));
  });
  const found = { logs: lookIn(logText), mail: lookIn(mailText), database: lookIn(rows.map((r) => r.text).join('\n')) };
  const tablesWithReplyText = rows.filter((r) => lookIn(r.text).replyTexts > 0).map((r) => r.name);
  record('D-totals', { ...totals, emailsDelivered: await db((p) => p.outbox.count({ where: { type: 'EMAIL_SEND', processedAt: { not: null } } })), lookedFor: { links: hashes.size, replyKeys: keyHashes.size, replies: stored.length, mails: messages.length, tables: rows.length }, found, tablesWithReplyText });
  expect(found.logs).toEqual(nothing);
  expect(found.mail.giftLinks, 'the search works: the emails do carry their links').toBeGreaterThan(0);
  expect({ ...found.mail, giftLinks: 0 }).toEqual(nothing);
  expect(found.database.replyKeys, 'only a digest of the key is stored').toBe(0);
  expect(tablesWithReplyText).toHaveLength(1);
});
