import { expect, test } from '@playwright/test';
import { guest } from '../support/api';
import { pressToCreate } from '../support/creations';
import { balance, waitForTransaction, xlm } from '../support/ledger';
import { listMail, waitForOneMail } from '../support/mail';
import { loadRig } from '../support/rig';
import { gotoClaim } from '../support/rehearsal-kit';
import { Keypair } from '@stellar/stellar-sdk';
import { friendbot } from '../support/ledger';
import { fillGift, inbox, newSender, openFrontDoor, recipientBrowser, SENT_TIMEOUT, switchableSender, tokenOf, walletButton, type Sender } from './thanks-kit';

/**
 * The front door used the way people use it (sim): amount typos, a pasted address with stray
 * spaces, right-to-left and combining characters in the name and the note, 200% zoom and a
 * phone; an address with a stray dot, which the form now refuses by name as the server would
 * (was defect 7); and the expiry sentence under a sent gift (first-time-user D12, and the review
 * correction about gifts that are not collected). Runs on either server revision.
 */

const BAD_ADDRESS = 'Recipient email: this address cannot be used. Check it for a typo, such as a dot at the end or two dots together.';

const noSidewaysScroll = (page: import('@playwright/test').Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);

test.describe('Front door: typing mistakes and pasted text', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(() => loadRig().mode !== 'sim', 'simulation only');
  let sender: Sender;

  test.beforeAll(async ({ browser }) => {
    sender = await newSender(browser, loadRig());
  });
  test.afterAll(async () => {
    await sender?.context.close();
  });

  test('amount typos are refused on the form; a pasted padded address is trimmed; right-to-left words arrive intact; the screen, the API and the ledger agree', async ({ browser }) => {
    const rig = loadRig();
    const page = sender.page;
    await openFrontDoor(page);
    const alerts = page.locator('form [role="alert"]');

    await test.step('amounts a person might type by mistake: one plain message each, nothing sent', async () => {
      for (const typed of ['3,5', 'abc', '0', '-3', '0.5', '3.12345678', '1e3', '３', '3 000']) {
        await page.getByTestId('gift-amount').fill('');
        await page.getByTestId('gift-amount').focus();
        await page.keyboard.insertText(typed);
        await expect(alerts, `"${typed}" is refused`).toHaveText(['Enter an amount of at least 1 XLM, such as 5 or 2.5, with up to 7 decimals.']);
      }
      await page.getByTestId('gift-amount').fill('');
      await page.getByTestId('gift-amount').focus();
      await page.keyboard.insertText('  3 \n'); // pasted with spaces and a line break
      await expect(page.getByTestId('gift-amount')).toHaveValue('3');
      await expect(alerts).toHaveCount(0);
      expect(await sender.api.projects()).toHaveLength(0);
    });

    await test.step('addresses with an obvious mistake are refused when Send is pressed; no project is made', async () => {
      await fillGift(page, { amount: '3', email: '', senderName: 'Jules' });
      for (const typed of ['', 'friend@inbox', 'friend@@inbox.test', 'friend inbox.test', 'friend@inbox.test,other@inbox.test']) {
        await page.getByTestId('gift-email').fill(typed);
        await page.getByTestId('gift-send').click();
        // An empty field is asked for; a typed address that cannot be used is named as the field to correct.
        await expect(alerts, `"${typed}"`).toHaveText([typed === '' ? "Enter the recipient's email address." : BAD_ADDRESS]);
      }
      expect(await sender.api.projects()).toHaveLength(0);
    });

    const target = inbox('Padded.Friend');
    const name = 'نور الهدى — Zoe\u0308';
    const note = 'مبروك يا صديقي!\nSee you soon e\u0301';
    const before = await balance(rig, sender.key.publicKey());
    const since = new Date();

    await test.step('a pasted address with spaces and a line break, a right-to-left name and note: sent once for exactly 3 XLM', async () => {
      await fillGift(page, { amount: '3', email: '', senderName: name, note });
      await page.getByTestId('gift-email').focus();
      await page.keyboard.insertText(`  ${target} \n`);
      await expect(page.getByTestId('gift-email')).toHaveValue(target);
      await pressToCreate(page, () => page.getByTestId('gift-send').click());
      await expect(page.getByTestId('gift-sent')).toBeVisible({ timeout: SENT_TIMEOUT });
      await expect(page.getByTestId('gift-sent')).toContainText(`3 XLM in Signature Ivory is on its way to ${target}.`);
      const projectId = ((await page.getByTestId('gift-studio-link').getAttribute('href')) ?? '').split('/').pop()!;
      const funding = await sender.api.funding(projectId);
      expect([funding.fundedAtomic, funding.excessAtomic, funding.deposits.length]).toEqual([String(xlm(3)), '0', 1]);
      const deposit = await waitForTransaction(rig, funding.deposits[0].txHash);
      expect([deposit.successful, deposit.source, deposit.operations[0].amount]).toEqual([true, sender.key.publicKey(), xlm(3)]);
      const spent = before! - (await balance(rig, sender.key.publicKey()))!;
      expect(spent >= xlm(3) && spent <= xlm(3) + 10_000n, `the sender paid 3 XLM once (spent ${spent} stroops)`).toBe(true);
    });

    await test.step('the expiry line reads as one sentence and promises no automatic return', async () => {
      const line = page.getByText(/^The link expires/);
      await expect(line).toBeVisible();
      const said = (await line.innerText()).trim();
      expect(said.includes('..'), 'no doubled full stop after "p.m."').toBe(false);
      expect(said).toMatch(/\. If the gift is not collected by then, it does not come back to you by itself: you take it back in Studio\.$/);
      expect(/return(s|ed)? to (you|the sender)|refunded automatically/i.test(await page.getByTestId('gift-sent').innerText())).toBe(false);
    });

    await test.step('the email, the API and the recipient\'s screen carry the same name and note, code point for code point', async () => {
      const mail = await waitForOneMail(rig, { to: target.toLowerCase(), since });
      expect(mail.subject).toBe(`${name} sent you a gift`);
      const link = mail.links.find((l) => l.includes('/claim-pass/')) ?? '';
      const pass = await guest.pass(rig, tokenOf(link));
      expect([pass.body.senderName, pass.body.note, pass.body.amount]).toEqual([name, note, '3']);
      const phone = await recipientBrowser(browser, rig);
      await gotoClaim(phone.page, link);
      await expect(phone.page.getByText(`${name} sent you a gift.`)).toBeVisible();
      await expect(phone.page.getByTestId('claim-amount')).toHaveText(/^\s*3\s*XLM\s*$/);
      expect(await noSidewaysScroll(phone.page)).toBe(true);
      await phone.context.close();
    });

    await test.step('at 200% zoom and on a phone the form fits with the longest name and note', async () => {
      for (const size of [{ width: 640, height: 480 }, { width: 393, height: 727 }]) {
        await page.setViewportSize(size);
        await openFrontDoor(page);
        await fillGift(page, { amount: '3', email: 'someone@inbox.test', senderName: 'Maximiliana-Alexandrovna Wolfeschlegelsteinhausenbergerdorff', note: 'x'.repeat(280) });
        expect(await noSidewaysScroll(page), `no sideways scroll at ${size.width} px`).toBe(true);
        await expect(page.getByTestId('gift-send')).toBeVisible();
      }
      await page.setViewportSize({ width: 1440, height: 960 });
    });
  });

  const dotTypos = [
    ['ends in a dot (pasted from the end of a sentence)', '', '@inbox.test.'],
    ['has a double dot', '', '@inbox..test'],
    ['starts with a dot', '.', '@inbox.test'],
    ['has a dot just before the @', '', '.@inbox.test'],
  ] as const;
  for (const [what, head, tail] of dotTypos) {
    test(`an address that ${what} is caught on the form, before anything is created`, async () => {
      // Was defect 7 (src/lib/email.ts): the form accepted an address the server refuses; the sender landed on
      // "Some details are missing or invalid" with nothing to correct, and an empty project was left in Studio.
      const rig = loadRig();
      const page = sender.page;
      const typo = `${head}typo${Date.now().toString(36)}${tail}`;
      const before = (await sender.api.projects()).length;
      const balanceBefore = await balance(rig, sender.key.publicKey());
      await openFrontDoor(page);
      await fillGift(page, { amount: '3', email: typo, senderName: 'Jules' });
      await page.getByTestId('gift-send').click();
      await page.waitForTimeout(4000);
      const onForm = await page.locator('form [role="alert"]').allInnerTexts();
      const told = await page.getByTestId('gift-error').innerText({ timeout: 1000 }).catch(() => '');
      const made = (await sender.api.projects()).length - before;
      test.info().annotations.push({ type: 'what the sender was told', description: told || onForm.join(' ') });
      test.info().annotations.push({ type: 'projects left behind / XLM spent / emails sent', description: `${made} / ${balanceBefore! - (await balance(rig, sender.key.publicKey()))!} stroops / ${(await listMail(rig, { to: typo })).length}` });
      // Leave the screen as a person would, so the next gift starts clean.
      const startOver = page.getByTestId('gift-start-over');
      if (await startOver.isVisible()) {
        await startOver.click();
        await expect(page.getByTestId('gift-send')).toBeVisible();
        test.info().annotations.push({ type: 'after Start over: address still in the form / projects left', description: `${(await page.getByTestId('gift-email').inputValue()) === typo} / ${(await sender.api.projects()).length - before}` });
      }
      expect.soft(onForm, 'the form itself names the field and the likely typo').toEqual([BAD_ADDRESS]);
      expect.soft(made, 'no project was created for an address that cannot be used').toBe(0);
      expect.soft(told, 'the sender never reaches the server\'s refusal').toBe('');
      // Corrected in place, the same form sends: the refusal left nothing behind that blocks it.
      await expect(page.getByTestId('gift-send')).toBeEnabled();
    });
  }
});

/**
 * Queued item 2: after Disconnect on the front page the form still showed the recipient's address and the note
 * of the wallet that left, also after another wallet connected. What was typed while a wallet was connected
 * belongs to that wallet and goes with it; what a person typed before any wallet was connected is theirs and
 * stays when they connect.
 */
test.describe('Front door: what the form keeps when the wallet changes', () => {
  test.skip(() => loadRig().mode !== 'sim', 'simulation only');
  const typed = { amount: '7', email: inbox('left.behind'), senderName: 'Departed Sender', note: 'Words of the wallet that left.' };
  const values = (page: import('@playwright/test').Page) =>
    page.evaluate(() => Object.fromEntries(['gift-amount', 'gift-email', 'gift-sender-name', 'gift-note'].map((id) => [id, (document.querySelector(`[data-testid="${id}"]`) as HTMLInputElement | null)?.value ?? null])));
  const BLANK = { 'gift-amount': '5', 'gift-email': '', 'gift-sender-name': '', 'gift-note': '' };

  test('typed with a wallet connected: gone at Disconnect, in the form and the live preview, and not back for the next wallet', async ({ browser }) => {
    const rig = loadRig();
    const sender = await switchableSender(browser, rig);
    const other = Keypair.random();
    await friendbot(rig, other.publicKey());
    const page = sender.page;
    await openFrontDoor(page);
    await fillGift(page, typed);
    await walletButton(page, true).click();
    await expect(walletButton(page, false)).toBeVisible();
    expect(await values(page), 'the form is blank the moment the wallet has left').toEqual(BLANK);
    const body = await page.locator('body').innerText();
    for (const secret of [typed.email, typed.note, typed.senderName]) expect(body.includes(secret), 'nothing typed by the departed wallet is on the page').toBe(false);
    expect(await page.evaluate((note) => document.documentElement.innerHTML.includes(note), typed.note)).toBe(false);

    // Another person connects their own wallet in the same tab.
    await page.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), other.secret());
    await page.getByTestId('gift-connect').click();
    await expect(page.getByTestId('gift-send')).toBeVisible();
    expect(await values(page)).toEqual(BLANK);
    // And after a reload, and when the first wallet comes back: an unsent form was never stored.
    await page.reload();
    await expect(page.getByTestId('gift-send')).toBeVisible();
    expect(await values(page)).toEqual(BLANK);
    await sender.context.close();
  });

  test('typed before any wallet was connected: kept when the wallet connects, then cleared when that wallet leaves', async ({ browser }) => {
    const rig = loadRig();
    const started = Date.now();
    const sender = await switchableSender(browser, rig);
    const page = sender.page;
    await page.goto('/create');
    await expect(page.getByTestId('gift-send')).toBeVisible();
    await walletButton(page, true).click(); // a visitor with no wallet connected
    await expect(page.getByTestId('gift-connect')).toBeVisible();
    await fillGift(page, typed);
    await page.getByTestId('gift-connect').click();
    await expect(page.getByTestId('gift-send')).toBeVisible();
    expect(await values(page), 'what was typed before connecting is still there').toEqual({ 'gift-amount': typed.amount, 'gift-email': typed.email, 'gift-sender-name': typed.senderName, 'gift-note': typed.note });
    // Connecting is not sending. (Found here: the simulation's wallet connects within the press, the pressed button
    // became "Send gift" under it, and the gift was created, paid and emailed without anyone pressing Send.)
    await page.waitForTimeout(2500);
    await expect(page.getByTestId('gift-sent')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Create a gift' })).toBeVisible();
    expect(await sender.api.projects(), 'no gift was created by the press on Connect').toHaveLength(0);
    expect(await listMail(rig, { to: typed.email, since: new Date(started) }), 'and none was emailed').toHaveLength(0);
    // From here it is that wallet's gift: when the wallet leaves, it leaves with it.
    await walletButton(page, true).click();
    await expect(page.getByTestId('gift-connect')).toBeVisible();
    expect(await values(page)).toEqual(BLANK);
    await sender.context.close();
  });
});

