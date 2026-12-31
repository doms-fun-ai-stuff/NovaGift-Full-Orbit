import { randomBytes } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { loadRig } from '../support/rig';
import { gotoClaim, reloadClaim } from '../support/rehearsal-kit';
import { claimGift, newSender, recipientBrowser, replyKeyFootprint, sendGift, shot, tokenOf, watchFor, watchThanks, type Sender } from './thanks-kit';

/**
 * The recipient screen against the answers contract revision 2 describes (sections 1, 2, 3 and 6),
 * in a real browser. The gift, the claim and the payment are the rig's own (sim); only the reply
 * key in the redeem answer and the two thank-you routes are answered here, at the browser's edge,
 * exactly as the contract words them. So this runs the same before and after the server part
 * lands, and proves the screen's side only: thanks-exchange.spec.ts proves the two together.
 *
 * The key made here is random, lives in this process, and is never printed.
 */

const THANKS = '**/api/thanks/gifts/*';
const REDEEM = '**/api/qr/passes/*/redeem';

interface Contract {
  /** Every thank-you request any tab of the context made: method, whether it carried exactly the key, whether its URL had a query. */
  calls: Array<{ method: string; authorised: boolean; query: boolean }>;
  /** The saved reply, as the server would hold it. */
  saved: { createdAt: string; text: string } | null;
  /** Set to make the next matching request go wrong in a chosen way. */
  next: Partial<Record<'GET' | 'POST', 'lost-after-saving' | 'lost' | '504' | '401' | 'hold'>>;
  release: () => void;
  /** True when anything the page printed or requested contained the key. */
  leaked: () => boolean;
  watch: (page: Page) => void;
}

/** Answers the redeem route's extra field and the two thank-you routes the way the contract says the server will. */
async function contractServer(context: BrowserContext): Promise<Contract> {
  const key = randomBytes(32).toString('hex');
  let leaked = false;
  let release = () => {};
  let gate = new Promise<void>((done) => (release = done));
  const contract: Contract = {
    calls: [],
    saved: null,
    next: {},
    release: () => {
      release();
      gate = new Promise<void>((done) => (release = done));
    },
    leaked: () => leaked,
    watch: (page) => {
      page.on('console', (message) => {
        if (message.text().includes(key)) leaked = true;
      });
      page.on('request', (request) => {
        if (request.url().includes(key) || (request.postData() ?? '').includes(key)) leaked = true;
      });
      page.on('framenavigated', (frame) => {
        if (frame.url().includes(key)) leaked = true;
      });
    },
  };
  await context.route(REDEEM, async (route) => {
    const answer = await route.fetch();
    if (answer.status() !== 200) return route.fulfill({ response: answer });
    // Section 1: one more field on the existing success body.
    await route.fulfill({ response: answer, json: { ...((await answer.json()) as object), replyKey: key } });
  });
  await context.route(THANKS, async (route) => {
    const request = route.request();
    const method = request.method() as 'GET' | 'POST';
    const authorised = request.headers().authorization === `GiftReply ${key}`;
    contract.calls.push({ method, authorised, query: new URL(request.url()).search !== '' });
    const json = (status: number, body: object) => route.fulfill({ status, contentType: 'application/json', headers: { 'cache-control': 'private, no-store' }, body: JSON.stringify(body) });
    const how = contract.next[method];
    delete contract.next[method];
    if (how === '401' || !authorised) return json(401, { error: 'invalid_credential' });
    if (how === 'lost') return route.abort('connectionfailed');
    if (how === '504') return json(504, {});
    const reply = () => (contract.saved ? { createdAt: contract.saved.createdAt } : null);
    if (method === 'GET') return json(200, { senderName: 'Jules', reply: reply() });
    const text = (JSON.parse(request.postData() ?? '{}') as { text?: string }).text ?? '';
    const created = contract.saved === null;
    if (created) contract.saved = { createdAt: new Date().toISOString(), text };
    if (how === 'lost-after-saving') return route.abort('connectionreset');
    if (how === 'hold') await gate;
    return json(200, { senderName: 'Jules', reply: reply(), created });
  });
  return contract;
}

async function writeOwn(page: Page, text: string) {
  await page.getByTestId('thanks-open').click();
  await page.getByRole('button', { name: 'Write my own' }).click();
  await page.getByTestId('thanks-note').fill(text);
}

test.describe('Thank-you: the recipient screen against the revision 2 contract (answers mocked at the browser)', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(() => loadRig().mode !== 'sim', 'simulation only');
  let sender: Sender;

  test.beforeAll(async ({ browser }) => {
    sender = await newSender(browser, loadRig());
  });
  test.afterAll(async () => {
    await sender?.context.close();
  });

  test('the key from the redeem answer: where it is kept, how it travels, what a reload and a second browser show', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const token = tokenOf(gift.link);
    const phone = await recipientBrowser(browser, rig);
    const contract = await contractServer(phone.context);
    const page = phone.page;
    contract.watch(page);
    await claimGift(page, gift);

    await test.step('kept in localStorage under a digest name; not in the address, sessionStorage, or beside the link\'s token', async () => {
      await expect(page.getByTestId('thanks-open')).toBeVisible();
      const footprint = await replyKeyFootprint(page, token);
      expect(footprint).toEqual({ keyNames: ['ng.reply.<digest>'], keyInSessionStorage: false, keyInAddress: false, credentialStored: false });
      const names = await page.evaluate(() => Object.keys(localStorage).filter((name) => name.startsWith('ng.reply.')));
      expect(names.every((name) => !name.includes(token))).toBe(true);
      expect(contract.calls).toEqual([{ method: 'GET', authorised: true, query: false }]);
    });

    await test.step('Send: the typed words are shown, from memory; one POST, authorised by the key in the header', async () => {
      await writeOwn(page, 'Thank you, Jules 💙\nSee you Sunday');
      await page.getByTestId('thanks-send').click();
      await expect(page.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
      await expect(page.getByTestId('thanks-sent-text')).toHaveText('Thank you, Jules 💙\nSee you Sunday');
      expect(contract.saved?.text).toBe('Thank you, Jules 💙\nSee you Sunday');
      expect(contract.calls.filter((c) => c.method === 'POST')).toEqual([{ method: 'POST', authorised: true, query: false }]);
      await shot(page, 'k1-sent-from-memory');
    });

    await test.step('reload: "Thank-you sent" and the date, no words anywhere on the page or in storage', async () => {
      await reloadClaim(page);
      await expect(page.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
      await expect(page.getByTestId('thanks-sent').locator('time')).toHaveAttribute('datetime', contract.saved!.createdAt);
      await expect(page.getByTestId('thanks-sent-text')).toHaveCount(0);
      expect((await page.locator('body').innerText()).includes('See you Sunday')).toBe(false);
      const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
      expect(stored.includes('See you Sunday') || stored.includes(token)).toBe(false);
      await shot(page, 'k2-reloaded');
    });

    await test.step('a second browser with the same link: the receipt, and not one thank-you request', async () => {
      const elsewhere = await recipientBrowser(browser, rig, false);
      const calls = watchThanks(elsewhere.page);
      await gotoClaim(elsewhere.page, gift.link);
      await expect(elsewhere.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(elsewhere.page.getByTestId('thanks-received')).toHaveText('This gift was paid: 3 XLM');
      await elsewhere.page.waitForTimeout(2500);
      await expect(elsewhere.page.getByTestId('thanks-open')).toHaveCount(0);
      await expect(elsewhere.page.getByTestId('thanks-sent')).toHaveCount(0);
      // Queued item 6: it is told, in one sentence, where a thank-you can be sent from. Still no request.
      await expect(elsewhere.page.getByTestId('thanks-elsewhere')).toHaveText('A thank-you can only be sent from the browser that collected this gift.');
      expect(calls).toHaveLength(0);
      await elsewhere.context.close();
    });

    expect(contract.calls.every((c) => c.authorised && !c.query), 'every thank-you request carried the key in the header and nothing in the URL').toBe(true);
    expect(contract.leaked(), 'the key was never in a URL, a request body or the console').toBe(false);
    await phone.context.close();
  });

  test('401 for the key: it is removed, the offer goes, the receipt stays, and nothing is asked again', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const phone = await recipientBrowser(browser, rig);
    const contract = await contractServer(phone.context);
    const page = phone.page;
    await claimGift(page, gift);
    await writeOwn(page, 'Too late for this key');
    contract.next.POST = '401';
    await page.getByTestId('thanks-send').click();
    await expect(page.getByTestId('thanks-closed')).toHaveText('A thank-you can no longer be sent for this gift.');
    await expect(page.getByTestId('thanks-sent')).toHaveCount(0);
    await expect(page.getByTestId('thanks-open')).toHaveCount(0);
    await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    expect((await replyKeyFootprint(page, tokenOf(gift.link))).keyNames, 'the refused key is gone from this browser').toEqual([]);
    expect(contract.saved).toBeNull();
    const asked = contract.calls.length;
    await reloadClaim(page);
    await expect(page.getByTestId('thanks-received')).toHaveText('This gift was paid: 3 XLM');
    await page.waitForTimeout(2000);
    await expect(page.getByTestId('thanks-open')).toHaveCount(0);
    // This browser did collect the gift (its key was refused): it is not sent to look for another browser.
    await expect(page.getByTestId('thanks-elsewhere')).toHaveCount(0);
    expect(contract.calls.length, 'no key, no request, after the reload too').toBe(asked);
    await phone.context.close();
  });

  test('Send with no answer: saved after all is found by the check and never called "not sent"; not saved keeps the note; no connection says only "could not confirm"', async ({ browser }) => {
    const rig = loadRig();

    // Rewritten for review T1: a saved note found by the check after a lost answer is not attributed to this tab.
    // The page says a thank-you is saved and when, and that it cannot tell whose words they are; it shows no words.
    await test.step('the answer is lost after the server saved the note: "Thank-you sent" and the date, no words claimed, and no message in between', async () => {
      const gift = await sendGift(sender, rig);
      const phone = await recipientBrowser(browser, rig);
      const contract = await contractServer(phone.context);
      await claimGift(phone.page, gift);
      await writeOwn(phone.page, 'Saved, though the answer was lost');
      const problem = await watchFor(phone.page, 'thanks-problem');
      await problem.arm();
      contract.next.POST = 'lost-after-saving';
      await phone.page.getByTestId('thanks-send').click();
      await expect(phone.page.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
      await expect(phone.page.getByTestId('thanks-sent-unknown')).toHaveText('A thank-you is saved for this gift. This page cannot tell whether its words are the ones written here.');
      await expect(phone.page.getByTestId('thanks-sent-text')).toHaveCount(0);
      await expect(phone.page.getByTestId('thanks-sent').locator('time')).toHaveAttribute('datetime', contract.saved!.createdAt);
      expect((await phone.page.locator('body').innerText()).includes('Saved, though the answer was lost'), 'the words are not shown as the ones that were sent').toBe(false);
      expect(await problem.seen(), 'nothing was said before the check').toBe(0);
      expect(contract.calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET']);
      await phone.context.close();
    });

    // Rewritten for review T1: an ambiguous write stays uncertain. "Not saved when this page checked" is not "not sent".
    await test.step('a gateway error with nothing saved at the check: says it could not confirm (it may still be saved), keeps the note, and Try again sends it once', async () => {
      const gift = await sendGift(sender, rig);
      const phone = await recipientBrowser(browser, rig);
      const contract = await contractServer(phone.context);
      await claimGift(phone.page, gift);
      await writeOwn(phone.page, 'Second time lucky');
      contract.next.POST = '504'; // answered by a gateway before the server saved anything
      await phone.page.getByTestId('thanks-send').click();
      await expect(phone.page.getByTestId('thanks-problem')).toHaveText('We could not confirm whether your thank-you was sent. It had not been saved when this page checked, but it may still be. Your note is still here: try again in a moment.');
      await expect(phone.page.getByTestId('thanks-send')).toHaveText('Try again');
      await expect(phone.page.getByTestId('thanks-note')).toHaveValue('Second time lucky');
      await expect(phone.page.getByTestId('thanks-sent')).toHaveCount(0);
      expect(contract.calls.map((c) => c.method), 'the send was checked with a read before anything was said').toEqual(['GET', 'POST', 'GET']);
      await phone.page.getByTestId('thanks-send').click();
      await expect(phone.page.getByTestId('thanks-sent-text')).toHaveText('Second time lucky');
      expect(contract.calls.filter((c) => c.method === 'POST')).toHaveLength(2);
      expect(contract.saved?.text).toBe('Second time lucky');
      await phone.context.close();
    });

    await test.step('no connection at all: "could not confirm", Try again; back online it reads first and then sends once', async () => {
      const gift = await sendGift(sender, rig);
      const phone = await recipientBrowser(browser, rig);
      const contract = await contractServer(phone.context);
      await claimGift(phone.page, gift);
      await writeOwn(phone.page, 'Written in a tunnel');
      contract.next.POST = 'lost';
      contract.next.GET = 'lost';
      await phone.page.getByTestId('thanks-send').click();
      await expect(phone.page.getByTestId('thanks-problem')).toHaveText('We could not confirm whether your thank-you was sent. Your note is still here: try again in a moment.');
      await expect(phone.page.getByTestId('thanks-send')).toHaveText('Try again');
      await expect(phone.page.getByTestId('thanks-note')).toHaveValue('Written in a tunnel');
      await expect(phone.page.getByTestId('thanks-sent')).toHaveCount(0);
      await shot(phone.page, 'k3-could-not-confirm');
      await phone.page.getByTestId('thanks-send').click();
      await expect(phone.page.getByTestId('thanks-sent-text')).toHaveText('Written in a tunnel');
      expect(contract.calls.map((c) => c.method)).toEqual(['GET', 'POST', 'GET', 'GET', 'POST']);
      expect(contract.saved?.text).toBe('Written in a tunnel');
      await phone.context.close();
    });
  });

  test('a tab closed mid-send: the note was saved; a tab still writing is answered "already sent" when it sends; a tab opened later shows "sent" and the date', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const phone = await recipientBrowser(browser, rig);
    const contract = await contractServer(phone.context);
    const first = phone.page;
    await claimGift(first, gift);
    const second = await phone.context.newPage();
    await gotoClaim(second, gift.link);
    await writeOwn(second, 'Still being written in the second tab');
    await writeOwn(first, 'Sent from the first tab');

    // The first tab's answer never arrives: the tab is closed while it is "Sending…". The server has the note.
    contract.next.POST = 'hold';
    await first.getByTestId('thanks-send').click();
    await expect(first.getByTestId('thanks-send')).toHaveText('Sending…');
    await expect.poll(() => contract.saved?.text).toBe('Sent from the first tab');
    await first.close();
    contract.release();

    // The second tab was told nothing (the first tab never got its answer): pressing Send there is answered "already existed".
    await second.getByTestId('thanks-send').click();
    await expect(second.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
    await expect(second.getByTestId('thanks-sent-text')).toHaveCount(0);
    await expect(second.getByTestId('thanks-sent-earlier')).toHaveText('A thank-you had already been saved for this gift, so this send stored nothing.');

    // A third tab, opened later and still on the offer when the storage of this browser says "sent", follows without a press.
    const third = await phone.context.newPage();
    await gotoClaim(third, gift.link);
    await expect(third.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
    await expect(third.getByTestId('thanks-sent').locator('time')).toHaveAttribute('datetime', contract.saved!.createdAt);
    await expect(third.getByTestId('thanks-sent-text')).toHaveCount(0);
    await expect(third.getByTestId('thanks-open')).toHaveCount(0);
    expect(contract.saved?.text).toBe('Sent from the first tab');
    expect(contract.calls.every((c) => c.authorised && !c.query)).toBe(true);
    await phone.context.close();
  });

  test('two tabs, the first sends normally: a tab showing only the offer follows at once; a tab still writing keeps its card and is told when it sends', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const phone = await recipientBrowser(browser, rig);
    const contract = await contractServer(phone.context);
    const first = phone.page;
    await claimGift(first, gift);
    const second = await phone.context.newPage();
    await gotoClaim(second, gift.link);
    await writeOwn(second, 'Half-written in the second tab');
    const idle = await phone.context.newPage();
    await gotoClaim(idle, gift.link);
    await expect(idle.getByTestId('thanks-open')).toBeVisible();
    await writeOwn(first, 'From the first tab');
    await first.getByTestId('thanks-send').click();
    await expect(first.getByTestId('thanks-sent-text')).toHaveText('From the first tab');
    // The tab that was only showing the offer: "sent" and the date, without a press, and nothing about a note of its own.
    await expect(idle.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
    await expect(idle.getByTestId('thanks-sent-earlier')).toHaveCount(0);
    await expect(idle.getByTestId('thanks-sent-text')).toHaveCount(0);
    await expect(idle.getByTestId('thanks-open')).toHaveCount(0);
    // The tab still writing: its card is not taken away; its own Send is answered "already existed".
    await expect(second.getByTestId('thanks-note')).toHaveValue('Half-written in the second tab');
    await second.getByTestId('thanks-send').click();
    await expect(second.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
    await expect(second.getByTestId('thanks-sent-earlier')).toHaveText('A thank-you had already been saved for this gift, so this send stored nothing.');
    await expect(second.getByTestId('thanks-sent-text')).toHaveCount(0);
    await expect(second.getByTestId('thanks-compose')).toHaveCount(0);
    expect(contract.saved?.text).toBe('From the first tab');
    expect(contract.calls.filter((c) => c.method === 'POST')).toHaveLength(2);
    // What the tabs share in storage is when, never what.
    const stored = await second.evaluate(() => JSON.stringify({ ...localStorage }));
    expect(stored.includes('From the first tab') || stored.includes('Half-written')).toBe(false);
    await phone.context.close();
  });

  test('two tabs: the one whose note was not stored is told so (created: false), and shows none of its own words as sent', async ({ browser }) => {
    const rig = loadRig();
    const gift = await sendGift(sender, rig);
    const phone = await recipientBrowser(browser, rig);
    const contract = await contractServer(phone.context);
    const first = phone.page;
    await claimGift(first, gift);
    const second = await phone.context.newPage();
    await gotoClaim(second, gift.link);
    await writeOwn(first, 'From the first tab');
    await writeOwn(second, 'From the second tab');

    // The first tab's note is stored, and its answer is still on the way when the second tab presses Send:
    // nothing in the browser says yet that a note exists, so the second tab's request really goes out.
    contract.next.POST = 'hold';
    await first.getByTestId('thanks-send').click();
    await expect.poll(() => contract.saved?.text).toBe('From the first tab');
    await second.getByTestId('thanks-send').click();
    await expect(second.getByTestId('thanks-sent')).toContainText('Thank-you sent to Jules');
    await expect(second.getByTestId('thanks-sent-earlier')).toHaveText('A thank-you had already been saved for this gift, so this send stored nothing.');
    await expect(second.getByTestId('thanks-sent-text')).toHaveCount(0);
    expect((await second.locator('body').innerText()).includes('From the second tab'), 'the unsent words are not shown as sent').toBe(false);
    await shot(second, 'k4-second-tab-created-false');

    contract.release();
    await expect(first.getByTestId('thanks-sent-text')).toHaveText('From the first tab');
    await expect(first.getByTestId('thanks-sent-earlier')).toHaveCount(0);
    expect(contract.saved?.text).toBe('From the first tab');
    expect(contract.calls.filter((c) => c.method === 'POST')).toHaveLength(2);
    await phone.context.close();
  });
});
