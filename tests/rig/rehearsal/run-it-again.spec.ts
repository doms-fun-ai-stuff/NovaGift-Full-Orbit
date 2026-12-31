import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import type { PrismaClient } from '@prisma/client';
import { parse } from 'dotenv';
import { portOffset, rigFiles } from '../../../scripts/rig/lib/config.mjs';
import { withPrisma } from '../../../scripts/rig/lib/db.mjs';
import { StudioApi, guest, type Funding } from '../support/api';
import { expectCounters, guestBrowser, hostBrowser, xlmText } from '../support/browser';
import { pressToCreate } from '../support/creations';
import { balance, payWithMemo, waitForTransaction, xlm } from '../support/ledger';
import { listMail, waitForOneMail } from '../support/mail';
import { GIFT_NOTE } from '../support/personas';
import { gotoClaim, horizonRead, preparePeople, retry429, type People } from '../support/rehearsal-kit';
import { loadRig, type Rig } from '../support/rig';
import { createStandardInWizard, toMinute } from '../support/wizard';

/**
 * Run it again (feature 09), walked in a browser on the simulator for both kinds of project: a host
 * runs a small campaign to its end, presses Run it again, and the new draft is checked on screen, by
 * the API and in the stored rows; then it is given its own roster or schedule, funded and sent, as
 * any draft is. The six checks of the independent verifier are named in the steps (I-1 to I-6).
 *
 * What the draft starts from is stored with it (Project.startsFrom): the walk reads it from the stored
 * row, and opens the draft in a second browser that has never seen it, where it shows the same start.
 *
 * What is compared is never printed: the original's stored rows and answers are compared as digests,
 * so a failure names the table that changed and shows no address, link, code or memo.
 * Sim only. Every person named is a test persona.
 *
 * Pace: what the walk creates takes its turn like everything else under tests/rig (support/creations.ts). Reads are
 * another limit: the API allows 100 Studio reads a minute from one address (server/src/middlewares/venue.ts), and on the
 * rig every host and this spec's own checks share one address. So the second walk starts a minute after the first began,
 * and a check that is asked to wait (HTTP 429) waits and asks again, as the Studio page does. Run the spec once at a
 * time on a rig, and not in the same minute as another spec.
 */

const MINUTE = 60_000;
const RECEIPT_TIMEOUT = 90_000;
/** A design every new wallet may use (free: no Aura Points needed), and unlike the default one. */
const CARD_LOOK = { version: 1, assetVersion: 3, wrap: 'card', skin: 'silver', reveal: 'unfold', celebration: 'confetti' };
/** The signature of the campaign's emails. It names nobody on the list, so it is part of what can be reused. */
const SIGNED = 'The launch night desk';
/** The ticket design chosen in the wizard, as the wizard stores it. */
const CORAL_LOOK = { version: 1, assetVersion: 1, skin: 'coral', reveal: 'unfold', celebration: 'starlight' };
/** What each draft must start from: the stored start, key by key. */
const STANDARD_START = { presentation: CARD_LOOK, note: GIFT_NOTE, senderName: SIGNED, suggestedAmount: '3', suggestedCount: 2, wordsLeftBehind: null };
/** What the host types on the draft in place of the carried words (review S2): plain words that name nobody. */
const EDITED_NOTE = 'Thanks for being part of spring night.';
const EDITED_SIGNED = 'The spring night desk';
const EVENT_START = { presentation: CORAL_LOOK, note: null, senderName: null, suggestedAmount: '3', suggestedCount: 2, wordsLeftBehind: null };

const db = <T>(read: (prisma: PrismaClient) => Promise<T>): Promise<T> =>
  withPrisma(parse(readFileSync(rigFiles('sim', portOffset()).env)).DATABASE_URL, read);
const sha = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v))).digest('hex').slice(0, 16);
const byId = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));

/**
 * Everything stored for one project, as one digest for each table (and how many rows): the project, its ledger row,
 * tickets, deposits, recipients, gifts and saved spots with their link tokens and thank-yous, and every job in the
 * outgoing queue that names any of them.
 */
async function storedRecords(projectId: string) {
  return db(async (p) => {
    const project = await p.project.findUniqueOrThrow({ where: { id: projectId } });
    const event = await p.qrEvent.findUnique({ where: { projectId } });
    const tickets = event ? byId(await p.qrCode.findMany({ where: { eventId: event.id } })) : [];
    const deposits = event ? byId(await p.eventDeposit.findMany({ where: { eventId: event.id } })) : [];
    const recipients = byId(await p.recipient.findMany({ where: { projectId } }));
    const passes = byId(await p.claimPass.findMany({ where: { projectId }, include: { tokens: true, thankYou: true } }));
    const names = [projectId, event?.id, ...tickets.map((t) => t.id), ...recipients.map((r) => r.id), ...passes.map((g) => g.id)].filter((id): id is string => !!id);
    const jobs = byId(await p.outbox.findMany()).filter((job) => {
      const text = JSON.stringify(job.payload) + (job.dedupeKey ?? '');
      return names.some((id) => text.includes(id));
    });
    const table = (rows: unknown[]) => ({ rows: rows.length, digest: sha(rows) });
    return {
      project: sha(project), ledgerRow: sha(event), tickets: table(tickets), deposits: table(deposits),
      recipients: table(recipients), gifts: table(passes), queue: table(jobs),
    };
  });
}

/** Mail captured, transactions on the ledger, holds and the outgoing queue, counted now (check I-3). */
async function sendingAndHolding(rig: Rig, accounts: { host: string; distribution: string }) {
  const mail = ((await (await fetch(rig.mailSink + '/api/messages')).json()) as { messages: unknown[] }).messages.length;
  const history = async (account: string) =>
    (await horizonRead<{ _embedded: { records: Array<{ hash: string }> } }>(rig, '/accounts/' + account + '/transactions?limit=200&order=desc'))?._embedded.records ?? [];
  const [hostTx, distributionTx] = [await history(accounts.host), await history(accounts.distribution)];
  const stored = await db(async (p) => ({
    queueJobs: await p.outbox.count(),
    emailJobs: await p.outbox.count({ where: { type: 'EMAIL_SEND' } }),
    payoutJobs: await p.outbox.count({ where: { type: 'QR_PAYOUT' } }),
    jobsWaiting: await p.outbox.count({ where: { processedAt: null, failedAt: null } }),
    gifts: await p.claimPass.count(),
    giftsHeld: await p.claimPass.count({ where: { status: 'ISSUED' } }),
    ticketsHeld: await p.qrCode.count({ where: { status: 'RESERVED' } }),
    spentStroops: String((await p.qrEvent.aggregate({ _sum: { spentAtomic: true } }))._sum.spentAtomic ?? 0n),
    fundedStroops: String((await p.qrEvent.aggregate({ _sum: { fundedAtomic: true } }))._sum.fundedAtomic ?? 0n),
    deposits: await p.eventDeposit.count(),
    ledgerRows: await p.qrEvent.count(),
    recipients: await p.recipient.count(),
    tickets: await p.qrCode.count(),
    notifications: await p.notification.count(),
  }));
  return {
    mailCaptured: mail,
    hostTransactions: hostTx.length, hostLatest: hostTx[0]?.hash ?? null, hostBalance: String(await balance(rig, accounts.host)),
    distributionTransactions: distributionTx.length, distributionLatest: distributionTx[0]?.hash ?? null, distributionBalance: String(await balance(rig, accounts.distribution)),
    ...stored,
  };
}

/** Nothing is on its way: every queued job was handled, so a later count that differs is something new. */
const settled = () => expect.poll(() => db((p) => p.outbox.count({ where: { processedAt: null, failedAt: null } })), { timeout: 60_000, message: 'every queued job has been handled' }).toBe(0);

type Detail = { project: { id: string; name: string; kind: string; status: string; budget: string; ownerWallet: string; startsFrom: unknown; recipients: unknown[]; qrEvent: null | { id: string; depositMemo: string; startAt: string; endAt: string; poolSize: number; amountAtomic: string; generated: number; metadata: unknown; codes: Array<{ id: string; code: string; status: string }> } }; funding: Funding | null };
/** A read of the host's own Studio data. Asked to wait (HTTP 429), it waits and asks again; any other refusal fails. */
const detailOf = (api: StudioApi, id: string) =>
  retry429(async () => {
    const answer = await api.raw<Detail>('GET', '/api/qr/projects/' + id);
    if (answer.status === 429) throw new Error('project detail answered HTTP 429');
    expect(answer.status, 'the project can be read by its owner').toBe(200);
    return answer.body;
  });
const fundingOf = (api: StudioApi, id: string) => retry429(() => api.funding(id));
const payoutsOf = (api: StudioApi, id: string) => retry429(() => api.payouts(id));
/** When the walk before this one began: the next one starts a minute later, on a fresh minute of reads. */
let lastWalkBegan = 0;
async function ownMinute(page: Page) {
  const wait = lastWalkBegan + 61_000 - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
  lastWalkBegan = Date.now();
}
/** The original as its owner is shown it, as digests: the project with its tickets and recipients, its funding and its payouts. */
const shownOf = async (api: StudioApi, id: string) => ({ project: sha((await detailOf(api, id)).project), funding: sha({ ...(await fundingOf(api, id)), float: null }), payouts: sha(await payoutsOf(api, id)) });

/** The host presses Run it again, names the new project and presses Create draft twice in one go. Returns the id of the draft the page opens. */
async function pressRunItAgain(page: Page, originalId: string, name: string): Promise<string> {
  await page.getByTestId('run-again').click();
  const dialog = page.getByRole('dialog', { name: 'Run it again' });
  await expect(dialog).toContainText('Recipients, dates, tickets, links, payments and history are not copied');
  await expect(dialog).toContainText('Nothing is sent or paid');
  await expect(page.getByTestId('run-again-create')).toBeDisabled();
  await page.getByTestId('run-again-name').fill(name);
  await page.getByTestId('run-again-create').dblclick();
  await page.waitForURL((url) => /^\/studio\/projects\/[^/]+$/.test(url.pathname) && !url.pathname.endsWith('/' + originalId));
  return new URL(page.url()).pathname.split('/').pop()!;
}

/** Checks I-2, I-3, I-4 and I-6 right after the press, the same for both kinds of project. */
async function expectCleanDraft(o: {
  rig: Rig; api: StudioApi; page: Page; browser: Browser; testInfo: TestInfo; people: People; distribution: string;
  originalId: string; draftId: string; kind: 'STANDARD' | 'QR_EVENT'; name: string; budget: number;
  /** What the draft must start from, exactly: the six keys of its stored start. */
  start: Record<string, unknown>;
  before: { counts: Awaited<ReturnType<typeof sendingAndHolding>>; records: Awaited<ReturnType<typeof storedRecords>>; shown: Awaited<ReturnType<typeof shownOf>>; projects: number };
}) {
  const note = (type: string, description: unknown) => o.testInfo.annotations.push({ type, description: typeof description === 'string' ? description : JSON.stringify(description) });
  // I-1 / I-2, by the API: an ordinary draft of the same kind with an id of its own and nothing set up.
  const draft = await detailOf(o.api, o.draftId);
  expect(o.draftId).not.toBe(o.originalId);
  expect([draft.project.kind, draft.project.status, draft.project.name, Number(draft.project.budget), draft.project.ownerWallet]).toEqual([o.kind, 'DRAFT', o.name, o.budget, o.people.host.publicKey()]);
  expect([draft.project.recipients, draft.project.qrEvent, draft.funding]).toEqual([[], null, null]);
  expect(draft.project.startsFrom, 'I-1: the draft carries its start in the answer of the project route').toEqual(o.start);
  const funding = await o.api.raw('GET', '/api/qr/projects/' + o.draftId + '/funding');
  expect([funding.status, funding.body.error]).toEqual([400, 'not_qr_event']);
  expect(await payoutsOf(o.api, o.draftId)).toEqual([]);
  // I-2, in the stored rows: the draft has its project row and nothing hanging from it.
  const stored = await storedRecords(o.draftId);
  expect({ ...stored, project: 'its own' }).toEqual({
    project: 'its own', ledgerRow: sha(null), tickets: { rows: 0, digest: sha([]) }, deposits: { rows: 0, digest: sha([]) },
    recipients: { rows: 0, digest: sha([]) }, gifts: { rows: 0, digest: sha([]) }, queue: { rows: 0, digest: sha([]) },
  });
  const row = await db((p) => p.project.findUniqueOrThrow({ where: { id: o.draftId } }));
  expect([row.issueAt, row.status, row.name]).toEqual([null, 'DRAFT', o.name]);
  // I-1, in the stored row: what the draft starts from is one column of it, with its six keys and nothing else.
  expect(row.startsFrom, 'the stored start of the draft').toEqual(o.start);
  expect(Object.keys(row.startsFrom as object).sort()).toEqual(['note', 'presentation', 'senderName', 'suggestedAmount', 'suggestedCount', 'wordsLeftBehind']);
  expect((await db((p) => p.project.findUniqueOrThrow({ where: { id: o.originalId } }))).startsFrom, 'the original has no start of its own').toBeNull();
  // I-1, on another device: a browser that has never seen this draft shows the same start, read from the server.
  // The browser that made it kept nothing of it.
  expect(await o.page.evaluate(() => Object.entries({ ...localStorage }).filter(([key, value]) => key.includes('run-again') || /startsFrom|suggestedAmount/.test(String(value))).length)).toBe(0);
  const shownHere = await o.page.getByTestId('run-again-notice').innerText();
  const elsewhere = await hostBrowser(o.browser, o.rig, o.people.host);
  try {
    await elsewhere.page.goto('/studio/projects/' + o.draftId);
    await expect(elsewhere.page.getByTestId('run-again-notice')).toBeVisible();
    expect(await elsewhere.page.getByTestId('run-again-notice').innerText(), 'the notice in a second browser').toBe(shownHere);
  } finally {
    await elsewhere.context.close();
  }
  // I-6: the double press made one draft, not two.
  expect(await db((p) => p.project.count({ where: { ownerWallet: o.people.host.publicKey() } })), 'one press, one new project').toBe(o.before.projects + 1);
  // I-3: making and opening the draft sent nothing and held nothing. Two more turns of the scheduler and the worker are waited for first.
  await o.page.waitForTimeout(2 * o.rig.reminderIntervalMs + 2000);
  const counts = await sendingAndHolding(o.rig, { host: o.people.host.publicKey(), distribution: o.distribution });
  note('I-3 counted before the press', o.before.counts);
  note('I-3 counted after making and opening the draft', counts);
  expect(counts, 'mail, ledger, holds and the outgoing queue are as before the press').toEqual(o.before.counts);
  // I-4: the original's stored rows, and what its owner is shown of it, are as before the press.
  expect(await storedRecords(o.originalId), 'the stored records of the original').toEqual(o.before.records);
  expect(await shownOf(o.api, o.originalId), 'the original as its owner is shown it').toEqual(o.before.shown);
  note('I-4 stored records of the original, rows per table', Object.fromEntries(Object.entries(o.before.records).map(([table, value]) => [table, typeof value === 'string' ? 1 : value.rows])));
}

/**
 * Check I-5: after the draft has its own memo, the host pays 1 XLM carrying the memo of the original. The draft refuses
 * it, finds nothing of its own on the ledger and stays at zero; the original is credited, once.
 */
async function expectOldMemoCreditsOriginalOnly(o: { rig: Rig; api: StudioApi; people: People; distribution: string; originalId: string; originalMemo: string; draftId: string }) {
  const draftBefore = await fundingOf(o.api, o.draftId);
  const originalBefore = await fundingOf(o.api, o.originalId);
  expect(draftBefore.deposit!.memo, 'the draft has a deposit memo of its own').not.toBe(o.originalMemo);
  expect(draftBefore.deposit!.memo).toMatch(/^NG-[A-HJ-NP-Z2-9]{10}$/);
  expect(draftBefore.fundedAtomic).toBe('0');
  const hash = await payWithMemo(o.rig, o.people.host, o.distribution, '1', o.originalMemo);
  await waitForTransaction(o.rig, hash);
  const offered = await o.api.recordDeposit(o.draftId, hash);
  expect([offered.status, offered.body.error]).toEqual([422, 'deposit_memo_mismatch']);
  const looked = await o.api.raw<{ found: number; recorded: number }>('POST', '/api/qr/projects/' + o.draftId + '/deposits/scan', {});
  expect([looked.status, looked.body.found, looked.body.recorded]).toEqual([200, 0, 0]);
  expect((await fundingOf(o.api, o.draftId)).fundedAtomic, 'the draft stays at zero').toBe('0');
  const credited = await o.api.recordDeposit(o.originalId, hash);
  expect(credited.status).toBe(200);
  const originalAfter = await fundingOf(o.api, o.originalId);
  expect(BigInt(originalAfter.fundedAtomic)).toBe(BigInt(originalBefore.fundedAtomic) + xlm(1));
  expect(originalAfter.deposits.filter((d) => d.txHash === hash).map((d) => d.amountAtomic)).toEqual([String(xlm(1))]);
  const again = await o.api.recordDeposit(o.draftId, hash);
  expect([again.status, again.body.error]).toEqual([409, 'deposit_already_used']);
  const draftAfter = await fundingOf(o.api, o.draftId);
  expect([draftAfter.fundedAtomic, draftAfter.deposits, draftAfter.deposit!.memo]).toEqual(['0', [], draftBefore.deposit!.memo]);
}

/** A guest opens a gift or ticket link, gives a wallet and collects; the receipt says confirmed. */
async function collect(page: Page, link: string, wallet: string) {
  await gotoClaim(page, link);
  await expect(page.getByTestId('claim-amount')).toHaveText(xlmText(3));
  await page.getByTestId('wallet-address-input').fill(wallet);
  await page.getByTestId('claim-confirm').click();
  await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
}

/**
 * A project with nothing set up is not a previous campaign: the server refuses to run it again, makes nothing, and the
 * page offers no such button.
 */
async function expectNotYetACampaign(api: StudioApi, page: Page, projectId: string, key: string) {
  const projects = await db((p) => p.project.count());
  const refused = await api.raw('POST', '/api/qr/projects/' + projectId + '/run-again', { name: 'Too early', idempotencyKey: key });
  expect([refused.status, refused.body.error]).toEqual([409, 'nothing_to_run_again']);
  expect(await db((p) => p.project.count()), 'a refused press makes no project').toBe(projects);
  await expect(page.getByTestId('run-again')).toHaveCount(0);
}

/** Two recipients typed by hand into the Add recipients dialog (already open), 3 XLM each. */
async function addTwoByHand(page: Page, people: Array<{ name: string; email: string }>) {
  await page.getByTestId('recipients-mode-manual').click();
  for (const person of people) {
    await page.getByTestId('manual-name').fill(person.name);
    await page.getByTestId('manual-email').fill(person.email);
    await page.getByTestId('manual-amount').fill('3');
    await page.getByTestId('manual-add').click();
  }
  await page.getByTestId('recipients-submit').click();
  await expect(page.getByTestId('recipient-row')).toHaveCount(people.length);
}

const statuses = (page: Page) => page.getByTestId('recipient-row').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-status')).sort());

test('Run it again, a Standard project: the draft carries the design, the message and the suggested amount, and nothing else', async ({ browser }, testInfo) => {
  test.skip(loadRig().mode !== 'sim', 'the walk uses the dev wallet, the test database and the local inbox: sim only');
  test.setTimeout(12 * MINUTE);
  const rig = loadRig();
  const run = Date.now().toString(36);
  const people = await preparePeople(rig, { freshGuestB: false });
  const api = await StudioApi.signIn(rig, people.host);
  const studio = await hostBrowser(browser, rig, people.host);
  const page = studio.page;
  await ownMinute(page);
  const first = [{ name: 'Maya (test persona)', email: 'maya+' + run + '@inbox.test' }, { name: 'Lee (test persona)', email: 'lee+' + run + '@inbox.test' }];
  const second = [{ name: 'Noor (test persona)', email: 'noor+' + run + '@inbox.test' }, { name: 'Sam (test persona)', email: 'sam+' + run + '@inbox.test' }];
  const originalName = 'Launch night thanks ' + run;
  const draftName = 'Spring thanks ' + run;
  let originalId = '';
  let draftId = '';
  let originalMemo = '';
  let distribution = '';

  try {
    await test.step('1. the original campaign: two gifts of 3 XLM with a design, a message and a signature, funded, sent, one collected', async () => {
      originalId = await createStandardInWizard(page, { name: originalName, budgetXlm: 6 });
      await addTwoByHand(page, first);
      await page.goto('/studio/projects/' + originalId);
      // The host writes the campaign's message and its signature on the Studio page, at Prepare funding.
      await page.getByTestId('standard-note').fill(GIFT_NOTE);
      await page.getByTestId('standard-sender-name').fill(SIGNED);
      await page.getByTestId('standard-prepare-funding').click();
      await expect(page.getByTestId('funding-amount-due')).toHaveText(xlmText(6));
      await expect(page.getByTestId('standard-note')).toHaveValue(GIFT_NOTE);
      await expect(page.getByTestId('standard-sender-name')).toHaveValue(SIGNED);
      // Studio has no screen for a Standard project's look (the front page chooses one, for one gift at a time), so the
      // look alone is given to the same prepare request through the API. The words are the ones typed above.
      const looked = await api.raw('POST', '/api/qr/projects/' + originalId + '/standard/prepare', { presentation: CARD_LOOK });
      expect(looked.status).toBe(200);
      await page.reload();
      await expect(page.getByTestId('standard-note'), 'the typed message is still the stored one').toHaveValue(GIFT_NOTE);
      await expect(page.getByTestId('standard-sender-name')).toHaveValue(SIGNED);
      await page.getByTestId('fund-with-wallet').click();
      await expect(page.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 90_000 });
      const funding = await fundingOf(api, originalId);
      originalMemo = funding.deposit!.memo;
      distribution = funding.deposit!.destination;
      const since = new Date();
      await page.getByTestId('standard-expiry-minutes').fill('30');
      await page.getByTestId('standard-send').click();
      await expect.poll(() => statuses(page)).toEqual(['issued', 'issued']);
      const mail = await waitForOneMail(rig, { to: first[0].email, since });
      await waitForOneMail(rig, { to: first[1].email, since });
      expect(mail.subject).toBe(SIGNED + ' sent you a gift');
      const guestOne = await guestBrowser(browser, rig, true);
      await collect(guestOne.page, mail.links.find((l) => l.includes('/claim-pass/'))!, Keypair.random().publicKey());
      await guestOne.context.close();
      // Her receipt follows the payment by a few seconds. It belongs to this gift, so it is here before anything is counted below.
      await waitForOneMail(rig, { to: first[0].email, subject: /^Receipt: / });
      await page.reload();
      await expectCounters(page, { funded: 6, paid: 3, reserved: 3, available: 0, refunded: 0 });
    });

    await test.step('2. I-1 I-6: Run it again, named and pressed twice in one go, opens one new draft that says what it starts from', async () => {
      await settled();
      const before = {
        counts: await sendingAndHolding(rig, { host: people.host.publicKey(), distribution }),
        records: await storedRecords(originalId),
        shown: await shownOf(api, originalId),
        projects: await db((p) => p.project.count({ where: { ownerWallet: people.host.publicKey() } })),
      };
      draftId = await pressRunItAgain(page, originalId, draftName);
      const notice = page.getByTestId('run-again-notice');
      await expect(notice).toBeVisible();
      await expect(page.getByTestId('run-again-design')).toHaveText('Design: Mountain High');
      await expect(page.getByTestId('run-again-message')).toHaveText('Message: “' + GIFT_NOTE + '” signed “' + SIGNED + '”');
      await expect(page.getByTestId('run-again-suggestion')).toHaveText('Suggested: 2 gifts of 3 XLM each (6 XLM in all)');
      await expect(notice).toContainText('Nothing has been sent or paid');
      await expect(page.getByText('Standard Project • XLM • DRAFT')).toBeVisible();
      await expect(page.getByRole('heading', { name: draftName })).toBeVisible();
      await expect(page.getByText('No recipients yet')).toBeVisible();
      await expect(page.getByTestId('standard-total-due')).toHaveText(xlmText(0));
      await expect(page.getByTestId('recipient-row')).toHaveCount(0);
      await expect(page.getByTestId('standard-prepare-funding')).toBeDisabled();
      // Nothing of the original's people is on the new page.
      const body = await page.locator('main').first().innerText();
      for (const person of first) expect(body.includes(person.email) || body.includes(person.name), 'a recipient of the original is on the draft page').toBe(false);
      expect(body.includes(originalMemo), 'the deposit memo of the original is on the draft page').toBe(false);
      await test.step('I-2 I-3 I-4: the draft is clean, nothing was sent or held, the original is unchanged', () =>
        expectCleanDraft({ rig, api, page, browser, testInfo, people, distribution, originalId, draftId, kind: 'STANDARD', name: draftName, budget: 6, before, start: STANDARD_START }));
    });

    await test.step('3. I-5: the draft needs its own roster and its own review; the suggested amount is offered, the design and message are applied when funding is prepared', async () => {
      const early = await api.sendGifts(draftId, 30);
      expect([early.status, early.body.error]).toEqual([400, 'not_prepared']);
      await expectNotYetACampaign(api, page, draftId, 'again-early-a-' + run);
      await page.getByTestId('add-recipients').click();
      await page.getByTestId('recipients-mode-contacts').click();
      await expect(page.getByTestId('contacts-amount')).toHaveValue('3');
      await addTwoByHand(page, second);
      await expect(page.getByTestId('standard-total-due')).toHaveText(xlmText(6));
      // A roster alone is not a campaign either: its funding has not been prepared.
      await expectNotYetACampaign(api, page, draftId, 'again-early-b-' + run);
      await expect(page.getByTestId('standard-note'), 'the notice is the one place for the words until funding is prepared').toHaveCount(0);
      await test.step('S2: the host reviews the words: a number and a recipient\'s name are refused, then a new message and signature are saved', async () => {
        const notice = page.getByTestId('run-again-notice');
        await page.getByTestId('run-again-edit-words').click();
        await expect(page.getByTestId('run-again-note')).toHaveValue(GIFT_NOTE);
        await expect(page.getByTestId('run-again-sender')).toHaveValue(SIGNED);
        await page.getByTestId('run-again-note').fill('See you at 6 for round two.');
        await page.getByTestId('run-again-save-words').click();
        await expect(notice.getByRole('alert')).toContainText('plain words only: no number, address, link or payment reference');
        await page.getByTestId('run-again-note').fill('Thank you Noor and everyone.');
        await page.getByTestId('run-again-save-words').click();
        await expect(notice.getByRole('alert')).toContainText('cannot name one of the recipients on this draft');
        // Neither refusal stored anything.
        expect((await db((p) => p.project.findUniqueOrThrow({ where: { id: draftId } }))).startsFrom).toEqual(STANDARD_START);
        await page.getByTestId('run-again-note').fill(EDITED_NOTE);
        await page.getByTestId('run-again-sender').fill(EDITED_SIGNED);
        await page.getByTestId('run-again-save-words').click();
        await expect(page.getByTestId('run-again-message')).toHaveText('Message: “' + EDITED_NOTE + '” signed “' + EDITED_SIGNED + '”');
        await expect(page.getByTestId('run-again-design')).toHaveText('Design: Mountain High');
        expect((await db((p) => p.project.findUniqueOrThrow({ where: { id: draftId } }))).startsFrom).toEqual({ ...STANDARD_START, note: EDITED_NOTE, senderName: EDITED_SIGNED });
      });
      await page.getByTestId('standard-prepare-funding').click();
      await expect(page.getByTestId('funding-amount-due')).toHaveText(xlmText(6));
      await expect(page.getByTestId('funding-status')).toHaveText(/Not funded/);
      await expect(page.getByTestId('standard-send')).toBeDisabled();
      await expect(page.getByTestId('run-again-notice')).toHaveCount(0);
      const draft = await detailOf(api, draftId);
      expect(draft.project.qrEvent!.metadata).toEqual({ presentation: CARD_LOOK, note: EDITED_NOTE, senderName: EDITED_SIGNED });
      // The stored start stays as a record of where the draft began, with the words the host chose; the page no longer shows or uses it.
      expect(draft.project.startsFrom).toEqual({ ...STANDARD_START, note: EDITED_NOTE, senderName: EDITED_SIGNED });
      expect(draft.project.qrEvent!.depositMemo).not.toBe(originalMemo);
      await expect(page.getByTestId('funding-memo')).toHaveText(draft.project.qrEvent!.depositMemo);
      // Prepared, it is set up: from here it can itself be run again, and the page offers it. The words are now the
      // ledger's, shown in the fields of this step, where the host can still change them until the first gift is sent.
      await expect(page.getByTestId('run-again')).toBeVisible();
      await expect(page.getByTestId('standard-note')).toHaveValue(EDITED_NOTE);
      await expect(page.getByTestId('standard-sender-name')).toHaveValue(EDITED_SIGNED);
    });

    await test.step('4. I-5: a payment carrying the memo of the original credits the original only; the draft stays at zero', async () => {
      await expectOldMemoCreditsOriginalOnly({ rig, api, people, distribution, originalId, originalMemo, draftId });
      await page.reload();
      await expect(page.getByTestId('funding-status')).toHaveText(/Not funded/);
      await expect(page.getByTestId('funding-amount-due')).toHaveText(xlmText(6));
    });

    await test.step('5. the draft is an ordinary draft: funded with the wallet, sent, and collected with the carried design and message', async () => {
      const originalNow = await storedRecords(originalId); // with the late 1 XLM of step 4, which is the original's own
      await page.getByTestId('fund-with-wallet').click();
      await expect(page.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 90_000 });
      await expectCounters(page, { funded: 6, paid: 0, reserved: 0, available: 6, refunded: 0 });
      const since = new Date();
      await page.getByTestId('standard-expiry-minutes').fill('30');
      await page.getByTestId('standard-send').click();
      await expect.poll(() => statuses(page)).toEqual(['issued', 'issued']);
      const mail = await waitForOneMail(rig, { to: second[0].email, since });
      await waitForOneMail(rig, { to: second[1].email, since });
      expect(mail.subject).toBe(EDITED_SIGNED + ' sent you a gift');
      const link = mail.links.find((l) => l.includes('/claim-pass/'))!;
      const gift = await guest.pass(rig, new URL(link).pathname.split('/').pop()!);
      expect([gift.body.note, gift.body.senderName, gift.body.presentation?.skin, gift.body.presentation?.wrap]).toEqual([EDITED_NOTE, EDITED_SIGNED, 'silver', 'card']);
      const wallet = Keypair.random().publicKey();
      const guestTwo = await guestBrowser(browser, rig, true);
      await collect(guestTwo.page, link, wallet);
      await guestTwo.context.close();
      await expect.poll(() => balance(rig, wallet), { timeout: RECEIPT_TIMEOUT }).toBe(xlm(3));
      await page.reload();
      await expectCounters(page, { funded: 6, paid: 3, reserved: 3, available: 0, refunded: 0 });
      // Running the new campaign, with its own words, changed nothing of the original, and wrote to none of its people.
      await settled();
      expect(await storedRecords(originalId), 'the stored records of the original, after the new campaign ran').toEqual(originalNow);
      // The first of them collected her gift, so she has its receipt beside its email.
      expect(await Promise.all(first.map(async (person) => (await listMail(rig, { to: person.email })).length))).toEqual([2, 1]);
    });
  } finally {
    await studio.context.close();
  }
});

test('Run it again, a QR event: the draft carries the ticket design, the gift count and the amount, and nothing else', async ({ browser }, testInfo) => {
  test.skip(loadRig().mode !== 'sim', 'the walk uses the dev wallet, the test database and the local inbox: sim only');
  test.setTimeout(12 * MINUTE);
  const rig = loadRig();
  const run = Date.now().toString(36);
  const people = await preparePeople(rig, { freshGuestB: false });
  const api = await StudioApi.signIn(rig, people.host);
  const studio = await hostBrowser(browser, rig, people.host);
  const page = studio.page;
  await ownMinute(page);
  const originalName = 'Volunteer Night ' + run;
  const draftName = 'Volunteer Night, spring ' + run;
  const dateOf = (instant: Date) => instant.toISOString().slice(0, 10);
  const timeOf = (instant: Date) => instant.toISOString().slice(11, 16);
  let originalId = '';
  let draftId = '';
  let originalMemo = '';
  let distribution = '';
  let original: Detail['project']['qrEvent'] = null;

  /**
   * The schedule step of the wizard, as a host fills it, with no grace. The start stays the wizard's own "now" unless
   * the event began earlier. The wizard works to the minute and a whole walk can fit inside one, so the original is
   * given times of its own (it began ten minutes ago and ends in fifty): the draft's times can then never be equal
   * to them by chance, only by being copied.
   */
  const setSchedule = async ({ beganMinutesAgo = 0, endsInMinutes }: { beganMinutesAgo?: number; endsInMinutes: number }) => {
    await expect(page.getByTestId('wizard-timezone')).toHaveText('UTC');
    if (beganMinutesAgo) {
      const startAt = toMinute(Date.now() - beganMinutesAgo * MINUTE);
      await page.getByTestId('wizard-start-date').fill(dateOf(startAt));
      await page.getByTestId('wizard-start-time').fill(timeOf(startAt));
    }
    const endAt = toMinute(Date.now() + endsInMinutes * MINUTE);
    await page.getByTestId('wizard-end-date').fill(dateOf(endAt));
    await page.getByTestId('wizard-end-time').fill(timeOf(endAt));
    await page.getByTestId('wizard-grace').fill('0');
  };
  const fundAndGoLive = async (projectId: string) => {
    await page.getByTestId('fund-with-wallet').click();
    await expect(page.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 90_000 });
    await page.getByTestId('activate-project').click();
    await expect.poll(async () => (await detailOf(api, projectId)).project.status, { timeout: 30_000 }).toBe('ACTIVE');
  };

  try {
    await test.step('1. the original event: two tickets of 3 XLM in the Coral design, funded, live, one claimed, ended, the rest taken back', async () => {
      await page.goto('/studio/projects');
      await page.getByTestId('wizard-open').first().click();
      await page.getByTestId('wizard-kind-qr').click();
      await page.getByTestId('wizard-name').fill(originalName);
      await page.getByTestId('wizard-budget').fill('6');
      await page.getByTestId('wizard-next').click();
      await setSchedule({ beganMinutesAgo: 10, endsInMinutes: 50 });
      await page.getByTestId('wizard-pool-size').fill('2');
      await page.getByTestId('wizard-amount').fill('3');
      await page.getByTestId('wizard-next').click();
      await page.getByTestId('wizard-code-count').fill('2');
      await page.getByTestId('wizard-skin').selectOption('coral');
      await pressToCreate(page, () => page.getByTestId('wizard-submit').click(), { count: 2 });
      await page.waitForURL(/\/studio\/projects\/[^/?#]+(#.*)?$/);
      originalId = new URL(page.url()).pathname.split('/').pop()!;
      const funding = await fundingOf(api, originalId);
      originalMemo = funding.deposit!.memo;
      distribution = funding.deposit!.destination;
      await fundAndGoLive(originalId);
      const [ticket] = await retry429(() => api.tickets(originalId));
      const guestOne = await guestBrowser(browser, rig, true);
      await collect(guestOne.page, ticket.url, Keypair.random().publicKey());
      await guestOne.context.close();
      await page.reload();
      await page.getByTestId('end-event').click();
      await page.getByTestId('end-event-confirm').click();
      await expect.poll(async () => (await detailOf(api, originalId)).project.status, { timeout: 30_000 }).toBe('ENDED');
      await page.getByTestId('refund-unspent').click();
      await page.getByTestId('refund-confirm').click();
      await expect(page.getByTestId('refund-status')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
      await page.reload();
      await expectCounters(page, { funded: 6, paid: 3, reserved: 0, available: 0, refunded: 3 });
      original = (await detailOf(api, originalId)).project.qrEvent;
    });

    await test.step('2. I-1 I-6: Run it again, named and pressed twice in one go, opens one new draft that says what it starts from', async () => {
      await settled();
      const before = {
        counts: await sendingAndHolding(rig, { host: people.host.publicKey(), distribution }),
        records: await storedRecords(originalId),
        shown: await shownOf(api, originalId),
        projects: await db((p) => p.project.count({ where: { ownerWallet: people.host.publicKey() } })),
      };
      draftId = await pressRunItAgain(page, originalId, draftName);
      const notice = page.getByTestId('run-again-notice');
      await expect(notice).toBeVisible();
      await expect(page.getByTestId('run-again-design')).toHaveText('Design: Coral');
      await expect(page.getByTestId('run-again-suggestion')).toHaveText('Suggested: 2 gifts of 3 XLM each (6 XLM in all)');
      await expect(page.getByTestId('run-again-message')).toHaveCount(0);
      await expect(notice).toContainText('Nothing has been sent or paid');
      await expect(notice).toContainText('set a new schedule, make new tickets and fund it');
      await expect(page.getByRole('heading', { name: draftName })).toBeVisible();
      // S4: it is not shown as a creation that stopped.
      await expect(page.getByText('New draft • XLM • budget 6 XLM')).toBeVisible();
      await expect(page.getByTestId('draft-unfinished')).toContainText('This draft was started from an earlier project. Its event is not set up yet');
      await expect(page.getByTestId('draft-unfinished')).not.toContainText('stopped');
      // No money, tickets or schedule of any kind are on the new page.
      for (const id of ['funding-status', 'fund-with-wallet', 'activate-project', 'ticket-row', 'payout-row', 'event-window-badge']) await expect(page.getByTestId(id)).toHaveCount(0);
      const body = await page.locator('main').first().innerText();
      expect(body.includes(originalMemo), 'the deposit memo of the original is on the draft page').toBe(false);
      expect(original!.codes.some((ticket) => body.includes(ticket.code)), 'a ticket code of the original is on the draft page').toBe(false);
      await test.step('I-2 I-3 I-4: the draft is clean, nothing was sent or held, the original is unchanged', () =>
        expectCleanDraft({ rig, api, page, browser, testInfo, people, distribution, originalId, draftId, kind: 'QR_EVENT', name: draftName, budget: 6, before, start: EVENT_START }));
    });

    await test.step('3. I-5: the draft needs its own schedule and tickets; the wizard offers the count, the amount and the design, and the dates are its own', async () => {
      const early = await api.activate(draftId);
      expect([early.status, early.body.error]).toEqual([400, 'not_qr_event']);
      await expectNotYetACampaign(api, page, draftId, 'again-early-q-' + run);
      const openedWizardAt = Date.now();
      await page.getByTestId('draft-finish').click();
      await expect(page.getByTestId('wizard-pool-size')).toHaveValue('2');
      await expect(page.getByTestId('wizard-amount')).toHaveValue('3');
      // The wizard proposes a start of its own, the minute it was opened, and never the original's.
      const proposed = [toMinute(openedWizardAt), toMinute(openedWizardAt + MINUTE)];
      const startShown = (await page.getByTestId('wizard-start-date').inputValue()) + 'T' + (await page.getByTestId('wizard-start-time').inputValue());
      expect(proposed.map((minute) => dateOf(minute) + 'T' + timeOf(minute))).toContain(startShown);
      expect(startShown).not.toBe(original!.startAt.slice(0, 16));
      await setSchedule({ endsInMinutes: 60 });
      await page.getByTestId('wizard-next').click();
      await expect(page.getByTestId('wizard-skin')).toHaveValue('coral');
      await expect(page.getByTestId('wizard-code-count')).toHaveValue('2');
      await pressToCreate(page, () => page.getByTestId('wizard-submit').click()); // the draft is a project already: only its event is made
      await page.waitForURL(/#funding$/);
      await expect(page.getByTestId('funding-status')).toHaveText(/Not funded/);
      await expect(page.getByTestId('run-again-notice')).toHaveCount(0);
      const event = (await detailOf(api, draftId)).project.qrEvent!;
      expect([event.poolSize, event.amountAtomic, event.generated, event.codes.length]).toEqual([2, String(xlm(3)), 2, 2]);
      expect(event.metadata).toEqual({ presentation: CORAL_LOOK });
      // The stored start stays as a record of where the draft began; the page no longer shows or uses it.
      expect((await detailOf(api, draftId)).project.startsFrom).toEqual(EVENT_START);
      expect(event.depositMemo, 'a deposit memo of its own').not.toBe(originalMemo);
      expect(event.id).not.toBe(original!.id);
      expect(proposed.map((minute) => minute.getTime()), 'it starts the minute its host set it up').toContain(Date.parse(event.startAt));
      expect(Date.parse(event.startAt), 'and not when the original did').toBeGreaterThan(Date.parse(original!.startAt) + 5 * MINUTE);
      expect(Date.parse(event.endAt), 'it ends when its host said, not when the original did').toBeGreaterThan(Date.parse(original!.endAt) + 5 * MINUTE);
      expect(event.codes.filter((ticket) => original!.codes.some((old) => old.code === ticket.code || old.id === ticket.id)), 'no ticket of the original is a ticket of the draft').toEqual([]);
      expect(event.codes.map((ticket) => ticket.status)).toEqual(['ACTIVE', 'ACTIVE']);
      await expect(page.getByTestId('funding-memo')).toHaveText(event.depositMemo);
      // With its event set up it can itself be run again, and the page offers it.
      await expect(page.getByTestId('run-again')).toBeVisible();
    });

    await test.step('4. I-5: a payment carrying the memo of the original credits the original only; the draft stays at zero', async () => {
      await expectOldMemoCreditsOriginalOnly({ rig, api, people, distribution, originalId, originalMemo, draftId });
      await page.reload();
      await expect(page.getByTestId('funding-status')).toHaveText(/Not funded/);
      await expect(page.getByTestId('funding-amount-due')).toHaveText(xlmText(6));
      const unfunded = await api.activate(draftId);
      expect([unfunded.status, unfunded.body.error]).toEqual([409, 'funding_required']);
    });

    await test.step('5. the draft is an ordinary draft: funded with the wallet, made live, and one of its own tickets is claimed', async () => {
      const originalNow = await storedRecords(originalId); // with the late 1 XLM of step 4, which is the original's own
      await fundAndGoLive(draftId);
      const [ticket] = await retry429(() => api.tickets(draftId));
      const wallet = Keypair.random().publicKey();
      const guestTwo = await guestBrowser(browser, rig, true);
      await collect(guestTwo.page, ticket.url, wallet);
      await guestTwo.context.close();
      await expect.poll(() => balance(rig, wallet), { timeout: RECEIPT_TIMEOUT }).toBe(xlm(3));
      await page.reload();
      await expectCounters(page, { funded: 6, paid: 3, reserved: 0, available: 3, refunded: 0 });
      // A ticket of the original is still what it was: used, or never used and now closed. The new event did not reopen it.
      const unused = original!.codes.find((old) => old.status === 'ACTIVE')!;
      const stale = await guest.claim(rig, unused.code, Keypair.random().publicKey());
      expect(stale.status, 'an unused ticket of the ended original cannot be claimed').not.toBe(200);
      await settled();
      expect(await storedRecords(originalId), 'the stored records of the original, after the new event ran').toEqual(originalNow);
    });
  } finally {
    await studio.context.close();
  }
});

test('A signature typed at Prepare funding is what a gift to a wallet shows its recipient (only on a rig started with RIG_BOUND_GIFTS=1)', async ({ browser }) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'the walk uses the dev wallet, the test database and the local inbox: sim only');
  const settings = (await (await fetch(rig.web + '/api/qr/settings')).json()) as { boundGifts?: boolean };
  test.skip(settings.boundGifts !== true, 'this rig was started without RIG_BOUND_GIFTS=1: gifts to a wallet are off');
  test.setTimeout(8 * MINUTE);
  const run = Date.now().toString(36);
  const people = await preparePeople(rig, { freshGuestB: false });
  const api = await StudioApi.signIn(rig, people.host);
  const studio = await hostBrowser(browser, rig, people.host);
  const page = studio.page;
  await ownMinute(page);
  const recipient = { name: 'Maya (test persona)', wallet: people.guestA.publicKey() };
  let hers: Awaited<ReturnType<typeof hostBrowser>> | null = null;
  try {
    // A Standard project with one recipient bound to her wallet, as the wallet-gift screens make one.
    const made = await api.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: 'Wallet thanks ' + run, assetCode: 'XLM', budget: '3' });
    const projectId = made.body.project.id;
    const bound = await api.raw('POST', '/api/recipients', { projectId, name: recipient.name, amount: '3', wallet: recipient.wallet, network: rig.networkPassphrase });
    expect(bound.status, 'the recipient is bound to her wallet').toBe(200);

    await test.step('the host types only a signature at Prepare funding, funds and sends', async () => {
      await page.goto('/studio/projects/' + projectId);
      await page.getByTestId('standard-sender-name').fill(SIGNED);
      await page.getByTestId('standard-prepare-funding').click();
      await expect(page.getByTestId('funding-amount-due')).toHaveText(xlmText(3));
      await page.getByTestId('fund-with-wallet').click();
      await expect(page.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: 90_000 });
      // A recipient added by wallet gets no email (the page says so): the host shares the link. The signature in an
      // email is the Standard walk's, above: its recipients read "<signature> sent you a gift".
      await page.getByTestId('standard-send').click();
      await expect(page.getByTestId('bound-confirm-wallet')).toHaveText(recipient.wallet);
      await page.getByTestId('bound-confirm-send').click();
      await expect(page.getByTestId('bound-record').getByTestId('bound-record-status')).toHaveText('Invitation created, waiting to be collected', { timeout: 60_000 });
    });

    await test.step('the Studio page shows the signature that went out, though there is no note', async () => {
      await page.reload();
      await expect(page.getByTestId('gift-own-signature')).toHaveText('Signed ' + SIGNED + ', with no note.');
      await expect(page.getByTestId('standard-sender-name')).toHaveCount(0);
    });

    await test.step('her gift page says who sent it, in place of "Its sender did not add a name"', async () => {
      const link = (await page.getByTestId('bound-record').getByTestId('bound-share-link').innerText()).trim();
      hers = await hostBrowser(browser, rig, people.guestA);
      const gift = hers.page;
      await gift.goto(link);
      await expect(async () => {
        if (await gift.getByTestId('bound-gift-collect').isVisible()) return;
        if (await gift.getByTestId('bound-gift-generic').isVisible()) await gift.getByTestId('connect-wallet').click({ timeout: 2000 }).catch(() => {});
        await expect(gift.getByTestId('bound-gift-collect')).toBeVisible({ timeout: 5000 });
      }).toPass({ timeout: 90_000 });
      await expect(gift.getByText(SIGNED + ' sent you a gift.')).toBeVisible();
      await expect(gift.getByTestId('bound-gift-unsigned')).toHaveCount(0);
      expect(await gift.locator('body').innerText()).not.toContain('did not add a name');
      // What she sees, kept with the run (her page holds no link and no key of hers).
      await gift.screenshot({ path: test.info().outputPath('wallet-gift-signed.png'), fullPage: true });
    });
  } finally {
    await (hers as Awaited<ReturnType<typeof hostBrowser>> | null)?.context.close();
    await studio.context.close();
  }
});
