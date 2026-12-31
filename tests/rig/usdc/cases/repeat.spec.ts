import { expect } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { guest } from '../../support/api';
import { guestBrowser } from '../../support/browser';
import { gotoClaim, reloadClaim } from '../../support/claim-links';
import { comeBack, converted, getQuote, open, payButton, theOneAsking } from '../support/kit';
import { fundedFromUsdc } from '../support/money';
import { activate, approve, budget, funded, left, mayaCollects, paid, quote, ready, rehearse } from './support/case';
import { guestThanksAgainAndAgain, hostReads } from './support/reply';

/** Two tabs confirm the same conversion and the same payment at the same moment; Maya double taps, loads again, tries once more elsewhere, and thanks more than once. */
rehearse('repeat', { guests: 1, firstGuestExists: true, facts: (c) => fundedFromUsdc(c, { event: { gained: left(c, 3, 1) } }) }, async (s) => {
  const { c } = s;
  const tabs = [c.windows[0], await open(s.browser, c, 'tab')];
  await quote(s);
  await getQuote(tabs[1].page); // the second tab is given the same quote: the count of price requests is checked at the end
  await s.seen.sameQuote(tabs[1].page);
  await s.step('both tabs press Convert, double clicking', async () => {
    await Promise.all(tabs.map((t) => t.page.getByTestId('usdc-convert').dblclick()));
    const { asking, waiting } = await theOneAsking(tabs);
    await approve(s, 'swap', asking.page);
    await ready(s, asking.page);
    await comeBack(c, waiting[0]);
    await expect(converted(waiting[0].page), 'the other tab learns of it').toBeVisible({ timeout: 30_000 });
  });
  await s.step('both tabs press to pay, double clicking', async () => {
    await Promise.all(tabs.map((t) => payButton(t.page).dblclick()));
    const { asking } = await theOneAsking(tabs);
    await approve(s, 'deposit', asking.page);
    await funded(s, asking.page);
  });
  await comeBack(c, tabs[0]);
  await activate(s);
  const maya = await mayaCollects(s, (b) => b.dblclick());
  await s.step('the claim is repeated: the same phone, another phone, another wallet', async () => {
    await reloadClaim(maya.page);
    await paid(s, maya.page);
    const again = await guestBrowser(s.browser, c.rig, true);
    await gotoClaim(again.page, maya.link);
    await expect(again.page.getByTestId('ticket-used')).toBeVisible({ timeout: 30_000 });
    await again.context.close();
    const second = await guest.claim(c.rig, c.event.tickets[0].code, Keypair.random().publicKey());
    expect([second.status, second.body.error], 'another wallet gets nothing for it').toEqual([400, 'code_already_used']);
  });

  // >>> THE GUEST WRITES (TWICE), THE ORGANIZER READS: cases/support/reply.ts <<<
  await guestThanksAgainAndAgain(s, maya);
  await hostReads(s);

  await maya.context.close();
  await budget(s, { funded: 6, paid: 3, reserved: 0, available: 3, refunded: 0 });
});
