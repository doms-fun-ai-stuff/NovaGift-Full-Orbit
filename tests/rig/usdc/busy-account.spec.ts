import { expect, test } from '@playwright/test';
import { BUSY, payOut, payoutsInTenMinutes } from './support/busy';
import { approve, askConversion, converted, finish, pay, pressForQuote, start } from './support/kit';
import { localRig } from './support/local';
import { conversionRequests, convertedOnly, expectComplete, expectFacts, expectSheet, fundedFromUsdc, nothing } from './support/money';

/**
 * Funding from USDC while NovaGift's shared account is busy, on a copy that is not reset: it has paid out at least
 * 250 gifts in the last ten minutes when an organizer funds a new event. Each look for an earlier payment has to
 * see past them, and none may be skipped: the first press gives a quote, and the event is funded once.
 *
 * Twice on the same copy, nothing reset between: the second organizer comes after both evenings' payouts and the
 * first one's conversion. (With plain XLM: tests/rig/rehearsal/busy-funding.spec.ts.)
 */
for (const evening of ['a new event of 6 XLM', 'again on the same copy, not reset: another organizer\'s new event of 6 XLM'] as const) {
  test(`after 250 payouts of the shared account in ten minutes, ${evening} is funded once from USDC, on the first press`, async ({ browser }) => {
    test.setTimeout(12 * 60_000);
    const evenings = evening.startsWith('again') ? 2 : 1;
    const busy = await payOut(localRig());
    const c = await start(browser, evenings === 2 ? 'busy-account-again' : 'busy-account', 2);
    const { page, rig, books } = c;
    try {
      const before = await payoutsInTenMinutes(rig, books.distribution);
      c.record.note(`${busy.payouts} payouts took ${busy.seconds} s; at the first press the shared account had paid out ${before} gifts in the last ten minutes`);
      expect(before, 'payouts of the shared account in the ten minutes before the first press').toBeGreaterThanOrEqual(BUSY);

      expect((await pressForQuote(page)).status, 'the first press gives a quote').toBe(201);
      expect(conversionRequests(c), 'asked for once: no refusal, no second press').toEqual(['POST /api/qr/projects/<id>/funding/conversions/quote 201']);
      await expectFacts(c, nothing({ priceRequests: 1 }), 'a quote moves nothing');

      await askConversion(page);
      await approve(page);
      await expect(converted(page)).toBeVisible({ timeout: 60_000 });
      await expectFacts(c, convertedOnly(c), 'converted, and the event has nothing of it');
      await pay(page);
      expect(await payoutsInTenMinutes(rig, books.distribution), 'still as busy once the event is funded').toBeGreaterThanOrEqual(BUSY);

      await expectFacts(c, fundedFromUsdc(c), 'one conversion, one payment, one deposit');
      await expectComplete(c);
      await expectSheet(c, { funded: 6, available: 6 });
    } finally {
      await finish(c);
    }
  });
}
