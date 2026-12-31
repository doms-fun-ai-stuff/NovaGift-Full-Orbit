import { expect, type Browser } from '@playwright/test';
import { guestBrowser } from '../../support/browser';
import { gotoClaim } from '../../support/claim-links';
import { balance, expectOnLedger, xlm } from '../../support/ledger';
import { waitForOneMail } from '../../support/mail';
import { readPathPayment, usdcBalance } from '../../support/usdc';
import { xlmText, type Case } from './kit';

/** The guests of a case, in their own browsers. None of them sees that the event was funded from USDC. */
const RECEIPT_TIMEOUT = 90_000;

type GuestPage = Awaited<ReturnType<typeof guestBrowser>>['page'];

/** Fills in the wallet, chooses USDC when asked to, confirms, and waits for the receipt. Where guests are paid in XLM only, the page never says USDC. */
async function confirmAndWait(page: GuestPage, wallet: string, asUsdc?: string): Promise<void> {
  const { usdcPayouts } = (await (await fetch(new URL('/api/qr/settings', page.url()))).json()) as { usdcPayouts?: boolean };
  if (!usdcPayouts) await expect(page.locator('#root')).not.toContainText(/USDC/);
  await page.getByTestId('wallet-address-input').fill(wallet);
  if (asUsdc) {
    await page.getByTestId('receive-asset-usdc').click();
    await expect(page.getByTestId('receive-estimate')).toContainText(asUsdc);
  }
  await page.getByTestId('claim-confirm').click();
  await expect(page.getByTestId('claim-success')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
}

/** The guest of the nth ticket scans it on a phone and is paid. The wallet holds exactly one gift more, by one transaction of NovaGift's account. `then` goes on with the receipt on screen. */
export async function collect(browser: Browser, c: Case, n: number, then?: (page: GuestPage) => Promise<void>): Promise<void> {
  const [ticket, wallet] = [c.event.tickets[n], c.guestWallets[n]];
  const held = await balance(c.rig, wallet);
  const phone = await guestBrowser(browser, c.rig, true);
  try {
    await gotoClaim(phone.page, ticket.url);
    await expect(phone.page.getByTestId('claim-amount')).toContainText(xlmText(c.giftXlm));
    await confirmAndWait(phone.page, wallet);
    if (then) await then(phone.page);
  } finally {
    await phone.context.close();
  }
  // The gift creates the account of a guest who had none.
  await paidOnce(c, wallet, held ?? 0n, held === null ? 'create_account' : 'payment');
}

async function paidOnce(c: Case, wallet: string, before: bigint, type: 'payment' | 'create_account'): Promise<void> {
  expect(await balance(c.rig, wallet), 'the guest holds exactly one gift more').toBe(before + xlm(c.giftXlm));
  const payouts = (await c.api.payouts(c.projectId)).filter((p) => p.destination === wallet);
  expect(payouts.map((p) => [p.status, p.amountAtomic]), 'one confirmed payout to this guest').toEqual([['confirmed', String(xlm(c.giftXlm))]]);
  await expectOnLedger(c.rig, payouts[0].txHash!, { type, source: c.books.distribution, destination: wallet, amount: xlm(c.giftXlm) });
}

/** The guest of the nth ticket saves a spot from it. Returns the link the guest was emailed: never print or record it. */
export async function saveSpot(browser: Browser, c: Case, n: number): Promise<string> {
  const inbox = `lee-${Date.now().toString(36)}@inbox.test`;
  const since = new Date();
  const guest = await guestBrowser(browser, c.rig);
  try {
    await gotoClaim(guest.page, c.event.tickets[n].url);
    await guest.page.getByTestId('save-my-spot').click();
    await guest.page.getByTestId('save-my-spot-email').fill(inbox);
    await guest.page.getByTestId('save-my-spot-submit').click();
    await expect(guest.page.getByTestId('spot-saved')).toBeVisible();
  } finally {
    await guest.context.close();
  }
  const mail = await waitForOneMail(c.rig, { to: inbox, subject: /spot is saved/i, since });
  const link = mail.links.find((l) => l.includes('/claim-pass/')) ?? '';
  expect(link !== '', 'the email carries the Claim Pass link').toBe(true);
  return link;
}

/** The guest of the nth ticket opens the saved spot's link and is paid. `then` goes on in that browser, with the receipt on screen. */
export async function collectSpot(browser: Browser, c: Case, n: number, link: string, then?: (page: GuestPage) => Promise<void>): Promise<void> {
  const wallet = c.guestWallets[n];
  const guest = await guestBrowser(browser, c.rig);
  try {
    await gotoClaim(guest.page, link);
    await confirmAndWait(guest.page, wallet);
    if (then) await then(guest.page);
  } finally {
    await guest.context.close();
  }
  await paidOnce(c, wallet, 0n, 'create_account');
}

/**
 * The guest of the nth ticket, whose wallet holds a USDC line, takes the gift as USDC. NovaGift's account sends exactly
 * the gift's XLM, once, and the guest receives at least what the page promised. Returns what arrived, in USDC stroops.
 */
export async function collectAsUsdc(browser: Browser, c: Case, n: number, estimate: string): Promise<bigint> {
  const wallet = c.guestWallets[n];
  const phone = await guestBrowser(browser, c.rig, true);
  try {
    await gotoClaim(phone.page, c.event.tickets[n].url);
    await confirmAndWait(phone.page, wallet, estimate);
  } finally {
    await phone.context.close();
  }
  const payouts = (await c.api.payouts(c.projectId)).filter((p) => p.destination === wallet);
  expect(payouts.map((p) => [p.status, p.amountAtomic, p.requestedAsset, p.deliveredAsset]), 'one confirmed payout, asked for and delivered in USDC').toEqual([['confirmed', String(xlm(c.giftXlm)), 'USDC', 'USDC']]);
  const [payout] = payouts;
  const sent = (await readPathPayment(c.rig, payout.txHash!))!;
  expect([sent.successful, sent.type, sent.source, sent.destination, sent.sentXlm, sent.assetIssuer]).toEqual([true, 'path_payment_strict_send', c.books.distribution, wallet, xlm(c.giftXlm), c.who.issuer]);
  expect(sent.delivered >= BigInt(payout.minReceiveAtomic!), 'at least what was promised').toBe(true);
  expect(await usdcBalance(c.rig, wallet, c.who.issuer), 'and the wallet holds just that').toBe(sent.delivered);
  return sent.delivered;
}
