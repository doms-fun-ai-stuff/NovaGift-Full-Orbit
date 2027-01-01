import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import type { PrismaClient } from '@prisma/client';
import { parse } from 'dotenv';
import { portOffset, rigFiles } from '../../../scripts/rig/lib/config.mjs';
import { withPrisma } from '../../../scripts/rig/lib/db.mjs';
import { StudioApi, guest, type Payout } from '../support/api';
import { ARI_NAME, confirmedReceipt, openPerson, sendToWallet, tab, type Person } from '../support/bound-gift';
import { moveClockPast, resetClock } from '../support/clock';
import { friendbot, xlm } from '../support/ledger';
import { MAYA_NAME, SENDER_NAME, confirmOnce, mayaClaims, mayaFindsGift, mayaOpensGift, mayaReloadsReceipt, mayaReopensOriginalLink, openMaya, writeGift, type MayaPersona } from '../support/personas';
import { balanceOf, paymentsInto, reloadClaim } from '../support/rehearsal-kit';
import { loadRig, type Rig } from '../support/rig';
import { bell, bellPanel, openBell } from './thanks-kit';

/**
 * Aura Points and the designs they unlock (feature 08), as the people of the story meet them: Jules sends, Maya
 * receives, Ari is a second sender; each has a browser of their own. Everything a person does is done on screen; the
 * counts come from GET /api/aura and from the simulated ledger.
 *
 *   H-1  one delivery is 10 points, for 1 XLM as for 9 XLM
 *   H-2  one award only: opens, reloads, a second collection, a restart after it and a restart in the middle of it
 *   H-3  nothing for a failed payment, an expired gift, a refund, a gift to oneself, or a cancelled gift
 *   H-4  Holo Blue: locked at 0 with its reason, unlocked once at 10, used in the next draft, seen by the recipient
 *   H-5  the points are the signed-in wallet's, after a reload, a wallet switch and an ended session
 *   H-6  a gift to a wallet counts like any other, once its payment is confirmed; the bell's alert opens its own design
 *
 * Sim only, on a rig of this job's own (RIG_PORT_OFFSET): the spec stops and starts the servers.
 *   RIG_BOUND_GIFTS=1 npm run rig:up -- --mode sim --tmux     every check, with the gift to a wallet and the cancelled gift
 *   npm run rig:up -- --mode sim --tmux                       the same without those two: such gifts cannot be made
 * The spec reads the rig's public settings and runs the part that matches. RIG_VERIFIED_NAMES=1 beside either changes no check.
 */

const NOTE = 'Thanks for being part of launch night.';
/** The API keeps each wallet's view for up to 15 seconds (AURA_CACHE_MS in server/src/lib/aura.ts). */
const CACHE_MS = 16_000;
/** The refresh once a payout is seen confirmed (10 s between looks) and the second one after the cache. */
const FOLLOWS_MS = 45_000;
const PAID_MS = 150_000;

let rig: Rig;
let boundGifts = false;
let verifiedNames = false;
let jules: Person;
let ari: Person;
const extra: BrowserContext[] = [];

// ---------------------------------------------------------------- the rig

/**
 * A turn to create one project: the API allows ten a minute for one address, and every browser here is one address.
 * The only place this spec waits for it: a helper shared by all specs can take over these few lines.
 */
const created: number[] = [];
async function creationTurn(): Promise<void> {
  while (created.filter((at) => Date.now() - at < 61_000).length >= 8) await pause(1000);
  created.push(Date.now());
}
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const npm = (...args: string[]) =>
  execFileSync('npm', ['run', ...args], { env: { ...process.env, RIG_BOUND_GIFTS: boundGifts ? '1' : '', RIG_VERIFIED_NAMES: verifiedNames ? '1' : '' }, stdio: 'pipe', timeout: 240_000 }).toString();
/** Every server of the rig stops and starts again, the worker that pays the gifts among them. Database and ledger are kept. */
function restartServers(): void {
  expect(npm('rig:down')).toContain('All rig ports are free');
  expect(npm('rig:up', '--', '--mode', 'sim', '--tmux')).toContain('rig is up');
}
async function fault(name: string, times = 1): Promise<void> {
  const res = await fetch(`${rig.horizon}/__sim/faults`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fault: name, times }) });
  expect(res.status, 'the simulator accepts the fault').toBe(200);
}
/** Payments are signed and sent, and never arrive, until the fault is cleared (or the simulator restarts). */
const holdPayments = () => fault('drop-before-apply', 500);

// ---------------------------------------------------------------- what is counted

type Aura = { wallet: string; auraPoints: number; giftsDelivered: number; skins: Array<{ id: string; unlocked: boolean }> };
/**
 * This wallet's session for the checks beside the screen, apart from its browser's. One is kept for ten of its fifteen
 * minutes: with usernames on (RIG_VERIFIED_NAMES=1) the server refuses a wallet more than ten sign-ins a minute, which a
 * check that signs in at every look goes over.
 */
const sessions = new Map<string, { api: Promise<StudioApi>; until: number }>();
function asOwner(keys: Keypair): Promise<StudioApi> {
  const wallet = keys.publicKey();
  const kept = sessions.get(wallet);
  if (kept && Date.now() < kept.until) return kept.api;
  const api = StudioApi.signIn(rig, keys);
  sessions.set(wallet, { api, until: Date.now() + 10 * 60_000 });
  return api;
}
/** What the server says this wallet has. */
async function auraOf(keys: Keypair): Promise<Aura> {
  const answer = await (await asOwner(keys)).raw<Aura>('GET', '/api/aura');
  expect([answer.status, answer.body.wallet]).toEqual([200, keys.publicKey()]);
  return answer.body;
}
const counted = async (keys: Keypair) => {
  const { auraPoints, giftsDelivered } = await auraOf(keys);
  return { auraPoints, giftsDelivered };
};
/** The unlock alerts the server holds for this wallet, newest first. */
async function unlocksOf(keys: Keypair) {
  const { body } = await (await asOwner(keys)).raw<{ data: { totalUnread: number; recentNotifications: Array<{ id: string; title: string; message: string; read: boolean; timestamp: number }> } }>('GET', '/api/notifications');
  return body.data.recentNotifications.filter((n) => / unlocked$/.test(n.title));
}
/** After the server's cache has run out, so that the answer is a new count and not an old one. */
async function countedAfresh(keys: Keypair) {
  await pause(CACHE_MS);
  return counted(keys);
}
type Row = Payout & { id: string };
const payoutsOf = async (keys: Keypair, projectId: string) => (await (await asOwner(keys)).payouts(projectId)) as Row[];
const statusOf = async (keys: Keypair, projectId: string) => (await payoutsOf(keys, projectId))[0]?.status ?? 'none';
const distributionOf = async (keys: Keypair, projectId: string) => (await (await asOwner(keys)).funding(projectId)).deposit!.destination;
/** The payments the ledger holds from NovaGift's account to a wallet, in stroops. */
const paidTo = async (wallet: string, distribution: string) => (await paymentsInto(rig, wallet, distribution)).map((p) => p.amount);

// ---------------------------------------------------------------- what the people do

let people = 0;
/** Maya with a clean phone, an inbox address of her own for this gift, and a wallet (opened already when the gift is too small to open one). */
async function maya(browser: Browser, { wallet, onLedger = false }: { wallet?: Keypair; onLedger?: boolean } = {}): Promise<MayaPersona> {
  const person = await openMaya(browser, rig, `${Date.now().toString(36)}${(people += 1)}`);
  extra.push(person.context);
  if (wallet) person.wallet = wallet;
  if (onLedger) await friendbot(rig, person.wallet.publicKey());
  return person;
}
/** A gift by email from the front page, with the design the form shows. Returns its project. */
async function emailGift(from: Person, to: string, amount: string, { arrived = false, expiresIn }: { arrived?: boolean; expiresIn?: string } = {}): Promise<string> {
  const { page } = from;
  if (!arrived) await page.goto('/create');
  await expect(page.getByTestId('gift-send')).toBeVisible({ timeout: 60_000 });
  await writeGift(page, { amount, email: to, senderName: from.name, note: NOTE });
  if (expiresIn) await page.getByLabel('Link expires in').selectOption({ label: expiresIn });
  await creationTurn();
  return (await confirmOnce(page, to)).projectId;
}
/** She gives her address and claims; whether it is paid yet is for the caller. */
async function claims(person: MayaPersona) {
  await person.page.getByTestId('wallet-address-input').fill(person.wallet.publicKey());
  await person.page.getByTestId('claim-confirm').click();
  await expect(person.page.getByTestId('claim-success')).toBeVisible();
}

// ---------------------------------------------------------------- what the screens say

const points = (page: Page) => page.getByTestId('aura-points');
const panel = (page: Page) => page.getByRole('region', { name: 'Aura Points' });
const design = (page: Page, id: string) => panel(page).locator(`[data-testid="aura-design"][data-skin-id="${id}"]`);
/** The header's points. The Guide on the start page has a topic button of the same name. */
const header = (page: Page) => page.getByRole('button', { name: /^Aura Points/ }).filter({ has: points(page) });
async function openPanel(page: Page) {
  if (!(await panel(page).isVisible())) await header(page).click();
  await expect(panel(page).getByTestId('aura-panel-points')).toBeVisible({ timeout: 30_000 });
}
/** Every control for the Aura Points that the header itself offers, whatever it says at the moment. */
const headerControls = (page: Page) => page.getByRole('banner').getByRole('button', { name: /Aura Points/ });
/** The studio page's side with the design in front. */
const front = (page: Page) => page.getByRole('region', { name: 'Customize skin' });
const useIt = (page: Page) => front(page).getByRole('button', { name: 'Use for this gift' });
const unlockedNotice = (page: Page) => page.getByTestId('skin-newly-unlocked');
/** The bell's alert for one design. */
const alertFor = (page: Page, name: string) => bellPanel(page).getByTestId('bell-item').filter({ hasText: `${name} unlocked` });
const bellSays = (page: Page, unread: number) => expect(bell(page)).toHaveAttribute('aria-label', `Notifications, ${unread} unread`, { timeout: 30_000 });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  rig = loadRig();
  test.skip(rig.mode !== 'sim', 'the personas use the dev wallet (sim mode only)');
  test.skip(!process.env.RIG_PORT_OFFSET, 'the spec restarts the servers: it needs a rig copy of its own (RIG_PORT_OFFSET)');
  const settings = (await (await fetch(`${rig.web}/api/qr/settings`)).json()) as { boundGifts?: boolean; verifiedNames?: boolean };
  boundGifts = settings.boundGifts === true;
  verifiedNames = settings.verifiedNames === true;
  jules = await openPerson(browser, rig, SENDER_NAME, Keypair.random(), { funded: true });
  ari = await openPerson(browser, rig, ARI_NAME, Keypair.random(), { funded: true });
});
test.afterAll(async () => {
  if (rig) {
    await fault('clear').catch(() => {});
    if (rig.clockFile) resetClock(rig);
  }
  for (const context of [jules?.context, ari?.context, ...extra]) await context?.close().catch(() => {});
});

test('H-4, before. A fresh sender has 0 points: Holo Blue is locked with its reason, on screen and at the server', async () => {
  const { page, keys } = jules;
  await page.goto('/skins');
  await expect(points(page)).toHaveText('0', { timeout: 60_000 });

  await test.step('the clover opens the panel: 0 points, no gift delivered, Holo Blue next with 10 to go', async () => {
    await openPanel(page);
    await expect(panel(page).getByTestId('aura-panel-points')).toHaveText('0 AP');
    await expect(panel(page).getByTestId('aura-panel-gifts')).toHaveText('0 gifts delivered');
    await expect(panel(page).getByTestId('aura-panel-next')).toHaveText('Next unlock: Holo Blue at 10 AP, 10 to go');
    await expect(panel(page).locator('[data-testid="aura-design"][data-unlocked="true"]')).toHaveCount(0);
  });

  await test.step('it leads to Holo Blue in the studio page, to look at only', async () => {
    await design(page, 'holoBlue').click();
    await expect(page).toHaveURL(/\/skins\?reward=holoBlue$/);
    await expect(panel(page)).toHaveCount(0);
    await expect(front(page).getByRole('heading', { name: 'Holo Blue' })).toBeVisible();
    await expect(front(page).getByTestId('skin-lock-reason')).toHaveText('Unlocks at 10 AP: 10 to go');
    await expect(useIt(page)).toBeDisabled();
    await expect(unlockedNotice(page)).toHaveCount(0);
  });

  await test.step('a draft that asks for it anyway is refused by the server, with the threshold and the points', async () => {
    const api = await asOwner(keys);
    await creationTurn();
    const { project } = (await api.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: 'Locked design check', assetCode: 'XLM', budget: '3' })).body;
    expect((await api.raw('POST', '/api/recipients', { projectId: project.id, name: 'Nobody', email: 'nobody@inbox.test', amount: '3' })).status).toBe(200);
    const presentation = { version: 1, assetVersion: 3, skin: 'holoBlue', wrap: 'wax', reveal: 'unfold', celebration: 'starlight' };
    const refused = await api.raw<{ skinId: string; minAuraPoints: number; auraPoints: number }>('POST', `/api/qr/projects/${project.id}/standard/prepare`, { presentation });
    expect([refused.status, refused.body.error, refused.body.skinId, refused.body.minAuraPoints, refused.body.auraPoints]).toEqual([403, 'skin_locked', 'holoBlue', 10, 0]);
    expect((await api.raw('DELETE', `/api/qr/projects/${project.id}`)).status).toBeLessThan(300);
  });
});

test('H-1, H-2. A gift of 1 XLM: 10 points once it is paid, on the page Jules never left; opening it, reloading it, collecting it again and restarting the servers add nothing', async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  const { page, keys } = jules;
  const her = await maya(browser, { onLedger: true });
  const projectId = await emailGift(jules, her.email, '1');
  const distribution = await distributionOf(keys, projectId);
  await page.evaluate(() => void ((window as unknown as { __stayed: boolean }).__stayed = true));

  await test.step('sent is not delivered: still 0, also when Maya has opened it twice', async () => {
    await mayaFindsGift(her, rig);
    await expect(her.page.getByTestId('claim-confirm')).toBeVisible();
    await reloadClaim(her.page);
    await expect(her.page.getByTestId('claim-confirm')).toBeVisible();
    expect(await countedAfresh(keys)).toEqual({ auraPoints: 0, giftsDelivered: 0 });
    await expect(points(page)).toHaveText('0');
  });

  const receipt = await test.step('she collects it: Jules\'s header goes to 10 by itself, on the page he sent it from', async () => {
    const claimed = await mayaClaims(her);
    const paidAt = Date.now();
    await expect(points(page)).toHaveText('10', { timeout: FOLLOWS_MS });
    test.info().annotations.push({ type: 'points on the front page after the receipt said confirmed', description: `${Date.now() - paidAt} ms` });
    expect(await page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed), 'the page was never reloaded').toBe(true);
    await expect(page.getByTestId('gift-sent')).toBeVisible();
    expect(await counted(keys)).toEqual({ auraPoints: 10, giftsDelivered: 1 });
    expect(await paidTo(her.wallet.publicKey(), distribution), 'the ledger holds one payment of 1 XLM').toEqual([xlm(1)]);
    return claimed;
  });

  await test.step('the bell says it once, with the time of the payment: Holo Blue unlocked', async () => {
    await bellSays(page, 1);
    await openBell(page);
    await expect(alertFor(page, 'Holo Blue')).toHaveCount(1);
    await expect(alertFor(page, 'Holo Blue')).toContainText('You reached 10 Aura Points. Use it on your next gift.');
    await page.keyboard.press('Escape');
    const [{ confirmedAt }] = (await payoutsOf(keys, projectId)) as Array<Row & { confirmedAt: string }>;
    expect((await unlocksOf(keys)).map((n) => [n.title, n.read, n.timestamp])).toEqual([['Holo Blue unlocked', false, Date.parse(confirmedAt)]]);
  });

  await test.step('opened again, collected again, and the servers restarted: one payment and 10 points', async () => {
    await mayaReloadsReceipt(her, receipt);
    await mayaReopensOriginalLink(her, rig, receipt);
    const again = await guest.redeemPass(rig, new URL(her.page.url()).pathname.split('/')[2], her.wallet.publicKey());
    expect([again.status, again.body.error]).toEqual([400, 'already_redeemed']);
    restartServers();
    expect(await countedAfresh(keys)).toEqual({ auraPoints: 10, giftsDelivered: 1 });
    expect(await paidTo(her.wallet.publicKey(), distribution)).toEqual([xlm(1)]);
    expect((await unlocksOf(keys)).map((n) => [n.title, n.read]), 'and one alert').toEqual([['Holo Blue unlocked', false]]);
  });
});

test('H-4, after; H-1, H-2 again. Holo Blue unlocks once, goes into the next draft, and Maya sees it; that gift of 9 XLM is 10 points too, though the servers restart while it is being paid', async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  const { page, keys } = jules;

  await test.step('the panel says 10 points and Holo Blue unlocked; the studio page says so once', async () => {
    await page.goto('/create');
    await expect(points(page)).toHaveText('10', { timeout: 60_000 });
    await openPanel(page);
    await expect(panel(page).getByTestId('aura-panel-gifts')).toHaveText('1 gift delivered');
    await expect(panel(page).getByTestId('aura-panel-next')).toHaveText('Next unlock: Cameo at 30 AP, 20 to go');
    await expect(design(page, 'holoBlue')).toHaveAttribute('data-unlocked', 'true');
    await expect(design(page, 'cameo')).toHaveAttribute('data-unlocked', 'false');
    await design(page, 'holoBlue').click();
    await expect(unlockedNotice(page)).toContainText('Holo Blue unlocked');
    await bellSays(page, 0); // the page has just said it: its alert is read, not a second call for attention
    expect((await unlocksOf(keys)).map((n) => [n.title, n.read])).toEqual([['Holo Blue unlocked', true]]);
    await page.reload();
    await expect(points(page)).toHaveText('10', { timeout: 60_000 });
    await expect(useIt(page)).toBeEnabled();
    await expect(unlockedNotice(page), 'the notice appears once').toHaveCount(0);
  });

  const her = await maya(browser, { onLedger: true });
  const projectId = await test.step('"Use for this gift" puts it in the next draft, and Jules sends 9 XLM in it', async () => {
    await expect(front(page).getByRole('heading', { name: 'Holo Blue' })).toBeVisible();
    await useIt(page).click();
    await expect(page.getByTestId('gift-send')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Skin' }).locator('option:checked')).toHaveText(/^Holo Blue/);
    await expect(page.getByTestId('gift-lock-reason')).toHaveCount(0);
    return emailGift(jules, her.email, '9', { arrived: true });
  });
  const distribution = await distributionOf(keys, projectId);

  await test.step('Maya opens a Holo Blue gift', async () => {
    await mayaFindsGift(her, rig);
    await mayaOpensGift(her, { design: 'Holo Blue', note: NOTE, senderName: SENDER_NAME, amountXlm: 9 });
    await expect(her.page.locator('.nv-stage').first()).toHaveAttribute('data-skin', 'holoBlue');
  });

  await test.step('she collects; the payment is sent and does not arrive: no points for it', async () => {
    await holdPayments();
    await claims(her);
    await expect.poll(() => statusOf(keys, projectId), { timeout: 60_000 }).toBe('submitted');
    expect(await countedAfresh(keys)).toEqual({ auraPoints: 10, giftsDelivered: 1 });
  });

  await test.step('the servers restart in the middle of it; it is paid once, and gives 10 points once', async () => {
    restartServers(); // the simulator's fault goes with it
    await expect.poll(() => statusOf(keys, projectId), { timeout: PAID_MS }).toBe('confirmed');
    expect(await countedAfresh(keys)).toEqual({ auraPoints: 20, giftsDelivered: 2 });
    expect(await paidTo(her.wallet.publicKey(), distribution), 'the ledger holds one payment of 9 XLM').toEqual([xlm(9)]);
    await page.goto('/skins');
    await expect(points(page)).toHaveText('20', { timeout: 60_000 });
    await expect(unlockedNotice(page)).toHaveCount(0);
    await bellSays(page, 0);
    expect((await unlocksOf(keys)).map((n) => [n.title, n.read]), 'a gift that crosses no threshold brings no alert').toEqual([['Holo Blue unlocked', true]]);
  });
});

test('H-3. No points for a gift to oneself, a failed payment, an expired gift, the refund of it, or a cancelled gift; the failed one counts once it is paid', async ({ browser }) => {
  test.setTimeout(14 * 60_000);
  const { page, keys } = ari;
  const waiting = await maya(browser);
  const herself = await maya(browser, { wallet: keys });
  const unlucky = await maya(browser);
  const own = keys.publicKey();
  const unclaimed = await emailGift(ari, waiting.email, '3', { expiresIn: '1 hour' });
  const toSelf = await emailGift(ari, herself.email, '3');
  const failing = await emailGift(ari, unlucky.email, '3');
  const distribution = await distributionOf(keys, toSelf);

  if (boundGifts) {
    await test.step('a gift to a wallet, cancelled before it is collected', async () => {
      await creationTurn();
      const { projectId } = await sendToWallet(ari, { wallet: Keypair.random().publicKey(), note: NOTE });
      await page.goto(`/studio/projects/${projectId}`);
      const row = page.getByTestId('bound-record');
      await row.getByTestId('bound-record-cancel').click();
      await page.getByTestId('bound-record-cancel-confirm').click();
      await expect(row.getByTestId('bound-record-status')).toHaveText('Cancelled, not collected', { timeout: 30_000 });
    });
  }

  await test.step('Ari collects a gift of his own with his own wallet; behind it a payment gives up', async () => {
    await holdPayments();
    await mayaFindsGift(herself, rig, ARI_NAME);
    await claims(herself);
    await expect.poll(() => statusOf(keys, toSelf), { timeout: 60_000 }).toBe('submitted');
    await mayaFindsGift(unlucky, rig, ARI_NAME);
    await claims(unlucky);
    // FIXTURE, as in first-exchange.spec.ts: no fault of the simulator makes the worker give up within minutes, so the
    // test writes what its fifth failed attempt writes (handleJobError in server/src/jobs/outbox.ts).
    const [{ id }] = await payoutsOf(keys, failing);
    await expect.poll(() => withPrisma(parse(readFileSync(rigFiles('sim', portOffset()).env)).DATABASE_URL, async (p: PrismaClient) => (await p.outbox.updateMany({
      where: { id, confirmedAt: null, failedAt: null, lockedBy: null },
      data: { failedAt: new Date(), attempts: 5, lastError: 'aura-unlock fixture' },
    })).count), { timeout: 20_000 }).toBe(1);
    await expect(unlucky.page.getByTestId('claim-receipt'), 'her page says so').toHaveAttribute('data-status', 'failed', { timeout: 45_000 });
    await fault('clear');
    await expect(herself.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: PAID_MS });
    expect(await paidTo(own, distribution), 'the gift to himself was really paid').toEqual([xlm(3)]);
  });

  await test.step('an hour passes: the third gift expires, and Ari takes it back', async () => {
    const [{ pass }] = await (await asOwner(keys)).recipients(unclaimed);
    resetClock(rig);
    moveClockPast(rig, new Date(pass!.expiresAt));
    await expect.poll(async () => (await (await asOwner(keys)).recipients(unclaimed))[0].status.toLowerCase(), { timeout: 60_000 }).toBe('expired');
    const before = (await balanceOf(rig, own))!;
    await page.goto(`/studio/projects/${unclaimed}`);
    await page.getByTestId('refund-unspent').click();
    await page.getByTestId('refund-confirm').click();
    await expect(page.getByTestId('refund-status')).toHaveAttribute('data-status', 'confirmed', { timeout: PAID_MS });
    expect((await balanceOf(rig, own))! - before, '3 XLM came back').toBe(xlm(3));
    resetClock(rig);
  });

  await test.step('none of it counts: 0 points at the server, in the header and in the panel', async () => {
    const [self, refund, failed] = [await payoutsOf(keys, toSelf), await payoutsOf(keys, unclaimed), await payoutsOf(keys, failing)];
    expect([self, refund, failed].map(([p, ...more]) => [p.kind, p.status, more.length])).toEqual([['GIFT', 'confirmed', 0], ['REFUND', 'confirmed', 0], ['GIFT', 'failed', 0]]);
    expect(await countedAfresh(keys)).toEqual({ auraPoints: 0, giftsDelivered: 0 });
    await page.goto('/skins');
    await expect(points(page)).toHaveText('0', { timeout: 60_000 });
    await openPanel(page);
    await expect(panel(page).getByTestId('aura-panel-gifts')).toHaveText('0 gifts delivered');
    await expect(design(page, 'holoBlue')).toHaveAttribute('data-unlocked', 'false');
    await expect(unlockedNotice(page)).toHaveCount(0);
  });

  await test.step('Ari presses "Try again" on the failed payment: paid once, and only now 10 points', async () => {
    await page.goto(`/studio/projects/${failing}`);
    await page.getByTestId('payout-retry').click();
    await expect.poll(() => statusOf(keys, failing), { timeout: PAID_MS }).toBe('confirmed');
    await expect(points(page)).toHaveText('10', { timeout: FOLLOWS_MS });
    expect(await countedAfresh(keys)).toEqual({ auraPoints: 10, giftsDelivered: 1 });
    expect(await paidTo(unlucky.wallet.publicKey(), distribution)).toEqual([xlm(3)]);
  });
});

test('H-6, the alert. Ari opens "Holo Blue unlocked" in the bell: Holo Blue itself, ready to use; it is read, still there after a reload, and nobody else\'s', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const { page, keys } = ari;

  await test.step('one alert since the failed payment was paid; pressing it opens its own design, and the page does not repeat it', async () => {
    await page.goto('/create');
    await bellSays(page, 1);
    await openBell(page);
    await expect(alertFor(page, 'Holo Blue')).toHaveCount(1);
    await alertFor(page, 'Holo Blue').click();
    await expect(page).toHaveURL(/\/skins\?reward=holoBlue$/);
    await expect(bellPanel(page)).toHaveCount(0);
    await expect(front(page).getByRole('heading', { name: 'Holo Blue' })).toBeVisible();
    await expect(useIt(page)).toBeEnabled();
    await expect(unlockedNotice(page)).toHaveCount(0);
    await bellSays(page, 0);
  });

  await test.step('after a reload it is still in the list, read, and still opens Holo Blue', async () => {
    await page.reload();
    await bellSays(page, 0);
    await page.goto('/guide');
    await bellSays(page, 0);
    await openBell(page);
    await expect(alertFor(page, 'Holo Blue')).toHaveCount(1);
    await alertFor(page, 'Holo Blue').click();
    await expect(page).toHaveURL(/\/skins\?reward=holoBlue$/);
    expect((await unlocksOf(keys)).map((n) => [n.title, n.read])).toEqual([['Holo Blue unlocked', true]]);
  });

  await test.step('the session ends in another tab, the wallet stays: the studio page locks Holo Blue as the header drops the points', async () => {
    await expect(useIt(page)).toBeEnabled();
    // The simulation's wallet signs in again by itself within seconds; not during this step.
    await ari.context.route('**/auth/sep10/**', (route) => route.abort());
    const other = await tab(ari.context);
    await other.goto('/guide');
    await other.evaluate(() => localStorage.removeItem('auth_token'));
    await expect(front(page).locator('.nv-state')).toHaveText('Locked', { timeout: 2_000 });
    await expect(useIt(page)).toBeDisabled({ timeout: 1_000 });
    await expect(points(page)).toHaveCount(0, { timeout: 1_000 });
    await ari.context.unroute('**/auth/sep10/**');
    await other.close();
    await page.reload();
    await expect(useIt(page)).toBeEnabled({ timeout: 60_000 });
  });

  await test.step('another wallet takes over the browser while the bell is open: the alert goes with Ari, and the newcomer has none', async () => {
    const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 960 } });
    extra.push(context);
    await context.addInitScript((secret) => {
      if (!localStorage.getItem('novagift_dev_wallet_secret')) localStorage.setItem('novagift_dev_wallet_secret', secret);
    }, keys.secret());
    const shared = await tab(context);
    const second = await tab(context);
    for (const each of [second, shared]) {
      await each.goto('/guide');
      await bellSays(each, 0);
    }
    await openBell(shared);
    await expect(alertFor(shared, 'Holo Blue')).toBeVisible();
    const newcomer = Keypair.random();
    const power = second.locator('.nova-connect');
    await power.click();
    await expect(shared.getByText('Holo Blue unlocked'), 'signed out in the other tab').toHaveCount(0);
    await second.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), newcomer.secret());
    await power.click();
    await expect(power).toHaveAttribute('aria-label', 'Disconnect wallet');
    await bellSays(second, 0);
    await openBell(second);
    await expect(second.getByText('No notifications yet')).toBeVisible();
    await expect(second.getByText('Holo Blue unlocked')).toHaveCount(0);
    expect(await unlocksOf(newcomer)).toEqual([]);
    const [{ id }] = await unlocksOf(keys);
    expect((await (await asOwner(newcomer)).raw('POST', `/api/notifications/${id}/read`)).status).toBe(404);
  });
});

test('H-5. The points are the signed-in wallet\'s: after a reload, after two wallet switches in one browser, and when the session ends with the panel open', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  // One shared browser: the key of the dev wallet is planted once, so a switch survives a reload.
  const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 960 } });
  extra.push(context);
  await context.addInitScript((secret) => {
    if (!localStorage.getItem('novagift_dev_wallet_secret')) localStorage.setItem('novagift_dev_wallet_secret', secret);
  }, jules.keys.secret());
  // Every figure the header or the panel ever showed, with the wallet the header named at that moment.
  const shown = new Set<string>();
  await context.exposeBinding('__points', (_source, line: string) => void shown.add(line));
  await context.addInitScript(() => {
    const told = new Set<string>();
    new MutationObserver(() => {
      const wallet = /Disconnect (G\S{3})\.\.\.(\S{4})/.exec(document.querySelector('.nova-wallet-tip')?.textContent ?? '');
      for (const at of ['aura-points', 'aura-panel-points']) {
        const text = document.querySelector(`[data-testid="${at}"]`)?.textContent;
        const line = `${wallet ? wallet[1] + wallet[2] : 'nobody'}: ${parseInt(text ?? '', 10)}`;
        if (!text || told.has(line)) continue;
        told.add(line);
        void (window as unknown as { __points: (line: string) => Promise<void> }).__points(line);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const page = await tab(context);
  const power = page.locator('.nova-connect');
  const prompt = page.getByRole('button', { name: /to see your Aura Points$/ });
  const short = (keys: Keypair) => keys.publicKey().slice(0, 4) + keys.publicKey().slice(-4);
  /** The header and the panel show this many points, and nothing asks for a sign-in. */
  const shows = async (auraPoints: number, gifts: string) => {
    await expect(points(page)).toHaveText(String(auraPoints), { timeout: 60_000 });
    await expect(prompt).toHaveCount(0);
    await openPanel(page);
    await expect(panel(page).getByTestId('aura-panel-points')).toHaveText(`${auraPoints} AP`);
    await expect(panel(page).getByTestId('aura-panel-gifts')).toHaveText(`${gifts} delivered`);
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
  };
  const switchTo = async (keys: Keypair) => {
    await power.click();
    await expect(power).toHaveAttribute('aria-label', 'Connect wallet');
    await expect(points(page), 'signed out: no number').toHaveCount(0);
    await page.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), keys.secret());
    await power.click();
    await expect(power).toHaveAttribute('aria-label', 'Disconnect wallet');
  };

  await page.goto('/skins');
  await shows(20, '2 gifts');
  await page.reload();
  await shows(20, '2 gifts');

  await test.step('Ari takes over the browser: his 10, never Jules\'s 20; the same after a reload', async () => {
    await switchTo(ari.keys);
    await shows(10, '1 gift');
    await page.reload();
    await shows(10, '1 gift');
  });
  await test.step('and back to Jules', async () => {
    await switchTo(jules.keys);
    await shows(20, '2 gifts');
  });

  await test.step('the server refuses the session while the panel is open: the points go, the existing sign-in is offered there, and brings them back', async () => {
    await openPanel(page);
    await page.evaluate(() => {
      const token = localStorage.getItem('auth_token') ?? '';
      localStorage.setItem('auth_token', token.slice(0, -6) + (token.endsWith('AAAAAA') ? 'BBBBBB' : 'AAAAAA'));
    });
    const signIn = panel(page).getByRole('button', { name: 'Sign in to see your Aura Points' });
    await expect(signIn).toBeVisible({ timeout: 45_000 });
    await expect(points(page)).toHaveCount(0);
    await expect(panel(page)).not.toContainText(/\d AP|delivered/);
    await signIn.click();
    await expect(panel(page).getByTestId('aura-panel-points')).toHaveText('20 AP', { timeout: 30_000 });
    await expect(prompt, 'no sign-in is asked for any more').toHaveCount(0);
  });

  expect([...shown].sort(), 'no wallet was ever shown another one\'s points').toEqual([`${short(jules.keys)}: 20`, `${short(ari.keys)}: 10`].sort());
});

test('H-6. A gift to a wallet counts like any other, once its payment is confirmed; the third delivery unlocks Cameo', async ({ browser }) => {
  test.skip(!boundGifts, 'this rig was started without RIG_BOUND_GIFTS=1: no gift to a wallet can be made');
  test.setTimeout(8 * 60_000);
  const { page, keys } = jules;
  const her = await openPerson(browser, rig, MAYA_NAME, Keypair.random(), { funded: true });
  extra.push(her.context);
  await creationTurn();
  const gift = await sendToWallet(jules, { wallet: her.keys.publicKey(), note: NOTE });
  const distribution = await distributionOf(keys, gift.projectId);

  await test.step('opened and collected, its payment on the way: still 20', async () => {
    await her.page.goto(gift.link);
    await expect(her.page.getByTestId('bound-gift-collect')).toBeVisible({ timeout: 60_000 });
    await holdPayments();
    await her.page.getByTestId('bound-gift-collect').click();
    await expect.poll(() => statusOf(keys, gift.projectId), { timeout: 60_000 }).toBe('submitted');
    expect(await countedAfresh(keys)).toEqual({ auraPoints: 20, giftsDelivered: 2 });
    await expect(points(page)).toHaveText('20');
  });

  await test.step('paid: 30 on the page Jules sent it from; opening it again adds nothing', async () => {
    await fault('clear');
    await confirmedReceipt(her.page, PAID_MS);
    await expect(points(page)).toHaveText('30', { timeout: FOLLOWS_MS });
    await expect(page.getByTestId('gift-invitation')).toBeVisible();
    await her.page.reload();
    await confirmedReceipt(her.page);
    expect(await countedAfresh(keys)).toEqual({ auraPoints: 30, giftsDelivered: 3 });
    expect(await paidTo(her.keys.publicKey(), distribution)).toEqual([xlm(3)]);
  });

  await test.step('the panel says so, and Cameo is announced once in the studio page', async () => {
    await openPanel(page);
    await expect(panel(page).getByTestId('aura-panel-gifts')).toHaveText('3 gifts delivered');
    await expect(panel(page).getByTestId('aura-panel-next')).toHaveText('Next unlock: Emerald at 50 AP, 20 to go');
    await design(page, 'cameo').click();
    await expect(unlockedNotice(page)).toContainText('Cameo unlocked');
    await expect(unlockedNotice(page)).not.toContainText('Holo Blue');
    await expect(front(page).getByRole('heading', { name: 'Cameo' })).toBeVisible();
    await expect(useIt(page)).toBeEnabled();
  });

  await test.step('the bell has one alert for each of the two designs, and each opens its own', async () => {
    expect((await unlocksOf(keys)).map((n) => [n.title, n.message])).toEqual([
      ['Cameo unlocked', 'You reached 30 Aura Points. Use it on your next gift.'],
      ['Holo Blue unlocked', 'You reached 10 Aura Points. Use it on your next gift.'],
    ]);
    for (const [name, id] of [['Holo Blue', 'holoBlue'], ['Cameo', 'cameo']]) {
      await openBell(page);
      await alertFor(page, name).click();
      await expect(page).toHaveURL(new RegExp(`/skins\\?reward=${id}$`));
      await expect(front(page).getByRole('heading', { name })).toBeVisible();
    }
  });
});

test('With gifts to a wallet off, the form offers none', async () => {
  test.skip(boundGifts, 'this rig makes gifts to a wallet: H-6 runs instead');
  await jules.page.goto('/create');
  await expect(jules.page.getByTestId('gift-send')).toBeVisible({ timeout: 60_000 });
  await expect(jules.page.getByTestId('gift-delivery')).toHaveCount(0);
});

test('Every design of the panel opens itself; Back returns to where Jules was; an unknown design in the address is ignored; on a phone the panel is a sheet', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const { page } = jules;
  await page.goto('/guide');
  await openPanel(page);
  const ids = await panel(page).getByTestId('aura-design').evaluateAll((links) => links.map((link) => link.getAttribute('data-skin-id') ?? ''));
  expect(ids).toEqual(['holoBlue', 'cameo', 'emerald', 'sunset', 'starlight', 'auroraUnique', 'solarFlare', 'lumenBeam', 'obsidian']);
  for (const id of ids) {
    await openPanel(page);
    await design(page, id).click();
    await expect(page).toHaveURL(new RegExp(`/skins\\?reward=${id}$`));
    await expect(front(page).locator('.nv-stage')).toHaveAttribute('data-skin', id);
  }
  for (const id of ids.slice(0, -1).reverse()) {
    await page.goBack();
    await expect(front(page).locator('.nv-stage')).toHaveAttribute('data-skin', id);
  }
  await page.goBack();
  await expect(page).toHaveURL(/\/guide$/);

  await page.goto('/skins');
  const usual = await front(page).locator('.nv-stage').getAttribute('data-skin');
  await page.goto('/skins?reward=nosuch');
  await expect(front(page).locator('.nv-stage')).toHaveAttribute('data-skin', usual ?? '');
  await expect(page.locator('body')).not.toContainText('nosuch');

  const phone = await browser.newContext({ baseURL: rig.web, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  extra.push(phone);
  await phone.addInitScript((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), jules.keys.secret());
  const small = await tab(phone);
  await small.goto('/skins');
  await expect(points(small), 'the points are read (the figure itself is in the panel)').toHaveText(/^\d+$/, { timeout: 60_000 });
  await header(small).tap();
  await expect(panel(small)).toBeVisible();
  // The sheet slides up from 22 px lower in a quarter of a second. Its place is where it comes to rest.
  await small.locator('.nh-menu').evaluate((menu) => Promise.all(menu.getAnimations().map((slide) => slide.finished)));
  const box = (await small.locator('.nh-menu').boundingBox())!;
  expect([Math.round(box.x), Math.round(box.x + box.width)]).toEqual([8, 382]);
  expect(Math.round(box.y + box.height)).toBeLessThanOrEqual(844);
  expect(await small.evaluate(() => document.documentElement.scrollWidth), 'no sideways scroll').toBeLessThanOrEqual(390);
  await panel(small).getByRole('button', { name: 'Close Aura Points' }).tap();
  await expect(panel(small)).toHaveCount(0);
});

test('The header has one control for the Aura Points, on a desktop screen and on a phone, signed in and signed out', async ({ browser }) => {
  // Everything above finds that control by the points in it, so a second one beside it would go unnoticed there.
  const phone = await browser.newContext({ baseURL: rig.web, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  extra.push(phone);
  await phone.addInitScript((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), jules.keys.secret());
  const visitor = await browser.newContext({ baseURL: rig.web });
  extra.push(visitor);
  for (const page of [jules.page, await tab(phone)]) {
    await page.goto('/create');
    await expect(points(page)).toHaveText(/^\d+$/, { timeout: 60_000 });
    await expect(headerControls(page)).toHaveCount(1);
    await expect(headerControls(page).and(header(page)), 'and it is the one that shows the points').toBeVisible();
  }
  const stranger = await tab(visitor);
  await stranger.goto('/create');
  await expect(headerControls(stranger).first()).toBeVisible({ timeout: 60_000 });
  await expect(headerControls(stranger)).toHaveCount(1);
});
