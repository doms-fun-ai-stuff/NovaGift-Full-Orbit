import { expect, test } from '@playwright/test';
import { StudioApi } from '../support/api';
import { balance, expectOnLedger, waitForTransaction, xlm } from '../support/ledger';
import { loadRig } from '../support/rig';
import { balanceOf, horizonRead } from '../support/rehearsal-kit';
import {
  GIFT_AMOUNT,
  GIFT_NOTE,
  SENDER_NAME,
  ThankYouNotBuilt,
  chooseDesign,
  confirmOnce,
  connectSender,
  creditsToMaya,
  cutId,
  mayaClaims,
  mayaFindsGift,
  mayaOpensGift,
  mayaReloadsReceipt,
  mayaReopensOriginalLink,
  mayaSendsThankYou,
  openMaya,
  openSender,
  previewAndGoBack,
  readGiftForm,
  readSenderStudio,
  senderReadsThankYou,
  writeGift,
} from '../support/personas';

/**
 * Proves the persona helpers (tests/rig/support/personas.ts) with steps 1 to 5 of the personal gift
 * exchange on the simulation: Jules connects and sends Maya a 3 XLM gift with a design and a note;
 * Maya, in her own browser, finds it through her email alone, sees that design and note, and is paid
 * once. The simulated ledger must hold exactly one 3 XLM credit to Maya's wallet. Steps 6 and 7 (the
 * thank-you) are placeholders and are shown as not built, never faked.
 *
 * What each person was shown goes into the report as annotations: names, states, amounts, public
 * keys and IDs cut to three characters. No link, token or mail body.
 */

/** Network fees the sender's one payment may cost on top of the gift. */
const MAX_FEES = 10_000n;

test('Persona smoke: Jules sends Maya 3 XLM with a design and a note; she finds it by email and is paid exactly once', async ({ browser }, testInfo) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'the personas use the dev wallet and the local mail inbox (sim mode only)');
  test.setTimeout(6 * 60_000);
  const run = Date.now().toString(36);
  const jules = await openSender(browser, rig);
  const maya = await openMaya(browser, rig, run);
  // The test's own view of the server, for its checks only. Maya is never given anything from it.
  const api = await StudioApi.signIn(rig, jules.keys);
  const note = (type: string, value: unknown) => testInfo.annotations.push({ type, description: typeof value === 'string' ? value : JSON.stringify(value) });
  const draftNote = 'Thanks for launch night.';
  let projectId = '';
  let distribution = '';
  let designName = '';

  try {
    await test.step('1. Jules connects his simulated wallet on /create (disconnects once, then reconnects on purpose)', async () => {
      note('1 sender: connecting', await connectSender(jules));
    });

    await test.step('2. Jules writes the gift, picks the design, previews it, goes back, edits the note, and confirms once', async () => {
      const before = (await balance(rig, jules.keys.publicKey()))!;
      await writeGift(jules.page, { amount: GIFT_AMOUNT, email: maya.email, senderName: SENDER_NAME, note: draftNote });
      const design = await chooseDesign(jules.page);
      designName = design.name;
      note('2 sender: design', design);
      note('2 sender: recipient preview, then back', await previewAndGoBack(jules.page, design));
      // Back on the form he improves the note; nothing else he typed may change.
      await jules.page.getByTestId('gift-note').fill(GIFT_NOTE);
      expect(await readGiftForm(jules.page)).toEqual({ amount: GIFT_AMOUNT, email: maya.email, senderName: SENDER_NAME, note: GIFT_NOTE });
      const sent = await confirmOnce(jules.page, maya.email);
      projectId = sent.projectId;
      note('2 sender: after pressing Send gift once', { ...sent, projectId: cutId(sent.projectId) });
      expect(sent.errorsShown).toEqual([]);
      expect(sent.sentPanel).toContain(design.name);

      // One project, one payment of exactly 3 XLM from Jules.
      const projects = (await api.projects()).filter((p) => p.name === `Gift for ${maya.email}`);
      expect(projects.map((p) => [p.id, p.kind])).toEqual([[projectId, 'STANDARD']]);
      const funding = await api.funding(projectId);
      expect(funding.deposits).toHaveLength(1);
      expect([funding.fundedAtomic, funding.excessAtomic]).toEqual([String(xlm(3)), '0']);
      const deposit = await waitForTransaction(rig, funding.deposits[0].txHash);
      expect([deposit.successful, deposit.source, deposit.operations[0].amount]).toEqual([true, jules.keys.publicKey(), xlm(3)]);
      distribution = deposit.operations[0].destination;
      const spent = before - (await balance(rig, jules.keys.publicKey()))!;
      expect(spent >= xlm(3) && spent <= xlm(3) + MAX_FEES, `Jules paid 3 XLM once (spent ${spent} stroops)`).toBe(true);
      note('2 sender: Studio, before the claim', await readSenderStudio(jules.page, projectId));
    });

    await test.step('3. Maya, in her own browser, finds the gift through her email alone', async () => {
      const stored = await maya.context.storageState();
      expect([stored.cookies.length, stored.origins.length], 'Maya\'s browser starts with nothing stored: no cookies, no site storage').toEqual([0, 0]);
      expect(await balanceOf(rig, maya.wallet.publicKey()), 'Maya\'s wallet has no account yet').toBeNull();
      note('3 maya: how she found the gift', await mayaFindsGift(maya, rig));
    });

    await test.step('4. Maya sees the exact design and the note', async () => {
      note('4 maya: the gift page before claiming', await mayaOpensGift(maya, { design: designName, note: GIFT_NOTE, senderName: SENDER_NAME, amountXlm: 3 }));
    });

    await test.step('5. Maya claims to her own fresh wallet, reaches the receipt, reloads, reopens the email link: paid exactly once', async () => {
      const claimed = await mayaClaims(maya);
      note('5 maya: receipt after claiming', claimed);
      note('5 maya: receipt after a reload', await mayaReloadsReceipt(maya, claimed));
      note('5 maya: the email link opened again', await mayaReopensOriginalLink(maya, rig, claimed));

      // The simulated ledger: exactly one credit to Maya's wallet, 3 XLM, the transaction her receipt names.
      await new Promise((done) => setTimeout(done, 3 * rig.reminderIntervalMs)); // the payout worker runs again; nothing more may arrive
      const credits = await creditsToMaya(rig, maya, distribution);
      expect(credits.map((c) => [c.type, c.amount, c.hash])).toEqual([['create_account', xlm(3), claimed.txHash]]);
      const history = await horizonRead<{ _embedded: { records: Array<{ hash: string }> } }>(rig, `/accounts/${maya.wallet.publicKey()}/transactions?limit=200`);
      expect(history?._embedded.records.map((r) => r.hash), 'the only transaction on Maya\'s account is that credit').toEqual([claimed.txHash]);
      expect(await balanceOf(rig, maya.wallet.publicKey())).toBe(xlm(3));
      await expectOnLedger(rig, claimed.txHash, { type: 'create_account', source: distribution, destination: maya.wallet.publicKey(), amount: xlm(3) });
      const payouts = await api.payouts(projectId);
      expect(payouts.map((p) => [p.kind, p.status, p.destination, p.amountAtomic, p.txHash])).toEqual([['GIFT', 'confirmed', maya.wallet.publicKey(), String(xlm(3)), claimed.txHash]]);
      note('5 ledger: credits to Maya\'s wallet', { wallet: maya.wallet.publicKey(), credits: credits.map((c) => ({ type: c.type, stroops: String(c.amount), hash: c.hash, ledger: c.ledger })), balanceStroops: String(xlm(3)) });

      await jules.page.reload();
      const studio = await readSenderStudio(jules.page, projectId, 1);
      note('5 sender: Studio, after the claim', studio);
      expect(studio.payouts).toEqual(['confirmed']);
    });

    await test.step('6 and 7. PLACEHOLDERS: the thank-you is not built, and nothing here pretends it is', async () => {
      await expect(mayaSendsThankYou(maya, 'Thank you, Jules!')).rejects.toBeInstanceOf(ThankYouNotBuilt);
      await expect(senderReadsThankYou(jules)).rejects.toBeInstanceOf(ThankYouNotBuilt);
      // What the build offers today at the two places a thank-you would attach.
      const mayaControls = await maya.page.locator('.nv-claim').getByRole('button').allInnerTexts();
      await jules.page.getByRole('button', { name: /^Notifications, / }).click();
      await expect(jules.page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
      const bell = {
        label: await jules.page.getByRole('button', { name: /^Notifications, / }).getAttribute('aria-label'),
        empty: await jules.page.getByText('No notifications yet').isVisible(),
      };
      await jules.page.keyboard.press('Escape');
      await jules.page.goto('/activity');
      const nothing = jules.page.getByText('No activity found');
      await expect(nothing.or(jules.page.locator('main table'))).toBeVisible();
      const senderActivity = (await nothing.isVisible()) ? 'No activity found (the gift Maya just claimed is not listed)' : `${await jules.page.locator('main tbody tr').count()} row(s)`;
      note('6-7 NOT RUN (placeholders): what exists today', { mayaReceiptButtons: mayaControls, senderBell: bell, senderActivity });
    });
  } finally {
    await maya.context.close();
    await jules.context.close();
  }
});
