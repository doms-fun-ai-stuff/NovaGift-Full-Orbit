import { expect, test } from '@playwright/test';
import { STROOPS } from './support/fixture';
import { approve, askConversion, askPayment, card, convert, converted, finish, funded, getQuote, open, pay, payButton, prompt, refusal, start, theOneAsking, type Case } from './support/kit';
import { PLAIN_XLM_REQUESTS, changesAsked, conversionRequests, convertedOnly, expectComplete, expectFacts, expectSheet, fundedFromUsdc, fundedInXlm, nothing } from './support/money';
import { fundingFromUsdcIs, restartRig } from './support/restart';
import { localRig } from './support/local';

/**
 * What outlives the server's processes, and what switching the feature off changes (V7 after a restart; F10).
 *
 * The rig starts with funding from USDC on. The first test restarts it as it is; the second restarts it with the
 * feature off, and everything after that runs with it off. A test that finds the rig the other way round restarts
 * it for itself, so none depends on the one before it having passed. A restart is rig:down and rig:up, never
 * rig:reset: the database, the ledger and the session key stay, and what a process only remembered is gone.
 */

async function needFeature(state: 'on' | 'off'): Promise<void> {
  if ((await fundingFromUsdcIs(localRig())) !== (state === 'on')) await restartRig(state);
}

async function nobodyElseGetsOne(c: Case, unresolved: 'conversion' | 'payment', conversionId?: string): Promise<void> {
  const answers = await c.api.anotherDevice(c.projectId, BigInt(c.dueXlm) * STROOPS, c.who.issuer, conversionId);
  expect(answers.map((a) => a.gotTransaction), 'no transaction for another device').toEqual(answers.map(() => false));
  expect(answers[0].error).toBe('funding_in_progress');
  expect(answers[1].error).toBe(unresolved === 'conversion' ? 'conversion_pending' : 'funding_in_progress');
}

test('V7 after a restart: a conversion (9 XLM) and a payment (6 XLM) wait for their approvals while the server restarts; still nobody else gets one, and each event is funded once', async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  await needFeature('on');
  const usdc = await start(browser, 'restart-conversion-open', 3, { acrossRestart: true });
  const plain = await start(browser, 'restart-payment-open', 2, { acrossRestart: true });
  try {
    await getQuote(usdc.page);
    await askConversion(usdc.page);
    // Last before the restart: a payment lives 120 seconds, and the restart takes a good part of them.
    await askPayment(plain.page);
    const { seconds } = await restartRig('on');
    plain.record.note(`the restart took ${seconds} s`);
    for (const c of [plain, usdc]) await expect(prompt(c.page), 'the page and its wallet stayed open').toBeVisible();

    await nobodyElseGetsOne(plain, 'payment');
    await approve(plain.page);
    await funded(plain.page);
    // The price requests are counted for the whole ledger: the one there is belongs to the other event.
    await expectFacts(plain, fundedInXlm(plain, { priceRequests: 1 }), 'the payment the server had reserved before it restarted, once');

    await nobodyElseGetsOne(usdc, 'conversion', (await usdc.windows[0].wire.releases())[0].conversionId!);
    await approve(usdc.page);
    await expect(converted(usdc.page)).toBeVisible({ timeout: 60_000 });
    await pay(usdc.page);
    await expectFacts(usdc, { ...fundedFromUsdc(usdc), event: { ...fundedFromUsdc(usdc).event, gained: '15.0000000' } }, '9 XLM once; the funding account also holds the other event\'s 6');
    await expectComplete(usdc);
    await expectSheet(usdc, { funded: 9, available: 9 });
    await expectSheet(plain, { funded: 6, available: 6 });
  } finally {
    await finish(usdc);
    await finish(plain);
  }
});

test('switched off between the approvals: a conversion whose wallet is still open is not sent, and an event already converted is still funded, once', async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  await needFeature('on');
  const between = await start(browser, 'switched-off-between', 2);
  let waiting: Case | null = null;
  try {
    await convert(between.page);
    await between.page.getByTestId('usdc-finish-later').click();
    await expect(between.page.getByTestId('usdc-resume')).toBeVisible();
    await expectFacts(between, convertedOnly(between), 'converted, not funded');

    waiting = await start(browser, 'switched-off-wallet-open', 3, { acrossRestart: true });
    await getQuote(waiting.page);
    await askConversion(waiting.page);
    const { seconds } = await restartRig('off');
    waiting.record.note(`the restart took ${seconds} s`);

    await approve(waiting.page);
    await expect(refusal(waiting.page)).toHaveAttribute('data-code', 'conversion_disabled', { timeout: 30_000 });
    await expect(refusal(waiting.page)).toContainText('was not sent to Stellar');
    await waiting.page.waitForTimeout(2_500);
    await expectFacts(waiting, nothing({ released: { conversions: 1 }, asked: { conversions: 1 }, priceRequests: 1 }), 'signed after the switch, and not sent');

    // On another device, with the feature off: no USDC is offered, and the XLM that was converted still funds the event.
    const back = await open(browser, between, 'device');
    await expect(payButton(back.page)).toHaveText('Resume funding', { timeout: 30_000 });
    await expect(back.page.getByRole('radio'), 'no choice of USDC').toHaveCount(0);
    await pay(back.page);
    // The one price request counted now is the other event's: its organizer's fixture had set the counter back to none.
    await expectFacts(between, fundedFromUsdc(between), 'the deposit still goes through, once');
    await expectComplete(between);
    expect((await between.api.funding(between.projectId)).conversion ?? null, 'and nothing of USDC is left to say').toBeNull();
    await expectSheet(between, { funded: 6, available: 6 });
  } finally {
    await finish(between);
    if (waiting) await finish(waiting);
  }
});

for (const gifts of [2, 3] as const) {
  test(`V2 at ${gifts * 3} XLM, funding from USDC switched off: nothing about USDC on the page or in the answers, and the very requests it makes with it on`, async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    await needFeature('off');
    const c = await start(browser, `v2-off-${gifts * 3}-xlm`, gifts);
    try {
      await expect(c.page.getByRole('radio'), 'no choice of what to pay from').toHaveCount(0);
      for (const absent of ['funding-source-usdc', 'funding-needed', 'funding-account', 'usdc-panel']) await expect(c.page.getByTestId(absent), absent).toHaveCount(0);
      await expect(card(c.page)).not.toContainText('USDC');
      expect('conversion' in (await c.api.funding(c.projectId))).toBe(false);
      const quote = await c.api.raw('POST', `/api/qr/projects/${c.projectId}/funding/conversions/quote`, { expectedDueAtomic: String(BigInt(c.dueXlm) * STROOPS), sourceAsset: { code: 'USDC', issuer: c.who.issuer } }, `journey-quote-${gifts}`);
      expect([quote.status, quote.body.error]).toEqual([403, 'conversion_disabled']);
      await pay(c.page);
      await expectFacts(c, fundedInXlm(c), 'reserved, asked for and paid once, as with the feature on');
      expect(changesAsked(c)).toEqual([...PLAIN_XLM_REQUESTS]);
      expect(conversionRequests(c)).toEqual([]);
      await expectSheet(c, { funded: c.dueXlm, available: c.dueXlm });
    } finally {
      await finish(c);
    }
  });
}

for (const [gifts, how] of [[2, 'device'], [3, 'tab']] as const) {
  test(`V7 at ${gifts * 3} XLM, funding from USDC switched off, plain XLM in two windows (${how === 'tab' ? 'two tabs' : 'two devices'}) at the same moment`, async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    await needFeature('off');
    const c = await start(browser, `v7-off-${gifts * 3}-${how}`, gifts);
    try {
      const both = [c.windows[0], await open(browser, c, how)];
      await Promise.all(both.map((w) => w.page.getByTestId('fund-with-wallet').dblclick()));
      const { asking } = await theOneAsking(both);
      const probe = (await c.api.anotherDevice(c.projectId, BigInt(c.dueXlm) * STROOPS, c.who.issuer)).map((a) => [a.error, a.gotTransaction]);
      expect(probe).toEqual([['funding_in_progress', false], ['conversion_disabled', false]]);
      await approve(asking.page);
      await funded(asking.page);
      await expectFacts(c, fundedInXlm(c), `${c.dueXlm} XLM once: the reservation holds with the feature off`);
      await expectSheet(c, { funded: c.dueXlm, available: c.dueXlm });
    } finally {
      await finish(c);
    }
  });
}
