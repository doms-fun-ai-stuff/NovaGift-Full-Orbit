import { expect, test } from '@playwright/test';
import { submitDepositHash } from '../support/browser';
import { balance, xlm } from '../support/ledger';
import { ledgerWords } from '../support/rig';
import { FEE, noMarket, operationsSentBy, setMarket } from './support/fixture';
import { openExport } from './support/export';
import { collect } from './support/guests';
import { activate, approve, askConversion, askPayment, card, converted, finish, funded, getQuote, pay, pressForQuote, promptWords, refusal, start, transferByHandShown } from './support/kit';
import { PLAIN_XLM_REQUESTS, changesAsked, conversionRequests, convertedOnly, draftOf, expectComplete, expectFacts, expectSheet, facts, fundedFromUsdc, fundedInXlm, moneyCheck, nothing } from './support/money';

/**
 * V1 and V2 of the funding state table, each at 6 XLM (two guests) and at 9 XLM (three guests).
 *
 * V1: the organizer funds the event from USDC with two approvals. One price request; USDC down by at most the
 * maximum the wallet showed; the XLM arrives, then leaves with the event's memo; the event funded once. The
 * second approval is the ordinary deposit, prepared by /deposits/prepare: no conversion route is asked for it.
 * Then the guests claim in their own browsers and are paid.
 *
 * V2: the same event funded with plain XLM on a server that has funding from USDC switched on: no price request,
 * no conversion request, and exactly the requests of today. (With it switched off: restarts-and-switch-off.spec.ts,
 * which holds the page to the same list.)
 *
 * And with no market at all between USDC and XLM: the page says so, the draft stays as it was, and plain XLM funds it.
 *
 * And with the direct route there and not in Horizon's list, because five detours through other assets are cheaper, as on Testnet
 * on 28 December 2026: the pool gives the price, and the event is funded from USDC like any other.
 */

// The market moves after the 9 XLM quote, inside the allowance of 0.5%: what is spent is then neither the estimate nor the maximum.
const PRICES = {
  2: { estimate: '1.2000000 USDC', max: '1.2060000 USDC', spent: '1.2000000', maxAtomic: 12_060_000n, market: '0.2' },
  3: { estimate: '1.8000000 USDC', max: '1.8090000 USDC', spent: '1.8072000', maxAtomic: 18_090_000n, market: '0.2008' },
} as const;

for (const gifts of [2, 3] as const) {
  test(`V1 at ${gifts * 3} XLM: two approvals fund the event once from USDC, and ${gifts} guests are paid`, async ({ browser }) => {
    test.setTimeout(8 * 60_000);
    const price = PRICES[gifts];
    const c = await start(browser, `v1-${gifts * 3}-xlm`, gifts, { through: 'wizard', firstGuestExists: true });
    const { page, record, api, projectId, dueXlm, rig, who, books } = c;
    const { handed } = c.windows[0].wire;
    try {
      const evidence = await openExport(c);
      await record.step('choosing USDC asks nobody anything; the quote asks the market once and moves nothing', async () => {
        await expect(page.getByTestId('funding-source-xlm')).toBeChecked();
        await page.getByTestId('funding-source-usdc').check();
        await expectFacts(c, nothing(), 'nothing was asked for by choosing');
        expect(conversionRequests(c)).toEqual([]);
        await getQuote(page);
        record.milestone('quote', 'screen');
        await evidence?.seen.quote(page);
        for (const [row, words] of [
          ['usdc-receive', `${dueXlm} XLM`],
          ['usdc-estimate', price.estimate],
          ['usdc-max', price.max],
          ['usdc-rate', '0.2000000 USDC for 1 XLM'],
          ['usdc-rate-worst', '0.2010000 USDC for 1 XLM'],
          ['usdc-fee', '0.00001 XLM'],
          ['usdc-deposit-fee', '0.00001 XLM'],
          ['usdc-refunds', 'Refunds are paid in XLM.'],
        ]) {
          await expect(page.getByTestId(row), row).toContainText(words);
        }
        await record.words('The quote', card(page));
        await expectFacts(c, nothing({ priceRequests: 1 }), 'one price request; a quote moves nothing');
      });

      await record.step('the first approval: the wallet shows the same maximum, and the XLM arrives in the organizer\'s own wallet', async () => {
        await setMarket(rig, { usdcPerXlm: price.market });
        await askConversion(page);
        const words = await promptWords(page);
        expect(words.summary).toBe(`Convert at most ${price.max} into exactly ${dueXlm} XLM, into this same account.`);
        expect(words.memo).toContain('No memo.');
        expect(words.account).toContain(who.host.publicKey());
        await expectFacts(c, nothing({ priceRequests: 1, released: { conversions: 1 }, asked: { conversions: 1 } }), 'released and asked for; nothing handed over before Approve');
        await evidence?.seen.window(page, 'approved');
        await approve(page);
        await expect.poll(() => handed.length, { message: 'handed to the ledger', timeout: 30_000 }).toBe(1);
        record.milestone('swap', 'api');
        await expect(page.getByTestId('usdc-converted')).toBeVisible({ timeout: 60_000 });
        record.milestone('ready', 'screen');
        await evidence?.seen.conversion(page);
        await record.words('Converted', card(page));
        await expect(page.getByTestId('usdc-spent')).toContainText(`${price.spent} USDC`);
        await expect(page.getByTestId('funding-status')).toHaveText('Not funded');
        const now = await facts(c);
        expect(now, 'converted, and the event has nothing of it').toEqual(convertedOnly(c, { spent: { usdc: price.spent } }));
        // A conversion never credits: the event cannot be opened with it, nor its hash be passed off as a deposit.
        const activation = await api.activate(projectId);
        expect([activation.status, activation.body.error]).toEqual([409, 'funding_required']);
        const [conversion] = (await operationsSentBy(rig, who.host.publicKey())).filter((op) => op.ledger > books.opening.ledger);
        expect([conversion.type, conversion.from, conversion.to, conversion.memoType, conversion.path]).toEqual(['path_payment_strict_receive', who.host.publicKey(), who.host.publicKey(), 'none', []]);
        expect(conversion.sourceMax, 'the maximum on the ledger is the one that was shown').toBe(price.maxAtomic);
        expect(conversion.sourceAmount! <= price.maxAtomic, 'spent at most the approved maximum').toBe(true);
        const byHash = await api.recordDeposit(projectId, conversion.hash);
        expect([byHash.status, byHash.body.error], 'the conversion\'s hash is refused as a deposit').toEqual([422, 'deposit_bad_shape']);
        // Pasted on the page, as by someone who paid from another app: refused there too, and the event can still be funded.
        await submitDepositHash(page, conversion.hash);
        await expect(page.getByTestId('funding-error')).toContainText('must contain exactly one XLM payment');
        await record.words('The conversion\'s hash, pasted as a payment', card(page));
        await expect(page.getByTestId('funding-status')).toHaveText('Not funded');
        await expect(converted(page)).toBeVisible();
        await expectFacts(c, now, 'nothing credited, asked for or sent by it');
      });
      await moneyCheck(c);

      await record.step('the second approval: today\'s payment, with this event\'s memo, prepared by /deposits/prepare', async () => {
        const before = conversionRequests(c).length;
        await askPayment(page);
        const words = await promptWords(page);
        expect(words.summary).toMatch(new RegExp(`^Pay ${dueXlm} XLM to `));
        expect(words.what).toContain(books.distribution);
        expect(words.memo).toContain(books.memo);
        await evidence?.seen.window(page, 'approved');
        await approve(page);
        await expect.poll(() => handed.length, { message: 'handed to the ledger', timeout: 30_000 }).toBe(2);
        record.milestone('deposit', 'api');
        await funded(page);
        record.milestone('funded', 'screen');
        await expect(page.getByTestId('funding-verified')).toContainText(`Deposit of ${dueXlm} XLM verified on ${ledgerWords(rig)}.`);
        await evidence?.seen.deposit(page);
        await record.words('Funded', card(page));
        await expectFacts(c, fundedFromUsdc(c, { spent: { usdc: price.spent } }), 'one of everything');
        await expectComplete(c);
        expect(conversionRequests(c).slice(before), 'no conversion route took part in the second approval').toEqual([]);
        const asked = changesAsked(c).filter((line) => !line.includes('/confirm'));
        expect(asked.filter((line) => line.endsWith(' 200') || line.endsWith(' 201')).slice(-6), 'each transaction was asked for once, and once more after the wallet had answered').toEqual([
          'POST /api/qr/projects/<id>/funding/conversions/quote 201',
          'POST /api/qr/projects/<id>/funding/conversions/<id>/prepare 200',
          'POST /api/qr/projects/<id>/funding/conversions/<id>/prepare 200',
          'POST /api/qr/projects/<id>/deposits/prepare 200',
          'POST /api/qr/projects/<id>/deposits/prepare 200',
          'POST /api/qr/projects/<id>/deposits 200',
        ]);
        expect(asked.filter((line) => /conversions.*deposit/.test(line)), 'the old deposit route of the conversions is not asked').toEqual([]);
        // The deposit is the payment and not the conversion, once and for good.
        const { deposits } = await api.funding(projectId);
        expect((await api.recordDeposit(projectId, deposits[0].txHash)).body.alreadyRecorded).toBe(true);
        expect((await api.funding(projectId)).fundedAtomic).toBe(String(xlm(dueXlm)));
      });
      await expectSheet(c, { funded: dueXlm, available: dueXlm });

      await record.step(`${gifts} guests scan their tickets and are paid three XLM each`, async () => {
        await activate(page);
        record.milestone('active', 'screen');
        for (let guest = 0; guest < gifts; guest += 1) await collect(browser, c, guest, evidence ? (own) => evidence.seen.gift(own, guest) : undefined);
        record.milestone('all-paid', 'api');
        await evidence?.close();
        const report = await expectSheet(c, { funded: dueXlm, paid: dueXlm });
        // Sam paid his own two fees (in the facts above); NovaGift paid one for each gift, and nothing else.
        const paidOut = (await operationsSentBy(rig, books.distribution)).filter((op) => op.ledger > books.opening.ledger);
        expect(paidOut.map((op) => [op.successful, op.amount])).toEqual(c.event.tickets.map(() => [true, xlm(3)]));
        expect(await balance(rig, books.distribution), 'the funding account is where it began, less its own fees').toBe(books.opening.distribution.xlm - BigInt(gifts) * FEE);
        expect(BigInt(report.account.difference)).toBe(0n);
      });
      await expectFacts(c, fundedFromUsdc(c, { event: { gained: `-0.0000${gifts}00` }, spent: { usdc: price.spent } }), 'the guests changed nothing for the organizer');
    } finally {
      await finish(c);
    }
  });

  test(`V2 at ${gifts * 3} XLM, funding from USDC switched on: plain XLM asks for no price and makes today's requests`, async ({ browser }) => {
    test.setTimeout(4 * 60_000);
    const c = await start(browser, `v2-on-${gifts * 3}-xlm`, gifts);
    try {
      await expect(c.page.getByTestId('funding-source-xlm'), 'XLM is what the card opens with').toBeChecked();
      await pay(c.page);
      await expectFacts(c, fundedInXlm(c), 'one payment, no price request, the USDC untouched');
      expect(changesAsked(c)).toEqual([...PLAIN_XLM_REQUESTS]);
      expect(conversionRequests(c)).toEqual([]);
      expect(await converted(c.page).count()).toBe(0);
      await expectSheet(c, { funded: c.dueXlm, available: c.dueXlm });
    } finally {
      await finish(c);
    }
  });
}

test('the direct route is there and five cheaper detours hide it: the price is the pool\'s, and the event is funded once from USDC at no more than the maximum that was shown', async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const c = await start(browser, 'hidden-route', 2);
  const { page, rig } = c;
  await setMarket(rig, { detours: true });
  try {
    await getQuote(page);
    // The pool of the simulation at 0.2 USDC for 1 XLM: a pool's fee of 0.3 percent more, and half a percent above that at most.
    for (const [row, words] of [['usdc-receive', '6 XLM'], ['usdc-estimate', '1.2036181 USDC'], ['usdc-max', '1.2096362 USDC']]) await expect(page.getByTestId(row), row).toContainText(words);
    await c.record.words('The quote, from the pool', card(page));
    await expectFacts(c, nothing({ priceRequests: 1 }), 'one price request; a quote moves nothing');
    await askConversion(page);
    expect((await promptWords(page)).summary).toBe('Convert at most 1.2096362 USDC into exactly 6 XLM, into this same account.');
    await approve(page);
    await expect(page.getByTestId('usdc-converted')).toBeVisible({ timeout: 60_000 });
    // The ledger does a little better than the pool, and never worse than the maximum.
    await expect(page.getByTestId('usdc-spent')).toContainText('1.2000000 USDC');
    const [conversion] = (await operationsSentBy(rig, c.who.host.publicKey())).filter((op) => op.ledger > c.books.opening.ledger);
    expect([conversion.type, conversion.path, conversion.sourceMax], 'the direct conversion, with the maximum that was shown').toEqual(['path_payment_strict_receive', [], 12_096_362n]);
    await askPayment(page);
    await approve(page);
    await funded(page);
    await expectFacts(c, fundedFromUsdc(c, { spent: { usdc: '1.2000000' } }), 'one of everything');
    await expectComplete(c);
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await setMarket(rig, { detours: false });
    await finish(c);
  }
});

test('no way to convert USDC on the market: the page says so, the draft and what is due stay as they were, and Fund with wallet funds the event once with plain XLM', async ({ browser }) => {
  test.setTimeout(4 * 60_000);
  const c = await start(browser, 'no-route', 2);
  const { page } = c;
  const marketBack = await noMarket(c.rig);
  try {
    const before = await draftOf(c);
    const answer = await pressForQuote(page);
    expect([answer.status, answer.error]).toEqual([422, 'no_route']);
    await expect(refusal(page)).toHaveAttribute('data-code', 'no_route');
    await expect(refusal(page)).toContainText('USDC cannot be converted to XLM right now');
    await expect(refusal(page)).toContainText('Your event is unchanged');
    await c.record.words('No way to convert', card(page));
    expect(await draftOf(c), 'the draft, what is due and the address and memo to pay it with').toEqual(before);
    await expect(page.getByTestId('funding-amount-due')).toHaveText('6 XLM');
    await expect(page.getByTestId('funding-status')).toHaveText('Not funded');
    await expectFacts(c, nothing({ priceRequests: 1 }), 'the market was asked once; nothing was released, asked of the wallet or spent');

    await page.getByTestId('usdc-use-xlm').click();
    await expect(page.getByTestId('funding-source-xlm')).toBeChecked();
    await transferByHandShown(c, page);
    await pay(page);
    await expectFacts(c, fundedInXlm(c, { priceRequests: 1 }), 'one payment of plain XLM, the USDC untouched');
    await expectSheet(c, { funded: 6, available: 6 });
  } finally {
    await marketBack();
    await finish(c);
  }
});
