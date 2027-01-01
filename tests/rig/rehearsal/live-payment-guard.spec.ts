import { expect, test } from '@playwright/test';
import { Account, Asset, Keypair, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { StudioApi } from '../support/api';
import { guestBrowser, hostBrowser } from '../support/browser';
import { resetClock } from '../support/clock';
import { pressToCreate } from '../support/creations';
import { balance, horizonJson, payWithMemo, xlm } from '../support/ledger';
import { proveGuard } from '../support/ledger-guard';
import { latestLedger, preparePeople, sentBy } from '../support/rehearsal-kit';
import { loadRig } from '../support/rig';
import { fillGift, inbox, openFrontDoor, sendGift } from './thanks-kit';

/**
 * The payment check of the live runs (support/ledger-guard.ts), proved on the simulator with an allowance of 2 XLM: a
 * page may pay 1 XLM; its next payment, of 2 XLM, is refused before it reaches the ledger; after that nothing more
 * is let through, not even what would still fit; and no page gets money from the faucet.
 * Then the other rules, each with a payment that the page posts as it is given it and that breaks one of them: the fee,
 * the time limit, the memo, a second payment for the same purpose, and the two addresses of our own server that would hand
 * it on. A refusal stops the session, so each of them begins a new one.
 */
test('Payment check: what fits is paid, one payment beyond the allowance never reaches the ledger, and the faucet stays shut', async ({ browser }) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'proved on the simulator only; on Testnet the check is always on');
  test.setTimeout(6 * 60_000);
  resetClock(rig);
  const { host } = await preparePeople(rig, { freshGuestB: false });
  const since = await latestLedger(rig);
  const refusals = proveGuard(rig, 2);
  const api = await StudioApi.signIn(rig, host);
  const { context, page } = await hostBrowser(browser, rig, host);
  const guest = await guestBrowser(browser, rig);
  const paid = async () => (await sentBy(rig, host.publicKey(), since)).map(({ type, amount }) => [type, amount]);
  /** A payment of 1 XLM from the host as the application would have it signed, but for what `over` changes. ahead: seconds until its time limit, null for none. */
  const signed = async (destination: string, memo: string | null, over: { fee?: string; ahead?: number | null } = {}) => {
    const { sequence } = (await horizonJson<{ sequence: string }>(rig, `/accounts/${host.publicKey()}`))!;
    const ahead = over.ahead === undefined ? 120 : over.ahead;
    const builder = new TransactionBuilder(new Account(host.publicKey(), sequence), {
      fee: over.fee ?? '100', networkPassphrase: rig.networkPassphrase,
      timebounds: { minTime: 0, maxTime: ahead === null ? 0 : Math.floor(Date.now() / 1000) + ahead },
    }).addOperation(Operation.payment({ destination, asset: Asset.native(), amount: '1' }));
    if (memo) builder.addMemo(Memo.text(memo));
    const tx = builder.build();
    tx.sign(host);
    return tx.toXDR();
  };
  /** The page posts it, as a page would that has lost its way: the status it gets, or "no answer". */
  const post = (url: string, type: string, body: string) =>
    page.evaluate((ask) => fetch(ask.url, { method: 'POST', headers: { 'content-type': ask.type }, body: ask.body }).then((res) => 'HTTP ' + res.status, () => 'no answer'), { url, type, body });
  const postToLedger = (xdr: string) => post(`${rig.horizon}/transactions`, 'application/x-www-form-urlencoded', 'tx=' + encodeURIComponent(xdr));
  try {
    await test.step('a gift of 1 XLM is paid from the page', async () => {
      const gift = await sendGift({ key: host, context, page, api }, rig, { amount: '1' });
      expect((await api.funding(gift.projectId)).deposits.length).toBe(1);
      expect(await paid()).toEqual([['payment', xlm(1)]]);
      expect(refusals).toEqual([]);
    });

    await test.step('a gift of 2 XLM is one too many: the page signs it, and it does not reach the ledger', async () => {
      await openFrontDoor(page);
      await fillGift(page, { amount: '2', email: inbox('friend'), senderName: 'Jules' });
      await pressToCreate(page, () => page.getByTestId('gift-send').click());
      await expect.poll(() => refusals.length, { message: 'the check refused the payment', timeout: 60_000 }).toBeGreaterThan(0);
      expect(refusals[0]).toMatch(/20000000 stroops is more than the 10000000 stroops \(1 XLM\) that are left/);
      await page.waitForTimeout(5000); // time for a payment that slipped through to be on the ledger
      expect(await paid(), 'the ledger holds the first payment only').toEqual([['payment', xlm(1)]]);
    });

    await test.step('after a refusal nothing more is sent, not even 1 XLM', async () => {
      const distribution = (await api.funding((await api.projects())[0].id)).deposit!.destination;
      await expect(payWithMemo(rig, host, distribution, '1', 'guard')).rejects.toThrow(/the session was stopped/);
      expect(await paid()).toEqual([['payment', xlm(1)]]);
    });

    await test.step('a page that asks the faucet for money gets none', async () => {
      const wallet = Keypair.random().publicKey();
      await guest.page.goto('/create');
      const answer = await guest.page.evaluate((url) => fetch(url).then((res) => 'HTTP ' + res.status, () => 'no answer'), `${rig.horizon}/friendbot?addr=${wallet}`);
      expect(answer).toBe('no answer');
      expect(await balance(rig, wallet)).toBeNull();
    });

    await test.step('a payment at the edge of every rule is paid, and a second one for the same purpose is not, although money is left', async () => {
      const again = proveGuard(rig, 3);
      const event = await api.createQrEvent({ name: 'Guard Night', poolSize: 1, amountXlm: 1, startsInMs: -5 * 60_000, endsInMs: 60 * 60_000 });
      const { destination, memo } = (await api.funding(event.projectId)).deposit!;
      const answer = await postToLedger(await signed(destination, memo, { fee: '10000', ahead: 290 }));
      expect([answer, again]).toEqual(['HTTP 200', []]);
      await expect.poll(paid, { message: 'the ledger holds it', timeout: 30_000 }).toEqual([['payment', xlm(1)], ['payment', xlm(1)]]);
      expect((await api.recordDeposit(event.projectId, (await sentBy(rig, host.publicKey(), since))[1].hash)).status, 'and it is credited to its event').toBe(200);

      expect(await postToLedger(await signed(destination, memo))).toBe('no answer');
      expect(again).toEqual([expect.stringMatching(/a second payment for the same purpose/)]);

      // From here on the event was made before the part began: the memo has the right form and is not this part's own.
      const cases: Array<[string, RegExp, () => Promise<string>]> = [
        ['a fee of 10,001 stroops', /fee of 10001 stroops is more than 10000/, async () => postToLedger(await signed(destination, memo, { fee: '10001' }))],
        ['no upper time limit', /no upper time limit/, async () => postToLedger(await signed(destination, memo, { ahead: null }))],
        ['a time limit of ten minutes', /more than 300 seconds ahead/, async () => postToLedger(await signed(destination, memo, { ahead: 600 }))],
        ['a time limit that is past', /time limit is past/, async () => postToLedger(await signed(destination, memo, { ahead: -5 }))],
        ['no memo', /no text memo in the form of a deposit/, async () => postToLedger(await signed(destination, null))],
        ['a memo of another form', /no text memo in the form of a deposit/, async () => postToLedger(await signed(destination, 'guard'))],
        ['the memo of a project from before', /belongs to no project that this part made/, async () => postToLedger(await signed(destination, memo))],
        ['our own server, /api/stellar/submit', /handed it to \/api\/stellar\/submit/, async () => post('/api/stellar/submit', 'application/json', JSON.stringify({ signedXDR: await signed(destination, memo) }))],
        ['our own server, /api/envelope-mvp/submit', /handed it to \/api\/envelope-mvp\/submit/, async () => post('/api/envelope-mvp/submit', 'application/json', JSON.stringify({ xdr: await signed(destination, memo), signer: host.publicKey() }))],
      ];
      for (const [what, why, send] of cases) {
        await test.step(`refused: ${what}`, async () => {
          const reasons = proveGuard(rig, 3);
          expect(await send()).toBe('no answer');
          expect(reasons).toEqual([expect.stringMatching(why)]);
        });
      }
      await page.waitForTimeout(6000); // a ledger's time: whatever slipped through would be on it
      expect(await paid(), 'the ledger holds the two payments that were let through').toEqual([['payment', xlm(1)], ['payment', xlm(1)]]);
    });

    await test.step('a page gets no service worker, whose requests the check would not see', async () => {
      for (const one of [page, guest.page]) {
        // Blocked by the context, the request for one ends without a worker and without the browser's own refusal of a script that is not there.
        expect(await one.evaluate(() => navigator.serviceWorker.register('/no-such-worker.js').then((worker) => (worker ? 'a worker' : 'blocked'), () => 'refused by the browser'))).toBe('blocked');
      }
    });
  } finally {
    await context.close();
    await guest.context.close();
  }
});
