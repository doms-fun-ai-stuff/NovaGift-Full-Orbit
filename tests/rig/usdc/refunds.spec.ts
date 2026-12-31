import { expect, test, type Browser } from '@playwright/test';
import { guest } from '../support/api';
import { moveClockPast } from '../support/clock';
import { balance, expectOnLedger, xlm } from '../support/ledger';
import { usdcBalance } from '../support/usdc';
import { FEE, operationsSentBy, setFault } from './support/fixture';
import { collect, collectSpot, saveSpot } from './support/guests';
import { activate, comeBack, convert, finish, pay, start, type Case } from './support/kit';
import { expectFacts, expectSheet, fundedFromUsdc, fundedInXlm, xlmDown } from './support/money';

/**
 * V3, V4, V5 and V8 of the funding state table: taking unspent money back. A refund is what is neither paid nor
 * held for a guest, it is paid in XLM whatever the event was funded from, and it is paid once.
 *
 * Maya, Lee and Ari are the guests. Maya collects, Lee saves his spot, Ari does nothing. The event ends early.
 * (V9, the money rebuilt from the ledger alone, is the money check after every one of these steps.)
 */

const [MAYA, LEE] = [0, 1]; // whose ticket

/** Sam ends the event and takes the unspent money back on the page: exactly `expected` XLM, in XLM, by one transaction. */
async function takeBack(c: Case, expected: number): Promise<void> {
  const { page, rig, who, books } = c;
  const before = { xlm: (await balance(rig, who.host.publicKey()))!, usdc: await usdcBalance(rig, who.host.publicKey(), who.issuer) };
  const refundsBefore = (await c.api.payouts(c.projectId)).filter((p) => p.kind === 'REFUND').length;
  await expect(page.getByTestId('refund-unspent')).toHaveText(`Take back ${expected} XLM`, { timeout: 30_000 });
  await page.getByTestId('refund-unspent').click();
  await page.getByTestId('refund-confirm').click();
  await expect.poll(async () => (await balance(rig, who.host.publicKey()))! - before.xlm, { message: 'the refund arrives', timeout: 60_000 }).toBe(xlm(expected));
  const refunds = async () => (await c.api.payouts(c.projectId)).filter((p) => p.kind === 'REFUND');
  await expect.poll(async () => (await refunds()).filter((p) => p.status === 'confirmed').length, { timeout: 60_000 }).toBe(refundsBefore + 1);
  const latest = (await refunds()).filter((p) => p.amountAtomic === String(xlm(expected)) && p.destination === who.host.publicKey());
  expect(latest.length).toBeGreaterThan(0);
  for (const refund of latest) await expectOnLedger(rig, refund.txHash!, { type: 'payment', source: books.distribution, destination: who.host.publicKey(), amount: xlm(expected) });
  expect(new Set(latest.map((p) => p.txHash)).size, 'each refund is a transaction of its own').toBe(latest.length);
  expect(await usdcBalance(rig, who.host.publicKey(), who.issuer), 'refunds are paid in XLM: the USDC does not come back').toBe(before.usdc);
}

/** Nothing is left to take: the page offers nothing, and the server refuses whoever asks anyway. */
async function nothingToTake(c: Case): Promise<void> {
  const before = await balance(c.rig, c.who.host.publicKey());
  await comeBack(c, c.windows[0]);
  await expect(c.page.getByTestId('refund-unspent')).toHaveCount(0);
  const asked = await c.api.refund(c.projectId);
  expect([asked.status, asked.body.error]).toEqual([409, 'nothing_to_refund']);
  expect(await balance(c.rig, c.who.host.publicKey())).toBe(before);
}

async function end(c: Case): Promise<void> {
  const early = await c.api.refund(c.projectId);
  expect([early.status, early.body.error], 'a live event keeps its money').toEqual([409, 'project_still_active']);
  await c.page.getByTestId('end-event').click();
  await c.page.getByTestId('end-event-confirm').click();
  await expect(c.page.getByTestId('funding-closed')).toBeVisible({ timeout: 30_000 });
}

/** The three guests' beginning, up to Sam's first request. Returns Lee's link. */
async function threeGuests(browser: Browser, c: Case): Promise<string> {
  await activate(c.page);
  await collect(browser, c, MAYA);
  const link = await saveSpot(browser, c, LEE);
  await expectSheet(c, { funded: 9, paid: 3, reserved: 3, available: 3 });
  await comeBack(c, c.windows[0]);
  await end(c);
  return link;
}

test('V3 and V4 at 9 XLM, funded from USDC: the first refund is exactly 3 XLM; then Lee collects, 6 paid and 3 returned, and nothing is left', async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  const c = await start(browser, 'v3-v4-9-xlm', 3, { reads: 70 });
  try {
    await convert(c.page);
    await pay(c.page);
    const link = await threeGuests(browser, c);
    await c.record.step('V3: Sam takes back what nobody holds', () => takeBack(c, 3));
    await expectSheet(c, { funded: 9, paid: 3, reserved: 3, refunded: 3 });
    await nothingToTake(c);

    await c.record.step('V4: after the event Lee collects his saved spot', async () => {
      moveClockPast(c.rig, c.event.endAt);
      await collectSpot(browser, c, LEE, link);
    });
    await expectSheet(c, { funded: 9, paid: 6, refunded: 3 });
    await nothingToTake(c);
    // 9 XLM went in, 6 to the guests, 3 back: NovaGift is down by its own three fees, Sam by 6 XLM and his two.
    await expectFacts(c, fundedFromUsdc(c, { event: { gained: '-0.0000300' }, spent: { xlm: xlmDown(-3, 2) } }), 'one funding, whatever came after');
  } finally {
    await finish(c);
  }
});

test('V3 and V5 at 9 XLM, funded with plain XLM: 3 back, then Lee\'s spot expires and a second 3 come back; 3 paid, 6 returned', async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  const c = await start(browser, 'v3-v5-9-xlm', 3, { reads: 70 });
  try {
    await pay(c.page);
    await threeGuests(browser, c);
    await c.record.step('V3: the first refund', () => takeBack(c, 3));
    await expectSheet(c, { funded: 9, paid: 3, reserved: 3, refunded: 3 });
    await nothingToTake(c);
    await c.record.step('V5: the spot expires unused, and Sam asks again', async () => {
      await expireSpots(c);
      await comeBack(c, c.windows[0]);
      await takeBack(c, 3);
    });
    await expectSheet(c, { funded: 9, paid: 3, refunded: 6 });
    await nothingToTake(c);
    await expectFacts(c, fundedInXlm(c, { event: { gained: '-0.0000300' }, spent: { xlm: xlmDown(3, 1) } }), 'one payment in, one gift and two refunds out');
  } finally {
    await finish(c);
  }
});

/** Business time passes the end of every saved spot of the event. */
async function expireSpots(c: Case): Promise<void> {
  const passes = await c.api.claimPasses(c.projectId);
  expect(passes.map((p) => p.status), 'the one saved spot is still held').toEqual(['ISSUED']);
  moveClockPast(c.rig, new Date(passes[0].expiresAt));
  await expect.poll(async () => (await c.api.funding(c.projectId)).reservedAtomic, { message: 'the expired spot holds nothing', timeout: 30_000 }).toBe('0');
}

test('V5 at 6 XLM, funded from USDC: with one gift paid and one held there is nothing to take back until the spot expires, then exactly 3 XLM', async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  const c = await start(browser, 'v5-6-xlm', 2, { reads: 70 });
  try {
    await convert(c.page);
    await pay(c.page);
    await activate(c.page);
    await collect(browser, c, MAYA);
    await saveSpot(browser, c, LEE);
    await comeBack(c, c.windows[0]);
    await end(c);
    await nothingToTake(c);
    await expectSheet(c, { funded: 6, paid: 3, reserved: 3 });
    await expireSpots(c);
    await comeBack(c, c.windows[0]);
    await takeBack(c, 3);
    await expectSheet(c, { funded: 6, paid: 3, refunded: 3 });
    await nothingToTake(c);
    await expectFacts(c, fundedFromUsdc(c, { event: { gained: '-0.0000200' }, spent: { xlm: xlmDown(-3, 2) } }), 'the refund came in XLM: 1.2 USDC stay spent');
  } finally {
    await finish(c);
  }
});

for (const gifts of [2, 3] as const) {
  test(`V8 at ${gifts * 3} XLM: with Maya's payout unresolved, the refund leaves it out`, async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const c = await start(browser, `v8-${gifts * 3}-xlm`, gifts, { reads: 70 });
    const rest = (gifts - 1) * 3;
    try {
      await pay(c.page);
      await activate(c.page);
      const maya = c.guestWallets[MAYA];
      // The ledger takes Maya's payout and answers "timeout": nobody can know yet whether she was paid.
      await setFault(c.rig, 'hold');
      expect((await guest.claim(c.rig, c.event.tickets[MAYA].code, maya)).status).toBe(200);
      const payout = async () => (await c.api.payouts(c.projectId)).find((p) => p.kind !== 'REFUND');
      await expect.poll(async () => (await payout())?.status, { message: 'the payout was handed to the ledger and has no answer', timeout: 30_000, intervals: [300] }).toBe('submitted');
      await c.api.end(c.projectId);
      const then = [(await payout())?.status, await balance(c.rig, maya)];
      const refund = await c.api.refund(c.projectId);
      expect([refund.status, refund.body.refundAtomic], 'the refund is what nobody holds, and Maya still holds hers').toEqual([200, String(xlm(rest))]);
      expect(then, 'and it was asked while her payout was unresolved: otherwise this run did not show V8').toEqual(['submitted', null]);
      const again = await c.api.refund(c.projectId);
      expect([again.status, again.body.error]).toEqual([409, 'nothing_to_refund']);

      await expect.poll(async () => (await c.api.payouts(c.projectId)).map((p) => p.status), { message: 'both settle', timeout: 90_000 }).toEqual(['confirmed', 'confirmed']);
      expect(await balance(c.rig, maya), 'Maya is paid once').toBe(xlm(3));
      const out = (await operationsSentBy(c.rig, c.books.distribution)).filter((op) => op.ledger > c.books.opening.ledger && op.successful);
      expect(out.map((op) => [op.to, op.amount]).sort(), 'two transactions left the funding account').toEqual([[maya, xlm(3)], [c.who.host.publicKey(), xlm(rest)]].sort());
      expect(await balance(c.rig, c.books.distribution)).toBe(c.books.opening.distribution.xlm - 2n * FEE);
      await expectSheet(c, { funded: c.dueXlm, paid: 3, refunded: rest });
      await expectFacts(c, fundedInXlm(c, { event: { gained: '-0.0000200' }, spent: { xlm: xlmDown(3, 1) } }), 'one payment in');
    } finally {
      await finish(c);
    }
  });
}
