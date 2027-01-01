import { expect, test, type Browser } from '@playwright/test';
import { devices } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from '../support/api';
import { expectCounters } from '../support/browser';
import {
  ARI_NAME, GENERIC, SHARE_TEXT, confirmedReceipt, count, expectGenericPage, expectPrivateGift, handOverProblem, invitationLink, openPerson, openSignedOut, privateTexts,
  readHandOver, sendToWallet, tab, writeHandOver, writeWalletGift, type Person, type SentGift,
} from '../support/bound-gift';
import { moveClockPast, resetClock } from '../support/clock';
import { pressToCreate } from '../support/creations';
import { payWithMemo, waitForTransaction, xlm } from '../support/ledger';
import { MAYA_NAME, SENDER_NAME, cutId } from '../support/personas';
import { paymentsInto } from '../support/rehearsal-kit';
import { ledgerWords, loadRig, type Rig } from '../support/rig';

/**
 * One private gift (feature 04): a gift bound to one recipient wallet, shared by Telegram or a copied link.
 * Jules sends, Maya receives, Ari is a third user; each has a browser of their own. The three screens are driven
 * as a person drives them, against a sim rig:
 *
 *   RIG_BOUND_GIFTS=1 npm run rig:up -- --tmux --no-reload     then this spec: the journeys with the feature on
 *   npm run rig:down; npm run rig:up -- --tmux --no-reload     then this spec again: the feature off
 *
 * The spec reads the rig's public settings and runs the part that matches. The first run leaves two uncollected
 * gifts and the personas' simulated keys in a private file in .rig/, for the second: with the feature off no new
 * control appears, and the gifts that exist are still protected, collected, thanked and cancelled.
 *
 * Checks of 12-Acceptance-Checklist: B-1, B-3, B-4, B-6, B-9, B-10, B-11, B-20 (simulated part), B-22, B-23 are
 * in the first part; B-21c and B-21d in the second. Sim only (the dev wallet, the simulator's faults).
 * The corrections of the hands-on review of 24 December are in the first part too: D1 (a gift too small for a
 * wallet that is not on the ledger is refused before anything is paid), D2 and D3 (a gift made in Studio), and
 * D4 and D5 inside B-22 (one status on the Studio page; nothing to take back after the take-back).
 */

const RUN = Date.now().toString(36).toUpperCase();
const note = (what: string) => `Thanks for being part of launch night. ${what} ${RUN}`;
const boundGiftsOn = async (rig: Rig) => ((await (await fetch(`${rig.web}/api/qr/settings`)).json()) as { boundGifts?: boolean }).boundGifts === true;
/** Makes the simulator keep the next transaction for a few seconds and lose its answer: a delayed payment. */
async function delayNextPayment(rig: Rig) {
  const res = await fetch(`${rig.horizon}/__sim/faults`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fault: 'hold', times: 1 }) });
  expect(res.status, 'the simulator accepts the fault').toBe(200);
}
const clearFaults = (rig: Rig) => fetch(`${rig.horizon}/__sim/faults`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fault: 'clear' }) }).catch(() => null);
/** The distribution account that pays the gifts, as the project's own funding names it. */
const distributionOf = async (api: StudioApi, projectId: string) => (await api.funding(projectId)).deposit!.destination;
type Record = { status: string; link: string; expiresAt: string; wallet: string; reply: { text: string } | null };
const recordOf = async (api: StudioApi, projectId: string) => (await api.raw<{ gifts: Record[] }>('GET', `/api/bound-gifts/sent/${projectId}`)).body.gifts;

/** Opens a gift's link in Maya's browser; if her fifteen-minute sign-in ran out meanwhile, she signs in again. */
async function openAsRecipient(person: Person, link: string) {
  const { page } = person;
  await page.goto(link);
  const hers = page.getByTestId('bound-gift-collect').or(page.getByTestId('claim-receipt')).or(page.getByTestId('bound-gift-unavailable'));
  await expect(async () => {
    if (await hers.first().isVisible()) return;
    if (await page.getByTestId('bound-gift-generic').isVisible()) await page.getByTestId('connect-wallet').click({ timeout: 2000 }).catch(() => {});
    await expect(hers.first()).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 90_000 });
}
/**
 * A project as Studio makes it (it asks for no sender name and no note), with one 3 XLM gift to each wallet given,
 * paid for and sent through the API. Returns the project and each gift's link, in the order of the wallets.
 */
async function studioGifts(rig: Rig, api: StudioApi, sender: Keypair, to: Array<{ name: string; wallet: string }>) {
  const total = String(3 * to.length);
  const { project } = (await api.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: `Studio gifts ${RUN} ${to.length}`, assetCode: 'XLM', budget: total })).body;
  const base = `/api/qr/projects/${project.id}`;
  for (const { name, wallet } of to) {
    expect((await api.raw('POST', '/api/recipients', { projectId: project.id, name, amount: '3', wallet, network: rig.networkPassphrase })).status, 'the recipient is bound').toBe(200);
  }
  const prepared = await api.raw<{ funding: { deposit: { destination: string; memo: string } } }>('POST', `${base}/standard/prepare`, {});
  const hash = await payWithMemo(rig, sender, prepared.body.funding.deposit.destination, total, prepared.body.funding.deposit.memo);
  await waitForTransaction(rig, hash);
  await api.recordDeposit(project.id, hash);
  const expected = to.map(({ wallet }) => ({ email: '', amountAtomic: xlm(3).toString(), wallet, network: rig.networkPassphrase }));
  expect((await api.raw('POST', `${base}/standard/send`, { expected })).status, 'the gifts are sent').toBe(200);
  const record = await recordOf(api, project.id);
  return { projectId: project.id, links: to.map(({ wallet }) => record.find((g) => g.wallet === wallet)?.link ?? '') };
}

test.describe.configure({ mode: 'serial' });

test.describe('with gifts to a wallet switched on', () => {
  let rig: Rig;
  let jules: Person;
  let maya: Person;
  let ari: Person;
  let julesApi: StudioApi;
  let distribution = '';
  /** The gift of the main journey; the one collected after a sign-in expired (never thanked until B-23); the one never collected. */
  let gift: SentGift;
  let expiryGift: SentGift;
  let switchGift: SentGift;
  /** Credits the ledger holds for Maya's wallet from the distribution account: one for each gift she collected. */
  const credits = () => paymentsInto(rig, maya.keys.publicKey(), distribution);

  test.beforeAll(async ({ browser }) => {
    rig = loadRig();
    test.skip(rig.mode !== 'sim', 'the personas use the dev wallet (sim mode only)');
    test.skip(!(await boundGiftsOn(rig)), 'this rig was started without RIG_BOUND_GIFTS=1: the second part of this spec runs instead');
    jules = await openPerson(browser, rig, SENDER_NAME, Keypair.random(), { funded: true });
    // Maya's wallet is new: it has no account until the gift opens it. Ari's exists.
    maya = await openPerson(browser, rig, MAYA_NAME);
    ari = await openPerson(browser, rig, ARI_NAME, Keypair.random(), { funded: true });
    julesApi = await StudioApi.signIn(rig, jules.keys);
  });
  // A sign-in lasts fifteen minutes: the checks made through the API get a fresh one for each test.
  test.beforeEach(async () => {
    julesApi = await StudioApi.signIn(rig, jules.keys);
  });

  test.afterAll(async () => {
    if (rig) await clearFaults(rig);
    if (rig?.clockFile) resetClock(rig);
    for (const person of [jules, maya, ari]) await person?.context.close();
  });

  test('B-1. Jules confirms the wallet and sends once: a double click, and a reload after the answer is lost, give the same gift and one hold', async () => {
    test.setTimeout(6 * 60_000);
    const { page } = jules;
    const mayaKey = maya.keys.publicKey();
    const text = note('main');

    await test.step('the form refuses a malformed address and his own wallet in plain words, before any confirmation', async () => {
      await writeWalletGift(page, { wallet: 'GNOTAWALLET', recipientName: MAYA_NAME, note: text });
      await expect(page.getByRole('alert').filter({ hasText: 'A gift sent to a wallet needs that wallet' })).toBeVisible();
      await page.getByTestId('gift-send').click();
      await expect(page.getByTestId('bound-confirm')).toHaveCount(0);
      await page.getByTestId('gift-wallet').fill(jules.keys.publicKey());
      await expect(page.getByRole('alert').filter({ hasText: 'A gift cannot be sent to your own wallet.' })).toBeVisible();
      await page.getByTestId('gift-send').click();
      await expect(page.getByTestId('bound-confirm')).toHaveCount(0);
    });

    await test.step('another network is refused by the server with its reason, and nothing is stored for it', async () => {
      const draft = await julesApi.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: `Network check ${RUN}`, assetCode: 'XLM', budget: '3' });
      const refused = await julesApi.raw<{ message?: string }>('POST', '/api/recipients', {
        projectId: draft.body.project.id, name: MAYA_NAME, amount: '3', wallet: mayaKey, network: 'Public Global Stellar Network ; September 2015',
      });
      expect([refused.status, refused.body.error]).toEqual([400, 'network_mismatch']);
      expect(refused.body.message).toBe('That network is not the one this server pays on');
      expect((await julesApi.raw('DELETE', `/api/qr/projects/${draft.body.project.id}`)).status).toBeLessThan(300);
    });

    await test.step('one request may bind at most 10 wallets: 11 are refused as a whole, and nothing is stored', async () => {
      const draft = await julesApi.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: `Limit check ${RUN}`, assetCode: 'XLM', budget: '33' });
      const id = draft.body.project.id;
      const eleven = Array.from({ length: 11 }, (_, n) => ({ name: `Wallet ${n}`, amount: '3', wallet: Keypair.random().publicKey(), network: rig.networkPassphrase }));
      const refused = await julesApi.raw<{ message?: string }>('POST', '/api/recipients/bulk', { projectId: id, recipients: eleven });
      expect([refused.status, refused.body.error]).toEqual([400, 'too_many_wallet_recipients']);
      expect(refused.body.message).toBe('At most 10 recipients can be added by wallet in one request. Add the others in a further request.');
      expect((await julesApi.raw<{ project: { recipients: unknown[] } }>('GET', `/api/qr/projects/${id}`)).body.project.recipients).toEqual([]);
      expect((await julesApi.raw('DELETE', `/api/qr/projects/${id}`)).status).toBeLessThan(300);
    });

    const giftsBefore = (await julesApi.projects()).filter((p) => p.name === 'Gift to a wallet').length;
    await test.step('the confirmation shows the network, the address in full and the name, and commits nothing', async () => {
      await writeWalletGift(page, { wallet: mayaKey, recipientName: MAYA_NAME, note: text });
      await page.getByTestId('gift-send').click();
      const box = page.getByTestId('bound-confirm');
      await expect(box.getByTestId('bound-confirm-network')).toHaveText('Local simulation');
      await expect(box.getByTestId('bound-confirm-wallet')).toHaveText(mayaKey);
      await expect(box.getByTestId('bound-confirm-name')).toHaveText(MAYA_NAME);
      await expect(box).toContainText('3 XLM');
      await expect(box.getByTestId('bound-confirm-expiry')).toHaveText(/^This gift expires 7 days after you send it \(about .+\)\.$/);
      await expect(box.getByTestId('bound-confirm-only')).toHaveText('Only this wallet can open and collect the gift.');
      await expect(box.getByTestId('bound-confirm-lost')).toContainText('A recipient who loses access to this wallet cannot collect the gift.');
      expect((await julesApi.projects()).filter((p) => p.name === 'Gift to a wallet').length, 'looking at the confirmation creates nothing').toBe(giftsBefore);
    });

    const sendRequest = '**/api/qr/projects/*/standard/send';
    const lookUps = /\/api\/(?:qr\/projects|bound-gifts\/sent)\/[^/?]+(?:\?.*)?$/;
    await test.step('a double click on Confirm, with the answer to the send lost and the connection gone after it', async () => {
      let lost = 0;
      await page.route(sendRequest, async (route) => {
        if (lost > 0) return route.continue();
        await route.fetch(); // the server has sent the gift; its answer never reaches the page
        lost += 1;
        await route.abort('failed');
      });
      // The page looks the gift up by itself; that cannot be answered either, so it does not know.
      await page.route(lookUps, (route) => (lost > 0 ? route.abort('failed') : route.fallback()));
      await pressToCreate(page, () => page.getByTestId('bound-confirm-send').dblclick());
      // The same panel stands there while the send is still running: only "Check again" says that the page does not know.
      await expect(page.getByTestId('gift-check-send')).toBeVisible({ timeout: 150_000 });
      // It neither says that the gift was not sent, nor shows an invitation it has not read.
      await expect(page.getByTestId('gift-paid-unsent')).toHaveCount(0);
      await expect(page.getByTestId('gift-invitation')).toHaveCount(0);
      expect(lost, 'one send reached the server').toBe(1);
      expect(count(jules, 'POST', '/standard/send'), 'the double click sent once').toBe(1);
      await page.unroute(sendRequest);
      await page.unroute(lookUps);
    });

    await test.step('a reload gives the same gift back: "Invitation created", nothing sent again', async () => {
      await page.reload();
      const invitation = page.getByTestId('gift-invitation');
      const again = page.getByTestId('gift-check-send');
      // The page reads the gift again by itself once Jules is signed in; if it asks first, he presses Check again.
      await expect(async () => {
        if (await invitation.isVisible()) return;
        if (await again.isVisible()) await again.click({ timeout: 2000 }).catch(() => {});
        await expect(invitation).toBeVisible({ timeout: 3000 });
      }).toPass({ timeout: 90_000 });
      expect(count(jules, 'POST', '/standard/send'), 'finding the gift sent nothing again').toBe(1);
      const { link, locator } = await invitationLink(page);
      const href = (await page.getByTestId('gift-studio-link').getAttribute('href')) ?? '';
      gift = { projectId: href.split('/').pop() ?? '', link, locator, note: text };
      expect(new URL(link).origin, 'the link opens the app this rig serves').toBe(new URL(rig.web).origin);
    });

    await test.step('one gift, one hold of 3 XLM', async () => {
      const mine = (await julesApi.projects()).filter((p) => p.name === 'Gift to a wallet');
      expect(mine.length, 'one project was created').toBe(giftsBefore + 1);
      const funding = await julesApi.funding(gift.projectId);
      expect([BigInt(funding.fundedAtomic), BigInt(funding.reservedAtomic), BigInt(funding.paidAtomic)]).toEqual([xlm(3), xlm(3), 0n]);
      expect(funding.deposits.length, 'Jules paid once').toBe(1);
      const record = await recordOf(julesApi, gift.projectId);
      expect(record.map((g) => [g.status, g.wallet, g.link])).toEqual([['ISSUED', mayaKey, gift.link]]);
      distribution = await distributionOf(julesApi, gift.projectId);
    });
  });

  test('B-3. "Invitation created": Telegram share and Copy link; closing Telegram changes nothing; coming back gives the same link, expiry and hold', async () => {
    test.setTimeout(4 * 60_000);
    const { page, context } = jules;
    const before = await recordOf(julesApi, gift.projectId);
    const fundingBefore = await julesApi.funding(gift.projectId);
    const invitation = page.getByTestId('gift-invitation');

    await test.step('the screen says the invitation exists, never that it was sent or delivered', async () => {
      await expect(invitation.getByRole('heading')).toHaveText('Invitation created');
      expect(await invitation.innerText()).not.toMatch(/\b(sent|delivered|emailed)\b/i);
      await expect(invitation).toContainText('Opening Telegram does not tell us that anyone received the link, and closing it cancels nothing.');
      await expect(invitation.getByTestId('gift-invitation-expiry')).toHaveText(/^It expires /);
    });

    await test.step('Share on Telegram opens Telegram\'s share page with the link and one generic sentence', async () => {
      // Telegram itself is never reached from the rehearsal: its page is answered here.
      await context.route('https://t.me/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Telegram (stand-in)</title><p>share</p>' }));
      const telegram = invitation.getByTestId('bound-share-telegram');
      const [sheet] = await Promise.all([context.waitForEvent('page'), telegram.click()]);
      await sheet.waitForLoadState();
      const opened = new URL(sheet.url());
      expect(opened.origin + opened.pathname).toBe('https://t.me/share/url');
      expect([...opened.searchParams.keys()].sort()).toEqual(['text', 'url']);
      expect(opened.searchParams.get('url')).toBe(gift.link);
      expect(opened.searchParams.get('text')).toBe(SHARE_TEXT);
      for (const secret of privateTexts(gift, maya.keys)) expect(sheet.url().includes(encodeURIComponent(secret)) || sheet.url().includes(secret), 'nothing private is in the share link').toBe(false);
      // Closing the share sheet cancels nothing.
      await sheet.close();
      await expect(invitation.getByRole('heading')).toHaveText('Invitation created');
      expect(await recordOf(julesApi, gift.projectId)).toEqual(before);
    });

    await test.step('Copy link copies the same link; when copying fails the link is there to select', async () => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await invitation.getByTestId('bound-share-copy').click();
      await expect(invitation.getByTestId('bound-share-copy')).toHaveText('Link copied');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(gift.link);
      await page.evaluate(() => {
        navigator.clipboard.writeText = () => Promise.reject(new Error('refused'));
      });
      await expect(invitation.getByTestId('bound-share-copy')).toHaveText('Copy link');
      await invitation.getByTestId('bound-share-copy').click();
      await expect(invitation.getByTestId('bound-share-copy-failed')).toHaveText('Copying did not work in this browser. Select the link and copy it by hand.');
      await expect(invitation.getByTestId('bound-share-link')).toHaveText(gift.link);
      expect(await invitation.getByTestId('bound-share-link').evaluate((el) => getComputedStyle(el).userSelect)).toBe('all');
    });

    await test.step('coming back, in Studio: the record with the same link and expiry, both share actions, and the hold unchanged', async () => {
      await page.getByTestId('gift-studio-link').click();
      await expect(page).toHaveURL(new RegExp(`/studio/projects/${gift.projectId}$`));
      const row = page.getByTestId('bound-record');
      await expect(row).toHaveAttribute('data-status', 'ISSUED');
      await expect(row.getByTestId('bound-record-status')).toHaveText('Invitation created, waiting to be collected');
      await expect(row.getByTestId('bound-record-wallet')).toHaveText(maya.keys.publicKey());
      await expect(row).toContainText(MAYA_NAME);
      await expect(row.getByTestId('bound-share-link')).toHaveText(gift.link);
      expect(new URL((await row.getByTestId('bound-share-telegram').getAttribute('href')) ?? '').searchParams.get('url')).toBe(gift.link);
      await expect(row.getByTestId('bound-share-copy')).toBeVisible();
      const expiry = await row.getByTestId('bound-record-expiry').innerText();
      await expectCounters(page, { funded: 3, paid: 0, reserved: 3, available: 0 });
      // Sharing again, after a reload: the same link, the same expiry.
      await page.reload();
      await expect(page.getByTestId('bound-record').getByTestId('bound-share-link')).toHaveText(gift.link);
      await expect(page.getByTestId('bound-record').getByTestId('bound-record-expiry')).toHaveText(expiry);
      await page.getByTestId('bound-record').getByTestId('bound-share-copy').click();
      await expectCounters(page, { funded: 3, paid: 0, reserved: 3, available: 0 });
      // The existing take-back control is where it was; nothing is offered while the gift is held.
      await expect(page.getByTestId('refund-unspent')).toHaveCount(0);
    });

    expect(await recordOf(julesApi, gift.projectId), 'the link and the expiry never changed').toEqual(before);
    const fundingAfter = await julesApi.funding(gift.projectId);
    expect([fundingAfter.reservedAtomic, fundingAfter.fundedAtomic, fundingAfter.deposits.length]).toEqual([fundingBefore.reservedAtomic, fundingBefore.fundedAtomic, 1]);
    expect(count(jules, 'POST', '/standard/send'), 'nothing was sent again').toBe(1);
  });

  test('B-4. The link opened signed out, fetched by a preview robot, and opened by Ari and by Jules: the generic page only, and nothing changes', async ({ browser }) => {
    test.setTimeout(4 * 60_000);
    const before = await recordOf(julesApi, gift.projectId);
    const robot = { 'user-agent': 'TelegramBot (like TwitterBot)' };

    await test.step('signed out: the sentence, a sign-in control, and the gift is not asked about at all', async () => {
      const visitor = await openSignedOut(browser, rig, 'a signed-out visitor', undefined, { viewport: { width: 1440, height: 960 } });
      try {
        await visitor.page.goto(gift.link);
        await expectGenericPage(visitor.page, gift, maya.keys);
        await expect(visitor.page.getByTestId('connect-wallet')).toBeVisible();
        // The phone instruction is for small screens only.
        await expect(visitor.page.getByTestId('bound-gift-phone')).toBeHidden();
        await visitor.page.waitForTimeout(2000);
        expect(visitor.calls.filter((call) => call.includes('/api/bound-gifts')), 'no request about the gift').toEqual([]);
        expect(visitor.calls.filter((call) => /\/(projects|passes|thanks|recipients|outbox|contacts|notifications|activity)\b/.test(call)), 'no private request of any kind').toEqual([]);
      } finally {
        await visitor.context.close();
      }
    });

    await test.step('a preview robot: the app\'s own page with a generic title, the generic answer, never cached', async () => {
      const html = await (await fetch(gift.link, { headers: robot })).text();
      expect(html).toContain('<title>NovaGift</title>');
      expect(html).not.toMatch(/property="og:|name="twitter:|name="description"/);
      for (const secret of privateTexts(gift, maya.keys)) expect(html.includes(secret), 'nothing private is in the page a robot reads').toBe(false);
      const answer = await fetch(`${rig.web}/api/bound-gifts/${gift.locator}`, { headers: robot });
      expect([answer.status, await answer.json()]).toEqual([200, GENERIC]);
      expect(answer.headers.get('cache-control')).toMatch(/no-store/);
    });

    await test.step('Ari, signed in with his own wallet: one question, the generic answer, nothing private asked or drawn', async () => {
      await ari.page.goto(gift.link);
      await expectGenericPage(ari.page, gift, maya.keys);
      await expect(ari.page.getByTestId('bound-gift-other-wallet')).toHaveText('Sign in with another wallet');
      await ari.page.waitForTimeout(2000);
      const asked = ari.calls.filter((call) => call.includes('/api/bound-gifts'));
      expect(asked.length).toBeGreaterThan(0);
      expect([...new Set(asked)], 'only the link itself: no collect, no reply, no record').toEqual([`GET /api/bound-gifts/${gift.locator}`]);
      expect(asked.length, 'well inside the limit of looks').toBeLessThanOrEqual(3);
      expect(ari.giftAnswers.map((body) => JSON.parse(body))).toEqual(asked.map(() => GENERIC));
    });

    await test.step('Jules, the sender: the link is not his way in either', async () => {
      const page = await tab(jules.context);
      try {
        await page.goto(gift.link);
        await expectGenericPage(page, gift, maya.keys);
      } finally {
        await page.close();
      }
    });

    expect(await recordOf(julesApi, gift.projectId), 'opening the link changed nothing').toEqual(before);
    expect(await credits(), 'nothing was paid').toEqual([]);
  });

  test('B-6, B-11. Maya signs in and sees her gift, returns with a new sign-in to the same, collects once while the payment is delayed, and replies once', async () => {
    test.setTimeout(10 * 60_000);
    const { page, context } = maya;
    const mayaKey = maya.keys.publicKey();
    const heading = page.locator('.nv-reveal').getByRole('heading').first();

    await test.step('B-6: the design, the note, the amount and the sender; her own wallet in place of an address field', async () => {
      await page.goto(gift.link);
      await expectPrivateGift(page, gift, maya.keys);
    });

    const other = await tab(context);
    await test.step('B-6: she signs out (in another tab), signs in again, and is back at the same gift', async () => {
      await other.goto('/create');
      const power = other.locator('.nova-connect');
      await expect(power).toHaveAttribute('aria-label', 'Disconnect wallet', { timeout: 60_000 });
      await power.click();
      await expect(power).toHaveAttribute('aria-label', 'Connect wallet');
      await expectGenericPage(page, gift, maya.keys);
      await page.getByTestId('connect-wallet').click();
      await expectPrivateGift(page, gift, maya.keys);
    });

    // A second tab that still shows Collect when the first one collects. It is the tab she signed out in, and a
    // sign-out lasts for its tab: she signs in there too.
    await other.goto(gift.link);
    await expectGenericPage(other, gift, maya.keys);
    await other.getByTestId('connect-wallet').click();
    await expectPrivateGift(other, gift, maya.keys);

    let hash = '';
    await test.step('B-11: a double press collects once; the payment is delayed: "Payment processing", and no thank-you is offered or asked about yet', async () => {
      const repliesAsked = count(maya, 'GET', '/reply');
      await delayNextPayment(rig);
      await page.getByTestId('bound-gift-collect').dblclick();
      await expect(heading).toHaveText('Payment processing');
      await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', /queued|submitted/);
      await expect(page.getByTestId('bound-gift-collect')).toHaveCount(0);
      await expect(page.getByTestId('thanks-open')).toHaveCount(0);
      expect(count(maya, 'GET', '/reply'), 'the reply is not asked about before the payment is confirmed').toBe(repliesAsked);
      expect(count(maya, 'POST', '/collect'), 'the double press sent one request').toBe(1);
      expect(await credits(), 'nothing is on the ledger yet').toEqual([]);
    });

    await test.step('then the receipt; the ledger holds one credit of 3 XLM to her wallet', async () => {
      hash = await confirmedReceipt(page);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect((await credits()).map((c) => [c.amount, c.hash])).toEqual([[xlm(3), hash]]);
      await expect(page.getByTestId('claim-receipt').getByTestId('receipt-address')).toHaveText(`${mayaKey.slice(0, 4)}…${mayaKey.slice(-4)}`);
    });

    await test.step('a second press, in the tab that still showed Collect, gets the same receipt and no second payment', async () => {
      await other.getByTestId('bound-gift-collect').click();
      expect(await confirmedReceipt(other)).toBe(hash);
      expect((await credits()).map((c) => c.hash)).toEqual([hash]);
      await other.reload();
      expect(await confirmedReceipt(other)).toBe(hash);
    });

    const words = `You made my day, Jules. ${RUN}`;
    await test.step('the thank-you is offered now, and sent once on a double press', async () => {
      await page.getByTestId('thanks-open').click();
      await expect(page.getByTestId('thanks-compose')).toContainText(`Send a thank-you to ${SENDER_NAME}`);
      await page.getByRole('button', { name: 'Write my own' }).click();
      await page.getByTestId('thanks-note').fill(words);
      await page.getByTestId('thanks-send').dblclick();
      await expect(page.getByTestId('thanks-sent')).toContainText(`Thank-you sent to ${SENDER_NAME}`);
      await expect(page.getByTestId('thanks-sent-text')).toHaveText(words);
      expect(count(maya, 'POST', '/reply')).toBe(1);
      // In the other tab, and after a reload: sent, with its time, and no second offer.
      await other.reload();
      await expect(other.getByTestId('thanks-sent')).toContainText(`Thank-you sent to ${SENDER_NAME}`);
      await expect(other.getByTestId('thanks-open')).toHaveCount(0);
      await expect(other.getByTestId('thanks-sent-text')).toHaveCount(0);
      expect(count(maya, 'POST', '/reply')).toBe(1);
    });
    await other.close();

    await test.step('Jules sees it in the gift\'s record: collected and paid, with her words', async () => {
      await jules.page.goto(`/studio/projects/${gift.projectId}`);
      const row = jules.page.getByTestId('bound-record');
      await expect(row.getByTestId('bound-record-status')).toHaveText('Collected and paid', { timeout: 60_000 });
      await expect(row).toContainText(hash);
      await expect(row.getByTestId('bound-record-reply')).toContainText(words);
      await expect(row.getByTestId('bound-share-telegram')).toHaveCount(0);
      await expect(row.getByTestId('bound-record-cancel')).toHaveCount(0);
      await expectCounters(jules.page, { funded: 3, paid: 3, reserved: 0, available: 0 });
      expect((await recordOf(julesApi, gift.projectId))[0].reply?.text).toBe(words);
    });
  });

  test('B-9. Maya\'s sign-in expires before she collects: she signs in again, is back at the same gift, and collects once', async () => {
    test.setTimeout(8 * 60_000);
    const { page } = maya;
    expiryGift = await sendToWallet(jules, { wallet: maya.keys.publicKey(), note: note('expiry') });
    const paidBefore = (await credits()).length;
    await page.goto(expiryGift.link);
    await expectPrivateGift(page, expiryGift, maya.keys);
    const stillWaiting = async () => expect((await recordOf(julesApi, expiryGift.projectId))[0].status, 'nothing was booked').toBe('ISSUED');

    await test.step('sixteen minutes pass on her device (a sign-in lasts fifteen): Collect asks her to sign in again and books nothing', async () => {
      await page.evaluate(() => {
        const real = Date.now.bind(Date);
        (window as unknown as { __realNow: () => number }).__realNow = real;
        Date.now = () => real() + 16 * 60_000;
      });
      await page.getByTestId('bound-gift-collect').click();
      await expectGenericPage(page, expiryGift, maya.keys);
      await expect(page.getByTestId('bound-gift-signin-again')).toHaveText('Your sign-in has ended. Sign in again to come back to this gift.');
      await stillWaiting();
      await page.evaluate(() => {
        Date.now = (window as unknown as { __realNow: () => number }).__realNow;
      });
      await page.getByTestId('connect-wallet').click();
      await expectPrivateGift(page, expiryGift, maya.keys);
    });

    await test.step('a sign-in her browser still holds but the server no longer accepts: the same, from the server\'s refusal', async () => {
      // The stored session is made one the server refuses, as it refuses an expired one; her browser cannot tell.
      await page.evaluate(() => {
        const token = localStorage.getItem('auth_token') ?? '';
        localStorage.setItem('auth_token', token.slice(0, -6) + (token.endsWith('AAAAAA') ? 'BBBBBB' : 'AAAAAA'));
      });
      await page.getByTestId('bound-gift-collect').click();
      await expectGenericPage(page, expiryGift, maya.keys);
      await expect(page.getByTestId('bound-gift-signin-again')).toBeVisible();
      expect(await page.evaluate(() => localStorage.getItem('auth_token')), 'the refused session is gone').toBeNull();
      await stillWaiting();
      await page.getByTestId('connect-wallet').click();
      await expectPrivateGift(page, expiryGift, maya.keys);
    });

    await test.step('signed in again, she collects once', async () => {
      await page.getByTestId('bound-gift-collect').click();
      const hash = await confirmedReceipt(page);
      const paid = await credits();
      expect(paid.length, 'one more credit, for this gift').toBe(paidBefore + 1);
      expect([paid.at(-1)?.amount, paid.at(-1)?.hash]).toEqual([xlm(3), hash]);
    });
  });

  test('B-10. The wallet is switched while the private page is open: the private content is gone at once, and stays gone under another wallet', async () => {
    test.setTimeout(8 * 60_000);
    const { page, context } = maya;
    switchGift = await sendToWallet(jules, { wallet: maya.keys.publicKey(), note: note('switch') });

    // Every DOM change and every frame, in the page itself: is this gift's note on screen while the stored session
    // is not Maya's? Each sighting is reported with the page's own clock, and so is each time the generic page appears.
    //
    // What is allowed, and what is not. The browser's tabs share one store: the moment Maya signs out in another
    // tab her session is gone from it, but the tab with the gift learns of that only when the browser delivers the
    // change to it, and hides the gift on that event (it waits for no request). Until then the note is still drawn
    // with "no session" in the store. The independent verifier ran this test alone 38 times on a loaded machine and
    // saw that twice: sighted 50 ms after the sign-out click returned, the generic page drawn 124 ms after it.
    // Measured here from the moment the session leaves the store, 80 runs of this test alone on the same machine
    // (24 December 2026, load average 20 to 50, the gift drawn in 3D without a graphics card): 16 to 440 ms in 79
    // of them, half under 150 ms, and 1,274 ms once. The other tab draws the gift builder afresh as it signs out,
    // and the tab with the gift is served after that. So:
    //   - "no session" with the note still drawn is accepted only between her session leaving the store (the
    //     sign-out in the other tab) and the generic page appearing in this one, and only if that page appears
    //     within SIGN_OUT_BOUND_MS of it (3,000 ms: a little over twice the worst measured; bounds of 500 and
    //     1,000 ms were tried first, and the second failed 1 run in 40);
    //   - the note drawn under another wallet's session, the note drawn at any time after the generic page has
    //     appeared, and any sighting once the other wallet has taken over: never, not for one frame.
    // The gap is counted from the moment the session leaves the store, which the tab that removes it reports. The
    // press itself is no use as a starting point: here its call usually returns after the generic page is drawn.
    // The gap of each run is written to the test's output and its annotations, so that a longer one is seen.
    const SIGN_OUT_BOUND_MS = 3000;
    type Seen = { kind: 'no session' | 'another session' | 'generic page' | 'session removed'; at: number };
    const seen: Seen[] = [];
    await context.exposeBinding('__giftWatch', (_source, kind: Seen['kind'], at: number) => void seen.push({ kind, at }));
    await context.addInitScript(([marker, owner]) => {
      const tell = (kind: string) => void (window as unknown as { __giftWatch: (kind: string, at: number) => Promise<void> }).__giftWatch(kind, Date.now());
      // Whichever tab removes the stored session says when (the app removes it through this one method).
      const remove = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function removeItem(this: Storage, name: string) {
        if (name === 'auth_token' && this === localStorage && this.getItem(name) !== null) tell('session removed');
        return remove.call(this, name);
      };
      let generic = false;
      const look = () => {
        const now = document.querySelector('[data-testid="bound-gift-generic"]') !== null;
        if (now !== generic) {
          generic = now;
          if (now) tell('generic page');
        }
        if (!(document.body?.textContent ?? '').includes(marker)) return;
        let session = 'none';
        try {
          const payload = localStorage.getItem('auth_token')?.split('.')[1];
          if (payload) session = String((JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string }).sub);
        } catch {
          session = 'unreadable';
        }
        if (session !== owner) tell(session === 'none' ? 'no session' : 'another session');
      };
      new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true });
      const frame = () => {
        look();
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }, [switchGift.note, maya.keys.publicKey()] as [string, string]);

    await page.goto(switchGift.link);
    await expectPrivateGift(page, switchGift, maya.keys);
    const other = await tab(context);
    await other.goto('/create');
    const power = other.locator('.nova-connect');
    await expect(power).toHaveAttribute('aria-label', 'Disconnect wallet', { timeout: 60_000 });

    // The one sign-out made from another tab: when it was pressed, when the press returned, and when the tab with
    // the gift drew the generic page (that tab's own clock; one machine, one clock).
    const signOut = { pressed: 0, removed: 0, returned: 0, generic: 0 };
    await test.step('she signs out in another tab: the tab with the gift shows the generic page as soon as the browser tells it, within the bound', async () => {
      signOut.pressed = Date.now();
      await power.click();
      signOut.returned = Date.now();
      await expect(page.getByTestId('bound-gift-generic')).toBeVisible({ timeout: 5000 });
      const first = (kind: Seen['kind'], from: number) => seen.find((s) => s.kind === kind && s.at >= from)?.at ?? 0;
      await expect.poll(() => first('session removed', signOut.pressed), { message: 'the other tab reported when it removed the session' }).toBeGreaterThan(0);
      signOut.removed = first('session removed', signOut.pressed);
      // One millisecond of slack: the two tabs read the same clock, each rounded on its own.
      await expect.poll(() => first('generic page', signOut.removed - 1), { message: 'the tab with the gift reported when it drew the generic page' }).toBeGreaterThan(0);
      signOut.generic = first('generic page', signOut.removed - 1);
      await expectGenericPage(page, switchGift, maya.keys);
    });
    const takenOver = Date.now();

    await test.step('Ari\'s wallet takes over this browser: the tab with the gift stays generic, also once it is signed in as Ari', async () => {
      await other.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), ari.keys.secret());
      await power.click();
      await expect(power).toHaveAttribute('aria-label', 'Disconnect wallet');
      // Ari's sign-in in that tab has finished before anything else is pressed (a person takes longer than this).
      await expect.poll(() => other.evaluate(() => localStorage.getItem('auth_token') !== null), { timeout: 30_000 }).toBe(true);
      await expectGenericPage(page, switchGift, maya.keys);
      await page.getByTestId('connect-wallet').click();
      await expect(page.getByTestId('bound-gift-other-wallet')).toBeVisible({ timeout: 60_000 });
      await expectGenericPage(page, switchGift, maya.keys);
    });

    await test.step('back to Maya\'s wallet, in the tab with the gift: "Sign in with another wallet", then her sign-in opens the same gift', async () => {
      await page.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), maya.keys.secret());
      await page.getByTestId('bound-gift-other-wallet').click();
      // The other tab has followed the sign-out before she signs in here (see the report: a tab that is still
      // signing in as one wallet when the browser moves to another can sign the newer tab out again).
      await expect(power).toHaveAttribute('aria-label', 'Connect wallet');
      await page.getByTestId('connect-wallet').click();
      await expectPrivateGift(page, switchGift, maya.keys);
    });

    await other.close();

    const sightings = seen.filter((s) => s.kind === 'no session' || s.kind === 'another session');
    const after = (at: number) => `${at - signOut.removed} ms after her session left the store`;
    const gap = Math.max(0, signOut.generic - signOut.removed);
    const inTheGap = sightings.filter((s) => s.kind === 'no session' && s.at >= signOut.removed - 1 && s.at <= signOut.generic);
    const summary =
      `the generic page was drawn ${gap} ms after her session left the store (bound ${SIGN_OUT_BOUND_MS} ms; the press in the other tab returned at ${signOut.returned - signOut.removed} ms); ` +
      `the note was seen with no session ${inTheGap.length} time(s) in that gap${inTheGap.length ? `, last ${after(Math.max(...inTheGap.map((s) => s.at)))}` : ''}`;
    test.info().annotations.push({ type: 'B-10 sign-out gap', description: summary });
    console.log(`[B-10 sign-out gap] ${summary}`);
    expect(sightings.filter((s) => s.kind === 'another session').map((s) => after(s.at)), 'the note was never on screen under another wallet\'s session').toEqual([]);
    expect(sightings.filter((s) => s.at >= takenOver).map((s) => `${s.kind}, ${after(s.at)}`), 'nothing of the gift was on screen once the other wallet had taken over').toEqual([]);
    expect(
      sightings.filter((s) => !inTheGap.includes(s)).map((s) => `${s.kind}, ${after(s.at)}`),
      'outside the gap between her session leaving the store and the generic page, the note was never on screen without Maya\'s own session (after the generic page appeared: never)',
    ).toEqual([]);
    expect(gap, 'the tab with the gift drew the generic page within the bound').toBeLessThanOrEqual(SIGN_OUT_BOUND_MS);
    expect((await recordOf(julesApi, switchGift.projectId))[0].status, 'the gift is untouched').toBe('ISSUED');
  });

  test('B-22. Jules cancels a gift that is not collected: Maya is told it is no longer available, and nothing is paid', async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const cancelled = await sendToWallet(jules, { wallet: maya.keys.publicKey(), note: note('cancel') });
    const paidBefore = (await credits()).map((c) => c.hash);
    // Maya has the gift open, uncollected.
    await maya.page.goto(cancelled.link);
    await expectPrivateGift(maya.page, cancelled, maya.keys);

    await test.step('Jules cancels it from its record in Studio, after one more press', async () => {
      const { page } = jules;
      await page.getByTestId('gift-studio-link').click();
      const row = page.getByTestId('bound-record');
      await expect(row.getByTestId('bound-record-status')).toHaveText('Invitation created, waiting to be collected');
      await row.getByTestId('bound-record-cancel').click();
      expect(count(jules, 'POST', '/revoke'), 'the first press only asks').toBe(0);
      await expect(page.getByRole('alertdialog', { name: 'Cancel this gift?' })).toContainText(`The link stops working for ${MAYA_NAME}, who is not told.`);
      await page.getByTestId('bound-record-cancel-confirm').dblclick();
      await expect(row.getByTestId('bound-record-status')).toHaveText('Cancelled, not collected', { timeout: 30_000 });
      expect(count(jules, 'POST', '/revoke')).toBe(1);
      await expect(row.getByTestId('bound-share-telegram')).toHaveCount(0);
      await expect(row.getByTestId('bound-record-cancel')).toHaveCount(0);
      // The hold is released; the existing take-back control now offers the amount.
      await expectCounters(page, { funded: 3, paid: 0, reserved: 0, available: 3 });
      await expect(page.getByTestId('refund-unspent')).toHaveText('Take back 3 XLM');
      // D4: the recipients list says what the record says, and step 2 no longer says a link waits to be shared.
      await expect(page.getByTestId('recipient-status')).toHaveText('Cancelled, not collected');
      await expect(page.getByText('Expired, not claimed')).toHaveCount(0);
      await expect(page.getByText('Nothing is left to send. The record below says what became of each gift to a wallet.')).toBeVisible();
      await expect(page.getByText('Every gift is ready: a gift to a wallet waits for you to share its link, below.')).toHaveCount(0);
      // D5: the money is there to take back, and the record says so.
      await expect(row.getByTestId('bound-record-expiry')).toHaveText(
        'You cancelled it before its expiry. Its amount is no longer held. This project has 3 XLM that you can take back under Take back unspent funds.',
      );
    });

    await test.step('Maya presses Collect on the page she had open: no longer available, no payment', async () => {
      await maya.page.getByTestId('bound-gift-collect').click();
      const gone = maya.page.getByTestId('bound-gift-unavailable');
      await expect(gone).toBeVisible({ timeout: 30_000 });
      await expect(gone.getByRole('heading')).toHaveText('This gift is no longer available');
      await expect(gone).toContainText('It was cancelled before it was collected.');
      await expect(maya.page.getByTestId('bound-gift-collect')).toHaveCount(0);
      await maya.page.reload();
      await expect(maya.page.getByTestId('bound-gift-unavailable')).toContainText('It was cancelled before it was collected.');
      await expect(maya.page.getByTestId('bound-gift-collect')).toHaveCount(0);
      expect((await credits()).map((c) => c.hash), 'nothing was paid for it').toEqual(paidBefore);
    });

    await test.step('for anyone else the link still shows only the generic page', async () => {
      const visitor = await openSignedOut(browser, rig, 'a signed-out visitor');
      try {
        await visitor.page.goto(cancelled.link);
        await expectGenericPage(visitor.page, cancelled, maya.keys);
      } finally {
        await visitor.context.close();
      }
    });

    await test.step('D5: Jules takes the 3 XLM back, once: the record no longer says it can be taken back', async () => {
      const { page } = jules;
      const row = page.getByTestId('bound-record');
      const back = () => paymentsInto(rig, jules.keys.publicKey(), distribution);
      const before = (await back()).length;
      await page.getByTestId('refund-unspent').click();
      await page.getByTestId('refund-confirm').click();
      await expect(row.getByTestId('bound-record-expiry')).toHaveText(
        `You cancelled it before its expiry. Its amount is no longer held. The refund of 3 XLM was confirmed on ${ledgerWords(rig)}.`,
        { timeout: 150_000 },
      );
      await expect(page.getByTestId('refund-unspent')).toHaveCount(0);
      await expect(page.getByTestId('recipient-status')).toHaveText('Cancelled, not collected');
      await expect.poll(async () => (await back()).length, { timeout: 150_000, message: 'one payment came back to Jules' }).toBe(before + 1);
      expect((await credits()).map((c) => c.hash), 'and nothing was paid to Maya for it').toEqual(paidBefore);
    });
  });

  test('D1 (rule G9). A gift too small to open a wallet that is not on the ledger: the confirmation says so, and it is refused when Jules confirms, before he pays anything', async () => {
    test.setTimeout(5 * 60_000);
    const { page } = jules;
    const nobody = Keypair.random().publicKey(); // never funded: not on the ledger
    const paidIn = async () => (await paymentsInto(rig, distribution, jules.keys.publicKey())).map((p) => p.hash);
    const before = { payments: await paidIn(), projects: (await julesApi.projects()).length, prepares: count(jules, 'POST', '/standard/prepare'), sends: count(jules, 'POST', '/standard/send') };

    await test.step('the form notes it, and the confirmation says it plainly before he confirms', async () => {
      await writeWalletGift(page, { wallet: nobody, recipientName: MAYA_NAME, note: note('too small'), amount: '2' });
      await page.getByTestId('gift-send').click();
      await expect(page.getByTestId('bound-confirm-wallet')).toHaveText(nobody);
      await expect(page.getByTestId('bound-confirm-caution')).toHaveText(
        '2 XLM is less than 3 XLM, the least that opens a new wallet on Stellar. If this wallet has never received XLM, the gift is refused when you confirm, before anything is paid. A wallet that already holds XLM can receive it.',
      );
    });

    await test.step('Confirm: the server refuses the recipient with its reason; no payment is asked for or made', async () => {
      await pressToCreate(page, () => page.getByTestId('bound-confirm-send').click());
      await expect(page.getByTestId('gift-error')).toHaveText(
        'This wallet does not exist on Stellar yet, and a new wallet needs at least 3 XLM to open. Send at least 3 XLM, or ask the recipient to use a wallet that has already received XLM.',
        { timeout: 60_000 },
      );
      await expect(page.getByTestId('gift-pay-step')).toHaveCount(0);
      expect(count(jules, 'POST', '/standard/prepare'), 'funding was never prepared').toBe(before.prepares);
      expect(count(jules, 'POST', '/standard/send'), 'nothing was sent').toBe(before.sends);
      expect(await paidIn(), 'Jules paid nothing').toEqual(before.payments);
    });

    await test.step('he is not stuck: Start over removes the unpaid gift and gives the form back', async () => {
      await page.getByTestId('gift-start-over').click();
      await expect(page.getByTestId('gift-send')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('gift-progress')).toHaveCount(0);
      await expect.poll(async () => (await julesApi.projects()).length, { message: 'the unpaid project is gone' }).toBe(before.projects);
      expect(await paidIn(), 'Jules still paid nothing').toEqual(before.payments);
    });
  });

  test('D2, D3. A gift to a wallet made in Studio: no sender is invented; alone in its project it is thanked; among several the record promises no thank-you', async () => {
    test.setTimeout(8 * 60_000);
    const mayaKey = maya.keys.publicKey();
    const alone = await studioGifts(rig, julesApi, jules.keys, [{ name: MAYA_NAME, wallet: mayaKey }]);
    const pair = await studioGifts(rig, julesApi, jules.keys, [{ name: MAYA_NAME, wallet: mayaKey }, { name: ARI_NAME, wallet: ari.keys.publicKey() }]);
    const words = `Thank you, whoever you are. ${RUN}`;

    await test.step('D3: Maya reads that the sender added no name, never "Someone"; she collects', async () => {
      await openAsRecipient(maya, alone.links[0]);
      await expect(maya.page.getByTestId('bound-gift-unsigned')).toHaveText('This gift was sent to your wallet. Its sender did not add a name.');
      expect(await maya.page.locator('body').innerText()).not.toMatch(/Someone|From /);
      await maya.page.getByTestId('bound-gift-collect').click();
      await confirmedReceipt(maya.page);
      expect(await maya.page.locator('body').innerText()).not.toMatch(/Someone|From /);
    });

    await test.step('D2: the only gift of its project is offered its thank-you, once, and Jules reads it in the record', async () => {
      await maya.page.getByTestId('thanks-open').click();
      await expect(maya.page.getByTestId('thanks-compose')).toContainText('Send a thank-you to the sender');
      await maya.page.getByRole('button', { name: 'Write my own' }).click();
      await maya.page.getByTestId('thanks-note').fill(words);
      await maya.page.getByTestId('thanks-send').click();
      await expect(maya.page.getByTestId('thanks-sent')).toContainText('Thank-you sent');
      await jules.page.goto(`/studio/projects/${alone.projectId}`);
      const row = jules.page.getByTestId('bound-record');
      await expect(row.getByTestId('bound-record-status')).toHaveText('Collected and paid', { timeout: 60_000 });
      await expect(row.getByTestId('bound-record-reply')).toContainText(words);
      await expect(jules.page.getByTestId('recipient-status')).toHaveText('Collected and paid');
    });

    await test.step('D2: in a project with two gifts Maya is offered none, and Jules\'s record does not promise one', async () => {
      const asked = count(maya, 'GET', '/reply');
      await openAsRecipient(maya, pair.links[0]);
      await maya.page.getByTestId('bound-gift-collect').click();
      await confirmedReceipt(maya.page);
      // The page asks once whether a thank-you can be written; the server says it cannot (409), so none is offered.
      await expect.poll(() => count(maya, 'GET', '/reply'), { timeout: 60_000 }).toBeGreaterThan(asked);
      await expect(maya.page.getByTestId('thanks-open')).toHaveCount(0);
      await jules.page.goto(`/studio/projects/${pair.projectId}`);
      const hers = jules.page.getByTestId('bound-record').filter({ hasText: mayaKey });
      await expect(hers.getByTestId('bound-record-status')).toHaveText('Collected and paid', { timeout: 60_000 });
      await expect(hers.getByTestId('bound-record-reply-not-offered')).toHaveText(
        'No thank-you can arrive for this gift: the recipient is offered one only when a project holds a single gift, and this project has 2 recipients.',
      );
      await expect(hers.getByTestId('bound-record-no-reply')).toHaveCount(0);
      // D4 again, with one gift collected and one waiting: each row of the list reads as its record does.
      const listed = (name: string) => jules.page.getByTestId('recipient-row').filter({ hasText: name }).getByTestId('recipient-status');
      await expect(listed(MAYA_NAME)).toHaveText('Collected and paid');
      await expect(listed(ARI_NAME)).toHaveText('Invitation created, waiting to be collected');
      await expect(jules.page.getByTestId('bound-record').filter({ hasText: ari.keys.publicKey() }).getByTestId('bound-record-status')).toHaveText('Invitation created, waiting to be collected');
      await expect(jules.page.getByText('Every gift is ready: a gift to a wallet waits for you to share its link, below.')).toBeVisible();
    });
  });

  test('B-20 (simulated part). On a phone-sized screen: the instruction and Copy link; the link opened in a second, signed-out browser, where Maya signs in and collects once', async ({ browser }) => {
    test.setTimeout(8 * 60_000);
    const phoneGift = await sendToWallet(jules, { wallet: maya.keys.publicKey(), note: note('phone') });
    const paidBefore = (await credits()).length;
    let copied = '';

    await test.step('the phone: generic page, the instruction, and Copy link gives the link itself', async () => {
      const phone = await openSignedOut(browser, rig, 'Maya, on her phone', undefined, devices['Pixel 5']);
      try {
        await phone.context.grantPermissions(['clipboard-read', 'clipboard-write']);
        await phone.page.goto(phoneGift.link);
        await expectGenericPage(phone.page, phoneGift, maya.keys);
        const hint = phone.page.getByTestId('bound-gift-phone');
        await expect(hint).toBeVisible();
        await expect(hint).toContainText('On a phone? Open this link in the browser where your wallet is, or on a computer, and sign in there.');
        await expect(hint).toContainText("Signing in inside Telegram's own browser is not supported in this version.");
        await hint.getByTestId('bound-share-copy').click();
        await expect(hint.getByTestId('bound-share-copy')).toHaveText('Link copied');
        copied = await phone.page.evaluate(() => navigator.clipboard.readText());
        expect(copied).toBe(phoneGift.link);
        // A browser that refuses to copy: the link is shown to select.
        await phone.page.evaluate(() => {
          navigator.clipboard.writeText = () => Promise.reject(new Error('refused'));
        });
        await expect(hint.getByTestId('bound-share-copy')).toHaveText('Copy link');
        await hint.getByTestId('bound-share-copy').click();
        await expect(hint.getByTestId('bound-share-link')).toHaveText(phoneGift.link);
        expect(phone.calls.filter((call) => call.includes('/api/bound-gifts')), 'the phone asked nothing about the gift').toEqual([]);
      } finally {
        await phone.context.close();
      }
    });

    await test.step('a second browser, signed out, where her wallet is: she signs in there, is at the same gift, and collects once', async () => {
      const computer = await openSignedOut(browser, rig, MAYA_NAME, maya.keys, { viewport: { width: 1440, height: 960 } });
      try {
        await computer.page.goto(copied);
        await expectGenericPage(computer.page, phoneGift, maya.keys);
        await expect(computer.page.getByTestId('bound-gift-phone')).toBeHidden();
        expect(computer.calls.filter((call) => call.includes('/api/bound-gifts'))).toEqual([]);
        await computer.page.getByTestId('connect-wallet').click();
        await expectPrivateGift(computer.page, phoneGift, maya.keys);
        await computer.page.getByTestId('bound-gift-collect').dblclick();
        const hash = await confirmedReceipt(computer.page);
        expect(count(computer, 'POST', '/collect')).toBe(1);
        const paid = await credits();
        expect(paid.length).toBe(paidBefore + 1);
        expect([paid.at(-1)?.amount, paid.at(-1)?.hash]).toEqual([xlm(3), hash]);
      } finally {
        await computer.context.close();
      }
    });
  });

  test('B-23. After the gift\'s expiry: a paid gift still shows its receipt and takes its one thank-you; an uncollected one is no longer available', async () => {
    test.setTimeout(8 * 60_000);
    const { page } = maya;
    const [record] = await recordOf(julesApi, expiryGift.projectId);
    expect(record.reply, 'the gift collected in B-9 was never thanked').toBeNull();
    // Business time moves to 26 hours after the gifts' expiry (all were sent within minutes of each other).
    resetClock(rig);
    moveClockPast(rig, new Date(record.expiresAt), 26 * 60 * 60_000);
    try {
      const words = 'That was so thoughtful';
      await test.step('the gift paid before its expiry: the same receipt, and its thank-you is offered and saved once', async () => {
        const repliesBefore = count(maya, 'POST', '/reply');
        await page.goto(expiryGift.link);
        await confirmedReceipt(page);
        await expect(page.getByText('Keep this link: you can send your thank-you with it later.')).toBeVisible();
        await page.getByTestId('thanks-open').click();
        await page.getByRole('button', { name: words }).click();
        await page.getByTestId('thanks-send').dblclick();
        await expect(page.getByTestId('thanks-sent')).toContainText(`Thank-you sent to ${SENDER_NAME}`);
        expect(count(maya, 'POST', '/reply')).toBe(repliesBefore + 1);
        await page.reload();
        await confirmedReceipt(page);
        await expect(page.getByTestId('thanks-sent')).toBeVisible();
        await expect(page.getByTestId('thanks-open')).toHaveCount(0);
      });

      await test.step('Jules reads it in the record', async () => {
        await jules.page.goto(`/studio/projects/${expiryGift.projectId}`);
        await expect(jules.page.getByTestId('bound-record').getByTestId('bound-record-reply')).toContainText(words, { timeout: 60_000 });
      });

      await test.step('the gift thanked before: its receipt and the fact of its thank-you are still there', async () => {
        await page.goto(gift.link);
        await confirmedReceipt(page);
        await expect(page.getByTestId('thanks-sent')).toBeVisible();
        await expect(page.getByTestId('thanks-open')).toHaveCount(0);
      });

      await test.step('the gift never collected: no longer available, and no Collect', async () => {
        await page.goto(switchGift.link);
        const gone = page.getByTestId('bound-gift-unavailable');
        await expect(gone).toBeVisible({ timeout: 60_000 });
        await expect(gone.getByRole('heading')).toHaveText('This gift is no longer available');
        await expect(gone).toContainText(/It expired .+ without being collected\./);
        await expect(page.getByTestId('bound-gift-collect')).toHaveCount(0);
        await expect(page.getByTestId('thanks-open')).toHaveCount(0);
      });
    } finally {
      resetClock(rig);
    }
  });

  test('Two gifts are left uncollected for the run with the feature off', async () => {
    test.setTimeout(6 * 60_000);
    const toCollect = await sendToWallet(jules, { wallet: maya.keys.publicKey(), note: note('kept, to collect') });
    const toCancel = await sendToWallet(jules, { wallet: maya.keys.publicKey(), note: note('kept, to cancel') });
    for (const kept of [toCollect, toCancel]) expect((await recordOf(julesApi, kept.projectId))[0].status).toBe('ISSUED');
    writeHandOver({ jules: jules.keys, maya: maya.keys, ari: ari.keys }, toCollect, toCancel);
    expect(readHandOver()?.toCollect.projectId).toBe(toCollect.projectId);
    test.info().annotations.push({ type: 'kept', description: `projects ${cutId(toCollect.projectId)} and ${cutId(toCancel.projectId)}` });
  });
});

test.describe('with gifts to a wallet switched off', () => {
  let rig: Rig;
  let jules: Person;
  let maya: Person;
  let ari: Person;
  let julesApi: StudioApi;
  let kept: NonNullable<ReturnType<typeof readHandOver>>;
  let distribution = '';
  const credits = () => paymentsInto(rig, maya.keys.publicKey(), distribution);
  const openAll = async (browser: Browser) => {
    jules = await openPerson(browser, rig, SENDER_NAME, Keypair.fromSecret(kept.jules));
    maya = await openPerson(browser, rig, MAYA_NAME, Keypair.fromSecret(kept.maya));
    ari = await openPerson(browser, rig, ARI_NAME, Keypair.fromSecret(kept.ari));
  };

  test.beforeAll(async ({ browser }) => {
    rig = loadRig();
    test.skip(rig.mode !== 'sim', 'the personas use the dev wallet (sim mode only)');
    test.skip(await boundGiftsOn(rig), 'this rig was started with RIG_BOUND_GIFTS=1: the first part of this spec runs instead');
    const handOver = readHandOver();
    if (!handOver) throw new Error('No gifts to a wallet were left by a run with the feature on. Start the rig with RIG_BOUND_GIFTS=1 and run this spec first.');
    kept = handOver;
    const problem = await handOverProblem(rig, kept);
    if (problem) throw new Error(problem);
    await openAll(browser);
  });
  test.beforeEach(async () => {
    julesApi = await StudioApi.signIn(rig, jules.keys);
    distribution = (await julesApi.funding(kept.toCollect.projectId)).deposit!.destination;
  });
  test.afterAll(async () => {
    for (const person of [jules, maya, ari]) await person?.context.close();
  });

  test('B-21 (screens). None of the controls that make a gift to a wallet appears, and the server makes none', async () => {
    test.setTimeout(4 * 60_000);
    const { page } = jules;
    await test.step('the front page form is the emailed-gift form', async () => {
      await page.goto('/create');
      await expect(page.getByTestId('gift-send')).toBeVisible({ timeout: 60_000 });
      // The settings have been read once the form names the network.
      await expect(page.getByTestId('gift-network')).toContainText('Local simulation');
      await expect(page.getByTestId('gift-delivery')).toHaveCount(0);
      await expect(page.getByTestId('gift-wallet')).toHaveCount(0);
      await expect(page.getByTestId('gift-recipient-name')).toHaveCount(0);
      await expect(page.getByTestId('gift-email')).toBeVisible();
      await expect(page.getByText('then we email your recipient a personal link')).toBeVisible();
    });

    const draft = await julesApi.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: `Feature off ${RUN}`, assetCode: 'XLM', budget: '3' });
    await test.step('Studio\'s Add recipients has its three ways and no "To a wallet"', async () => {
      await page.goto(`/studio/projects/${draft.body.project.id}?addRecipients=1`);
      await expect(page.getByRole('heading', { name: 'Add recipients' })).toBeVisible({ timeout: 60_000 });
      await expect(page.getByRole('tab')).toHaveText([/^CSV/, /^By hand/, /^From contacts/]);
      await expect(page.getByTestId('recipients-mode-wallet')).toHaveCount(0);
      await expect(page.getByTestId('recipients-submit')).toBeVisible();
      await expect(page.getByTestId('bound-records')).toHaveCount(0);
    });

    await test.step('asked directly, the server refuses to bind a recipient, and holds nothing', async () => {
      const refused = await julesApi.raw('POST', '/api/recipients', { projectId: draft.body.project.id, name: MAYA_NAME, amount: '3', wallet: maya.keys.publicKey(), network: rig.networkPassphrase });
      expect([refused.status, refused.body.error]).toEqual([403, 'bound_gifts_disabled']);
      expect((await julesApi.raw('DELETE', `/api/qr/projects/${draft.body.project.id}`)).status).toBeLessThan(300);
    });
  });

  test('B-21c. The link of a gift that exists still shows only the generic page to anyone but its recipient', async ({ browser }) => {
    test.setTimeout(4 * 60_000);
    const existing = kept.toCollect;
    const visitor = await openSignedOut(browser, rig, 'a signed-out visitor', undefined, { viewport: { width: 1440, height: 960 } });
    try {
      await visitor.page.goto(existing.link);
      await expectGenericPage(visitor.page, existing, maya.keys);
      await visitor.page.waitForTimeout(1500);
      expect(visitor.calls.filter((call) => call.includes('/api/bound-gifts'))).toEqual([]);
    } finally {
      await visitor.context.close();
    }
    const answer = await fetch(`${rig.web}/api/bound-gifts/${existing.locator}`, { headers: { 'user-agent': 'TelegramBot (like TwitterBot)' } });
    expect([answer.status, await answer.json()]).toEqual([200, GENERIC]);

    await ari.page.goto(existing.link);
    await expectGenericPage(ari.page, existing, maya.keys);
    await expect(ari.page.getByTestId('bound-gift-other-wallet')).toBeVisible();
    await ari.page.waitForTimeout(1500);
    expect([...new Set(ari.calls.filter((call) => call.includes('/api/bound-gifts')))]).toEqual([`GET /api/bound-gifts/${existing.locator}`]);
    expect(ari.giftAnswers.map((body) => JSON.parse(body)).every((body) => JSON.stringify(body) === JSON.stringify(GENERIC))).toBe(true);

    const own = await tab(jules.context);
    try {
      await own.goto(existing.link);
      await expectGenericPage(own, existing, maya.keys);
    } finally {
      await own.close();
    }
    expect((await (await StudioApi.signIn(rig, jules.keys)).raw<{ gifts: Array<{ status: string }> }>('GET', `/api/bound-gifts/sent/${existing.projectId}`)).body.gifts[0].status).toBe('ISSUED');
  });

  test('B-21d. Its recipient still opens it, collects once, sees the receipt and replies once', async () => {
    test.setTimeout(8 * 60_000);
    const existing = kept.toCollect;
    const { page } = maya;
    const paidBefore = (await credits()).length;
    await page.goto(existing.link);
    await expectPrivateGift(page, existing, maya.keys);
    await page.getByTestId('bound-gift-collect').dblclick();
    const hash = await confirmedReceipt(page);
    expect(count(maya, 'POST', '/collect')).toBe(1);
    const paid = await credits();
    expect(paid.length, 'one credit for this gift').toBe(paidBefore + 1);
    expect([paid.at(-1)?.amount, paid.at(-1)?.hash]).toEqual([xlm(3), hash]);

    const words = `Thank you, with the feature off. ${RUN}`;
    await page.getByTestId('thanks-open').click();
    await page.getByRole('button', { name: 'Write my own' }).click();
    await page.getByTestId('thanks-note').fill(words);
    await page.getByTestId('thanks-send').dblclick();
    await expect(page.getByTestId('thanks-sent-text')).toHaveText(words);
    expect(count(maya, 'POST', '/reply')).toBe(1);
    await page.reload();
    expect(await confirmedReceipt(page)).toBe(hash);
    await expect(page.getByTestId('thanks-sent')).toBeVisible();
    await expect(page.getByTestId('thanks-open')).toHaveCount(0);

    // The sender's record is still there, with the payment and her words.
    await jules.page.goto(`/studio/projects/${existing.projectId}`);
    const row = jules.page.getByTestId('bound-record');
    await expect(row.getByTestId('bound-record-status')).toHaveText('Collected and paid', { timeout: 60_000 });
    await expect(row.getByTestId('bound-record-reply')).toContainText(words);
  });

  test('The sender of a gift that exists still has its record, its share actions and its cancel (B-22 with the feature off)', async () => {
    test.setTimeout(6 * 60_000);
    const existing = kept.toCancel;
    const { page } = jules;
    await page.goto(`/studio/projects/${existing.projectId}`);
    const row = page.getByTestId('bound-record');
    await expect(row.getByTestId('bound-record-status')).toHaveText('Invitation created, waiting to be collected', { timeout: 60_000 });
    await expect(row.getByTestId('bound-share-link')).toHaveText(existing.link);
    expect(new URL((await row.getByTestId('bound-share-telegram').getAttribute('href')) ?? '').searchParams.get('url')).toBe(existing.link);
    await expect(row.getByTestId('bound-share-copy')).toBeVisible();

    await maya.page.goto(existing.link);
    await expectPrivateGift(maya.page, existing, maya.keys);

    await row.getByTestId('bound-record-cancel').click();
    await page.getByTestId('bound-record-cancel-confirm').click();
    await expect(row.getByTestId('bound-record-status')).toHaveText('Cancelled, not collected', { timeout: 30_000 });
    await expect(page.getByTestId('refund-unspent')).toHaveText('Take back 3 XLM');
    await expect(page.getByTestId('recipient-status')).toHaveText('Cancelled, not collected');

    await maya.page.reload();
    await expect(maya.page.getByTestId('bound-gift-unavailable')).toContainText('It was cancelled before it was collected.');
    await expect(maya.page.getByTestId('bound-gift-collect')).toHaveCount(0);
  });
});
