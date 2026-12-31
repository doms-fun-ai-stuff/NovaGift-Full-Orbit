import { expect, test, type Page, type Route } from '@playwright/test';
import { hostBrowser } from '../support/browser';
import { moveClockPast, resetClock } from '../support/clock';
import { pressToCreate } from '../support/creations';
import { balance, xlm } from '../support/ledger';
import { paymentsInto } from '../support/rehearsal-kit';
import { loadRig } from '../support/rig';
import { fillGift, inbox, newSender, openFrontDoor, SENT_TIMEOUT, shot } from './thanks-kit';

/**
 * Take back sends the amount the sender reviewed (queued item 1), against the real server (sim, test clock).
 *
 * One sender, two devices, one unclaimed gift past its expiry. Both devices open the Take back confirmation
 * for 3 XLM. The second device confirms; the first, whose page has not read again, then confirms what it
 * reviewed. The server takes back exactly the reviewed amount or nothing, so the first device is told that
 * nothing is left and nothing was taken back, and the ledger shows one return of 3 XLM, not two requests' worth.
 *
 * Moves this rig copy's business clock forward and puts it back.
 */
const RECEIPT_TIMEOUT = 120_000;
const REFUND = /\/api\/qr\/projects\/[^/]+\/refund$/;

/** The Take back requests a page sends: the body and the answer's status and error code. */
function watchTakeBack(page: Page) {
  const seen: Array<{ body: unknown; status: number | null; error: string | null; current: string | null }> = [];
  page.on('response', async (response) => {
    if (response.request().method() !== 'POST' || !REFUND.test(new URL(response.url()).pathname)) return;
    const answer = (await response.json().catch(() => ({}))) as { error?: string; currentRefundAtomic?: string };
    seen.push({ body: response.request().postDataJSON(), status: response.status(), error: answer.error ?? null, current: answer.currentRefundAtomic ?? null });
  });
  return seen;
}

test('Take back: two devices review 3 XLM; one return reaches the ledger, and the other device is told nothing was taken back', async ({ browser }) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'the test clock exists in the simulation only');
  const sender = await newSender(browser, rig);
  const second = await hostBrowser(browser, rig, sender.key); // the same wallet on another device
  resetClock(rig);
  try {
    // A 3 XLM gift with the shortest expiry, which nobody collects.
    const email = inbox('nobody');
    await openFrontDoor(sender.page);
    await fillGift(sender.page, { amount: '3', email, senderName: 'Jules' });
    await sender.page.getByLabel('Link expires in').selectOption('60');
    await pressToCreate(sender.page, () => sender.page.getByTestId('gift-send').click());
    await expect(sender.page.getByTestId('gift-sent')).toBeVisible({ timeout: SENT_TIMEOUT });
    const projectId = ((await sender.page.getByTestId('gift-studio-link').getAttribute('href')) ?? '').split('/').pop()!;
    const [recipient] = await sender.api.recipients(projectId);
    moveClockPast(rig, new Date(recipient.pass!.expiresAt));
    await expect.poll(async () => (await sender.api.recipients(projectId))[0].status.toLowerCase(), { timeout: 60_000 }).toBe('expired');
    const before = (await balance(rig, sender.key.publicKey()))!;
    const funding = await sender.api.funding(projectId);
    const distribution = (funding as unknown as { deposit: { destination: string } }).deposit.destination;
    const returnsBefore = (await paymentsInto(rig, sender.key.publicKey(), distribution)).length;

    const first = sender.page;
    const firstCalls = watchTakeBack(first);
    const secondCalls = watchTakeBack(second.page);

    await test.step('device 1 opens the confirmation and reads "Send 3 XLM back"; from then on its page reads nothing new', async () => {
      await first.goto(`/studio/projects/${projectId}`);
      await first.getByTestId('refund-unspent').click();
      await expect(first.getByRole('alertdialog')).toContainText('Send 3 XLM back to your wallet');
      // A page that is behind: its reads are held (a slow connection, a sleeping tab). Only its own Take back gets through.
      await first.route('**/api/**', (route: Route) => (route.request().method() === 'GET' ? new Promise<void>(() => {}) : route.continue()));
    });

    await test.step('device 2 reviews the same 3 XLM and takes it back: the request names the reviewed amount', async () => {
      await second.page.goto(`/studio/projects/${projectId}`);
      await second.page.getByTestId('refund-unspent').click();
      await expect(second.page.getByRole('alertdialog')).toContainText('Send 3 XLM back to your wallet');
      await second.page.getByTestId('refund-confirm').click();
      await expect(second.page.getByTestId('refund-status')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
      expect(secondCalls).toEqual([{ body: { expectedRefundAtomic: String(xlm(3)) }, status: 200, error: null, current: null }]);
      await expect.poll(() => balance(rig, sender.key.publicKey()), { timeout: RECEIPT_TIMEOUT }).toBe(before + xlm(3));
    });

    await test.step('device 1 still shows 3 XLM and confirms it: nothing is taken back, and it says so', async () => {
      await expect(first.getByRole('alertdialog')).toContainText('Send 3 XLM back to your wallet');
      await first.getByTestId('refund-confirm').click();
      await expect(first.getByRole('alert').filter({ hasText: 'nothing' })).toHaveText('There is now nothing to take back, so nothing was taken back.');
      await expect(first.getByRole('alertdialog')).toHaveCount(0);
      await expect(first.getByTestId('refund-confirm')).toHaveCount(0);
      expect(firstCalls).toEqual([{ body: { expectedRefundAtomic: String(xlm(3)) }, status: 409, error: 'refund_amount_changed', current: '0' }]);
      await shot(first, 't1-take-back-nothing-left');
    });

    await test.step('the page, the API and the ledger agree: one return of 3 XLM', async () => {
      await first.unroute('**/api/**');
      await first.reload();
      await expect(first.getByTestId('refund-status')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
      await expect(first.getByTestId('refund-status')).toContainText('Refund of 3 XLM');
      await expect(first.getByTestId('refund-unspent')).toHaveCount(0);
      await expect(first.getByTestId('studio-refunded')).toHaveText(/^\s*3(\.0+)?\s*XLM\s*$/);
      const after = await sender.api.funding(projectId);
      expect([after.fundedAtomic, after.refundedAtomic, after.availableAtomic, after.excessAtomic]).toEqual([String(xlm(3)), String(xlm(3)), '0', '0']);
      const refunds = (await sender.api.payouts(projectId)).filter((p) => p.kind === 'REFUND');
      expect(refunds.map((p) => [p.status, p.amountAtomic])).toEqual([['confirmed', String(xlm(3))]]);
      const returns = await paymentsInto(rig, sender.key.publicKey(), distribution);
      expect(returns.length - returnsBefore, 'one payment back to the sender on the ledger').toBe(1);
      expect(await balance(rig, sender.key.publicKey())).toBe(before + xlm(3));
      // The legacy request without an amount is refused as before: there is nothing left.
      const again = await sender.api.refund(projectId);
      expect([again.status, again.body.error]).toEqual([409, 'nothing_to_refund']);
    });
  } finally {
    resetClock(rig);
    await second.context.close();
    await sender.context.close();
  }
});
