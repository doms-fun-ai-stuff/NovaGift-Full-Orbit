import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { guestBrowser, hostBrowser, xlmText } from './browser';
import { pressToCreate } from './creations';
import { friendbot } from './ledger';
import { paymentsInto, waitForClaimUrl, withClaimLinksRedacted } from './rehearsal-kit';
import type { Rig } from './rig';

/**
 * The two people of the personal gift exchange, for the rehearsal specs
 * (tests/rig/rehearsal/). Each helper does one thing a person does and returns
 * what that person was shown, sanitized: names, states, amounts, public keys and
 * IDs cut to three characters. Never a claim link, a token or a mail body.
 *
 * Sim only (the dev wallet and the local mail inbox). The two thank-you steps
 * are placeholders until the feature exists: see mayaSendsThankYou and
 * senderReadsThankYou at the end.
 */

export const SENDER_NAME = 'Jules (test persona)';
export const MAYA_NAME = 'Maya (test persona)';
export const GIFT_AMOUNT = '3';
export const GIFT_NOTE = 'Thanks for being part of launch night.';

const SENT_TIMEOUT = 120_000;
const RECEIPT_TIMEOUT = 90_000;
/** An ID cut after three characters, for notes and reports. */
export const cutId = (id: string) => (id.length > 3 ? `${id.slice(0, 3)}…` : id);

export interface SenderPersona {
  name: string;
  /** The sender's simulated wallet (the dev wallet signs with this key in the sender's browser only). */
  keys: Keypair;
  context: BrowserContext;
  page: Page;
}

export interface MayaPersona {
  name: string;
  /** The only thing the sender knows about her: where to email the gift. */
  email: string;
  /** Her own fresh wallet: no account on the ledger until the gift creates it. */
  wallet: Keypair;
  context: BrowserContext;
  page: Page;
}

/** Jules: a funded simulated wallet and a desktop browser of his own. */
export async function openSender(browser: Browser, rig: Rig): Promise<SenderPersona> {
  if (rig.mode !== 'sim') throw new Error('the personas use the dev wallet and the local mail inbox: sim mode only');
  const keys = Keypair.random();
  await friendbot(rig, keys.publicKey());
  const { context, page } = await hostBrowser(browser, rig, keys);
  return { name: SENDER_NAME, keys, context, page };
}

/** Maya: a separate browser context (a phone) with its own storage, an inbox address and a wallet with no account yet. */
export async function openMaya(browser: Browser, rig: Rig, run = Date.now().toString(36)): Promise<MayaPersona> {
  if (rig.mode !== 'sim') throw new Error('the personas use the dev wallet and the local mail inbox: sim mode only');
  const { context, page } = await guestBrowser(browser, rig, true);
  return { name: MAYA_NAME, email: `maya+${run}@inbox.test`, wallet: Keypair.random(), context, page };
}

export interface ConnectReport {
  /** The dev wallet connects by itself when the page loads: no Connect click, no approval. */
  connectedOnLoad: boolean;
  /** Always "not possible" with the dev wallet, with the reason. */
  declineOneRequest: string;
  /** Disconnect in the header, a reload that stays disconnected, then the page's own Connect button. */
  disconnectedThenReconnected: boolean;
  /** The address the header shows after reconnecting, shortened as the header shortens it. */
  headerWallet: string;
}

/**
 * Jules opens /create and ends up connected, having disconnected once and reconnected on purpose.
 * The dev wallet (src/lib/wallet/devWallet.ts) never asks anything: connecting and signing
 * resolve at once, so there is no request to decline. What a person can do is disconnect in
 * the header and connect again with the form's own button, and that is what this does.
 */
export async function connectSender(sender: SenderPersona): Promise<ConnectReport> {
  const { page } = sender;
  await page.goto('/create');
  const connect = page.getByTestId('gift-connect');
  const send = page.getByTestId('gift-send');
  await expect(connect.or(send)).toBeVisible();
  const connectedOnLoad = await send.isVisible();
  const power = page.locator('.nova-connect');
  if (connectedOnLoad) {
    await expect(power).toHaveAttribute('aria-label', 'Disconnect wallet');
    await power.click();
  }
  await expect(connect).toBeVisible();
  await expect(power).toHaveAttribute('aria-label', 'Connect wallet');
  await page.reload(); // a disconnect lasts across a reload in this tab
  await expect(connect).toBeVisible();
  await expect(send).toHaveCount(0);
  await connect.click();
  await expect(send).toBeVisible();
  await expect(power).toHaveAttribute('aria-label', 'Disconnect wallet');
  const tip = (await page.locator('.nova-wallet-tip').textContent()) ?? '';
  const shown = /Disconnect (\S+)/.exec(tip)?.[1] ?? '';
  const key = sender.keys.publicKey();
  expect(shown, 'the header shows the sender\'s own wallet').toBe(`${key.slice(0, 4)}...${key.slice(-4)}`);
  return {
    connectedOnLoad,
    declineOneRequest: 'not possible: the dev wallet has no approval prompt (connect and sign-in resolve without asking)',
    disconnectedThenReconnected: true,
    headerWallet: shown,
  };
}

export interface DesignChoice {
  name: string;
  family: string;
  /** Why this one: the first of Emerald Filigree, a Blue Seal, any other design that this wallet has unlocked. */
  reason: string;
  /** Every design of the tried families with (locked) where the page says so. */
  offered: string[];
}

/**
 * Picks the gift's design with the page's own controls (Gift type, then Skin): Emerald Filigree
 * when it is unlocked, otherwise an unlocked Blue Seal, otherwise the first unlocked design of any type.
 */
export async function chooseDesign(page: Page): Promise<DesignChoice> {
  const types = page.getByRole('group', { name: 'Gift type' });
  const skin = page.getByRole('combobox', { name: 'Skin' });
  const offered: string[] = [];
  const optionsOf = async (family: string) => {
    await types.getByRole('button', { name: family, exact: true }).click();
    await expect(types.getByRole('button', { name: family, exact: true })).toHaveAttribute('aria-pressed', 'true');
    const options = await skin.locator('option').evaluateAll((list) =>
      list.map((o) => ({ value: (o as HTMLOptionElement).value, name: (o.textContent ?? '').replace('★', '').trim(), locked: (o as HTMLOptionElement).disabled })),
    );
    offered.push(...options.map((o) => `${family}: ${o.name}`));
    return options.filter((o) => !o.locked);
  };
  const plan: Array<[string, (name: string) => boolean, string]> = [
    ['Heirloom', (name) => name === 'Emerald Filigree', 'Emerald Filigree is unlocked for this wallet'],
    ['Blue Seal', () => true, 'Emerald Filigree is locked for this wallet; this is the first unlocked Blue Seal'],
    ['Present', () => true, 'Emerald Filigree and every Blue Seal are locked; this is the nearest unlocked design'],
    ['Card', () => true, 'Emerald Filigree and every Blue Seal are locked; this is the nearest unlocked design'],
  ];
  for (const [family, wanted, reason] of plan) {
    const pick = (await optionsOf(family)).find((o) => wanted(o.name));
    if (!pick) continue;
    await skin.selectOption(pick.value);
    await expect(page.getByTestId('gift-lock-reason')).toHaveCount(0);
    return { name: pick.name, family, reason, offered };
  }
  throw new Error(`no unlocked design to send: ${offered.join(', ')}`);
}

export interface GiftForm {
  amount: string;
  email: string;
  senderName: string;
  note: string;
}

/** What the gift form holds right now, read from its own fields. */
export async function readGiftForm(page: Page): Promise<GiftForm> {
  return {
    amount: await page.getByTestId('gift-amount').inputValue(),
    email: await page.getByTestId('gift-email').inputValue(),
    senderName: await page.getByTestId('gift-sender-name').inputValue(),
    note: await page.getByTestId('gift-note').inputValue(),
  };
}

/** Jules writes the gift: amount, Maya's address (the form takes an email, not a wallet), his name and the note. */
export async function writeGift(page: Page, gift: GiftForm): Promise<void> {
  await page.getByTestId('gift-amount').fill(gift.amount);
  await page.getByTestId('gift-email').fill(gift.email);
  await page.getByTestId('gift-sender-name').fill(gift.senderName);
  await page.getByTestId('gift-note').fill(gift.note);
}

export interface PreviewReport {
  /** The design name, heading and (once opened) amount and note the recipient preview showed. */
  design: string;
  heading: string;
  opened: { heading: string; amount: string; note: string; from: string };
  /** The form after "Back to design": must equal what was typed before the preview. */
  formAfterBack: GiftForm;
  designAfterBack: string;
}

/**
 * Jules presses "Preview recipient experience", opens the gift there, and goes back:
 * the form and the chosen design must be exactly as he left them.
 */
export async function previewAndGoBack(page: Page, design: DesignChoice): Promise<PreviewReport> {
  const before = await readGiftForm(page);
  await page.getByRole('button', { name: 'Preview recipient experience' }).click();
  await expect(page.getByRole('heading', { name: 'Recipient preview' })).toBeVisible();
  const panel = page.locator('.nv-reveal');
  await expect(panel.locator('.nv-eyebrow')).toHaveText(design.name);
  const heading = ((await panel.getByRole('heading').first().textContent()) ?? '').trim();
  // Opening plays the reveal; a person in a hurry can skip it.
  await panel.getByRole('button', { name: 'Open gift' }).click();
  const skip = panel.getByRole('button', { name: 'Skip animation' });
  if (await skip.isVisible().catch(() => false)) await skip.click().catch(() => {});
  await expect(panel.locator('blockquote')).toHaveText(before.note, { timeout: 30_000 });
  const opened = {
    heading: ((await panel.getByRole('heading').first().textContent()) ?? '').trim(),
    amount: ((await panel.locator('.nv-message strong').textContent()) ?? '').trim(),
    note: ((await panel.locator('blockquote').textContent()) ?? '').trim(),
    from: ((await panel.locator('.nv-message p').textContent()) ?? '').trim(),
  };
  await page.getByRole('button', { name: 'Back to design' }).click();
  await expect(page.getByTestId('gift-send')).toBeVisible();
  const formAfterBack = await readGiftForm(page);
  expect(formAfterBack, 'the draft is preserved across the preview').toEqual(before);
  const designAfterBack = (await page.getByRole('combobox', { name: 'Skin' }).locator('option:checked').textContent())?.replace('★', '').trim() ?? '';
  expect(designAfterBack, 'the chosen design is preserved across the preview').toBe(design.name);
  return { design: design.name, heading, opened, formAfterBack, designAfterBack };
}

export interface SentReport {
  /** The project the gift became, in full for the spec's own checks (cut it with cutId before writing it anywhere). */
  projectId: string;
  /** Each distinct thing the progress panel said while sending, in order (step states and status line). */
  progress: string[];
  /** The "Gift emailed" panel, with the recipient's address replaced by <maya>. */
  sentPanel: string;
  errorsShown: string[];
}

/**
 * Jules presses Send gift once and waits for "Gift emailed". Records what the page showed on the way
 * (the pay and email steps and the status line): that is the pending and funded state a sender is given here.
 */
export async function confirmOnce(page: Page, mayaEmail: string): Promise<SentReport> {
  const progress: string[] = [];
  const sample = async () => {
    const line = await page.evaluate(() => {
      const step = (n: number) => document.querySelector(`[data-testid="gift-step-${n}"]`)?.getAttribute('data-state');
      const status = document.querySelector('[data-testid="gift-status"]')?.textContent?.trim();
      const pay = document.querySelector('[data-testid="gift-pay-status"]')?.textContent?.trim();
      if (document.querySelector('[data-testid="gift-sent"]')) return 'Gift emailed';
      if (!document.querySelector('[data-testid="gift-progress"]')) return null;
      return `pay=${step(1) ?? '-'} email=${step(2) ?? '-'}${status ? ` "${status}"` : ''}${pay ? ` [${pay}]` : ''}`;
    });
    if (line && progress[progress.length - 1] !== line) progress.push(line);
  };
  // The page is sampled from the press on, so the press is not awaited here; its own failure ends the loop.
  let deadline = Infinity;
  let failed: unknown;
  void pressToCreate(page, () => page.getByTestId('gift-send').click()).then(() => (deadline = Date.now() + SENT_TIMEOUT), (error) => (failed = error));
  const sent = page.getByTestId('gift-sent');
  while (!(await sent.isVisible())) {
    if (failed) throw failed;
    if (Date.now() > deadline) throw new Error(`the gift did not reach "Gift emailed"; the page showed: ${progress.join(' -> ') || 'nothing'}`);
    await sample();
    await page.waitForTimeout(100);
  }
  await sample();
  const errorsShown = await page.getByTestId('gift-error').allInnerTexts();
  const href = (await page.getByTestId('gift-studio-link').getAttribute('href')) ?? '';
  const sentPanel = (await sent.locator('p').allInnerTexts()).join(' | ').split(mayaEmail).join('<maya>');
  return { projectId: href.split('/').pop() ?? '', progress, sentPanel, errorsShown };
}

export interface StudioReport {
  funded: string;
  paid: string;
  reserved: string;
  available: string;
  /** The payout rows the sender's project page lists: status of each. */
  payouts: string[];
}

/**
 * Jules follows "Watch it in Studio" (or opens the project) and reads the money counters he is shown.
 * `expectedPayouts` is how many payout rows the page must list by now: the rows are drawn a moment after the
 * counters, so a reading that expects some waits for them (and fails if they never come) instead of reading none.
 */
export async function readSenderStudio(page: Page, projectId: string, expectedPayouts = 0): Promise<StudioReport> {
  const link = page.getByTestId('gift-studio-link');
  if (await link.isVisible().catch(() => false)) await link.click();
  else await page.goto(`/studio/projects/${projectId}`);
  await expect(page).toHaveURL(new RegExp(`/studio/projects/${projectId}$`));
  const text = async (id: string) => ((await page.getByTestId(id).textContent()) ?? '').trim();
  await expect(page.getByTestId('studio-funded')).toHaveText(/XLM/);
  if (expectedPayouts > 0) await expect(page.getByTestId('payout-row')).toHaveCount(expectedPayouts);
  const payouts = await page.getByTestId('payout-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-status') ?? '?'));
  return { funded: await text('studio-funded'), paid: await text('studio-paid'), reserved: await text('studio-reserved'), available: await text('studio-available'), payouts };
}

export interface FoundGift {
  /** How Maya got there, step by step, with nothing usable in it. */
  path: string[];
  subject: string;
  /** The text of the link she pressed in the email. */
  linkText: string;
  /** Where the link took her: the route only, the token cut. */
  landedOn: string;
}

/**
 * Maya finds her gift the only way a real recipient can: she opens her inbox (the rig's local mail
 * inbox, in her own browser), opens the message addressed to her, and presses the link in it. Nothing
 * is taken from the sender's browser, the API or the database.
 */
export async function mayaFindsGift(maya: MayaPersona, rig: Rig, senderName = SENDER_NAME): Promise<FoundGift> {
  const { page } = maya;
  const subject = `${senderName} sent you a gift`;
  await page.goto(`${rig.mailSink}/`);
  // The inbox lists every captured message: hers is the row addressed to her. Once the gift is paid, its receipt stands there too.
  const row = page.locator('tr', { hasText: maya.email }).filter({ hasNotText: 'Receipt: ' });
  await expect(async () => {
    await page.reload();
    await expect(row).toHaveCount(1, { timeout: 1000 });
  }, 'exactly one gift for Maya arrives in the inbox').toPass({ timeout: 60_000 });
  await expect(row.getByRole('link')).toHaveText(subject);
  await row.getByRole('link').click();
  const link = page.locator('a[href*="/claim-pass/"]').first();
  await expect(link, 'the email carries a link to the gift').toBeVisible();
  const linkText = ((await link.textContent()) ?? '').trim();
  await withClaimLinksRedacted(() => link.click());
  await waitForClaimUrl(page, /\/claim-pass\//);
  const landed = new URL(page.url());
  expect(landed.origin, 'the email\'s link opens the app this rig serves').toBe(new URL(rig.web).origin);
  return {
    path: ['opened her inbox (local mail inbox page)', `opened the message "${subject}"`, `pressed "${linkText}" in the email`, 'landed on the gift page'],
    subject,
    linkText,
    landedOn: `${landed.pathname.split('/').slice(0, 2).join('/')}/${cutId(landed.pathname.split('/')[2] ?? '')}`,
  };
}

export interface OpenedGift {
  design: string;
  heading: string;
  note: string;
  from: string;
  line: string;
  amount: string;
}

/** What the gift page shows Maya before she claims: the design's name, the note, who it is from and the amount. */
export async function mayaOpensGift(maya: MayaPersona, expected: { design: string; note: string; senderName: string; amountXlm: number }): Promise<OpenedGift> {
  const { page } = maya;
  await expect(page.locator('.nv-eyebrow').first()).toHaveText(expected.design);
  await expect(page.locator('.nv-message blockquote')).toHaveText(expected.note);
  await expect(page.getByText(`${expected.senderName} sent you a gift.`)).toBeVisible();
  await expect(page.getByTestId('claim-amount')).toHaveText(xlmText(expected.amountXlm));
  return {
    design: ((await page.locator('.nv-eyebrow').first().textContent()) ?? '').trim(),
    heading: ((await page.locator('.nv-reveal').getByRole('heading').first().textContent()) ?? '').trim(),
    note: ((await page.locator('.nv-message blockquote').textContent()) ?? '').trim(),
    from: ((await page.locator('.nv-message p').first().textContent()) ?? '').trim(),
    line: `${expected.senderName} sent you a gift.`,
    amount: ((await page.getByTestId('claim-amount').textContent()) ?? '').trim(),
  };
}

export interface ClaimReport {
  /** Each receipt state the page showed after the claim, in order (queued, submitted, confirmed). */
  receiptStates: string[];
  heading: string;
  paidLine: string;
  /** The wallet as the receipt shows it (shortened by the page). */
  sentTo: string;
  /** The transaction hash the receipt shows (public). */
  txHash: string;
}

async function readReceipt(page: Page) {
  const receipt = page.getByTestId('claim-receipt');
  return {
    heading: ((await page.locator('.nv-reveal').getByRole('heading').first().textContent()) ?? '').trim(),
    paidLine: ((await receipt.locator('p').first().textContent()) ?? '').trim(),
    sentTo: ((await receipt.getByTestId('receipt-address').textContent()) ?? '').trim(),
    txHash: ((await receipt.locator('p.font-mono').first().textContent()) ?? '').trim(),
  };
}

/** Maya enters her own wallet address, claims once, and waits for the receipt to say confirmed. */
export async function mayaClaims(maya: MayaPersona): Promise<ClaimReport> {
  const { page } = maya;
  await page.getByTestId('wallet-address-input').fill(maya.wallet.publicKey());
  await page.getByTestId('claim-confirm').click();
  await expect(page.getByTestId('claim-success')).toBeVisible();
  const receipt = page.getByTestId('claim-receipt');
  const receiptStates: string[] = [];
  const deadline = Date.now() + RECEIPT_TIMEOUT;
  for (;;) {
    const status = (await receipt.getAttribute('data-status').catch(() => null)) ?? 'none';
    if (receiptStates[receiptStates.length - 1] !== status) receiptStates.push(status);
    if (status === 'confirmed') break;
    if (Date.now() > deadline) throw new Error(`Maya's receipt did not reach confirmed; it showed: ${receiptStates.join(' -> ')}`);
    await page.waitForTimeout(200);
  }
  await expect(page.getByTestId('claim-error')).toHaveCount(0);
  return { receiptStates, ...(await readReceipt(page)) };
}

/** Maya reloads the receipt page: still her confirmed receipt, same hash, no second claim offered. */
export async function mayaReloadsReceipt(maya: MayaPersona, claimed: ClaimReport) {
  const { page } = maya;
  await withClaimLinksRedacted(() => page.reload());
  await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
  await expect(page.getByTestId('claim-confirm')).toHaveCount(0);
  const shown = await readReceipt(page);
  expect(shown.txHash, 'the reloaded receipt shows the same transaction').toBe(claimed.txHash);
  return shown;
}

/**
 * Maya goes back to her inbox and presses the link in the email again (the original link, as she
 * has it): the gift page shows the same receipt and offers no second claim.
 */
export async function mayaReopensOriginalLink(maya: MayaPersona, rig: Rig, claimed: ClaimReport, senderName = SENDER_NAME) {
  await mayaFindsGift(maya, rig, senderName);
  const { page } = maya;
  await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
  await expect(page.getByTestId('claim-confirm')).toHaveCount(0);
  await expect(page.getByTestId('wallet-address-input')).toHaveCount(0);
  const shown = await readReceipt(page);
  expect(shown.txHash, 'the reopened link shows the same transaction').toBe(claimed.txHash);
  return shown;
}

/** Every native credit the simulated ledger holds for Maya's wallet from the distribution account (stroops, hash). */
export const creditsToMaya = (rig: Rig, maya: MayaPersona, distribution: string) => paymentsInto(rig, maya.wallet.publicKey(), distribution);

/* ------------------------------------------------------------------------------------------------
 * Placeholders for the thank-you feature. It does not exist in this build (d876532 + claim fix):
 * there is no thank-you control on Maya's receipt, and the sender's bell and Activity read only
 * the older "envelope" records, which a front-door gift never creates. Both throw on purpose, so
 * a journey that calls them cannot pass by accident. Fill them in when the API contract and the
 * UI exist.
 * ---------------------------------------------------------------------------------------------- */

export class ThankYouNotBuilt extends Error {
  constructor(step: string) {
    super(`PLACEHOLDER, not implemented: ${step}. The thank-you feature does not exist in this build.`);
    this.name = 'ThankYouNotBuilt';
  }
}

/** PLACEHOLDER. Maya, on her confirmed receipt, writes a private thank-you to the sender and sends it once. */
export async function mayaSendsThankYou(_maya: MayaPersona, _message: string): Promise<never> {
  throw new ThankYouNotBuilt('Maya sends a private thank-you from her receipt');
}

/** PLACEHOLDER. Jules opens the bell in the header, sees one unread thank-you, opens it and reads Maya's words. */
export async function senderReadsThankYou(_sender: SenderPersona): Promise<never> {
  throw new ThankYouNotBuilt('the sender opens the bell and reads the thank-you');
}
