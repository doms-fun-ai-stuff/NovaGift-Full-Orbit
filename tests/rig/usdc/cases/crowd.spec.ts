import { expect } from '@playwright/test';
import { fundedFromUsdc } from '../support/money';
import { activate, budget, claim, convert, fund, left, paid, quote, rehearse } from './support/case';

/** One conversion for 600 XLM, then 200 guests each open their own ticket on a phone and give their own address. Played, not measured. */
const GUESTS = 200;
const PHONES = 5;
rehearse('crowd', { gifts: GUESTS, guests: GUESTS, facts: (c) => fundedFromUsdc(c, { event: { gained: left(c, 3 * GUESTS, GUESTS) } }) }, async (s) => {
  await quote(s);
  await convert(s);
  await fund(s);
  await activate(s);
  const failed: string[] = [];
  let [waits, confirmed, next] = [0, 0, 0];
  await s.step(`${GUESTS} guests claim`, () =>
    Promise.all(
      Array.from({ length: PHONES }, async () => {
        for (let n = next++; n < GUESTS; n = next++) {
          try {
            const guest = await claim(s, n, s.c.event.tickets[n].url);
            waits += guest.waits;
            await paid(s, guest.page, n, 180_000).finally(() => guest.context.close());
            confirmed += 1;
          } catch (error) {
            failed.push(`guest ${n + 1}: ${String((error as Error).message).split('\n')[0].slice(0, 200)}`);
          }
        }
      }),
    ),
  );
  s.note(`${confirmed} receipts confirmed; asked to wait and confirmed again ${waits} times; ${failed.length} could not finish: ${failed.slice(0, 5).join(' | ')}`);
  expect(failed, 'guests who could not finish').toEqual([]);
  await budget(s, { funded: 600, paid: 600, reserved: 0, available: 0, refunded: 0 });
  s.mark('all-paid');
});
