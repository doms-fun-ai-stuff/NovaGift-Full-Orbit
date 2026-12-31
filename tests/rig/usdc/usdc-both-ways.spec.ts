import { expect, test } from '@playwright/test';
import { expectOnLedger, friendbot, xlm } from '../support/ledger';
import { openUsdcWallet, usdcBalance } from '../support/usdc';
import { FEE } from './support/fixture';
import { collect, collectAsUsdc } from './support/guests';
import { activate, convert, finish, pay, start } from './support/kit';
import { expectComplete, expectFacts, expectSheet, facts, fundedFromUsdc, xlmDown } from './support/money';

/**
 * Both ways of using USDC on one copy, as a judged copy runs (the lead's decision of 24 December): the organizer funds
 * the event from USDC, and a guest whose wallet holds USDC takes the gift as USDC. They share nothing but the simulated
 * market. The organizer's one price request is for exactly the XLM due (strict-receive); a guest's is for what a gift's
 * XLM is worth (strict-send), and the two are counted apart. The event itself knows XLM only: it is debited exactly the
 * gift's XLM either way, and what is left comes back in XLM.
 */
test('6 XLM funded from USDC: one guest takes XLM, one takes USDC, and the unspent gift comes back in XLM', async ({ browser }) => {
  test.setTimeout(6 * 60_000);
  const c = await start(browser, 'usdc-both-ways', 3, { giftXlm: 2 });
  const { rig, who, books } = c;
  try {
    const settings = (await (await fetch(`${rig.web}/api/qr/settings`)).json()) as { usdcPayouts?: boolean; studioUsdcFunding?: boolean };
    expect([settings.studioUsdcFunding, settings.usdcPayouts], 'this copy runs with both on').toEqual([true, true]);
    await friendbot(rig, c.guestWallets[0]);
    c.guestWallets[1] = (await openUsdcWallet(rig, who.issuer)).publicKey();

    await convert(c.page);
    await pay(c.page);
    await activate(c.page);
    await expectFacts(c, fundedFromUsdc(c), 'funded from USDC: one price request, and none of a guest yet');
    await expectComplete(c);

    await collect(browser, c, 0);
    // 2 XLM at 0.2 USDC, and at least 99% of it.
    expect(await collectAsUsdc(browser, c, 1, 'about 0.4 USDC, at least 0.396 USDC'), '0.4 USDC arrived').toBe(4_000_000n);
    const now = await facts(c);
    c.record.note(`price requests: ${now.priceRequests} of the organizer, ${now.guestPriceRequests} for the guests`);
    expect(now.guestPriceRequests, 'the guest who took USDC was quoted a price').toBeGreaterThan(0);
    expect(now.priceRequests, 'and the organizer\'s count did not move').toBe(1);
    await expectSheet(c, { funded: 6, paid: 4, available: 2 });

    await c.api.end(c.projectId);
    const refund = await c.api.refund(c.projectId);
    expect(refund.body.refundAtomic, 'the unspent gift, to the stroop').toBe(String(xlm(2)));
    await expect.poll(async () => (await c.api.payouts(c.projectId)).map((p) => p.status), { timeout: 60_000 }).toEqual(['confirmed', 'confirmed', 'confirmed']);
    const back = (await c.api.payouts(c.projectId)).find((p) => p.kind === 'REFUND')!;
    await expectOnLedger(rig, back.txHash!, { type: 'payment', source: books.distribution, destination: who.host.publicKey(), amount: xlm(2) });
    expect(await usdcBalance(rig, who.host.publicKey(), who.issuer), 'the refund came in XLM: the USDC spent stays spent').toBe(books.opening.host.usdc - 12_000_000n);
    const report = await expectSheet(c, { funded: 6, paid: 4, refunded: 2 });
    expect(BigInt(report.account.fees), 'NovaGift paid three network fees: two gifts and the refund').toBe(3n * FEE);
    await expectFacts(c, fundedFromUsdc(c, { event: { gained: '-0.0000300' }, guestPriceRequests: now.guestPriceRequests, spent: { xlm: xlmDown(-2, 2) } }), 'and the organizer funded it once');
  } finally {
    await finish(c);
  }
});
