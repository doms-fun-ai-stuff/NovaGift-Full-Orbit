import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi, guest } from '../support/api';
import { expectCounters, guestBrowser, hostBrowser, xlmText } from '../support/browser';
import { pressToCreate } from '../support/creations';
import { friendbot, waitForTransaction, xlm } from '../support/ledger';
import { listMail, waitForOneMail } from '../support/mail';
import { ledgerWords, loadRig, type Rig } from '../support/rig';
import { balanceOf, createQrEventPaced, expectReceipt, gotoClaim, latestLedger, newPayment, paymentsInto, readTx, watchReceipts, watchWallet, withClaimLinksRedacted } from '../support/rehearsal-kit';

/**
 * The recipient's side of a front-door gift on today's build: (1) a link preview consumes nothing, (2) Maya finds
 * the gift with only her email, with an existing wallet and with a first-time one, (3) the sender and Maya can each
 * finish later. What the screens say is recorded in test-results/rehearsal/gift-recipient-<run>.json (no links, no
 * tokens); a missing recovery is recorded or declared with test.fail, never worked around. Part 3a also holds defect
 * D1 (a second payment from another browser), now fixed, with its neighbours: the payment that never left, two tabs,
 * a slow look, a failed look, the front door and a QR project.
 *
 * Since the deposit reservation the look for an earlier payment is the server's: the page asks it to prepare and
 * reserve the payment (POST .../deposits/prepare) before any wallet is asked, and again after the wallet signed;
 * Check again asks it only to look (POST .../deposits/reconcile). "The wallet was asked" is counted as a transaction
 * the server released to the page, "paid" as a transaction the page submitted (watchWallet in ../support/rehearsal-kit).
 *
 * Two rules of the server show in part 3a. (1) While another browser's payment for the project is inside its time limit
 * (120 seconds), a press of the pay button makes NovaGift look that one payment up on Stellar (at most once every 15
 * seconds for a project and wallet): has it arrived, it is recorded and the wallet is not asked, at the first press
 * (the D1 cases); has it not, the page says that a payment is in progress and until when, and offers Check again (the
 * case of the payment that never left the wallet). (2) NovaGift's full look for one project and wallet runs at most
 * every 15 seconds: asked sooner, the page says that it is looking once more and how long that takes, waits, and asks
 * again (the failed-look case, where Check again comes within seconds of the first browser's payment).
 *
 * Sim only. Run: RIG_PORT_OFFSET=<offset> node scripts/rehearsal/gift-recipient.mjs (it also restarts the API on request).
 */

const NOTE = 'Thanks for being part of launch night.';
const SENDER = 'Jules';
const SENT_TIMEOUT = 120_000;
const RECEIPT_TIMEOUT = 90_000;
const RESTART_REQUEST = resolve('test-results/rehearsal/restart-api.request');
const RECORDS = resolve(`test-results/rehearsal/gift-recipient-${Date.now().toString(36)}.json`);
const records: Record<string, unknown> = { build: 'd876532 + claim fix + thank-you + account-switch fix + D1 fix + deposit reservation', mode: 'sim' };
const record = (key: string, value: unknown) => {
  records[key] = value;
  mkdirSync(dirname(RECORDS), { recursive: true });
  writeFileSync(RECORDS, `${JSON.stringify(records, null, 2)}\n`);
};
const tokenOf = (link: string) => new URL(link).pathname.split('/').pop()!;
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

interface Sent {
  sender: Keypair;
  api: StudioApi;
  projectId: string;
  inbox: string;
  link: string;
  distribution: string;
  sinceLedger: number;
}

/**
 * What a page did towards its wallet. released(): transactions NovaGift released to it to sign (exactly one release
 * precedes every wallet request, so 0 means the wallet was not asked); submitted(): transactions it sent to the ledger.
 */
const countWalletPayments = watchWallet;
/** The server's answers "a payment for this project is already in progress" to this page, each with the time limit it named. */
function inProgressAnswers(page: Page): string[] {
  const limits: string[] = [];
  page.on('response', async (res) => {
    if (res.status() !== 409 || !new URL(res.url()).pathname.endsWith('/deposits/prepare')) return;
    const body = (await res.json().catch(() => null)) as { error?: string; attempt?: { validUntil?: string } } | null;
    if (body?.error === 'funding_in_progress' && body.attempt?.validUntil) limits.push(body.attempt.validUntil);
  });
  return limits;
}
/** NovaGift's looks that it put off for this page (429 look_throttled to prepare or reconcile: it looked for this project and wallet less than 15 seconds ago). */
function looksPutOff(page: Page): string[] {
  const putOff: string[] = [];
  page.on('response', async (res) => {
    const path = new URL(res.url()).pathname;
    if (res.status() !== 429 || !/\/deposits\/(prepare|reconcile)$/.test(path)) return;
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    if (body?.error === 'look_throttled') putOff.push(path.split('/').pop()!);
  });
  return putOff;
}
/** While NovaGift puts a look off, as recordSaid keeps it (the seconds evened out). */
const LOOKING_ONCE_MORE = 'NovaGift looked for payments for this project a moment ago and is looking once more. This takes about N seconds, and your wallet is not asked meanwhile.';

async function fillGift(page: Page, inbox: string) {
  await page.goto('/create');
  await expect(page.getByTestId('gift-send')).toBeVisible();
  await page.getByTestId('gift-amount').fill('3');
  await page.getByTestId('gift-email').fill(inbox);
  await page.getByTestId('gift-sender-name').fill(SENDER);
  await page.getByTestId('gift-note').fill(NOTE);
  await page.getByRole('group', { name: 'Gift type' }).getByRole('button', { name: 'Blue Seal' }).click();
}

async function newSender(rig: Rig) {
  const sender = Keypair.random();
  await friendbot(rig, sender.publicKey());
  return { sender, api: await StudioApi.signIn(rig, sender) };
}

/** A fresh sender emails 3 XLM in a Blue Seal with the launch-night note, through the front door. */
async function sendGift(browser: Browser, rig: Rig, name: string): Promise<Sent> {
  const { sender, api } = await newSender(rig);
  const inbox = `${name}+${Date.now().toString(36)}@inbox.test`;
  const sinceLedger = await latestLedger(rig);
  const since = new Date();
  const s = await hostBrowser(browser, rig, sender);
  await fillGift(s.page, inbox);
  await pressToCreate(s.page, () => s.page.getByTestId('gift-send').click());
  await expect(s.page.getByTestId('gift-sent')).toBeVisible({ timeout: SENT_TIMEOUT });
  const projectId = ((await s.page.getByTestId('gift-studio-link').getAttribute('href')) ?? '').split('/').pop()!;
  await s.context.close();
  const mail = await waitForOneMail(rig, { to: inbox, subject: new RegExp(`^${SENDER} sent you a gift$`), since });
  const link = mail.links.find((l) => l.includes('/claim-pass/')) ?? '';
  expect(link !== '', 'the email carries the gift link').toBe(true);
  return { sender, api, projectId, inbox, link, distribution: (await api.funding(projectId)).deposit!.destination, sinceLedger };
}

/** Everything about a gift that a preview could change. */
async function giftState(rig: Rig, gift: Sent) {
  const { project } = (await gift.api.raw<{ project: { recipients: Array<{ status: string; updatedAt: string; pass: { status: string; redeemedAt: string | null; walletAddress: string | null } }> } }>('GET', `/api/qr/projects/${gift.projectId}`)).body;
  const funding = await gift.api.funding(gift.projectId);
  const bell = await gift.api.raw<{ data: { totalUnread: number; recentNotifications: unknown[] } }>('GET', '/api/notifications');
  const [r] = project.recipients;
  return {
    recipient: [r.status, r.updatedAt, r.pass.status, r.pass.redeemedAt, r.pass.walletAddress],
    money: [funding.fundedAtomic, funding.reservedAtomic, funding.paidAtomic, funding.availableAtomic],
    payouts: (await gift.api.payouts(gift.projectId)).length,
    senderBell: [bell.body.data.totalUnread, bell.body.data.recentNotifications.length],
    emailsToRecipient: (await listMail(rig, { to: gift.inbox })).length,
  };
}

/** What a messaging app reads from the HTML alone. */
function previewOf(html: string) {
  const meta = [...html.matchAll(/<meta\b[^>]*>/gi)].map(([tag]) => ({
    name: /(?:name|property)="([^"]+)"/i.exec(tag)?.[1] ?? '',
    content: /content="([^"]*)"/i.exec(tag)?.[1] ?? '',
  }));
  const text = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
  return {
    title: /<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? null,
    description: meta.find((m) => /^(og:|twitter:)?description$/i.test(m.name))?.content ?? null,
    image: meta.find((m) => /^(og|twitter):image/i.test(m.name))?.content ?? null,
    openGraphTags: meta.filter((m) => /^(og|twitter):/i.test(m.name)).length,
    icons: [...html.matchAll(/<link rel="(?:icon|alternate icon)"[^>]*href="([^"]+)"/gi)].map((m) => m[1]),
    text: squash(text),
  };
}

/** The Activity page and the bell, as this signed-in wallet's owner sees them. */
async function activityAndBell(page: Page) {
  await page.goto('/activity');
  await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible();
  await expect(page.getByText(/No activity found|Failed to load activity/).or(page.locator('main table')).first()).toBeVisible();
  const activity = squash(await page.locator('main').first().innerText()).slice(0, 200);
  await page.reload(); // the bell reads once per page load, then every 30 s
  const bell = page.getByRole('button', { name: /^Notifications, / });
  const label = await bell.getAttribute('aria-label');
  await bell.click();
  const empty = await page.getByText('No notifications yet').isVisible();
  return { activity, bell: label, bellSaysNoNotifications: empty };
}

/** Maya opens the gift from her email: the chosen look, the note, the sender and 3 XLM. */
async function expectGiftShown(page: Page) {
  await expect(page.locator('.nv-stage').first()).toHaveAttribute('data-wrap', 'wax');
  await expect(page.getByText(NOTE).first()).toBeVisible();
  await expect(page.getByText(`${SENDER} sent you a gift.`)).toBeVisible();
  await expect(page.getByTestId('claim-amount')).toHaveText(xlmText(3));
}

async function restartApi() {
  mkdirSync(dirname(RESTART_REQUEST), { recursive: true });
  writeFileSync(RESTART_REQUEST, '');
  await expect.poll(() => existsSync(RESTART_REQUEST), { timeout: 60_000, message: 'gift-recipient.mjs restarted the API' }).toBe(false);
}

test.beforeEach(() => test.skip(loadRig().mode !== 'sim', 'sim only'));

test('1. A link preview consumes, changes and reveals nothing; the gift then opens and pays once', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(5 * 60_000);
  const gift = await sendGift(browser, rig, 'maya-preview');
  const maya = Keypair.random();
  await friendbot(rig, maya.publicKey());
  const before = await giftState(rig, gift);
  expect(before.recipient.slice(2)).toEqual(['ISSUED', null, null]);

  await test.step('five plain GETs and one HEAD, no scripts run', async () => {
    const agents = ['WhatsApp/2.23.20.0', 'facebookexternalhit/1.1', 'Slackbot-LinkExpanding 1.0', 'TelegramBot (like TwitterBot)', 'Twitterbot/1.0'];
    const previews: ReturnType<typeof previewOf>[] = [];
    for (const agent of agents) {
      const res = await fetch(gift.link, { headers: { 'user-agent': agent, accept: 'text/html' } });
      expect(res.status).toBe(200);
      const html = await res.text();
      for (const secret of [NOTE, SENDER, gift.inbox, '3 XLM']) expect(html.includes(secret), 'the page source reveals nothing of the gift').toBe(false);
      previews.push(previewOf(html));
    }
    const head = await fetch(gift.link, { method: 'HEAD' });
    expect(new Set(previews.map((p) => JSON.stringify(p))).size, 'every preview reads the same').toBe(1);
    record('1 preview', { fetches: agents.length, headStatus: head.status, ...previews[0] });
    expect(await giftState(rig, gift), 'previews changed nothing').toEqual(before);
  });

  await test.step('a scanner that does run the page\'s scripts changes nothing either', async () => {
    const scanner = await guestBrowser(browser, rig);
    await gotoClaim(scanner.page, gift.link);
    await expectGiftShown(scanner.page);
    await scanner.context.close();
    expect(await giftState(rig, gift), 'a scripted visit changed nothing').toEqual(before);
    record('1 scripted scanner', 'sees the note, sender, amount and design (anyone with the link does); nothing changed');
  });

  await test.step('Maya opens it afterwards and is paid exactly once', async () => {
    const start = (await balanceOf(rig, maya.publicKey()))!;
    const phone = await guestBrowser(browser, rig, true);
    const polled = watchReceipts(phone.page);
    await gotoClaim(phone.page, gift.link);
    await expectGiftShown(phone.page);
    await phone.page.getByTestId('wallet-address-input').fill(maya.publicKey());
    await phone.page.getByTestId('claim-confirm').click();
    await expect(phone.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
    const paid = await newPayment(rig, maya.publicKey(), gift.distribution, [], gift.sinceLedger);
    expect([paid.type, paid.amount]).toEqual(['payment', xlm(3)]);
    await expectReceipt(phone.page, paid.hash, polled);
    expect((await balanceOf(rig, maya.publicKey()))! - start).toBe(xlm(3));
    await phone.context.close();
  });
});

for (const wallet of ['existing', 'first-time'] as const) {
  test(`2. Maya finds the gift with only her email (${wallet} wallet)`, async ({ browser }) => {
    const rig = loadRig();
    test.setTimeout(5 * 60_000);
    const gift = await sendGift(browser, rig, `maya-${wallet}`);
    const maya = Keypair.random();
    if (wallet === 'existing') await friendbot(rig, maya.publicKey());
    const start = (await balanceOf(rig, maya.publicKey())) ?? 0n;
    expect(start > 0n).toBe(wallet === 'existing');
    const seen: Record<string, unknown> = {};

    if (wallet === 'existing') {
      await test.step('without the email: her own wallet, signed in to the app, shows no trace of the gift', async () => {
        const hers = await hostBrowser(browser, rig, maya);
        seen.signedInBeforeClaim = await activityAndBell(hers.page);
        await hers.context.close();
      });
    }

    await test.step('from the email: the exact design and note, then one 3 XLM credit', async () => {
      const phone = await guestBrowser(browser, rig, true);
      const polled = watchReceipts(phone.page);
      await gotoClaim(phone.page, gift.link);
      await expectGiftShown(phone.page);
      expect(await gift.api.payouts(gift.projectId), 'opening pays nothing').toEqual([]);
      await phone.page.getByTestId('wallet-address-input').fill(maya.publicKey());
      await phone.page.getByTestId('claim-confirm').click();
      await expect(phone.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
      const paid = await newPayment(rig, maya.publicKey(), gift.distribution, [], gift.sinceLedger);
      expect([paid.type, paid.amount]).toEqual([wallet === 'existing' ? 'payment' : 'create_account', xlm(3)]);
      expect((await balanceOf(rig, maya.publicKey()))! - start).toBe(xlm(3));
      await expectReceipt(phone.page, paid.hash, polled);
      await expect(phone.page.getByText(NOTE).first(), 'the receipt keeps the note').toBeVisible();
      await expect(phone.page.locator('.nv-stage').first(), 'the receipt keeps the design').toHaveAttribute('data-wrap', 'wax');
      const { tx } = (await readTx(rig, paid.hash))!;
      seen.whatHerWalletAloneShows = { from: 'NovaGift distribution account, not the sender', operation: paid.type, memo: tx.memo_type };
      seen.receiptPage = squash(await phone.page.locator('main').innerText()).replace(/[0-9a-f]{64}/g, (h) => `${h.slice(0, 3)}…`);
      seen.thankYouControl = await phone.page.getByRole('button', { name: /thank|reply/i }).count();
      await phone.context.close();
    });

    await test.step('afterwards: what Maya and the sender see in Activity and the bell', async () => {
      const hers = await hostBrowser(browser, rig, maya);
      seen.mayaAfterClaim = await activityAndBell(hers.page);
      await hers.context.close();
      const s = await hostBrowser(browser, rig, gift.sender);
      seen.senderAfterClaim = await activityAndBell(s.page);
      await s.page.goto(`/studio/projects/${gift.projectId}`);
      await expect(s.page.getByTestId('recipient-status')).toHaveText('Paid');
      const studio = squash(await s.page.locator('main').first().innerText());
      seen.senderStudioPage = { status: 'Paid', showsNote: studio.includes(NOTE), showsDesign: (await s.page.locator('.nv-stage').count()) > 0 };
      await s.context.close();
    });
    record(`2 ${wallet} wallet`, seen);
  });
}

/** The API calls a page makes from now on, as "METHOD path" with ids evened out (no query, no bodies). */
function apiCalls(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname;
    if (/^\/(api|auth)\//.test(path)) calls.push(`${req.method()} ${path.replace(/\/projects\/[^/]+/, '/projects/:id')}`);
  });
  return calls;
}

/** What the page said in its status and alert lines from now on, in order, each sentence once (seconds and hashes evened out). */
async function recordSaid(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const said: string[] = [];
    (window as unknown as { saidSoFar: string[] }).saidSoFar = said;
    const read = () =>
      document.querySelectorAll('[role="status"], [role="alert"]').forEach((el) => {
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/[0-9a-f]{64}/g, '<hash>').replace(/about \d+ seconds/, 'about N seconds').replace(/in \d+ seconds/, 'in N seconds');
        if (text && !said.includes(text)) said.push(text);
      });
    new MutationObserver(read).observe(document.body, { subtree: true, childList: true, characterData: true });
    read();
  });
  return () => page.evaluate(() => (window as unknown as { saidSoFar: string[] }).saidSoFar);
}

const FOUND_EARLIER = 'A payment for this project was already on Stellar. It is recorded now, and your wallet was not asked to pay again.';
const CANNOT_CHECK =
  'NovaGift could not check Stellar for an earlier payment, so your wallet was not asked. A payment you already approved may still be on its way. Press Check again in a moment.';
const FUNDED = /^\s*Funded\s*$/;

/**
 * Look for a missing payment, pressed as a person does: when NovaGift answers that it looked a moment ago (this
 * button's look is allowed once per project every 15 seconds), they wait as told and press again.
 */
async function lookForMissingPayment(page: Page): Promise<{ toldToWait: boolean }> {
  const answer = page.getByText(/Found and recorded|No unrecorded payment for this project was found/);
  const later = page.getByText(/NovaGift looked for payments a moment ago\. Try again in \d+ seconds\./);
  await page.getByTestId('deposit-scan').click();
  await expect(answer.or(later).first()).toBeVisible();
  if (!(await later.isVisible())) return { toldToWait: false };
  const seconds = Number(/in (\d+) seconds/.exec(await later.innerText())![1]);
  expect(seconds, 'the stated wait is at most the 15 seconds between looks').toBeLessThanOrEqual(15);
  await page.waitForTimeout((seconds + 1) * 1000);
  await page.getByTestId('deposit-scan').click();
  return { toldToWait: true };
}

/**
 * The sender approves; the browser closes with the payment on the ledger but not yet recorded (or not yet submitted).
 * `keepBrowser` closes only the tab, so the same browser (its storage) can open another one. There the record call is
 * refused as a lost connection instead of being held: closing only a tab lets a held request go on to the server
 * (seen in this rehearsal: the deposit was recorded as the tab closed), which closing the whole browser does not.
 *
 * 'signed, not submitted' leaves more than an unpaid gift: NovaGift reserved that payment before the wallet signed
 * it, and until the ledger proves that its time limit (120 seconds) ran out, it counts as a payment that may still
 * arrive. Only the cases about that situation use it; a case that just needs an unpaid gift uses unpaidGift.
 */
async function closeRightAfterApproval(browser: Browser, rig: Rig, name: string, when: 'paid, not recorded' | 'signed, not submitted', keepBrowser = false) {
  const { sender, api } = await newSender(rig);
  const inbox = `${name}+${Date.now().toString(36)}@inbox.test`;
  const sinceLedger = await latestLedger(rig);
  const s = await hostBrowser(browser, rig, sender);
  const prompts = countWalletPayments(s.page);
  // The time limit of the payment NovaGift prepares for this browser (its reservation), as the server names it.
  let reservedUntil = 0;
  s.page.on('response', async (res) => {
    if (res.status() !== 200 || !new URL(res.url()).pathname.endsWith('/deposits/prepare')) return;
    const body = (await res.json().catch(() => null)) as { attempt?: { validUntil?: string } } | null;
    if (body?.attempt?.validUntil) reservedUntil = Date.parse(body.attempt.validUntil);
  });
  const pattern = when === 'paid, not recorded' ? '**/api/qr/projects/*/deposits' : '**/transactions';
  const reached = new Promise<void>((seen) => {
    void s.page.route(pattern, (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      seen();
      return keepBrowser ? route.abort('connectionreset') : undefined;
    });
  });
  await fillGift(s.page, inbox);
  await pressToCreate(s.page, () => s.page.getByTestId('gift-send').click());
  await reached;
  const released = await prompts.released(); // read before the page goes: its answers cannot be read afterwards
  await expect.poll(() => reservedUntil, { message: 'NovaGift named the time limit of the payment it prepared' }).toBeGreaterThan(0);
  if (keepBrowser) await s.page.close();
  else await s.context.close();
  const [project] = await api.projects();
  const funding = await api.funding(project.id);
  const distribution = funding.deposit!.destination;
  const payments = () => paymentsInto(rig, distribution, sender.publicKey(), sinceLedger);
  expect((await payments()).length).toBe(when === 'paid, not recorded' ? 1 : 0);
  expect(funding.deposits.length, 'NovaGift has recorded no payment for this gift').toBe(0);
  expect(released, 'the wallet was asked once: one transaction was released to the page').toBe(1);
  expect(prompts.submitted(), 'and the page sent it towards the ledger once').toBe(1);
  return { sender, api, inbox, projectId: project.id, payments, context: s.context, reservedUntil };
}

/**
 * A gift made through the front door that nobody paid for and nobody is about to pay for: the request that would
 * prepare its payment never reaches NovaGift (the connection drops), so nothing is reserved and no wallet is asked;
 * then the browser closes. For cases that only need an unpaid gift in another browser.
 */
async function unpaidGift(browser: Browser, rig: Rig, name: string) {
  const { sender, api } = await newSender(rig);
  const inbox = `${name}+${Date.now().toString(36)}@inbox.test`;
  const sinceLedger = await latestLedger(rig);
  const s = await hostBrowser(browser, rig, sender);
  const prompts = countWalletPayments(s.page);
  await s.page.route('**/api/qr/projects/*/deposits/prepare', (route) => route.abort('connectionreset'));
  await fillGift(s.page, inbox);
  await pressToCreate(s.page, () => s.page.getByTestId('gift-send').click());
  await expect(s.page.getByTestId('gift-pay-error')).toHaveText(CANNOT_CHECK, { timeout: SENT_TIMEOUT });
  expect([await prompts.released(), prompts.submitted()], 'nothing was released to the wallet and nothing was sent').toEqual([0, 0]);
  await s.context.close();
  const [project] = await api.projects();
  const funding = await api.funding(project.id);
  const distribution = funding.deposit!.destination;
  const payments = () => paymentsInto(rig, distribution, sender.publicKey(), sinceLedger);
  expect(await payments()).toEqual([]);
  expect([funding.deposits.length, funding.shortfallAtomic], 'unpaid: 3 XLM is due').toEqual([0, String(xlm(3))]);
  return { sender, api, inbox, projectId: project.id, payments };
}

/** The money a gift's project holds, as NovaGift recorded it. */
async function recordedMoney(gift: { api: StudioApi; projectId: string }) {
  const { fundedAtomic, excessAtomic, deposits } = await gift.api.funding(gift.projectId);
  return { fundedAtomic, excessAtomic, deposits: deposits.length };
}

test('3a. The sender\'s tab closes right after approval: another browser finds the payment and finishes, with no second payment', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(5 * 60_000);
  const gift = await closeRightAfterApproval(browser, rig, 'maya-later', 'paid, not recorded');
  const since = new Date();
  const s = await hostBrowser(browser, rig, gift.sender);
  const prompts = countWalletPayments(s.page);
  await s.page.goto('/create');
  await expect(s.page.getByTestId('gift-send').or(s.page.getByTestId('gift-continue'))).toBeVisible();
  await s.page.waitForTimeout(3000);
  const frontDoor = squash(await s.page.locator('main').first().innerText());
  const seen: Record<string, unknown> = {
    frontDoorOffersToContinue: await s.page.getByTestId('gift-continue').isVisible(),
    frontDoorMentionsTheGift: frontDoor.includes(gift.inbox),
  };
  await s.page.goto('/studio/projects');
  await s.page.getByText(`Gift for ${gift.inbox}`).first().click();
  await expect(s.page).toHaveURL(new RegExp(`/studio/projects/${gift.projectId}`));
  await expect(s.page.getByTestId('funding-status')).toBeVisible();
  await s.page.waitForTimeout(20_000); // does the page or the server find the payment by itself?
  seen.studioAfter20s = await s.page.getByTestId('funding-status').innerText();
  seen.studioOffersToPayAgain = await s.page.getByTestId('fund-with-wallet').isEnabled().catch(() => false);
  await s.page.getByTestId('deposit-scan').click();
  await expect(s.page.getByTestId('funding-status')).toHaveText(FUNDED, { timeout: 60_000 });
  await s.page.getByTestId('standard-send').click();
  await expect(s.page.getByTestId('recipient-status')).toHaveText('Sent, waiting for claim');
  const mail = await waitForOneMail(rig, { to: gift.inbox, since });
  const pass = await guest.pass(rig, tokenOf(mail.links.find((l) => l.includes('/claim-pass/'))!));
  expect([pass.body.note, pass.body.senderName, pass.body.presentation?.wrap], 'the note, name and look survived').toEqual([NOTE, SENDER, 'wax']);
  const asked = [await prompts.released(), prompts.submitted()];
  await s.context.close();
  expect(asked, 'the second browser never asked the wallet to pay: nothing released to it, nothing sent').toEqual([0, 0]);
  expect((await gift.payments()).map((p) => p.amount)).toEqual([xlm(3)]);
  record('3a other browser, payment on the ledger', seen);
});

// Defect D1 (found on d876532 + claim fix, fixed in src/components/studio/useEventDeposit.ts): Studio in another browser said
// "Not funded" and its pay button took a second 3 XLM, because nothing looked for the first payment before the wallet was
// asked. Now the press asks the server to prepare the payment: the first browser's payment is still inside its time limit,
// so the server looks that one payment up on Stellar, finds it, records it and releases no transaction, and the wallet is
// never asked.
test('3a. D1: with that payment unrecorded, "pay" in Studio from another browser finds it and does not pay a second time', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(5 * 60_000);
  const gift = await closeRightAfterApproval(browser, rig, 'maya-twice', 'paid, not recorded');
  const since = new Date();
  const s = await hostBrowser(browser, rig, gift.sender);
  const prompts = countWalletPayments(s.page);
  await s.page.goto(`/studio/projects/${gift.projectId}`);
  await expect(s.page.getByTestId('funding-status')).toHaveText(/Not funded/); // what NovaGift has recorded so far
  const said = await recordSaid(s.page);
  await s.page.getByTestId('fund-with-wallet').click();
  await expect(s.page.getByTestId('funding-status')).toHaveText(FUNDED, { timeout: 60_000 });
  await expect(s.page.getByText(FOUND_EARLIER)).toBeVisible();
  await expect(s.page.getByTestId('fund-with-wallet'), 'nothing is due, so there is nothing to press').toBeDisabled();
  expect([await prompts.released(), prompts.submitted()], 'the wallet was never asked in the second browser').toEqual([0, 0]);
  const amounts = (await gift.payments()).map((p) => String(p.amount));
  expect(amounts, 'the sender paid 3 XLM once').toEqual([String(xlm(3))]);
  expect(await recordedMoney(gift)).toEqual({ fundedAtomic: String(xlm(3)), excessAtomic: '0', deposits: 1 });
  // The safe next step: send the gift that is now paid for.
  await s.page.getByTestId('standard-send').click();
  await expect(s.page.getByTestId('recipient-status')).toHaveText('Sent, waiting for claim');
  await waitForOneMail(rig, { to: gift.inbox, since });
  record('3a D1 pay pressed in Studio from another browser', { paymentsOnLedger: amounts, ...(await recordedMoney(gift)), walletRequests: await prompts.released(), pageSaid: await said() });
  await s.context.close();
  expect((await gift.payments()).length).toBe(1);
});

test('3a. The browser closes after signing, before submitting: nothing is paid and Studio says what is due', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(5 * 60_000);
  const gift = await closeRightAfterApproval(browser, rig, 'maya-unsent', 'signed, not submitted');
  const s = await hostBrowser(browser, rig, gift.sender);
  await s.page.goto(`/studio/projects/${gift.projectId}`);
  const { toldToWait } = await lookForMissingPayment(s.page);
  await expect(s.page.getByText(/No unrecorded payment for this project was found/)).toBeVisible();
  record('3a other browser, never submitted', { studio: await s.page.getByTestId('funding-status').innerText(), due: await s.page.getByTestId('funding-amount-due').innerText(), toldToWaitBeforeLooking: toldToWait });
  await expect(s.page.getByTestId('recipient-status')).toHaveText('Not sent yet');
  await s.context.close();
  expect(await gift.payments()).toEqual([]);
  expect(await listMail(rig, { to: gift.inbox })).toEqual([]);
});

// Changed by the deposit reservation. The first browser's payment was reserved by NovaGift before the wallet signed it.
// It never left the wallet, but only the ledger can prove that: until a ledger has closed more than 5 seconds after its
// time limit (120 seconds), the payment may still arrive, and no other window is given a second one. So the other
// browser is first told that a payment is in progress and until when (NovaGift looked that payment up and did not find
// it), and is offered Check again; once the ledger has proven that it never arrived, one press pays, exactly once. This
// is the one case of this spec that waits out a reservation (a little over two minutes).
test('3a. D1 neighbour: the first payment never left the wallet, so the sender can still pay from another browser, exactly once', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(8 * 60_000);
  const gift = await closeRightAfterApproval(browser, rig, 'maya-once', 'signed, not submitted');
  const since = new Date();
  const s = await hostBrowser(browser, rig, gift.sender);
  const prompts = countWalletPayments(s.page);
  const limits = inProgressAnswers(s.page);
  await s.page.goto(`/studio/projects/${gift.projectId}`);
  await expect(s.page.getByTestId('funding-amount-due')).toHaveText(xlmText(3));
  const said = await recordSaid(s.page);

  // While the first payment may still arrive: told so, with its time limit, and the wallet is not asked.
  await s.page.getByTestId('fund-with-wallet').click();
  const refusal = s.page.getByTestId('funding-error');
  await expect(refusal).toHaveText(
    /^A payment for this project is already in progress, so your wallet was not asked\. It was prepared in another window, on another device or before this page was loaded, and can be completed until \S.*\. If it is not completed, press again about ten seconds after that, or press Check again now\.$/,
  );
  await expect(s.page.getByTestId('deposit-recheck'), 'Check again is offered: it has NovaGift look for that payment now').toHaveText('Check again');
  await expect.poll(() => limits.length, { message: 'the server named the time limit of the payment in progress' }).toBe(1);
  const until = Date.parse(limits[0]);
  expect(until, 'the time limit of the payment the first browser was given').toBe(gift.reservedUntil);
  expect(until - Date.now(), 'a limit of at most 120 seconds, still ahead').toBeGreaterThan(0);
  expect(until - Date.now()).toBeLessThanOrEqual(120_000);
  expect(await refusal.innerText(), 'the page shows that very time').toContain(`can be completed until ${await s.page.evaluate((at) => new Date(at).toLocaleTimeString(), until)}.`);
  await expect(s.page.getByTestId('funding-status')).toHaveText(/Not funded/);
  await expect(s.page.getByTestId('fund-with-wallet'), 'paying is not paused: this browser holds no payment of its own').toBeEnabled();
  expect([await prompts.released(), prompts.submitted()], 'nothing was released to this wallet, and nothing was sent').toEqual([0, 0]);
  expect(await gift.payments(), 'and nothing is on the ledger').toEqual([]);

  // After the limit the simulated ledger closes (every 5 seconds); NovaGift wants a ledger closed more than 5 seconds past it.
  const waited = Math.max(0, until + 11_000 - Date.now());
  await s.page.waitForTimeout(waited);
  await expect(async () => {
    if (await s.page.getByTestId('fund-with-wallet').isEnabled()) await s.page.getByTestId('fund-with-wallet').click();
    await expect(s.page.getByTestId('funding-status')).toHaveText(FUNDED, { timeout: 20_000 });
  }, 'once the ledger has proven that the first payment never arrived, a press pays').toPass({ timeout: 120_000, intervals: [5_000] });
  await expect(s.page.getByTestId('funding-verified')).toContainText(`Deposit of 3 XLM verified on ${ledgerWords(rig)}.`);
  await expect(s.page.getByTestId('fund-with-wallet')).toBeDisabled();
  expect([await prompts.released(), prompts.submitted()], 'the wallet was asked once: one transaction released, one sent').toEqual([1, 1]);
  expect((await gift.payments()).map((p) => p.amount)).toEqual([xlm(3)]);
  const pageSaid = await said();
  // A reload and another look change nothing: still one payment, nothing more to pay.
  await s.page.reload();
  await expect(s.page.getByTestId('funding-status')).toHaveText(FUNDED);
  await expect(s.page.getByTestId('fund-with-wallet')).toBeDisabled();
  await s.page.getByTestId('standard-send').click();
  await expect(s.page.getByTestId('recipient-status')).toHaveText('Sent, waiting for claim');
  await waitForOneMail(rig, { to: gift.inbox, since });
  record('3a D1 neighbour, first payment never left', { walletRequests: await prompts.released(), waitedForTheReservationMs: waited, refusedPrepares: limits.length, ...(await recordedMoney(gift)), pageSaid });
  await s.context.close();
  expect(await recordedMoney(gift)).toEqual({ fundedAtomic: String(xlm(3)), excessAtomic: '0', deposits: 1 });
  expect((await gift.payments()).length).toBe(1);
});

test('3a. D1 neighbour: two tabs of the same browser share the payment\'s record, so the second tab never offers to pay', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(5 * 60_000);
  const gift = await closeRightAfterApproval(browser, rig, 'maya-tabs', 'paid, not recorded', true);
  const tab = await gift.context.newPage();
  const prompts = countWalletPayments(tab);
  await tab.goto(`/studio/projects/${gift.projectId}`);
  // The record made when the wallet signed is in this browser's storage: the tab shows the payment and checks it by itself.
  await expect(tab.getByTestId('funding-pending').or(tab.getByTestId('funding-verified')).first()).toBeVisible();
  const payOffered = await tab.getByTestId('fund-with-wallet').isEnabled();
  await expect(tab.getByTestId('funding-status')).toHaveText(FUNDED, { timeout: 60_000 });
  await expect(tab.getByTestId('fund-with-wallet')).toBeDisabled();
  expect(payOffered, 'paying is paused while the first payment is confirmed').toBe(false);
  expect([await prompts.released(), prompts.submitted()]).toEqual([0, 0]);
  // The front door in that browser knows the gift too, and sends it without another payment.
  const since = new Date();
  await tab.goto('/create');
  await tab.getByTestId('gift-continue').click();
  await expect(tab.getByTestId('gift-sent')).toBeVisible({ timeout: SENT_TIMEOUT });
  await waitForOneMail(rig, { to: gift.inbox, since });
  expect([await prompts.released(), prompts.submitted()], 'no tab of this browser asked the wallet again').toEqual([0, 0]);
  record('3a D1 neighbour, second tab of the same browser', { walletRequests: await prompts.released(), ...(await recordedMoney(gift)) });
  await gift.context.close();
  expect((await gift.payments()).map((p) => p.amount)).toEqual([xlm(3)]);
  expect(await recordedMoney(gift)).toEqual({ fundedAtomic: String(xlm(3)), excessAtomic: '0', deposits: 1 });
});

test('3a. D1 neighbour: two tabs press pay at the same moment for an unpaid gift: one payment', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(5 * 60_000);
  // Only an unpaid gift is needed here (it used to come from a browser that closed after signing, which now leaves a reservation).
  const gift = await unpaidGift(browser, rig, 'maya-both');
  const s = await hostBrowser(browser, rig, gift.sender);
  const other = await s.context.newPage();
  const prompts = [countWalletPayments(s.page), countWalletPayments(other)];
  for (const page of [s.page, other]) {
    await page.goto(`/studio/projects/${gift.projectId}`);
    await expect(page.getByTestId('fund-with-wallet')).toBeEnabled();
  }
  await Promise.all([s.page.getByTestId('fund-with-wallet').click(), other.getByTestId('fund-with-wallet').click()]);
  for (const page of [s.page, other]) {
    await expect(page.getByTestId('funding-status')).toHaveText(FUNDED, { timeout: 90_000 });
    await expect(page.getByTestId('fund-with-wallet')).toBeDisabled();
  }
  const perTab = [await prompts[0].released(), await prompts[1].released()];
  const sent = prompts.map((p) => p.submitted());
  record('3a D1 neighbour, two tabs press pay together', { walletRequestsPerTab: perTab, submittedPerTab: sent, ...(await recordedMoney(gift)) });
  await s.context.close();
  expect(perTab[0] + perTab[1], 'one transaction was released, to one of the two tabs').toBe(1);
  expect(sent[0] + sent[1], 'and one was sent').toBe(1);
  expect((await gift.payments()).map((p) => p.amount), 'one payment left the wallet').toEqual([xlm(3)]);
  expect(await recordedMoney(gift)).toEqual({ fundedAtomic: String(xlm(3)), excessAtomic: '0', deposits: 1 });
});

// Independent frontend review, P1 (the reviewer's delayed-scan case). Tab A has passed its checks and its wallet
// request is open; tab B's look on Stellar is answered late, with the amount that was due before A paid. On the build
// before this round B then asked the wallet as well. Now one press at a time holds the browser's lock for the project
// and wallet: B is refused at its press, and its next press reads what is due afresh. Since the deposit reservation
// the look is the server's prepare request, and "A's wallet request is open" means that NovaGift has reserved A's
// payment and released its transaction, which A's wallet has not answered yet.
test('3a. P1: tab A waits for its wallet, tab B\'s look is answered late with the old amount: B asks no wallet and one payment leaves', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(6 * 60_000);
  // Only an unpaid gift is needed here (see unpaidGift).
  const gift = await unpaidGift(browser, rig, 'maya-late-look');
  const s = await hostBrowser(browser, rig, gift.sender);
  const tabA = s.page;
  const tabB = await s.context.newPage();
  const prompts = [countWalletPayments(tabA), countWalletPayments(tabB)];
  for (const page of [tabA, tabB]) {
    await page.goto(`/studio/projects/${gift.projectId}`);
    await expect(page.getByTestId('fund-with-wallet')).toBeEnabled();
  }
  // A's wallet request stays open: NovaGift has reserved A's payment and released its transaction (the answer is taken
  // from the server at once), and the page is handed it, and so reaches its wallet, only when the test lets it. It is
  // held for P1_HOLD_MS (17 s): shorter than the 30 s after which the page gives up waiting for the server.
  const HOLD_MS = Number(process.env.P1_HOLD_MS ?? 17_000);
  let approveA = () => {};
  const walletOpen = new Promise<void>((done) => (approveA = done));
  let reachedWalletAt = 0;
  await tabA.route('**/api/qr/projects/*/deposits/prepare', async (route) => {
    if (reachedWalletAt) return route.continue(); // the asking after the wallet signed goes straight through
    const response = await route.fetch();
    expect(response.status(), 'NovaGift reserved the payment for tab A').toBe(200);
    reachedWalletAt = Date.now();
    await walletOpen;
    await route.fulfill({ response }).catch(() => {});
  });
  // B's looks (its own prepare requests): an answer is taken from the server at once (so it is the old one) and
  // handed to the page only when the test lets it.
  let deliverB = () => {};
  const late = new Promise<void>((done) => (deliverB = done));
  const looksB = { asked: 0, heldBack: 0 };
  await tabB.route('**/api/qr/projects/*/deposits/prepare', async (route) => {
    looksB.asked += 1;
    const response = await route.fetch();
    looksB.heldBack += 1;
    await late;
    await route.fulfill({ response }).catch(() => {});
  });

  await tabA.getByTestId('fund-with-wallet').click();
  await expect.poll(() => reachedWalletAt > 0, { timeout: 60_000, intervals: [100], message: 'tab A passed its checks and is waiting for its wallet' }).toBe(true);
  const saidB = await recordSaid(tabB);
  await tabB.getByTestId('fund-with-wallet').click();
  // Soft: on a build without the lock this line fails and the test goes on, to show what then reaches the ledger.
  await expect.soft(tabB.getByTestId('funding-error'), 'tab B is refused at its press').toHaveText(
    'A payment for this project is in progress in another tab or window of this browser, so your wallet was not asked here. Finish or cancel it there first; it will not be paid twice.',
    { timeout: 5_000 },
  );
  await tabB.waitForTimeout(Math.max(0, reachedWalletAt + HOLD_MS - Date.now()));
  expect.soft(looksB, 'tab B never looked').toEqual({ asked: 0, heldBack: 0 });

  approveA(); // tab A is approved, submits, is recorded and clears its record of the signed payment
  await expect(tabA.getByTestId('funding-status')).toHaveText(FUNDED, { timeout: 90_000 });
  deliverB(); // any look B had been given would arrive now, still saying 3 XLM is due
  await tabB.waitForTimeout(8_000);
  const perTab = [await prompts[0].released(), await prompts[1].released()];
  expect.soft(perTab, 'tab A asked its wallet once, tab B never').toEqual([1, 0]);
  expect.soft(prompts.map((p) => p.submitted()), 'and only tab A sent a payment').toEqual([1, 0]);
  await expect.soft(tabB.getByTestId('funding-status')).toHaveText(FUNDED, { timeout: 60_000 });
  await expect.soft(tabB.getByTestId('fund-with-wallet')).toBeDisabled();
  const money = await recordedMoney(gift);
  const left = (await gift.payments()).map((p) => p.amount);
  record('3a P1, delayed look in a second tab', { holdMs: HOLD_MS, walletRequestsPerTab: perTab, looksByTabB: looksB, tabBSaid: await saidB(), paymentsThatLeftTheWallet: left.length, ...money });
  console.log(`[P1] wallet requests per tab ${perTab.join('/')}, looks by tab B ${looksB.asked} (held back ${looksB.heldBack}), payments that left the wallet ${left.length}, recorded deposits ${money.deposits}, excess ${money.excessAtomic}`);
  await s.context.close();
  expect(left, 'one payment left the wallet').toEqual([xlm(3)]);
  expect(money).toEqual({ fundedAtomic: String(xlm(3)), excessAtomic: '0', deposits: 1 });
});

test('3a. D1 neighbour: a slow look for the earlier payment is waited for, and the wallet is not asked meanwhile', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(5 * 60_000);
  const gift = await closeRightAfterApproval(browser, rig, 'maya-slow', 'paid, not recorded');
  const s = await hostBrowser(browser, rig, gift.sender);
  const prompts = countWalletPayments(s.page);
  let looks = 0;
  // The look is the server's, inside the request that prepares the payment.
  await s.page.route('**/api/qr/projects/*/deposits/prepare', async (route) => {
    looks += 1;
    await new Promise((done) => setTimeout(done, 8_000)); // a slow network, or a slow Horizon behind the server
    await route.continue().catch(() => {});
  });
  await s.page.goto(`/studio/projects/${gift.projectId}`);
  const said = await recordSaid(s.page);
  await s.page.getByTestId('fund-with-wallet').click();
  await expect(s.page.getByTestId('fund-with-wallet')).toHaveText('Checking for an earlier payment…');
  await expect(s.page.getByTestId('funding-progress')).toHaveText('Before your wallet is asked, NovaGift looks on Stellar for a payment already made for this project.');
  await s.page.waitForTimeout(6_000);
  expect([await prompts.released(), prompts.submitted()], 'six seconds in, the wallet has not been asked').toEqual([0, 0]);
  await expect(s.page.getByTestId('fund-with-wallet'), 'and the button cannot be pressed again').toBeDisabled();
  await expect(s.page.getByTestId('funding-status')).toHaveText(FUNDED, { timeout: 90_000 });
  await expect(s.page.getByText(FOUND_EARLIER)).toBeVisible();
  const asked = [await prompts.released(), prompts.submitted()];
  record('3a D1 neighbour, slow look', { looks, walletRequests: asked[0], pageSaid: await said() });
  await s.context.close();
  expect(looks, 'one look: the page asked the server once').toBe(1);
  expect(asked).toEqual([0, 0]);
  expect((await gift.payments()).map((p) => p.amount)).toEqual([xlm(3)]);
});

test('3a. D1 neighbour: leaving the page or reloading it while the look runs never opens the wallet; coming back shows the payment', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(5 * 60_000);
  const gift = await closeRightAfterApproval(browser, rig, 'maya-leaves', 'paid, not recorded');
  const s = await hostBrowser(browser, rig, gift.sender);
  const prompts = countWalletPayments(s.page);
  let hold = true;
  await s.page.route('**/api/qr/projects/*/deposits/prepare', async (route) => {
    if (hold) await new Promise((done) => setTimeout(done, 6_000));
    await route.continue().catch(() => {}); // the page that asked may be gone by now
  });
  await s.page.goto('/studio/projects');
  await s.page.getByText(`Gift for ${gift.inbox}`).first().click();
  await expect(s.page.getByTestId('funding-status')).toHaveText(/Not funded/);

  // Press pay, then reload while NovaGift is still looking: nothing was asked, and nothing is asked by itself afterwards.
  await s.page.getByTestId('fund-with-wallet').click();
  await expect(s.page.getByTestId('fund-with-wallet')).toHaveText('Checking for an earlier payment…');
  await s.page.reload();
  await expect(s.page.getByTestId('fund-with-wallet')).toHaveText('Fund with wallet');
  await s.page.waitForTimeout(8_000);
  expect([await prompts.released(), prompts.submitted()], 'a reload mid-look asks the wallet nothing').toEqual([0, 0]);

  // Press pay again, then go back to the project list (in-app) while it looks.
  const before = await s.page.getByTestId('funding-status').innerText();
  if (!FUNDED.test(before)) {
    await s.page.getByTestId('fund-with-wallet').click();
    await expect(s.page.getByTestId('fund-with-wallet')).not.toHaveText('Fund with wallet');
    await s.page.goBack();
    await expect(s.page).toHaveURL(/\/studio\/projects$/);
    await s.page.waitForTimeout(20_000); // much longer than the look
    expect([await prompts.released(), prompts.submitted()], 'the wallet did not open on a page the sender had left').toEqual([0, 0]);
  }
  hold = false;
  // Back on the gift's page: whatever the looks recorded is shown; one more press settles it without the wallet.
  await s.page.getByText(`Gift for ${gift.inbox}`).first().click();
  await expect(s.page.getByTestId('funding-status')).toBeVisible();
  const onReturn = await s.page.getByTestId('funding-status').innerText();
  if (!FUNDED.test(onReturn)) await s.page.getByTestId('fund-with-wallet').click();
  await expect(s.page.getByTestId('funding-status')).toHaveText(FUNDED, { timeout: 90_000 });
  const asked = [await prompts.released(), prompts.submitted()];
  record('3a D1 neighbour, leaves or reloads while the look runs', { afterReload: before.trim(), onReturn: onReturn.trim(), walletRequests: asked[0], ...(await recordedMoney(gift)) });
  await s.context.close();
  expect(asked).toEqual([0, 0]);
  expect((await gift.payments()).map((p) => p.amount)).toEqual([xlm(3)]);
  expect(await recordedMoney(gift)).toEqual({ fundedAtomic: String(xlm(3)), excessAtomic: '0', deposits: 1 });
});

test('3a. D1 neighbour: when the look fails, nothing is paid; the page says a payment may be on its way and Check again finds it', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(5 * 60_000);
  const gift = await closeRightAfterApproval(browser, rig, 'maya-error', 'paid, not recorded');
  const s = await hostBrowser(browser, rig, gift.sender);
  const prompts = countWalletPayments(s.page);
  // First the server cannot read Stellar (502); then the answer is lost on the way; then the network is back.
  const failures: Array<(route: Parameters<Parameters<Page['route']>[1]>[0]) => Promise<void>> = [
    (route) => route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'horizon_unavailable', message: 'Could not read the Stellar network; nothing was recorded' }) }),
    (route) => route.abort('connectionreset'),
  ];
  // The pay button's look is the prepare request; Check again asks the server only to look (reconcile), and is let through.
  await s.page.route('**/api/qr/projects/*/deposits/prepare', (route) => (failures.length ? failures.shift()!(route) : route.continue()));
  const calls = apiCalls(s.page);
  const putOff = looksPutOff(s.page);
  await s.page.goto(`/studio/projects/${gift.projectId}`);
  const said = await recordSaid(s.page);

  await s.page.getByTestId('fund-with-wallet').click();
  await expect(s.page.getByTestId('funding-error')).toHaveText(CANNOT_CHECK);
  await expect(s.page.getByTestId('deposit-recheck')).toHaveText('Check again');
  await expect(s.page.getByTestId('funding-status')).toHaveText(/Not funded/);
  expect([await prompts.released(), prompts.submitted()], 'a failed look never falls through to the wallet').toEqual([0, 0]);

  // Impatient: the pay button again, while the look still fails. Still no wallet.
  await s.page.getByTestId('fund-with-wallet').click();
  await expect(s.page.getByTestId('fund-with-wallet')).toHaveText('Fund with wallet', { timeout: 30_000 });
  await expect(s.page.getByTestId('funding-error')).toHaveText(CANNOT_CHECK);
  expect([await prompts.released(), prompts.submitted()]).toEqual([0, 0]);
  expect(failures.length, 'both failures were met by the pay button').toBe(0);
  expect((await gift.payments()).length, 'still only the first payment on the ledger').toBe(1);

  await s.page.getByTestId('deposit-recheck').click();
  await expect(s.page.getByTestId('funding-status')).toHaveText(FUNDED, { timeout: 90_000 });
  await expect(s.page.getByText('Found and recorded a payment for this project.')).toBeVisible();
  await expect(s.page.getByTestId('deposit-recheck')).toHaveCount(0);
  const looked = calls.filter((c) => c.endsWith('/deposits/reconcile')).length;
  const prepared = calls.filter((c) => c.endsWith('/deposits/prepare')).length;
  const asked = [await prompts.released(), prompts.submitted()];
  const pageSaid = await said();
  record('3a D1 neighbour, the look fails', { walletRequests: asked[0], prepareRequests: prepared, checkAgainLooks: looked, looksPutOff: putOff, ...(await recordedMoney(gift)), pageSaid });
  await s.context.close();
  // Check again comes within seconds of the first browser's payment, and NovaGift's full look for one project and wallet
  // runs at most every 15 seconds: when it puts the look off (once at most), the page says that it is looking once more
  // and how long that takes, waits, and asks once more. Whether it does depends on how many seconds have passed.
  expect(putOff.length, 'NovaGift put the look off once at most').toBeLessThanOrEqual(1);
  expect(putOff, 'and only Check again was ever put off: the two presses of the pay button never reached NovaGift').toEqual(putOff.map(() => 'reconcile'));
  expect(pageSaid.filter((line) => line === LOOKING_ONCE_MORE).length, 'the page said that it is looking once more exactly when the look was put off').toBe(putOff.length);
  expect([prepared, looked], 'two presses of the pay button, then Check again, which only looks: once, or twice when the first was put off').toEqual([2, 1 + putOff.length]);
  expect(asked).toEqual([0, 0]);
  expect((await gift.payments()).map((p) => p.amount)).toEqual([xlm(3)]);
  expect(await recordedMoney(gift)).toEqual({ fundedAtomic: String(xlm(3)), excessAtomic: '0', deposits: 1 });
});

test('3a. D1, front door: Continue sending in a browser that lost the payment\'s record finds the payment and emails the gift, with no second payment', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(5 * 60_000);
  const gift = await closeRightAfterApproval(browser, rig, 'maya-door', 'paid, not recorded', true);
  // The same browser keeps the unfinished gift, but the record of its payment is gone (storage was cleared for it).
  await gift.context.addInitScript((key) => localStorage.removeItem(key), `novagift.pendingDeposit.${gift.projectId}`);
  const since = new Date();
  const tab = await gift.context.newPage();
  const prompts = countWalletPayments(tab);
  const calls = apiCalls(tab);
  await tab.goto('/create');
  await expect(tab.getByTestId('gift-continue')).toBeVisible();
  const said = await recordSaid(tab);
  await tab.getByTestId('gift-continue').click();
  await expect(tab.getByTestId('gift-sent')).toBeVisible({ timeout: SENT_TIMEOUT });
  await waitForOneMail(rig, { to: gift.inbox, since });
  const asked = [await prompts.released(), prompts.submitted()];
  record('3a D1 front door, Continue sending without the payment record', { walletRequests: asked[0], ...(await recordedMoney(gift)), pageSaid: await said(), apiCalls: calls });
  await gift.context.close();
  expect(asked, 'the payment step that opens by itself did not ask the wallet').toEqual([0, 0]);
  expect((await gift.payments()).map((p) => p.amount)).toEqual([xlm(3)]);
  expect(await recordedMoney(gift)).toEqual({ fundedAtomic: String(xlm(3)), excessAtomic: '0', deposits: 1 });
});

test('3a. D1, QR project: a ticket event paid for in a browser that closed is not paid for again from another browser', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(5 * 60_000);
  const { sender, api } = await newSender(rig);
  const event = await createQrEventPaced(api, { name: `D1 tickets ${Date.now().toString(36)}`, poolSize: 2, amountXlm: 3, startsInMs: -60_000, endsInMs: 3_600_000 });
  const sinceLedger = await latestLedger(rig);
  const distribution = (await api.funding(event.projectId)).deposit!.destination;
  const payments = () => paymentsInto(rig, distribution, sender.publicKey(), sinceLedger);

  const first = await hostBrowser(browser, rig, sender);
  const firstPrompts = countWalletPayments(first.page);
  const paid = new Promise<void>((seen) => {
    void first.page.route('**/api/qr/projects/*/deposits', (route) => (route.request().method() === 'POST' ? seen() : route.continue()));
  });
  await first.page.goto(`/studio/projects/${event.projectId}`);
  await first.page.getByTestId('fund-with-wallet').click();
  await paid;
  const firstAsked = [await firstPrompts.released(), firstPrompts.submitted()];
  await first.context.close();
  expect(firstAsked, 'the first browser asked its wallet once and sent the payment').toEqual([1, 1]);
  expect((await payments()).map((p) => p.amount)).toEqual([xlm(6)]);

  const s = await hostBrowser(browser, rig, sender);
  const prompts = countWalletPayments(s.page);
  await s.page.goto(`/studio/projects/${event.projectId}`);
  await expect(s.page.getByTestId('funding-status')).toHaveText(/Not funded/);
  await expect(s.page.getByTestId('funding-amount-due')).toHaveText(xlmText(6));
  const said = await recordSaid(s.page);
  await s.page.getByTestId('fund-with-wallet').click();
  await expect(s.page.getByTestId('funding-status')).toHaveText(FUNDED, { timeout: 60_000 });
  await expect(s.page.getByText(FOUND_EARLIER)).toBeVisible();
  const asked = [await prompts.released(), prompts.submitted()];
  record('3a D1 QR project, pay pressed from another browser', { walletRequests: asked[0], ...(await recordedMoney({ api, projectId: event.projectId })), pageSaid: await said() });
  await s.context.close();
  expect(asked).toEqual([0, 0]);
  expect((await payments()).map((p) => p.amount), 'the host paid 6 XLM once').toEqual([xlm(6)]);
  expect(await recordedMoney({ api, projectId: event.projectId })).toEqual({ fundedAtomic: String(xlm(6)), excessAtomic: '0', deposits: 1 });
});

test('3b. Maya\'s link survives API restarts: before the claim, right after it, and later; one payment', async ({ browser }) => {
  const rig = loadRig();
  test.setTimeout(6 * 60_000);
  const gift = await sendGift(browser, rig, 'maya-tomorrow');
  const maya = Keypair.random().publicKey();

  await test.step('opened, closed, the API restarts, reopened: still her gift', async () => {
    const first = await guestBrowser(browser, rig, true);
    await gotoClaim(first.page, gift.link);
    await expectGiftShown(first.page);
    await first.context.close();
    await restartApi();
    const again = await guestBrowser(browser, rig, true);
    await gotoClaim(again.page, gift.link);
    await expectGiftShown(again.page);
    await again.page.getByTestId('wallet-address-input').fill(maya);
    await again.page.getByTestId('claim-confirm').click();
    await expect(again.page.getByTestId('claim-success')).toBeVisible();
    await again.context.close(); // she leaves before the receipt is confirmed
  });

  await test.step('the API restarts again; the link shows the receipt and no claim form', async () => {
    await restartApi();
    await expect.poll(() => balanceOf(rig, maya), { timeout: RECEIPT_TIMEOUT }).toBe(xlm(3));
    const later = await guestBrowser(browser, rig, true);
    const polled = watchReceipts(later.page);
    await gotoClaim(later.page, gift.link);
    const paid = await newPayment(rig, maya, gift.distribution, [], gift.sinceLedger);
    await expect(later.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
    await expectReceipt(later.page, paid.hash, polled);
    await expect(later.page.getByRole('heading', { name: 'This gift was collected' })).toBeVisible();
    await expect(later.page.getByText(NOTE).first()).toBeVisible();
    await expect(later.page.getByTestId('claim-confirm')).toHaveCount(0);
    record('3b reopened after the claim', { heading: 'This gift was collected', keepsNoteAndDesign: true, buttons: await later.page.locator('main').getByRole('button').allInnerTexts() });
    await later.context.close();
    const replay = await withClaimLinksRedacted(() => guest.redeemPass(rig, tokenOf(gift.link), Keypair.random().publicKey()));
    expect([replay.status, replay.body.error]).toEqual([400, 'already_redeemed']);
    expect((await paymentsInto(rig, maya, gift.distribution, gift.sinceLedger)).map((p) => [p.type, p.amount])).toEqual([['create_account', xlm(3)]]);
    await waitForTransaction(rig, paid.hash);
  });

  await test.step('the sender\'s counters agree', async () => {
    const s = await hostBrowser(browser, rig, gift.sender);
    await s.page.goto(`/studio/projects/${gift.projectId}`);
    await expectCounters(s.page, { funded: 3, paid: 3, reserved: 0, available: 0, refunded: 0 });
    await s.context.close();
  });
});
