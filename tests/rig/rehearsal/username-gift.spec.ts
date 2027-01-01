import { expect, test, type Browser, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from '../support/api';
import {
  ARI_NAME, confirmedReceipt, count, expectGenericPage, expectPrivateGift, invitationLink, openSignedOut, sendToWallet, tab, writeWalletGift, type Person, type SentGift,
} from '../support/bound-gift';
import { expectCounters } from '../support/browser';
import { moveClockPast, resetClock } from '../support/clock';
import { pressToCreate, takeTurns } from '../support/creations';
import { balance, friendbot, payWithMemo, waitForTransaction, xlm } from '../support/ledger';
import { listMail, waitForOneMail } from '../support/mail';
import { MAYA_NAME, SENDER_NAME } from '../support/personas';
import { gotoClaim, paymentsInto, reloadClaim, watchWallet } from '../support/rehearsal-kit';
import { ledgerWords, loadRig, type Rig } from '../support/rig';
import { roomForStudioReads } from '../support/studio-reads';
import {
  addEmailRecipient, addSigner, addWalletRecipient, expectFound, expectSignedIn, holdNext, holdNextAnswer, holdSend, misplaced, openGuest, openNameSettings,
  openShared, payInStudio, reserveUsername, sessionOf, setFound, switchWallet, switches, traceOf, watchWordsOf, whileSendsWait, wholeMail, wholePage, writeUsernameGift,
  type Guest, type OwnWord, type Unnamed,
} from '../support/username-gift';
import { createStandardInWizard } from '../support/wizard';

/**
 * A gift to a verified username (features 04 and 06 together). Jules sends; Maya and Ari have reserved usernames and
 * decide themselves whether they can be found; the emailed guests sign in nowhere. Everyone has a browser profile of
 * their own, except in the two-wallets case, which is about one browser. Driven as people drive it, on a sim rig:
 *
 *   RIG_BOUND_GIFTS=1 RIG_VERIFIED_NAMES=1 npm run rig:up -- --mode sim --tmux    the journeys with usernames
 *   RIG_BOUND_GIFTS=1 npm run rig:up -- --mode sim --tmux                         the last part: usernames switched off
 *
 * The spec reads the rig's public settings and runs the part that matches. Checks of 12-Acceptance-Checklist: A-4
 * (a wallet with other signers is refused a name; one whose own key cannot pay alone is refused), A-7
 * (its second half: a name that cannot be confirmed binds nothing), A-10, B-2 and B-24. Also a page that goes away
 * while its gift is still being sent: one gift, one hold and one payment, whichever send comes first. Whatever a case shows to be
 * absent, it has first shown where it belongs. Jules has a new wallet in each case, so the ledger's payments from it
 * are that case's payments and no other's.
 *
 * Every press that makes a project takes its turn in support/creations.ts, like everything else under tests/rig, and a
 * case starts when the API's allowance of Studio reads has room for it (support/studio-reads.ts).
 */

const RUN = Date.now().toString(36).toUpperCase();
const words = (what: string) => `Thanks for being part of launch night. ${what} ${RUN}`;
interface Named {
  name: string;
  username: string;
  keys: Keypair;
}
const MAYA: Named = { name: MAYA_NAME, username: `Maya_${RUN}`, keys: Keypair.random() };
const ARI: Named = { name: ARI_NAME, username: `Ari_${RUN}`, keys: Keypair.random() };
/** As a sender types it: other capitals than the person chose. */
const typed = (who: Named) => who.username.toLowerCase();

const NOT_CONFIRMED = 'A username could not be confirmed. Nothing was sent. Check the wallet again.';

let rig: Rig;
const opened: Array<{ context: { close(): Promise<void> } }> = [];
async function open(browser: Browser, name: string, keys = Keypair.random()): Promise<Person> {
  const person = await openShared(browser, rig, name, keys);
  opened.push(person);
  return person;
}
async function guest(browser: Browser): Promise<Guest> {
  const person = await openGuest(browser, rig);
  opened.push(person);
  return person;
}
test.afterEach(async () => {
  for (const { context } of opened.splice(0)) await context.close();
});

/** Jules with a new wallet, signed in and checked. */
async function openJules(browser: Browser): Promise<Person> {
  const jules = await open(browser, SENDER_NAME);
  await openNameSettings(jules);
  return jules;
}
/** Maya or Ari in their own browser, with their username reserved (in Settings, the first time) and able to be found. */
async function openFindable(browser: Browser, who: Named): Promise<Person> {
  const person = await open(browser, who.name, who.keys);
  await openNameSettings(person);
  const yours = person.page.getByTestId('your-name');
  await expect(yours.or(person.page.getByTestId('name-input'))).toBeVisible({ timeout: 30_000 });
  if (!(await yours.isVisible())) await reserveUsername(person, who.username);
  await setFound(person, true);
  return person;
}

/** A project's recipients as its owner reads them, with what is stored about each wallet's confirmation. */
type Row = { name: string; status: string; wallet: string | null; metadata?: { bound?: { username?: string } } | null };
const rowsOf = async (api: StudioApi, projectId: string) => (await api.raw<{ recipients: Row[] }>('GET', `/api/recipients/${projectId}`)).body.recipients;
type Sent = { status: string; link: string; wallet: string };
const giftsOf = async (api: StudioApi, projectId: string) => (await api.raw<{ gifts: Sent[] }>('GET', `/api/bound-gifts/sent/${projectId}`)).body.gifts;

/** The simulated ledger, unreachable for everyone or reachable again. */
async function setLedger(fault: 'offline' | 'clear'): Promise<void> {
  const res = await fetch(`${rig.horizon}/__sim/faults`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fault }) });
  expect(res.status, 'the simulator takes the fault').toBe(200);
}

/** The one account that takes deposits and pays gifts, as this project's funding names it. */
const distributionOf = async (api: StudioApi, projectId: string) => (await api.funding(projectId)).deposit!.destination;
/** What this wallet paid NovaGift, from the ledger. */
const depositsFrom = async (from: Keypair, distribution: string) => (await paymentsInto(rig, distribution, from.publicKey())).map((p) => p.amount);
/** What NovaGift paid this wallet, from the ledger. */
const giftsPaidTo = async (to: string, distribution: string) => paymentsInto(rig, to, distribution);

/** The recipient opens the gift, collects it with a double press, and has a confirmed receipt; returns the transaction. */
async function collect(person: Person, gift: SentGift): Promise<string> {
  await person.page.goto(gift.link);
  await expectPrivateGift(person.page, gift, person.keys);
  await person.page.getByTestId('bound-gift-collect').dblclick();
  const hash = await confirmedReceipt(person.page);
  expect(count(person, 'POST', '/collect'), 'the double press sent one request').toBe(1);
  return hash;
}

test.describe('with usernames and gifts to a wallet switched on', () => {
  test.beforeAll(async () => {
    rig = loadRig();
    test.skip(rig.mode !== 'sim', 'the personas use the dev wallet (sim mode only)');
    const on = await switches(rig);
    test.skip(!on.boundGifts || !on.verifiedNames, 'this rig was started without RIG_BOUND_GIFTS=1 or without RIG_VERIFIED_NAMES=1');
  });
  // The fullest case makes 39 Studio reads in a minute.
  test.beforeEach(() => roomForStudioReads(45));

  test('A gift from the front page to a username: found, paid once, and opened and collected by that person alone', async ({ browser }) => {
    test.setTimeout(12 * 60_000);
    const maya = await open(browser, MAYA_NAME, MAYA.keys);
    await reserveUsername(maya, MAYA.username);
    const jules = await openJules(browser);
    const { page } = jules;
    const wallet = watchWallet(page);
    const api = await StudioApi.signIn(rig, jules.keys);
    const note = words('To a username,');
    const lookups = () => count(jules, 'POST', '/api/names/lookup');
    const write = () => writeUsernameGift(jules, { typed: typed(MAYA), recipientName: MAYA_NAME, note });

    await test.step('a reserved username is not found until its owner turns that on', async () => {
      await write();
      await page.getByTestId('gift-lookup').click();
      await expect(page.getByText('No match.', { exact: true })).toBeVisible();
      await expect(page.getByTestId('name-confirmation')).toHaveCount(0);
      await expect(page.getByTestId('gift-send')).toBeDisabled();
      await setFound(maya, true);
    });

    await test.step('then the sender sees the stored spelling, the network and the whole address, before paying', async () => {
      const before = lookups();
      await page.getByTestId('gift-lookup').dblclick();
      await expectFound(page, rig, MAYA.username, MAYA.keys.publicKey());
      expect(lookups(), 'the double press looked once').toBe(before + 1);
      await page.getByTestId('gift-send').click();
      await expect(page.getByTestId('bound-confirm-verified-name')).toHaveText(MAYA.username);
      await expect(page.getByTestId('bound-confirm-wallet')).toHaveText(MAYA.keys.publicKey());
      await expect(page.getByTestId('bound-confirm-name')).toHaveText(MAYA_NAME);
      await expect(page.getByTestId('bound-confirm-network')).toHaveText('Local simulation');
    });

    await test.step('Back keeps what was typed and found; a reload or the browser\'s back button starts afresh; nothing is made meanwhile', async () => {
      await page.getByTestId('bound-confirm-back').click();
      await expect(page.getByTestId('gift-username')).toHaveValue(typed(MAYA));
      await expect(page.getByTestId('gift-note')).toHaveValue(note);
      await expectFound(page, rig, MAYA.username, MAYA.keys.publicKey());
      await page.getByTestId('gift-send').click();
      await expect(page.getByTestId('bound-confirm')).toBeVisible();
      await page.reload();
      await expect(page.getByTestId('gift-send')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('bound-confirm')).toHaveCount(0);
      await write();
      await page.getByTestId('gift-lookup').click();
      await expectFound(page, rig, MAYA.username, MAYA.keys.publicKey());
      await page.getByTestId('gift-send').click();
      await expect(page.getByTestId('bound-confirm')).toBeVisible();
      await page.goBack();
      await expect(page.getByTestId('bound-confirm')).toHaveCount(0);
      expect(await api.projects(), 'nothing was created').toEqual([]);
      expect(await wallet.released(), 'the wallet was asked for nothing').toBe(0);
    });

    const gift: SentGift = { projectId: '', link: '', locator: '', note };
    await test.step('Confirm, pressed twice, makes one gift and pays once', async () => {
      await write();
      await page.getByTestId('gift-lookup').click();
      await expectFound(page, rig, MAYA.username, MAYA.keys.publicKey());
      await page.getByTestId('gift-send').click();
      await pressToCreate(page, () => page.getByTestId('bound-confirm-send').dblclick());
      Object.assign(gift, await invitationLink(page));
      const projects = await api.projects();
      expect(projects).toHaveLength(1);
      gift.projectId = projects[0].id;
      expect(traceOf(projects[0].name, { names: [MAYA_NAME, MAYA.username], wallet: MAYA.keys.publicKey() }), 'the project is not named after her').toBeNull();
    });
    const distribution = await distributionOf(api, gift.projectId);

    await test.step('a reload, the back button and a second tab show no way to send or pay it again', async () => {
      await page.reload();
      await expect(page.getByTestId('gift-last')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('gift-last').getByRole('link')).toHaveAttribute('href', `/studio/projects/${gift.projectId}`);
      await page.goBack();
      await page.goForward();
      await expect(page.getByTestId('gift-last')).toBeVisible({ timeout: 60_000 });
      const second = await tab(jules.context);
      await second.goto('/create');
      await expect(second.getByTestId('gift-last')).toBeVisible({ timeout: 60_000 });
      await expect(second.getByTestId('gift-progress')).toHaveCount(0);
      await second.close();
      expect(await api.projects()).toHaveLength(1);
      expect(count(jules, 'POST', '/standard/send')).toBe(1);
      expect(await depositsFrom(jules.keys, distribution), 'one payment of 3 XLM left this wallet').toEqual([xlm(3)]);
    });

    await test.step('nobody else opens it: a signed-out visitor, a third person, the sender', async () => {
      const visitor = await openSignedOut(browser, rig, 'a signed-out visitor');
      opened.push(visitor);
      await visitor.page.goto(gift.link);
      await expectGenericPage(visitor.page, gift, MAYA.keys);
      const ari = await open(browser, ARI_NAME, ARI.keys);
      for (const someone of [ari, jules]) {
        await someone.page.goto(gift.link);
        await expectGenericPage(someone.page, gift, MAYA.keys);
        await expect(someone.page.getByTestId('bound-gift-other-wallet')).toBeVisible();
        expect(traceOf(await wholePage(someone.page), { names: [MAYA.username] })).toBeNull();
        const refused = await (await StudioApi.signIn(rig, someone.keys)).raw('POST', `/api/bound-gifts/${gift.locator}/collect`, {});
        expect(refused.status, 'and the server refuses their collection').toBeGreaterThanOrEqual(400);
      }
      expect((await giftsOf(api, gift.projectId)).map((g) => g.status)).toEqual(['ISSUED']);
    });

    await test.step('Maya opens it, collects once, and the ledger holds one deposit and one payout', async () => {
      const hash = await collect(maya, gift);
      expect((await giftsPaidTo(MAYA.keys.publicKey(), distribution)).map((p) => [p.amount, p.hash])).toEqual([[xlm(3), hash]]);
      expect(await depositsFrom(jules.keys, distribution)).toEqual([xlm(3)]);
      expect(wallet.submitted()).toBe(1);
    });

    await test.step('the sender\'s record keeps the username that was confirmed, beside the wallet', async () => {
      await page.goto(`/studio/projects/${gift.projectId}`);
      const record = page.getByTestId('bound-record');
      await expect(record.getByTestId('bound-record-status')).toHaveText('Collected and paid', { timeout: 60_000 });
      await expect(record.getByTestId('bound-record-username')).toContainText(`Username at confirmation: ${MAYA.username}`);
      await expect(record.getByTestId('bound-record-wallet')).toHaveText(MAYA.keys.publicKey());
      await expectCounters(page, { funded: 3, paid: 3, reserved: 0, available: 0 });
    });
  });

  test('One Studio project with a username, an address and an email recipient: one deposit, three payouts, each to its own person', async ({ browser }) => {
    test.setTimeout(12 * 60_000);
    const maya = await openFindable(browser, MAYA);
    const ari = await open(browser, ARI_NAME, ARI.keys);
    const jules = await openJules(browser);
    const { page } = jules;
    const wallet = watchWallet(page);
    const note = words('From Studio,');
    const email = `noor.together.${RUN.toLowerCase()}@guest.test`; // the B-24 cases write to a Noor of their own
    const guestWallet = Keypair.random().publicKey();

    const projectId = await createStandardInWizard(page, { name: `Launch night ${RUN}`, budgetXlm: 9 });
    await test.step('the three recipients are added, each its own way', async () => {
      await expect(page.getByRole('heading', { name: 'Add recipients' })).toBeVisible({ timeout: 60_000 });
      await addWalletRecipient(page, rig, { username: { typed: typed(MAYA), stored: MAYA.username }, wallet: MAYA.keys.publicKey(), typedName: MAYA_NAME });
      await page.goto(`/studio/projects/${projectId}`);
      await expect(page.getByTestId('recipient-row')).toHaveCount(1);
      await addWalletRecipient(page, rig, { wallet: ARI.keys.publicKey(), typedName: ARI_NAME });
      await addEmailRecipient(page, { name: 'Noor (test persona)', email });
      await expect(page.getByTestId('recipient-row')).toHaveCount(3);
      await expect(page.getByTestId('standard-total-due')).toHaveText(/^9(\.0+)? XLM$/);
    });
    const api = await StudioApi.signIn(rig, jules.keys);
    await payInStudio(page, { note, senderName: SENDER_NAME });
    const distribution = await distributionOf(api, projectId);

    await test.step('before sending, each wallet is shown in full once more, the username beside the right one; a reload changes nothing', async () => {
      await page.reload();
      await page.getByTestId('standard-send').click();
      const shown = page.getByTestId('bound-confirm-recipient');
      await expect(shown).toHaveCount(2);
      const of = (who: Named) => shown.filter({ hasText: who.keys.publicKey() });
      await expect(of(MAYA).getByTestId('bound-confirm-username')).toHaveText(MAYA.username);
      await expect(of(ARI).getByTestId('bound-confirm-wallet')).toHaveText(ARI.keys.publicKey());
      await expect(of(ARI).getByTestId('bound-confirm-username')).toHaveCount(0);
      expect(await listMail(rig, { to: email }), 'nobody has mail yet').toEqual([]);
    });

    await test.step('Confirm, pressed twice, sends all three once', async () => {
      await page.getByTestId('bound-confirm-send').dblclick();
      await expect(page.getByText(/^1 gift emailed\. Invitation created for 2 wallets: share each link/)).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('bound-record')).toHaveCount(2);
      expect(count(jules, 'POST', '/standard/send')).toBe(1);
      await expectCounters(page, { funded: 9, paid: 0, reserved: 9, available: 0 });
      const mayas = page.getByTestId('bound-record').filter({ hasText: MAYA.keys.publicKey() });
      await expect(mayas.getByTestId('bound-record-username')).toContainText(MAYA.username);
      await expect(page.getByTestId('bound-record').filter({ hasText: ARI.keys.publicKey() }).getByTestId('bound-record-username')).toHaveCount(0);
    });

    const gifts = await giftsOf(api, projectId);
    const giftFor = (who: Named): SentGift => {
      const link = gifts.find((g) => g.wallet === who.keys.publicKey())?.link ?? '';
      return { projectId, link, locator: link.split('/').pop() ?? '', note };
    };
    const paidBefore = { maya: (await giftsPaidTo(MAYA.keys.publicKey(), distribution)).length, ari: (await giftsPaidTo(ARI.keys.publicKey(), distribution)).length };

    await test.step('neither wallet opens the other\'s gift; each collects its own', async () => {
      await ari.page.goto(giftFor(MAYA).link);
      await expectGenericPage(ari.page, giftFor(MAYA), MAYA.keys);
      await maya.page.goto(giftFor(ARI).link);
      await expectGenericPage(maya.page, giftFor(ARI), ARI.keys);
      await collect(maya, giftFor(MAYA));
      await collect(ari, giftFor(ARI));
    });

    await test.step('the emailed guest collects from the link in the mail, to an address of their own', async () => {
      const mail = await waitForOneMail(rig, { to: email });
      const { page: phone } = await guest(browser);
      await gotoClaim(phone, mail.links.find((link) => link.includes('/claim-pass/'))!);
      await phone.getByTestId('wallet-address-input').fill(guestWallet);
      await phone.getByTestId('claim-confirm').dblclick();
      await expect(phone.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: 120_000 });
    });

    await test.step('the ledger: one deposit of 9 XLM, three payouts of 3 XLM', async () => {
      expect(await depositsFrom(jules.keys, distribution)).toEqual([xlm(9)]);
      expect(wallet.submitted()).toBe(1);
      expect((await giftsPaidTo(MAYA.keys.publicKey(), distribution)).slice(paidBefore.maya).map((p) => p.amount)).toEqual([xlm(3)]);
      expect((await giftsPaidTo(ARI.keys.publicKey(), distribution)).slice(paidBefore.ari).map((p) => p.amount)).toEqual([xlm(3)]);
      expect((await giftsPaidTo(guestWallet, distribution)).map((p) => p.amount)).toEqual([xlm(3)]);
      expect((await api.payouts(projectId)).map((p) => p.status)).toEqual(['confirmed', 'confirmed', 'confirmed']);
      await page.reload();
      await expectCounters(page, { funded: 9, paid: 9, reserved: 0, available: 0 });
    });
  });

  test('The recipient turns being found off before the send (front page): nothing is held, and the wallet-only confirmation finishes the same paid gift', async ({ browser }) => {
    test.setTimeout(12 * 60_000);
    const maya = await openFindable(browser, MAYA);
    const jules = await openJules(browser);
    const { page } = jules;
    const wallet = watchWallet(page);
    const api = await StudioApi.signIn(rig, jules.keys);
    const note = words('Asked again,');

    await test.step('B-2: off between the lookup and Confirm, so the sender is asked again and nothing exists', async () => {
      await writeUsernameGift(jules, { typed: typed(MAYA), recipientName: MAYA_NAME, note });
      await page.getByTestId('gift-lookup').click();
      await expectFound(page, rig, MAYA.username, MAYA.keys.publicKey());
      await page.getByTestId('gift-send').click();
      await expect(page.getByTestId('bound-confirm-verified-name')).toHaveText(MAYA.username);
      await setFound(maya, false);
      await page.getByTestId('bound-confirm-send').dblclick();
      await expect(page.getByText('No match.', { exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('bound-confirm')).toHaveCount(0);
      await expect(page.getByTestId('name-confirmation')).toHaveCount(0);
      await expect(page.getByTestId('gift-username')).toHaveValue(typed(MAYA));
      await expect(page.getByTestId('gift-note')).toHaveValue(note);
      await expect(page.getByTestId('gift-send')).toBeDisabled();
      expect(await api.projects()).toEqual([]);
      expect(await wallet.released()).toBe(0);
    });

    let projectId = '';
    let distribution = '';
    await test.step('off after the payment and before the send: refused, and nothing is held for anyone', async () => {
      await setFound(maya, true);
      await page.getByTestId('gift-lookup').click();
      await expectFound(page, rig, MAYA.username, MAYA.keys.publicKey());
      await page.getByTestId('gift-send').click();
      const send = await holdNext(page, '**/api/qr/projects/*/standard/send');
      await pressToCreate(page, () => page.getByTestId('bound-confirm-send').click());
      await send.arrived; // the payment is made and recorded; the send has not left the page
      projectId = (await api.projects())[0].id;
      distribution = await distributionOf(api, projectId);
      expect((await api.funding(projectId)).fundedAtomic, 'the gift is paid').toBe(xlm(3).toString());
      await setFound(maya, false);
      send.release();
      await expect(page.getByTestId('gift-error')).toHaveText(NOT_CONFIRMED, { timeout: 30_000 });
      await expect(page.getByTestId('gift-confirmed-username')).toContainText(`${MAYA.username} · ${MAYA.keys.publicKey()}`);
      // The server refused, so here, and not in the lost-answer cases below, the page may say that the gift was not sent.
      await expect(page.getByTestId('gift-paid-unsent')).toContainText('It was not sent and is not held for anyone.');
      await expect(page.getByTestId('gift-start-new')).toBeVisible();
      await expectNothingHeld();
    });
    async function expectNothingHeld() {
      const funding = await api.funding(projectId);
      expect([funding.reservedAtomic, funding.paidAtomic, funding.availableAtomic]).toEqual(['0', '0', xlm(3).toString()]);
      expect((await rowsOf(api, projectId)).map((r) => r.status)).toEqual(['DRAFT']);
      expect(await giftsOf(api, projectId)).toEqual([]);
    }

    const second = await tab(jules.context);
    await test.step('trying again, a reload, the back button and a second tab change nothing', async () => {
      await page.getByTestId('gift-continue').dblclick();
      await expect(page.getByTestId('gift-review-address')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('gift-error')).toHaveText(NOT_CONFIRMED);
      await expectNothingHeld();
      await page.reload();
      await expect(page.getByTestId('gift-confirmed-username')).toContainText(MAYA.username, { timeout: 60_000 });
      await expect(page.getByTestId('gift-review-address')).toBeVisible({ timeout: 30_000 });
      await page.goto('/contacts');
      await page.goBack();
      await expect(page.getByTestId('gift-review-address')).toBeVisible({ timeout: 60_000 });
      await second.goto('/create');
      await expect(second.getByTestId('gift-review-address')).toBeVisible({ timeout: 60_000 });
    });

    await test.step('a reload that cannot read the gift says so and asks for no payment; the next try brings the choice back', async () => {
      const read = `**/api/qr/projects/${projectId}`;
      await page.route(read, (route) => route.abort());
      await page.reload();
      await expect(page.getByTestId('gift-error')).toHaveText('Could not reach NovaGift. Check your connection and try again.', { timeout: 60_000 });
      await expect(page.getByTestId('gift-step-1')).toContainText('unless it is already paid');
      await expect(page.getByTestId('gift-pay')).toHaveCount(0);
      await page.unroute(read);
      await page.getByTestId('gift-continue').dblclick();
      await expect(page.getByTestId('gift-review-address')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('gift-paid-unsent')).toContainText('It was not sent and is not held for anyone.');
      await expectNothingHeld();
      expect(await depositsFrom(jules.keys, distribution), 'still one payment').toEqual([xlm(3)]);
    });

    const gift: SentGift = { projectId, link: '', locator: '', note };
    await test.step('the wallet alone is confirmed explicitly, and finishes the same gift', async () => {
      await page.getByTestId('gift-review-address').click();
      const confirm = page.getByTestId('bound-confirm');
      await expect(confirm.getByTestId('bound-confirm-wallet')).toHaveText(MAYA.keys.publicKey());
      await expect(confirm.getByTestId('bound-confirm-verified-name')).toHaveCount(0);
      await confirm.getByTestId('bound-confirm-back').click();
      await expectNothingHeld();
      await page.getByTestId('gift-review-address').click();
      await confirm.getByTestId('bound-confirm-send').dblclick();
      Object.assign(gift, await invitationLink(page));
      expect((await api.projects()).map((p) => p.id), 'still the one project').toEqual([projectId]);
      expect((await rowsOf(api, projectId)).map((r) => [r.status, r.wallet, r.metadata?.bound?.username])).toEqual([['ISSUED', MAYA.keys.publicKey(), undefined]]);
    });

    await test.step('the second tab, which still offers it, only arrives at the same invitation', async () => {
      await second.getByTestId('gift-review-address').click();
      await second.getByTestId('bound-confirm-send').dblclick();
      expect(await invitationLink(second)).toEqual({ link: gift.link, locator: gift.locator });
      expect(await giftsOf(api, projectId)).toHaveLength(1);
      expect(await depositsFrom(jules.keys, distribution), 'one payment, before and after').toEqual([xlm(3)]);
      expect(wallet.submitted()).toBe(1);
    });

    await test.step('the record names no username, and Maya collects', async () => {
      await page.goto(`/studio/projects/${projectId}`);
      const record = page.getByTestId('bound-record');
      await expect(record.getByTestId('bound-record-wallet')).toHaveText(MAYA.keys.publicKey(), { timeout: 60_000 });
      await expect(record.getByTestId('bound-record-username')).toHaveCount(0);
      const before = (await giftsPaidTo(MAYA.keys.publicKey(), distribution)).length;
      const hash = await collect(maya, gift);
      expect((await giftsPaidTo(MAYA.keys.publicKey(), distribution)).slice(before).map((p) => [p.amount, p.hash])).toEqual([[xlm(3), hash]]);
    });
  });

  test('The same in Studio with two usernames: the page names the one that no longer holds, and the other stays', async ({ browser }) => {
    test.setTimeout(12 * 60_000);
    const maya = await openFindable(browser, MAYA);
    const ari = await openFindable(browser, ARI);
    const jules = await openJules(browser);
    const { page } = jules;
    const projectId = await createStandardInWizard(page, { name: `Two usernames ${RUN}`, budgetXlm: 6 });
    await expect(page.getByRole('heading', { name: 'Add recipients' })).toBeVisible({ timeout: 60_000 });
    for (const who of [MAYA, ARI]) {
      await addWalletRecipient(page, rig, { username: { typed: typed(who), stored: who.username }, wallet: who.keys.publicKey(), typedName: who.name });
    }
    await page.goto(`/studio/projects/${projectId}`);
    await expect(page.getByTestId('recipient-row')).toHaveCount(2);
    await payInStudio(page, { note: words('Two of you,'), senderName: SENDER_NAME });
    const api = await StudioApi.signIn(rig, jules.keys);
    const distribution = await distributionOf(api, projectId);
    const shown = (who: Named) => page.getByTestId('bound-confirm-recipient').filter({ hasText: who.keys.publicKey() });
    const refusal = (who: Named) => `Could not confirm ${who.username}. Nothing was sent. Your deposit stays in this project.`;
    const expectNothingHeld = async () => {
      const funding = await api.funding(projectId);
      expect([funding.reservedAtomic, funding.availableAtomic]).toEqual(['0', xlm(6).toString()]);
      expect((await rowsOf(api, projectId)).map((r) => r.status)).toEqual(['DRAFT', 'DRAFT']);
      await expect(page.getByTestId('bound-record')).toHaveCount(0);
    };

    await test.step('Maya turns being found off while the sender reads the confirmation', async () => {
      await page.getByTestId('standard-send').click();
      await expect(shown(MAYA).getByTestId('bound-confirm-username')).toHaveText(MAYA.username);
      await expect(shown(ARI).getByTestId('bound-confirm-username')).toHaveText(ARI.username);
      await setFound(maya, false);
      await page.getByTestId('bound-confirm-send').dblclick();
      await expect(page.getByText(refusal(MAYA), { exact: true })).toBeVisible({ timeout: 30_000 });
      await expectNothingHeld();
    });

    await test.step('then Ari does too, while the sender confirms Maya\'s wallet without her username', async () => {
      await page.getByTestId('standard-review-address').click();
      await expect(shown(MAYA).getByTestId('bound-confirm-wallet')).toHaveText(MAYA.keys.publicKey());
      await expect(shown(MAYA).getByTestId('bound-confirm-username')).toHaveCount(0);
      await expect(shown(ARI).getByTestId('bound-confirm-username')).toHaveText(ARI.username);
      await setFound(ari, false);
      await page.getByTestId('bound-confirm-send').dblclick();
      await expect(page.getByText(refusal(ARI), { exact: true })).toBeVisible({ timeout: 30_000 });
      await expectNothingHeld();
      await setFound(ari, true);
    });

    await test.step('after a reload the page asks about both again, and Maya\'s wallet alone is confirmed once more', async () => {
      await page.reload();
      await page.getByTestId('standard-send').click();
      await expect(shown(MAYA).getByTestId('bound-confirm-username')).toHaveText(MAYA.username);
      await page.getByTestId('bound-confirm-send').click();
      await expect(page.getByText(refusal(MAYA), { exact: true })).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('standard-review-address').click();
      await page.getByTestId('bound-confirm-send').dblclick();
      await expect(page.getByText(/^Invitation created for 2 wallets: share each link/)).toBeVisible({ timeout: 60_000 });
    });

    await test.step('one deposit, two gifts, and only Ari\'s record has a username', async () => {
      const record = (who: Named) => page.getByTestId('bound-record').filter({ hasText: who.keys.publicKey() });
      await expect(record(ARI).getByTestId('bound-record-username')).toContainText(ARI.username, { timeout: 30_000 });
      await expect(record(MAYA).getByTestId('bound-record-wallet')).toHaveText(MAYA.keys.publicKey());
      await expect(record(MAYA).getByTestId('bound-record-username')).toHaveCount(0);
      await expectCounters(page, { funded: 6, paid: 0, reserved: 6, available: 0 });
      expect(await depositsFrom(jules.keys, distribution)).toEqual([xlm(6)]);
    });
  });

  test.describe('The page goes away while the gift is still being sent', () => {
    /** The page does not know: it says so, offers to find out, and neither calls the gift unsent nor offers another one. */
    async function expectUnknown(page: Page): Promise<void> {
      const panel = page.getByTestId('gift-send-unknown');
      await expect(panel).toContainText('We don’t know yet whether this gift was sent.', { timeout: 60_000 });
      for (const id of ['gift-check-send', 'gift-send-again', 'gift-paid-studio']) await expect(panel.getByTestId(id)).toBeVisible({ timeout: 30_000 });
      for (const id of ['gift-paid-unsent', 'gift-start-new', 'gift-start-over', 'gift-continue', 'gift-send']) await expect(page.getByTestId(id), id).toHaveCount(0);
      expect(await page.locator('main').innerText()).not.toMatch(/not sent|not held/i);
    }
    /** One project, one payment on the ledger, one hold, one gift: from the API and the ledger, never from the page. */
    async function expectOneGift(api: StudioApi, jules: Person, projectIds: string[]): Promise<void> {
      expect((await api.projects()).map((p) => p.id).sort(), 'no other project was made').toEqual([...projectIds].sort());
      for (const id of projectIds) {
        const { deposits, reservedAtomic, paidAtomic, availableAtomic } = await api.funding(id);
        expect([deposits.length, reservedAtomic, paidAtomic, availableAtomic], 'one deposit, held once').toEqual([1, xlm(3).toString(), '0', '0']);
        expect((await rowsOf(api, id)).map((r) => r.status)).toEqual(['ISSUED']);
      }
      expect(await depositsFrom(jules.keys, await distributionOf(api, projectIds[0])), 'one payment for each gift').toEqual(projectIds.map(() => xlm(3)));
    }
    const expectNoneYet = async (api: StudioApi, id: string) => {
      expect([(await api.funding(id)).reservedAtomic, ...(await rowsOf(api, id)).map((r) => r.status)], 'nothing is sent yet').toEqual(['0', 'DRAFT']);
    };

    test('A gift to a username: Check again finds it once it is out, and sending it again while the first send runs makes no second gift', async ({ browser }) => {
      test.setTimeout(8 * 60_000);
      await openFindable(browser, MAYA);
      const jules = await openJules(browser);
      const { page } = jules;
      const api = await StudioApi.signIn(rig, jules.keys);
      /** Paid, its send on its way, and the page reloaded meanwhile. Returns the new project. */
      async function leftWhileSending(note: string, before: string[]) {
        await writeUsernameGift(jules, { typed: typed(MAYA), recipientName: MAYA_NAME, note });
        await page.getByTestId('gift-lookup').click();
        await expectFound(page, rig, MAYA.username, MAYA.keys.publicKey());
        await page.getByTestId('gift-send').click();
        const send = await holdSend(page, rig);
        await pressToCreate(page, () => page.getByTestId('bound-confirm-send').click());
        await send.arrived;
        await expect(page.getByTestId('gift-status')).toHaveText('Creating the invitation…');
        const [id, ...more] = (await api.projects()).map((p) => p.id).filter((p) => !before.includes(p));
        expect(more).toEqual([]);
        await page.reload();
        await expectUnknown(page);
        await expectNoneYet(api, id);
        return { id, send };
      }

      const first = await leftWhileSending(words('Left while it was sent,'), []);
      await test.step('Check again, too early: still not known; then the send goes out, and Check again shows the invitation', async () => {
        await page.getByTestId('gift-check-send').click();
        await expectUnknown(page);
        expect(await first.send.deliver()).toEqual({ status: 200, sent: 1 });
        await page.getByTestId('gift-check-send').click();
        await invitationLink(page);
        await expectOneGift(api, jules, [first.id]);
        expect(await giftsOf(api, first.id)).toHaveLength(1);
      });

      const second = await leftWhileSending(words('Sent again meanwhile,'), [first.id]);
      await test.step('Send this gift again while the first send waits in the server: the first makes the gift, the second nothing new', async () => {
        const again = page.waitForResponse((r) => r.url().endsWith('/standard/send'));
        let early: ReturnType<typeof second.send.deliver> | undefined;
        await whileSendsWait(second.id, async (waiting) => {
          early = second.send.deliver();
          await waiting(1);
          await page.getByTestId('gift-send-again').dblclick();
          await waiting(2);
        });
        expect(await early).toEqual({ status: 200, sent: 1 });
        const answer = await again;
        expect([answer.status(), ((await answer.json()) as { sent: number }).sent]).toEqual([200, 0]);
        await invitationLink(page);
        await expectOneGift(api, jules, [first.id, second.id]);
        expect(await giftsOf(api, second.id)).toHaveLength(1);
      });
    });

    test('A gift by email: signed in again, it is sent again before the first send arrives, and goes out once', async ({ browser }) => {
      test.setTimeout(6 * 60_000);
      const jules = await openJules(browser);
      const { page } = jules;
      const api = await StudioApi.signIn(rig, jules.keys);
      const email = `noor.left.${RUN.toLowerCase()}@guest.test`;
      await page.goto('/create');
      await expect(page.getByTestId('gift-send')).toBeVisible({ timeout: 60_000 });
      await page.getByTestId('gift-amount').fill('3');
      await page.getByTestId('gift-email').fill(email);
      await page.getByTestId('gift-sender-name').fill(SENDER_NAME);
      await page.getByTestId('gift-note').fill(words('By email, left early,'));
      const send = await holdSend(page, rig);
      await pressToCreate(page, () => page.getByTestId('gift-send').click());
      await send.arrived;
      await expect(page.getByTestId('gift-status')).toHaveText('Emailing the gift…');
      const [{ id }] = await api.projects();
      await page.evaluate(() => localStorage.removeItem('auth_token')); // the sign-in is over as well
      await page.reload();
      await expectUnknown(page);
      await expectNoneYet(api, id);
      await page.getByTestId('gift-check-send').click(); // signs in, reads the project and finds no gift: that settles nothing
      await expect(page.getByTestId('gift-error')).toContainText('No sent gift is recorded so far', { timeout: 60_000 });
      await expectSignedIn(page, jules.keys);
      await expectUnknown(page);

      await page.getByTestId('gift-send-again').dblclick();
      await expect(page.getByTestId('gift-sent')).toBeVisible({ timeout: 60_000 });
      await expectOneGift(api, jules, [id]);
      expect(await send.deliver(), 'the first send, late, sends nothing').toEqual({ status: 200, sent: 0 });
      await page.reload();
      await expect(page.getByTestId('gift-send'), 'the gift is done: the page offers a new one').toBeVisible({ timeout: 60_000 });
      await expectOneGift(api, jules, [id]);
      await waitForOneMail(rig, { to: email });
    });
  });

  test('A-7. While a username cannot be checked, the page says so and no gift is made; once it can be, the same gift goes on', async ({ browser }) => {
    test.setTimeout(8 * 60_000);
    await openFindable(browser, MAYA);
    const jules = await openJules(browser);
    const { page } = jules;
    const wallet = watchWallet(page);
    const api = await StudioApi.signIn(rig, jules.keys);

    await test.step('the lookup cannot be reached: not checked, and nothing to send', async () => {
      await writeUsernameGift(jules, { typed: typed(MAYA), recipientName: MAYA_NAME, note: words('Not checked,') });
      await page.route('**/api/names/lookup', (route) => route.abort(), { times: 1 });
      await page.getByTestId('gift-lookup').click();
      await expect(page.getByText('Username not checked. Try again shortly.', { exact: true })).toBeVisible();
      await expect(page.getByTestId('name-confirmation')).toHaveCount(0);
      await expect(page.getByTestId('gift-send')).toBeDisabled();
    });

    let projectId = '';
    const notChecked = /^Username not checked\. Try again (shortly|in \d+ seconds?)\.$/;
    await test.step('the ledger cannot be reached when a username found a moment before is confirmed: no one is bound, nothing is asked of the wallet', async () => {
      await page.getByTestId('gift-lookup').click();
      await expectFound(page, rig, MAYA.username, MAYA.keys.publicKey());
      await page.getByTestId('gift-send').click();
      await expect(page.getByTestId('bound-confirm-verified-name')).toHaveText(MAYA.username);
      const turns = await takeTurns(); // the project is made, and only the recipient refused; no waiting while the ledger is away
      await setLedger('offline');
      try {
        await pressToCreate(page, () => page.getByTestId('bound-confirm-send').dblclick(), { turns });
        await expect(page.getByTestId('gift-error')).toHaveText(notChecked, { timeout: 30_000 });
        await expect(page.getByTestId('name-confirmation')).toHaveCount(0);
        projectId = (await api.projects())[0].id;
        const binding = { projectId, name: MAYA_NAME, amount: '3', wallet: MAYA.keys.publicKey(), network: rig.networkPassphrase, username: MAYA.username };
        const refused = await api.raw('POST', '/api/recipients', binding);
        expect([refused.status, refused.body.error], 'asked directly, the server binds no one either').toEqual([503, 'not_checked']);
        await expect(page.getByTestId('gift-continue'), 'before a new lookup there is nothing it could confirm').toBeDisabled();
        await expect(page.getByTestId('bound-confirm')).toHaveCount(0);
      } finally {
        await setLedger('clear');
      }
      expect(await rowsOf(api, projectId)).toEqual([]);
      expect(await wallet.released()).toBe(0);
    });

    await test.step('after a reload the same username is looked up and confirmed again, and the same gift is paid once', async () => {
      await page.reload();
      await expect(page.getByTestId('gift-confirmed-username')).toContainText(MAYA.username, { timeout: 60_000 });
      await expect(page.getByTestId('gift-username')).toHaveValue(typed(MAYA));
      await page.getByTestId('gift-lookup').click();
      await expectFound(page, rig, MAYA.username, MAYA.keys.publicKey());
      await page.getByTestId('gift-continue').click();
      await expect(page.getByTestId('bound-confirm-verified-name')).toHaveText(MAYA.username);
      await expect(page.getByTestId('bound-confirm-wallet')).toHaveText(MAYA.keys.publicKey());
      await page.getByTestId('bound-confirm-send').dblclick();
      await invitationLink(page);
      expect((await api.projects()).map((p) => p.id)).toEqual([projectId]);
      expect((await rowsOf(api, projectId)).map((r) => [r.status, r.metadata?.bound?.username])).toEqual([['ISSUED', MAYA.username]]);
      expect(await depositsFrom(jules.keys, await distributionOf(api, projectId))).toEqual([xlm(3)]);
    });
  });

  test('A-4. A wallet with two signers signs in, is told why it has no username, and collects, cancels and takes its money back', async ({ browser }) => {
    test.setTimeout(10 * 60_000);
    await openFindable(browser, MAYA);
    const several = Keypair.random();
    const wallet = several.publicKey();
    await friendbot(rig, wallet);
    await addSigner(rig, wallet, { own: 2, other: 2, medium: 2 }); // its own key just meets the threshold for payments
    const ari = await open(browser, ARI_NAME, several);
    const { page } = ari;

    await test.step('Settings: signed in, one sentence why there is no username, and nothing to reserve', async () => {
      await page.goto('/settings');
      await expect(page.getByTestId('name-none')).toHaveText(
        'This wallet’s own key is not its only signer, or cannot authorize every operation alone, so it cannot have a username.', { timeout: 60_000 },
      );
      await expectSignedIn(page, several, 'unsupported signers');
      const panel = page.getByTestId('name-panel');
      await expect(panel).toContainText(wallet);
      await expect(panel).not.toContainText(/sign in|not checked|failed|pending/i);
      for (const id of ['name-input', 'name-reserve', 'name-lookup-switch']) await expect(page.getByTestId(id)).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Check wallet again' })).toHaveCount(0);
    });

    await test.step('no page and no direct request gives it a name or finds one', async () => {
      await page.goto('/contacts');
      await expect(page.getByRole('heading', { name: 'No contacts yet' })).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('contact-add-by-name')).toHaveCount(0);
      let api: StudioApi;
      const asked = async (path: string, body: object) => {
        const answer = await api.raw('POST', path, body);
        return [answer.status, answer.body.error];
      };
      const refused = [403, 'sole_signer_required'];
      // The server checks one wallet a second at sign-in; one it had no time for has no right to names either, and says so in another way.
      await expect(async () => {
        api = await StudioApi.signIn(rig, several);
        expect(await asked('/api/names/lookup', { name: MAYA.username })).toEqual(refused);
      }).toPass({ intervals: [1_500], timeout: 30_000 });
      expect(await asked('/api/names/me', { name: `Ari2_${RUN}` })).toEqual(refused);
      expect(await asked('/api/contacts', { displayName: MAYA_NAME, wallet: MAYA.keys.publicKey(), name: MAYA.username })).toEqual(refused);
    });

    await test.step('a gift made to it is collected', async () => {
      const jules = await openJules(browser);
      const gift = await sendToWallet(jules, { wallet, note: words('To two signers,'), recipientName: ARI_NAME });
      const distribution = await distributionOf(await StudioApi.signIn(rig, jules.keys), gift.projectId);
      const hash = await collect(ari, gift);
      expect((await giftsPaidTo(wallet, distribution)).map((p) => [p.amount, p.hash])).toEqual([[xlm(3), hash]]);
    });

    await test.step('signed in anew, it sends by address alone, cancels, and takes the 3 XLM back', async () => {
      await page.evaluate(() => localStorage.removeItem('auth_token')); // as after 15 minutes
      await page.goto('/create');
      await expectSignedIn(page, several, 'unsupported signers');
      await page.getByTestId('gift-delivery').selectOption('wallet');
      await page.getByTestId('gift-use-username').click();
      await expect(page.getByText(/^This wallet cannot use usernames, because its own key is not its only signer/)).toBeVisible();
      await page.getByTestId('gift-use-address').click();
      const own = await sendToWallet(ari, { wallet: MAYA.keys.publicKey(), note: words('From two signers,') });
      await page.getByTestId('gift-studio-link').click();
      const row = page.getByTestId('bound-record');
      await row.getByTestId('bound-record-cancel').click();
      await page.getByTestId('bound-record-cancel-confirm').click();
      await expect(row.getByTestId('bound-record-status')).toHaveText('Cancelled, not collected', { timeout: 30_000 });
      const distribution = await distributionOf(await StudioApi.signIn(rig, several), own.projectId);
      const before = (await giftsPaidTo(wallet, distribution)).length;
      await page.getByTestId('refund-unspent').click();
      await page.getByTestId('refund-confirm').click();
      await expect(row.getByTestId('bound-record-expiry')).toContainText(`The refund of 3 XLM was confirmed on ${ledgerWords(rig)}.`, { timeout: 150_000 });
      expect((await giftsPaidTo(wallet, distribution)).slice(before).map((p) => p.amount)).toEqual([xlm(3)]);
      await expectSignedIn(page, several, 'unsupported signers');
    });
  });

  test('A-4. A wallet whose own key alone cannot approve a payment is refused with the reason, until it can', async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const sentence = 'This wallet cannot sign in, because its own key alone cannot approve a payment from it.';
    const keys = Keypair.random();
    const wallet = keys.publicKey();
    await friendbot(rig, wallet);
    const shared = { own: 1, other: 1, medium: 2 };
    await addSigner(rig, wallet, shared);
    const { page } = await open(browser, ARI_NAME, keys);
    // The server checks ten sign-ins a minute from one address, and one a second. A sign-in beyond that gets a session without a
    // check, and the case before this one has used most of the ten.
    await page.waitForTimeout(60_000);
    await page.goto('/settings');
    const signIn = page.getByTestId('name-panel').getByRole('button', { name: 'Sign in with your wallet' });
    for (const [what, signers] of [['a shared wallet', shared], ['a retired key, every threshold 0', { own: 0, other: 1, medium: 0 }]] as const) {
      await test.step(what, async () => {
        await addSigner(rig, wallet, signers);
        await page.waitForTimeout(1_500);
        await signIn.click();
        await expect(page.getByTestId('name-panel').getByRole('alert')).toHaveText(sentence, { timeout: 30_000 });
        expect(await sessionOf(page)).toBeNull();
      });
    }
    await addSigner(rig, wallet, { own: 1, other: 1, medium: 1 });
    await page.waitForTimeout(1_500);
    await signIn.click();
    await expectSignedIn(page, keys, 'unsupported signers');
    await expect(page.getByTestId('name-panel').getByRole('alert')).toHaveCount(0);
  });

  test('A-4. A holder who adds a signer keeps the name and is no longer verified for others: not in Contacts, not for a gift', async ({ browser }) => {
    test.setTimeout(10 * 60_000);
    const holder: Named = { name: ARI_NAME, username: `Ari3_${RUN}`, keys: Keypair.random() };
    const wallet = holder.keys.publicKey();
    const ari = await openFindable(browser, holder);
    const jules = await openJules(browser);
    const { page } = jules;
    const note = words('To a name with two signers,');
    await addSigner(rig, wallet, { own: 1, other: 1, medium: 1 });

    await test.step('in Contacts: saved by its name, the wallet is active and not verified', async () => {
      await page.goto('/contacts');
      await page.getByTestId('contact-add-by-name').click();
      await page.getByTestId('contact-username').fill(holder.username);
      await page.getByTestId('contact-lookup').click();
      await expectFound(page, rig, holder.username, wallet);
      await page.getByLabel('Display name').fill(ARI_NAME);
      await page.getByTestId('contact-save-name').click();
      const label = page.getByTestId('contact-label');
      await expect(label).toHaveCount(1, { timeout: 30_000 });
      const again = page.getByRole('button', { name: 'Check again' });
      await expect(async () => {
        if (await again.isVisible()) await again.click();
        await expect(label).toHaveText('active', { timeout: 3_000 });
      }).toPass({ timeout: 60_000 });
      await expect(page.getByText(holder.username)).toHaveCount(0);
    });

    await test.step('for a gift: the name is refused before any money moves, and the address goes through', async () => {
      const before = await balance(rig, jules.keys.publicKey());
      await writeUsernameGift(jules, { typed: holder.username, recipientName: ARI_NAME, note });
      await page.getByTestId('gift-lookup').click();
      await expectFound(page, rig, holder.username, wallet);
      await page.getByTestId('gift-send').click();
      await pressToCreate(page, () => page.getByTestId('bound-confirm-send').click());
      await expect(page.getByTestId('gift-error')).toContainText('This username no longer counts as verified', { timeout: 60_000 });
      expect(await balance(rig, jules.keys.publicKey()), 'nothing was paid').toBe(before);
      await page.getByTestId('gift-continue').click();
      await expect(page.getByTestId('bound-confirm-wallet')).toHaveText(wallet);
      await expect(page.getByTestId('bound-confirm-verified-name')).toHaveCount(0);
      await page.getByTestId('bound-confirm-send').click();
      const gift: SentGift = { projectId: '', note, ...(await invitationLink(page)) };
      await collect(ari, gift);
    });
  });

  test('A-10. Two wallets in one browser: nothing of the first one\'s lookup, draft, contacts or gift is on the page for the second', async ({ browser }) => {
    test.setTimeout(12 * 60_000);
    await openFindable(browser, MAYA);
    const jules = await open(browser, SENDER_NAME);
    const { page } = jules;
    const other = Keypair.random();
    await friendbot(rig, other.publicKey());
    const julesNote = words('Only Jules wrote this,');
    const otherNote = words('Only the second person wrote this,');
    const contactName = `Our host Maya ${RUN}`;
    const own = (label: string, word: string, keys = jules.keys): OwnWord => ({ owner: keys.publicKey(), label, word });
    const mine = [
      own('the username typed', typed(MAYA)), own('the username found', MAYA.username), own('the wallet found', MAYA.keys.publicKey()),
      own('the note', julesNote), own('the contact', contactName),
    ];
    const sightings = await watchWordsOf(jules.context, [...mine, own('the second person\'s note', otherNote, other)]);
    const seenAs = (keys: Keypair) => new Set(sightings.filter((s) => s.owner === keys.publicKey() && !misplaced([s], keys).length).map((s) => s.label));
    /** Now, on this page: none of Jules's words. */
    const nothingOfJules = async () => expect(traceOf(await wholePage(page), { names: mine.map((m) => m.word), wallet: MAYA.keys.publicKey() })).toBeNull();
    const freshForm = async () => {
      await expect(page.getByTestId('gift-send')).toBeVisible({ timeout: 60_000 });
      for (const left of ['gift-progress', 'gift-confirmed-username', 'gift-invitation', 'gift-last', 'bound-confirm']) await expect(page.getByTestId(left)).toHaveCount(0);
      await page.getByTestId('gift-delivery').selectOption('wallet');
      await page.getByTestId('gift-use-username').click();
      await expect(page.getByTestId('gift-username')).toHaveValue('');
      await expect(page.getByTestId('name-confirmation')).toHaveCount(0);
      await expect(page.getByTestId('gift-recipient-name')).toHaveValue('');
      await expect(page.getByTestId('gift-note')).toHaveValue('');
    };

    let julesApi: StudioApi;
    let otherApi: StudioApi;
    await test.step('Jules saves Maya as a contact by her username', async () => {
      await openNameSettings(jules);
      julesApi = await StudioApi.signIn(rig, jules.keys);
      otherApi = await StudioApi.signIn(rig, other);
      await page.goto('/contacts');
      await page.getByTestId('contact-add-by-name').click();
      await page.getByTestId('contact-username').fill(typed(MAYA));
      await page.getByTestId('contact-lookup').click();
      await expectFound(page, rig, MAYA.username, MAYA.keys.publicKey());
      await page.getByLabel('Display name').fill(contactName);
      await page.getByTestId('contact-save-name').click();
      // The row's checkbox is named "Select <name>", and the name's own cell also says "not verified": the name alone is one text.
      await expect(page.getByRole('cell').getByText(contactName, { exact: true })).toBeVisible({ timeout: 30_000 });
    });

    await test.step('the wallet changes while a found username and a note are on the page', async () => {
      await writeUsernameGift(jules, { typed: typed(MAYA), recipientName: contactName, note: julesNote });
      await page.getByTestId('gift-lookup').click();
      await expectFound(page, rig, MAYA.username, MAYA.keys.publicKey());
      await switchWallet(page, other);
      await freshForm();
      await nothingOfJules();
      await page.getByTestId('gift-note').fill(otherNote);
    });

    await test.step('back to Jules: nothing of the second person, and the contact is there', async () => {
      await switchWallet(page, jules.keys);
      await freshForm();
      expect(traceOf(await wholePage(page), { names: [otherNote] })).toBeNull();
      await page.goto('/contacts');
      await expect(page.getByRole('cell').getByText(contactName, { exact: true })).toBeVisible({ timeout: 60_000 });
    });

    await test.step('the wallet changes while a lookup is on its way: its late answer is dropped', async () => {
      await writeUsernameGift(jules, { typed: typed(MAYA), recipientName: contactName, note: julesNote });
      const answer = await holdNextAnswer(page, '**/api/names/lookup');
      await page.getByTestId('gift-lookup').click();
      await answer.arrived;
      await expect(page.getByTestId('gift-lookup')).toHaveText('Checking…');
      await switchWallet(page, other);
      await freshForm();
      answer.release();
      // The second person's own lookup is asked and answered after it: by then the late answer has been and gone.
      await page.getByTestId('gift-username').fill(`Nobody_${RUN}`);
      await page.getByTestId('gift-lookup').click();
      await expect(page.getByText('No match.', { exact: true })).toBeVisible();
      await expect(page.getByTestId('name-confirmation')).toHaveCount(0);
      await nothingOfJules();
      await switchWallet(page, jules.keys);
    });

    let projectId = '';
    await test.step('Jules starts a gift to the username, and it stops before the payment', async () => {
      await writeUsernameGift(jules, { typed: typed(MAYA), recipientName: contactName, note: julesNote });
      await page.getByTestId('gift-lookup').click();
      await expectFound(page, rig, MAYA.username, MAYA.keys.publicKey());
      await page.getByTestId('gift-send').click();
      await page.route('**/api/qr/projects/*/standard/prepare', (route) => route.abort(), { times: 1 });
      await pressToCreate(page, () => page.getByTestId('bound-confirm-send').click());
      await expect(page.getByTestId('gift-error')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('gift-confirmed-username')).toContainText(MAYA.username);
      projectId = (await julesApi.projects())[0].id;
    });

    await test.step('the second person sees a clean form, no contacts, no projects, and nothing of them in Add recipients, also after a reload', async () => {
      await switchWallet(page, other);
      await freshForm();
      await page.reload();
      await freshForm();
      await nothingOfJules();
      await page.goto('/contacts');
      await expect(page.getByRole('heading', { name: 'No contacts yet' })).toBeVisible({ timeout: 60_000 });
      await nothingOfJules();
      await page.goto(`/studio/projects/${projectId}`);
      await expect(page.getByTestId('project-forbidden').or(page.getByTestId('project-not-found'))).toBeVisible({ timeout: 60_000 });
      await nothingOfJules();
      const theirs = await otherApi.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: `A project of their own ${RUN}`, assetCode: 'XLM', budget: '3' });
      await page.goto(`/studio/projects/${theirs.body.project.id}?addRecipients=1`);
      await page.getByTestId('recipients-mode-contacts').click();
      await expect(page.getByText('No contacts found.', { exact: true })).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('recipients-mode-wallet').click();
      await expect(page.getByTestId('wallet-recipient-address')).toHaveValue('');
      await page.getByTestId('gift-use-username').click();
      await expect(page.getByTestId('gift-username')).toHaveValue('');
      await nothingOfJules();
      await page.getByRole('button', { name: 'Cancel' }).click();
    });

    await test.step('back to Jules: the same gift goes on, and is paid once, by Jules', async () => {
      await switchWallet(page, jules.keys);
      await page.goto('/create');
      await expect(page.getByTestId('gift-confirmed-username')).toContainText(`${MAYA.username} · ${MAYA.keys.publicKey()}`, { timeout: 60_000 });
      await page.getByTestId('gift-continue').dblclick();
      await invitationLink(page);
      expect((await julesApi.projects()).map((p) => p.id)).toEqual([projectId]);
      const distribution = await distributionOf(julesApi, projectId);
      expect(await depositsFrom(jules.keys, distribution)).toEqual([xlm(3)]);
      expect(await depositsFrom(other, distribution)).toEqual([]);
      expect((await giftsOf(julesApi, projectId)).map((g) => [g.status, g.wallet])).toEqual([['ISSUED', MAYA.keys.publicKey()]]);
    });

    await test.step('the finished gift is on the page when the wallet changes once more', async () => {
      await switchWallet(page, other);
      await freshForm();
      await nothingOfJules();
      await page.goto('/studio/projects');
      await expect(page.getByText(`A project of their own ${RUN}`)).toBeVisible({ timeout: 60_000 });
      await nothingOfJules();
    });

    await test.step('and at no moment in between was a word on the page for anyone but its owner', async () => {
      expect([...seenAs(jules.keys)].sort(), 'the watcher saw each of Jules\'s words while the page was Jules\'s').toEqual(mine.map((m) => m.label).sort());
      expect([...seenAs(other)]).toEqual(['the second person\'s note']);
      expect(misplaced(sightings, jules.keys)).toEqual([]);
      expect(misplaced(sightings, other)).toEqual([]);
    });
  });

  test.describe('B-24. A project that started with one person says nothing of that person to the next', () => {
    test.describe.configure({ mode: 'serial' });

    /** A second person's gift, and the first person it may not name. */
    interface Second {
      what: string;
      projectId: string;
      email: string;
      note: string;
      first: Unnamed;
      guest: Guest;
      expiresAt: Date;
    }
    const seconds: Second[] = [];
    let jules: Person;
    let api: StudioApi;
    const maya: Unnamed = { names: ['Maya', MAYA.username], wallet: MAYA.keys.publicKey() };
    const inbox = (who: string) => `${who}.${RUN.toLowerCase()}@guest.test`;

    test.beforeAll(async ({ browser }) => {
      jules = await openShared(browser, rig, SENDER_NAME);
      await openNameSettings(jules);
      api = await StudioApi.signIn(rig, jules.keys);
    });
    test.afterAll(async () => {
      if (rig.clockFile) resetClock(rig);
      await jules?.context.close();
      for (const second of seconds) await second.guest.context.close();
    });

    /** Jules starts a gift to Maya's wallet on the front page, names her, and leaves it before the payment. */
    async function startedForMaya(note: string): Promise<string> {
      const { page } = jules;
      const before = (await api.projects()).map((p) => p.id);
      await writeWalletGift(page, { wallet: MAYA.keys.publicKey(), recipientName: MAYA_NAME, note });
      await page.getByTestId('gift-send').click();
      await expect(page.getByTestId('bound-confirm-wallet')).toHaveText(MAYA.keys.publicKey());
      return leaveBeforePaying(page, before, () => page.getByTestId('bound-confirm-send').click());
    }
    /** The connection fails when the funding is prepared, so the started gift waits, unpaid; its project is finished in Studio. */
    async function leaveBeforePaying(page: Page, before: string[], send: () => Promise<void>): Promise<string> {
      await page.route('**/api/qr/projects/*/standard/prepare', (route) => route.abort(), { times: 1 });
      await pressToCreate(page, send);
      await expect(page.getByTestId('gift-error')).toBeVisible({ timeout: 60_000 });
      const [created, ...more] = (await api.projects()).filter((p) => !before.includes(p.id));
      expect(more, 'one project was made').toEqual([]);
      await page.goto(`/studio/projects/${created.id}`);
      await expect(page.getByTestId('recipient-row')).toHaveCount(1, { timeout: 60_000 });
      // The front page keeps an unfinished gift; the next case starts with a fresh form.
      await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('novagift.giftDraft.')).forEach((key) => localStorage.removeItem(key)));
      return created.id;
    }
    /** The sender's own page has the first person on it, so there is something a guest could have been told. */
    async function expectSenderSees(first: Unnamed): Promise<void> {
      const row = jules.page.getByTestId('recipient-row').filter({ hasText: first.names[0] });
      await expect(row).toHaveCount(1);
      if (first.wallet) await expect(row).toContainText(`${first.wallet.slice(0, 4)}…${first.wallet.slice(-4)}`);
      expect(traceOf(await wholePage(jules.page), first)).not.toBeNull();
      expect(traceOf(await wholePage(jules.page), { names: [], wallet: first.wallet }) !== null).toBe(!!first.wallet);
    }
    /** Pays and sends in Studio, for as many wallets as the project still has. */
    async function finishInStudio(note: string, wallets: number): Promise<void> {
      const { page } = jules;
      await payInStudio(page, { note, senderName: SENDER_NAME });
      await page.getByTestId('standard-send').click();
      if (wallets) await page.getByTestId('bound-confirm-send').click();
      await expect(page.getByText(/^(Sent 1 gift|Sent 2 gifts|1 gift emailed)\./)).toBeVisible({ timeout: 60_000 });
    }

    /** The second person reads the mail and opens the page behind it: whole, and with every answer the server gave their browser. */
    async function expectNothingOfTheFirst(browser: Browser, given: Omit<Second, 'guest' | 'expiresAt'>): Promise<void> {
      const mail = await waitForOneMail(rig, { to: given.email });
      const { subject, html, text, all } = await wholeMail(rig, mail);
      for (const body of [html, text]) expect(body.includes(given.note) && body.includes(SENDER_NAME), 'the whole mail was read').toBe(true);
      expect(subject).not.toBe('');
      expect(traceOf(all, given.first), 'in the mail').toBeNull();

      const theirs = await openGuest(browser, rig);
      const expiresAt = new Date((await api.recipients(given.projectId)).find((r) => r.email === given.email)!.pass!.expiresAt);
      seconds.push({ ...given, guest: theirs, expiresAt });
      await gotoClaim(theirs.page, mail.links.find((link) => link.includes('/claim-pass/'))!);
      await expect(theirs.page.getByTestId('claim-confirm')).toBeVisible({ timeout: 60_000 });
      await expect(theirs.page.getByText(given.note)).toBeVisible();
      await reloadClaim(theirs.page);
      await expect(theirs.page.getByTestId('claim-confirm')).toBeVisible({ timeout: 60_000 });
      await expectClean(theirs, given.first, 'on the gift page');
    }
    async function expectClean({ page, answers }: Guest, first: Unnamed, where: string): Promise<void> {
      expect(traceOf(await wholePage(page), first), where).toBeNull();
      const passes = answers.filter((a) => a.status === 200 && a.path.startsWith('/api/qr/passes/'));
      expect(passes.some((a) => a.body.includes(SENDER_NAME)), 'the answers behind the page were read').toBe(true);
      expect(answers.filter((a) => traceOf(a.body, first)).map((a) => `${a.status} ${a.path}: ${traceOf(a.body, first)}`), `in the answers ${where}`).toEqual([]);
    }

    test('A second, emailed recipient is added in Studio to a gift that was started for Maya\'s wallet', async ({ browser }) => {
      test.setTimeout(6 * 60_000);
      const note = words('For both of you,');
      const projectId = await startedForMaya(note);
      await expectSenderSees(maya);
      await addEmailRecipient(jules.page, { name: 'Noor (test persona)', email: inbox('noor') });
      await finishInStudio(note, 1);
      await expectNothingOfTheFirst(browser, { what: 'added', projectId, email: inbox('noor'), note, first: maya });
    });

    test('Maya is replaced in Studio by an emailed recipient', async ({ browser }) => {
      test.setTimeout(6 * 60_000);
      const note = words('For someone else after all,');
      const projectId = await startedForMaya(note);
      const { page } = jules;
      await expectSenderSees(maya);
      await page.getByRole('button', { name: 'Remove', exact: true }).click();
      await page.getByRole('button', { name: `Remove ${MAYA_NAME}?` }).click();
      await expect(page.getByTestId('recipient-row')).toHaveCount(0);
      await addEmailRecipient(page, { name: 'Tomas (test persona)', email: inbox('tomas') });
      await finishInStudio(note, 0);
      await expectNothingOfTheFirst(browser, { what: 'replaced', projectId, email: inbox('tomas'), note, first: maya });
    });

    test('A second emailed recipient is added to a gift that was started for another email address', async ({ browser }) => {
      test.setTimeout(6 * 60_000);
      const note = words('By email, both,');
      const { page } = jules;
      const before = (await api.projects()).map((p) => p.id);
      await page.goto('/create');
      await expect(page.getByTestId('gift-send')).toBeVisible({ timeout: 60_000 });
      await page.getByTestId('gift-amount').fill('3');
      await page.getByTestId('gift-email').fill(inbox('maya'));
      await page.getByTestId('gift-sender-name').fill(SENDER_NAME);
      await page.getByTestId('gift-note').fill(note);
      const projectId = await leaveBeforePaying(page, before, () => page.getByTestId('gift-send').click());
      await expectSenderSees({ names: [inbox('maya')] });
      await addEmailRecipient(page, { name: 'Ines (test persona)', email: inbox('ines') });
      await finishInStudio(note, 0);
      await expectNothingOfTheFirst(browser, { what: 'two emails', projectId, email: inbox('ines'), note, first: { names: ['maya', inbox('maya')] } });
    });

    test('A project made before, whose generated title still names Maya and her wallet', async ({ browser }) => {
      test.setTimeout(6 * 60_000);
      const note = words('From an older project,');
      const [head, tail] = [MAYA.keys.publicKey().slice(0, 4), MAYA.keys.publicKey().slice(-4)];
      const name = `Gift for ${MAYA_NAME} (${head}…${tail})`;
      const made = await api.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name, assetCode: 'XLM', budget: '6' });
      expect(made.status).toBe(200);
      const projectId = made.body.project.id;
      const base = `/api/qr/projects/${projectId}`;
      for (const to of [{ name: MAYA_NAME, wallet: MAYA.keys.publicKey(), network: rig.networkPassphrase }, { name: 'Luca (test persona)', email: inbox('luca') }]) {
        expect((await api.raw('POST', '/api/recipients', { projectId, amount: '3', ...to })).status).toBe(200);
      }
      const prepared = await api.raw<{ funding: { deposit: { destination: string; memo: string } } }>('POST', `${base}/standard/prepare`, { note, senderName: SENDER_NAME });
      const { destination, memo } = prepared.body.funding.deposit;
      const hash = await payWithMemo(rig, jules.keys, destination, '6', memo);
      await waitForTransaction(rig, hash);
      expect((await api.recordDeposit(projectId, hash)).status).toBe(200);
      const expected = [
        { email: '', amountAtomic: xlm(3).toString(), wallet: MAYA.keys.publicKey(), network: rig.networkPassphrase },
        { email: inbox('luca'), amountAtomic: xlm(3).toString() },
      ];
      expect((await api.raw('POST', `${base}/standard/send`, { expected })).status).toBe(200);
      await jules.page.goto(`/studio/projects/${projectId}`);
      await expect(jules.page.getByRole('heading', { name })).toBeVisible({ timeout: 60_000 });
      await expectSenderSees(maya);
      await expectNothingOfTheFirst(browser, { what: 'old title', projectId, email: inbox('luca'), note, first: maya });
    });

    test('The reminder, the page it opens, the receipt and the answers behind them hold nothing of the first person either', async () => {
      test.setTimeout(10 * 60_000);
      expect(seconds.map((s) => s.what), 'the four gifts of the cases before').toEqual(['added', 'replaced', 'two emails', 'old title']);
      const last = new Date(Math.max(...seconds.map((s) => s.expiresAt.getTime())));
      // Business time moves into the last day of every one of these gifts (all were sent within minutes of each other).
      // Shifts add up, and an earlier run may have left this copy ahead: then these gifts would be past their end already.
      resetClock(rig);
      moveClockPast(rig, last, -23 * 60 * 60_000);
      try {
        for (const { what, email, first, guest: theirs, note } of seconds) {
          await test.step(what, async () => {
            await expect.poll(async () => (await listMail(rig, { to: email })).length, { message: 'the gift\'s mail and one reminder', timeout: 60_000 }).toBe(2);
            const reminder = (await listMail(rig, { to: email })).sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt))[1];
            const { all } = await wholeMail(rig, reminder);
            const link = reminder.links.find((l) => l.includes('/claim-pass/'))!;
            expect(all.includes(link), 'the whole reminder was read').toBe(true);
            expect(traceOf(all, first), 'in the reminder').toBeNull();

            const { page } = theirs;
            theirs.answers.length = 0;
            await gotoClaim(page, link);
            await expect(page.getByText(note)).toBeVisible({ timeout: 60_000 });
            await page.getByTestId('wallet-address-input').fill(Keypair.random().publicKey());
            await page.getByTestId('claim-confirm').dblclick();
            await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: 120_000 });
            await expectClean(theirs, first, 'on the receipt');
            await reloadClaim(page);
            await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: 60_000 });
            await expectClean(theirs, first, 'on the receipt after a reload');
          });
        }
      } finally {
        resetClock(rig);
      }
    });
  });
});

test.describe('with usernames switched off and gifts to a wallet on', () => {
  test.beforeAll(async () => {
    rig = loadRig();
    test.skip(rig.mode !== 'sim', 'the personas use the dev wallet (sim mode only)');
    const on = await switches(rig);
    test.skip(!on.boundGifts || on.verifiedNames, 'this part needs a rig started with RIG_BOUND_GIFTS=1 and without RIG_VERIFIED_NAMES');
  });

  test('No username control is on any page, the server takes none, and a gift to an address works as before', async ({ browser }) => {
    test.setTimeout(8 * 60_000);
    const maya = await open(browser, MAYA_NAME, MAYA.keys);
    const jules = await open(browser, SENDER_NAME);
    const { page } = jules;
    await page.goto('/create');
    await expectSignedIn(page, jules.keys, '');
    const api = await StudioApi.signIn(rig, jules.keys);
    const note = words('To an address, as before,');
    const noUsername = async () => {
      for (const id of ['gift-use-username', 'gift-username', 'gift-lookup', 'name-confirmation']) await expect(page.getByTestId(id)).toHaveCount(0);
      // Without the style sheets, which the dev server writes into the page: their comments name the parts they are for.
      const whole = (await wholePage(page)).replace(/<style[\s\S]*?<\/style>/g, '');
      expect(whole.toLowerCase().includes('username'), 'the word itself is nowhere on the page').toBe(false);
    };

    await test.step('Settings and Contacts have no username of their own', async () => {
      await page.goto('/settings');
      await expect(page.getByTestId('settings-unclaimed')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('name-panel')).toHaveCount(0);
      await page.goto('/contacts');
      await expect(page.getByRole('heading', { name: 'No contacts yet' })).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('contact-add-by-name')).toHaveCount(0);
    });

    const gift: SentGift = { projectId: '', link: '', locator: '', note };
    await test.step('the front page offers the address alone, and the gift goes out as before', async () => {
      await writeWalletGift(page, { wallet: MAYA.keys.publicKey(), recipientName: MAYA_NAME, note });
      await noUsername();
      await page.getByTestId('gift-send').click();
      await expect(page.getByTestId('bound-confirm-wallet')).toHaveText(MAYA.keys.publicKey());
      await noUsername();
      await pressToCreate(page, () => page.getByTestId('bound-confirm-send').dblclick());
      Object.assign(gift, await invitationLink(page));
      gift.projectId = (await api.projects())[0].id;
      expect(count(jules, 'POST', '/api/names/lookup')).toBe(0);
    });

    await test.step('Studio\'s Add recipients offers the address alone, and adds it', async () => {
      const id = await createStandardInWizard(page, { name: `By address only ${RUN}`, budgetXlm: 3 });
      await page.getByTestId('recipients-mode-wallet').click();
      await expect(page.getByTestId('wallet-recipient-address')).toBeVisible();
      await noUsername();
      await addWalletRecipient(page, rig, { wallet: ARI.keys.publicKey(), typedName: ARI_NAME });
      await expect(page.getByTestId('recipient-row')).toHaveCount(1);
      await noUsername();
      const refused = await api.raw('POST', '/api/recipients', {
        projectId: id, name: MAYA_NAME, amount: '3', wallet: MAYA.keys.publicKey(), network: rig.networkPassphrase, username: MAYA.username,
      });
      expect([refused.status, refused.body.error], 'asked directly, the server binds no username').toEqual([403, 'usernames_disabled']);
      expect(await rowsOf(api, id)).toHaveLength(1);
    });

    await test.step('Maya collects, and the ledger holds one deposit and one payout', async () => {
      const distribution = await distributionOf(api, gift.projectId);
      const hash = await collect(maya, gift);
      expect((await giftsPaidTo(MAYA.keys.publicKey(), distribution)).map((p) => [p.amount, p.hash])).toEqual([[xlm(3), hash]]);
      expect(await depositsFrom(jules.keys, distribution)).toEqual([xlm(3)]);
      expect((await rowsOf(api, gift.projectId)).map((r) => r.metadata?.bound?.username)).toEqual([undefined]);
    });
  });
});
