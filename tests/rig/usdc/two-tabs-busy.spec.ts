import { expect, test, type Browser } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { payOut } from './support/busy';
import { fixed7, openBooks, operationsSentBy, resetPathRequests, submissionCounts } from './support/fixture';
import { collect } from './support/guests';
import { activate, anotherTab, approve, askConversion, askPayment, card, comeBack, convert, converted, decline, finish, finishedHere, funded, getQuote, onlyFundedIsSaid, open, pay, payButton, prompt, refusal, start, walletAsks, type Case } from './support/kit';
import { expectComplete, expectFacts, expectSheet, fundedFromUsdc, fundedInXlm } from './support/money';
import { roomForReads } from './support/pace';

/**
 * The same two-tab journey twice on one copy: first by an organizer whose browser and account are new, on a copy
 * nobody has used, and then in a browser session and with an account that have already run events with payouts, a
 * refund and a finished conversion, while NovaGift's shared account has just paid out 250 gifts. Compared are the
 * wallet windows each tab showed, what the second tab was told, the final state of the funding, and the receipts on
 * the ledger. The two have to be the same.
 */

/** Everything of the journey that must not depend on what happened before it. No hash, no account, no time. */
interface Outcome {
  walletWindows: { [tab: string]: string[] };
  told: string[];
  funding: { [field: string]: unknown };
  screen: string[];
  receipts: Array<{ type: string; successful: boolean; xlm: string; usdc: string | null; feeStroops: string; memo: string }>;
}

async function twoTabs(browser: Browser, c: Case): Promise<Outcome> {
  const [a] = c.windows;
  const told: string[] = [];
  await getQuote(a.page);
  await askConversion(a.page);
  const b = await open(browser, c, 'tab');
  const askAgain = (page: typeof a.page) => page.getByTestId('usdc-ask-again').click();
  await expect(b.page.getByTestId('usdc-checking')).toBeVisible({ timeout: 30_000 });
  await askAgain(b.page);
  await expect(refusal(b.page)).toBeVisible({ timeout: 15_000 });
  told.push((await refusal(b.page).getAttribute('data-code'))!);
  await decline(a.page);
  await finishedHere(a.page);
  await askAgain(b.page);
  await expect(refusal(b.page)).toHaveAttribute('data-code', 'conversion_pending', { timeout: 15_000 });
  told.push((await refusal(b.page).getAttribute('data-code'))!);
  await askAgain(a.page);
  await walletAsks(a.page, 'conversion');
  await approve(a.page);
  await expect(converted(a.page)).toBeVisible({ timeout: 60_000 });
  await expect(converted(b.page)).toBeVisible({ timeout: 30_000 });
  await askPayment(b.page);
  await payButton(a.page).click();
  await expect(a.page.getByTestId('funding-error')).toContainText('in progress in another tab or window of this browser', { timeout: 30_000 });
  told.push((await a.page.getByTestId('funding-error').innerText()).trim());
  await expect(prompt(a.page)).toHaveCount(0);
  await approve(b.page);
  await funded(b.page);
  await onlyFundedIsSaid([a, b]);
  await c.record.words('The first tab in the end', card(a.page));
  await c.record.words('The second tab in the end', card(b.page));

  await expectFacts(c, fundedFromUsdc(c, { asked: { conversions: 2 } }), 'one conversion, one payment');
  await expectComplete(c);
  await expectSheet(c, { funded: 6, available: 6 });
  const { fundedAtomic, shortfallAtomic, reservedAtomic, excessAtomic, deposits, conversion } = await c.api.funding(c.projectId);
  const sent = (await operationsSentBy(c.rig, c.who.host.publicKey())).filter((op) => op.ledger > c.books.opening.ledger);
  return {
    walletWindows: { first: a.wire.asked, second: b.wire.asked },
    told,
    funding: { fundedAtomic, shortfallAtomic, reservedAtomic, excessAtomic, deposits: deposits.map((d) => d.amountAtomic), conversionInTheWay: conversion?.attempt ?? null },
    screen: await Promise.all([a, b].map(async (w) => (await w.page.getByTestId('funding-status').innerText()).trim())),
    receipts: sent.map((op) => ({ type: op.type, successful: op.successful, xlm: fixed7(op.amount), usdc: op.sourceAmount === null ? null : fixed7(op.sourceAmount), feeStroops: String(op.feeCharged), memo: op.memoType })),
  };
}

/** The next event of the same organizer in the same browser session: a new tab of it, with its own books. */
async function nextEvent(c: Case, name: string, gifts: 2 | 3): Promise<Case> {
  await roomForReads(45);
  const event = await c.api.createEvent('Garden Day', gifts);
  await resetPathRequests(c.rig);
  const window = await anotherTab(c.windows[0], c.rig);
  const next: Case = {
    ...c, event, projectId: event.projectId, gifts, dueXlm: gifts * c.giftXlm, books: await openBooks(c.rig, c.api, c.who, event.projectId),
    guestWallets: Array.from({ length: gifts }, () => Keypair.random().publicKey()), handedBefore: await submissionCounts(c.rig), windows: [window], page: window.page,
  };
  await window.page.goto(`/studio/projects/${event.projectId}`);
  await expect(window.page.getByTestId('funding-amount-due')).toHaveText(`${next.dueXlm} XLM`, { timeout: 30_000 });
  c.record.note(`${name}: ${next.dueXlm} XLM`);
  return next;
}

test('two tabs, one conversion: on a fresh copy with a new organizer, and in a session and an account that ran events with payouts, a refund and a finished conversion: the same wallet windows, the same funding, the same receipts', async ({ browser }) => {
  test.setTimeout(20 * 60_000);
  const fresh = await start(browser, 'two-tabs-fresh', 2);
  let onFresh: Outcome;
  try {
    onFresh = await fresh.record.step('on the fresh copy', () => twoTabs(browser, fresh));
  } finally {
    await finish(fresh);
  }

  const c = await start(browser, 'two-tabs-busy', 3, { reads: 70 });
  try {
    await c.record.step('a first event: funded from USDC, two guests paid, ended, 3 XLM taken back', async () => {
      await convert(c.page);
      await pay(c.page);
      await activate(c.page);
      for (const guest of [0, 1]) await collect(browser, c, guest);
      await comeBack(c, c.windows[0]);
      await c.page.getByTestId('end-event').click();
      await c.page.getByTestId('end-event-confirm').click();
      await expect(c.page.getByTestId('refund-unspent')).toHaveText('Take back 3 XLM', { timeout: 30_000 });
      await c.page.getByTestId('refund-unspent').click();
      await c.page.getByTestId('refund-confirm').click();
      await expect.poll(async () => (await c.api.payouts(c.projectId)).filter((p) => p.kind === 'REFUND' && p.status === 'confirmed').length, { timeout: 60_000 }).toBe(1);
      await expectComplete(c);
      await expectSheet(c, { funded: 9, paid: 6, refunded: 3 });
    });
    const second = await nextEvent(c, 'a second event, in plain XLM', 2);
    await c.record.step('a second event: funded in XLM, every guest paid', async () => {
      await pay(second.page);
      await expectFacts(second, fundedInXlm(second), 'the second event');
      await activate(second.page);
      for (const guest of [0, 1]) await collect(browser, second, guest);
      await expectSheet(second, { funded: 6, paid: 6 });
    });
    const evening = await c.record.step('another organizer\'s evening: 250 payouts of the shared account', () => payOut(c.rig));
    c.record.note(`${evening.payouts} payouts in ${evening.seconds} s`);

    const third = await nextEvent(c, 'a third event, with the two tabs', 2);
    const onBusy = await c.record.step('the two tabs again', () => twoTabs(browser, third));
    expect(onBusy, 'nothing of it depends on what the session and the account did before').toEqual(onFresh);
    expect(onFresh.walletWindows).toEqual({ first: ['conversion', 'conversion'], second: ['payment'] });
    c.record.note(`the same both times: ${JSON.stringify(onBusy)}`);
    for (const w of [...second.windows, ...third.windows]) expect(w.outside).toEqual([]);
  } finally {
    await finish(c);
  }
});
