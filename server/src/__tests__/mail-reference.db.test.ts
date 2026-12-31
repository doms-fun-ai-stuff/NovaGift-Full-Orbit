import './setup';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mailReference } from '../lib/studio-emails.js';

// The reference a mail shows (S29, decision D12), as the server really sends it: through the real routes and the
// real reminder job on PostgreSQL, read from the outgoing queue (the Outbox row) or, for the saved spot, from the
// call to the mail provider. The rig's simulated ledger answers Horizon so a gift can be funded and sent.
// Only on the throwaway, migrated database of scripts/rehearsal/db-suites.mjs. No public network, mail or wallet.
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
const { clock, mail } = vi.hoisted(() => ({
  clock: vi.fn(),
  mail: vi.fn(async (_message: { to: string; subject: string; html: string; text: string }) => ({ success: true, id: 'msg-test' })),
}));
vi.mock('../lib/clock.js', () => ({ now: clock }));
vi.mock('../config/env.js', () => ({ env: { QR_BASE_URL: 'http://localhost:5173', APP_BASE_URL: 'http://localhost:5173' } }));
vi.mock('../lib/email.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/email.js')>()), sendEmail: mail }));
vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});

const NETWORK = Networks.TESTNET;
const HOUR = 3_600_000;
const REFERENCE = /^NG-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
const presentation = { version: 1, assetVersion: 3, wrap: 'card', skin: 'silver', reveal: 'unfold', celebration: 'confetti' };
const unique = () => randomBytes(6).toString('hex');
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const distribution = Keypair.random();
const ENV_KEYS = ['HORIZON_URL', 'NETWORK_PASSPHRASE', 'DISTRIBUTION_SECRET', 'JWT_SECRET', 'USDC_PAYOUTS', 'MIN_XLM_ACTIVATION', 'BOUND_GIFTS'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

type Sim = { url: string; close(): Promise<void>; ledger: {
  friendbot(address: string): unknown; submit(xdr: string): { kind: string; record?: { hash: string } };
  account(id: string): { balance: string; sequence: string } | null;
} };
type Headers = Record<string, string>;
type Mail = { subject: string; html: string; text: string };

let prisma: PrismaClient;
let app: express.Express;
let sim: Sim;
let dir = '';
let offset = 0;
let mint: (wallet: string) => string;

const session = (wallet: string): Headers => ({ Authorization: 'Bearer ' + mint(wallet) });
const referenceIn = (text: string) => /^Reference: (.+)$/m.exec(text)?.[1] ?? null;
const tokenIn = (text: string) => /\/claim-pass\/([0-9a-f]{64})/.exec(text)?.[1] ?? '';
/** The mail a route or the reminder job put on the outgoing queue under this key. */
async function queuedMail(dedupeKey: string) {
  const job = await prisma.outbox.findUniqueOrThrow({ where: { dedupeKey } });
  expect(job.type).toBe('EMAIL_SEND');
  return job.payload as unknown as { template: string; to: string; data: Mail };
}

/** A real payment on the simulated ledger: the sender funds the project with the memo the server asked for. */
function pay(from: Keypair, memo: string, amount: string): string {
  const source = sim.ledger.account(from.publicKey());
  if (!source) throw new Error('the paying account is not on the simulated ledger');
  const tx = new TransactionBuilder(new Account(from.publicKey(), source.sequence), { fee: '100', networkPassphrase: NETWORK })
    .addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount }))
    .addMemo(Memo.text(memo)).setTimeout(60).build();
  tx.sign(from);
  const outcome = sim.ledger.submit(tx.toEnvelope().toXDR('base64'));
  if (outcome.kind !== 'included' || !outcome.record) throw new Error('the simulated ledger refused the deposit');
  return outcome.record.hash;
}

/** One gift of 3 XLM, funded on the ledger and sent through the real routes: emailed, or bound to a wallet. */
async function sentGift(options: { bound?: boolean; minutes?: number } = {}) {
  const sender = Keypair.random();
  sim.ledger.friendbot(sender.publicKey());
  const asSender = session(sender.publicKey());
  const email = 'friend-' + unique() + '@example.invalid';
  const wallet = Keypair.random().publicKey();
  if (options.bound) sim.ledger.friendbot(wallet);
  const bound = options.bound ? { wallet, network: NETWORK } : {};
  const project = (await request(app).post('/api/qr/projects').set(asSender)
    .send({ name: 'Thank-you gifts', assetCode: 'XLM', budget: '3' }).expect(200)).body.project as { id: string };
  const base = '/api/qr/projects/' + project.id;
  const recipient = (await request(app).post('/api/recipients').set(asSender)
    .send({ projectId: project.id, name: 'Friend', email, amount: '3', ...bound }).expect(200)).body.recipient as { id: string };
  const prepared = await request(app).post(base + '/standard/prepare').set(asSender)
    .send({ note: 'For the long nights.', senderName: 'Jules', presentation }).expect(200);
  await request(app).post(base + '/deposits').set(asSender).send({ txHash: pay(sender, prepared.body.funding.deposit.memo, '3') }).expect(200);
  const sent = await request(app).post(base + '/standard/send').set(asSender)
    .send({ expected: [{ email, amountAtomic: '30000000', ...bound }], ...(options.minutes ? { expiresInMinutes: options.minutes } : {}) }).expect(200);
  expect(sent.body.sent).toBe(1);
  const passes = await prisma.claimPass.findMany({ where: { projectId: project.id } });
  expect(passes).toHaveLength(1);
  return { projectId: project.id, recipientId: recipient.id, pass: passes[0], email, wallet };
}

/** A live, fully funded two-ticket POOL event (2 x 3 XLM): it began an hour ago and ends in an hour; collection ends in two days. */
async function liveEvent(owner: string) {
  const name = 'Volunteer Night ' + unique();
  const project = await prisma.project.create({
    data: { kind: 'QR_EVENT', name, assetCode: 'XLM', budget: '6', status: 'ACTIVE', ownerWallet: owner },
  });
  const event = await prisma.qrEvent.create({
    data: {
      projectId: project.id,
      startAt: new Date(Date.now() - HOUR),
      endAt: new Date(Date.now() + HOUR),
      eventType: 'POOL',
      poolSize: 2,
      amountAtomic: 30_000_000n,
      fundedAtomic: 60_000_000n,
      graceMinutes: 0,
      redemptionMode: 'DURING_EVENT_AND_AFTER',
      redemptionEndsAt: new Date(Date.now() + 48 * HOUR),
      depositMemo: 'NG-' + unique().toUpperCase().slice(0, 10),
    },
  });
  const tickets = [];
  for (let i = 0; i < 2; i++) tickets.push(await prisma.qrCode.create({ data: { eventId: event.id, code: unique().toUpperCase().slice(0, 8) } }));
  return { projectId: project.id, eventId: event.id, name, tickets };
}
const saveSpot = (ev: { projectId: string }, code: string, email: string) => request(app).post('/api/qr/passes/issue').send({ projectId: ev.projectId, email, code });
const passOf = (projectId: string, email: string) => prisma.claimPass.findUniqueOrThrow({ where: { projectId_email: { projectId, email } } });
const lineIn = (text: string, label: string) => new RegExp('^' + label + ': (.+)$', 'm').exec(text)?.[1] ?? null;
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

describe.skipIf(!RUN_DB_TESTS)('the reference in the mails the server sends, on PostgreSQL', () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ng-mail-reference-'));
    // @ts-expect-error The rig's simulated Horizon is plain JavaScript, started here in this process on a free loopback port.
    const { startSimHorizon } = await import('../../../scripts/rig/sim-horizon.mjs');
    sim = await startSimHorizon({ port: 0, stateFile: join(dir, 'ledger.json'), networkPassphrase: NETWORK });
    // Set before any route or the job is imported: several modules read these when they load.
    process.env.HORIZON_URL = sim.url;
    process.env.NETWORK_PASSPHRASE = NETWORK;
    process.env.DISTRIBUTION_SECRET = distribution.secret();
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.USDC_PAYOUTS = 'false';
    process.env.MIN_XLM_ACTIVATION = '3';
    sim.ledger.friendbot(distribution.publicKey());
    ({ prisma } = await import('../db/client.js'));
    mint = (await import('../lib/jwt.js')).mintSession;
    app = express().use(express.json())
      .use('/api/qr', (await import('../routes/standard.js')).default)
      .use('/api/qr', (await import('../routes/qr.js')).default)
      .use('/api/recipients', (await import('../routes/recipients.js')).default);
  }, 30_000);
  beforeEach(() => {
    offset = 0;
    clock.mockImplementation(() => new Date(Date.now() + offset));
    mail.mockClear();
    process.env.BOUND_GIFTS = 'false';
  });
  afterAll(async () => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await sim?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    await prisma?.$disconnect();
  });

  // ---------------------------------------------------------------------------------------------------------
  // routes/standard.ts: the gift mail
  // ---------------------------------------------------------------------------------------------------------
  it('an emailed gift: the mail on the queue carries the reference of the gift\'s pass, in plain text and in HTML', async () => {
    const gift = await sentGift();
    const queued = await queuedMail('standard_gift:' + gift.recipientId);
    const reference = mailReference(gift.pass.id) as string;
    expect(reference).toMatch(REFERENCE);
    expect([queued.template, queued.to, queued.data.subject]).toEqual(['standard_gift', gift.email, 'Jules sent you a gift']);
    expect(referenceIn(queued.data.text)).toBe(reference);
    expect(queued.data.html).toContain('>Reference</th>');
    expect(queued.data.html).toContain('>' + reference + '</td>');
    // The right record: the pass, which a reminder and a receipt of the same gift can name too. Not the recipient row or the project.
    for (const other of [gift.recipientId, gift.projectId]) expect(mailReference(other)).not.toBe(reference);
    // The link is still the pass's own, and still one mail for the gift.
    expect(sha(tokenIn(queued.data.text))).toBe(gift.pass.tokenHash);
    expect(await prisma.outbox.count({ where: { type: 'EMAIL_SEND', payload: { path: ['to'], equals: gift.email } } })).toBe(1);
  });

  it('a gift bound to a wallet: the mail on the queue still carries no reference', async () => {
    process.env.BOUND_GIFTS = 'true';
    const gift = await sentGift({ bound: true });
    expect([gift.pass.boundWallet, gift.pass.tokenHash]).toEqual([gift.wallet, 'bound:' + gift.pass.boundLocator]);
    const queued = await queuedMail('bound_gift:' + gift.recipientId);
    expect([queued.template, queued.to, queued.data.subject]).toEqual(['bound_gift', gift.email, 'A gift is waiting for you']);
    for (const part of [queued.data.subject, queued.data.html, queued.data.text]) expect(part).not.toMatch(/Reference|NG-[0-9A-Z]{4}/);
    expect(queued.data.text).toContain('http://localhost:5173/gift/' + gift.pass.boundLocator);
    expect(await prisma.outbox.findUnique({ where: { dedupeKey: 'standard_gift:' + gift.recipientId } })).toBeNull();
  });

  // ---------------------------------------------------------------------------------------------------------
  // jobs/claimpass-reminders.ts: the reminders
  // ---------------------------------------------------------------------------------------------------------
  it('a reminder carries the reference of the pass it reminds of: the last-day reminder of a gift, and the open reminder of a saved spot', async () => {
    const { runClaimPassReminders } = await import('../jobs/claimpass-reminders.js');
    // A gift that lives 25 hours, and a spot saved at an event that ends in an hour.
    const gift = await sentGift({ minutes: 1500 });
    const ev = await liveEvent(Keypair.random().publicKey());
    const email = 'guest-' + unique() + '@example.invalid';
    await saveSpot(ev, ev.tickets[0].code, email).expect(200);
    const spot = await passOf(ev.projectId, email);

    // Two hours on: the gift is inside its last day, and the event is over.
    const later = new Date(Date.now() + 2 * HOUR);
    await runClaimPassReminders(later);

    const lastDay = await queuedMail('claimpass_reminder:last_day:' + gift.pass.id);
    expect([lastDay.to, lastDay.data.subject]).toEqual([gift.email, 'Last day to collect your gift: Thank-you gifts']);
    expect(referenceIn(lastDay.data.text)).toBe(mailReference(gift.pass.id));
    expect(lastDay.data.html).toContain('>' + mailReference(gift.pass.id) + '</td>');
    // The same reference as the gift's own mail, under another link.
    const first = await queuedMail('standard_gift:' + gift.recipientId);
    expect(referenceIn(lastDay.data.text)).toBe(referenceIn(first.data.text));
    expect([tokenIn(lastDay.data.text).length, tokenIn(first.data.text).length]).toEqual([64, 64]);
    expect(tokenIn(lastDay.data.text)).not.toBe(tokenIn(first.data.text));

    const open = await queuedMail('claimpass_reminder:open:' + spot.id);
    expect([open.to, open.data.subject]).toEqual([email, 'Redemption Now Open: ' + ev.name]);
    expect(referenceIn(open.data.text)).toBe(mailReference(spot.id));
    expect(open.data.html).toContain('>' + mailReference(spot.id) + '</td>');

    // The job run again queues nothing more for either pass.
    await runClaimPassReminders(later);
    expect(await prisma.outbox.count({ where: { dedupeKey: { startsWith: 'claimpass_reminder:' }, OR: [{ dedupeKey: { endsWith: gift.pass.id } }, { dedupeKey: { endsWith: spot.id } }] } })).toBe(2);
  });

  // ---------------------------------------------------------------------------------------------------------
  // routes/qr.ts: the invitation and the saved spot
  // ---------------------------------------------------------------------------------------------------------
  it('an invitation: the mail on the queue carries the reference of its ticket, made from the ticket\'s id and never from its code', async () => {
    const host = Keypair.random().publicKey();
    const ev = await liveEvent(host);
    const [ticket] = ev.tickets;
    const email = 'invited-' + unique() + '@example.invalid';
    const invite = () => request(app).post('/api/qr/events/' + ev.eventId + '/invites').set(session(host)).send({ codeId: ticket.id, email });
    expect((await invite().expect(200)).body).toEqual({ invited: true });

    const queued = await queuedMail('qr_invite:' + ticket.id + ':' + email);
    const reference = mailReference(ticket.id) as string;
    expect(reference).toMatch(REFERENCE);
    expect([queued.template, queued.to, queued.data.subject]).toEqual(['studio_invite', email, 'You are invited: ' + ev.name]);
    expect(referenceIn(queued.data.text)).toBe(reference);
    expect(queued.data.html).toContain('>Reference</th>');
    expect(queued.data.html).toContain('>' + reference + '</td>');
    // From the ticket's id. The code is the secret of the link: it makes another label, and it is in the mail only inside the link.
    expect(mailReference(ticket.code)).not.toBe(reference);
    expect(queued.data.text).toContain('/qr-claim?code=' + ticket.code + '\n');
    expect(count(queued.data.text, ticket.code)).toBe(count(queued.data.text, '/qr-claim?code=' + ticket.code));

    // Sent again to the same address: still the one mail.
    await invite().expect(200);
    expect(await prisma.outbox.count({ where: { dedupeKey: { startsWith: 'qr_invite:' + ticket.id + ':' } } })).toBe(1);
  });

  it('a saved spot: the mail carries the reference of the spot\'s pass; sent again by the guest and then by the host it carries the same reference and the same deadline, and nothing is made, held or paid a second time', async () => {
    const host = Keypair.random().publicKey();
    const asHost = session(host);
    const ev = await liveEvent(host);
    const [ticket] = ev.tickets;
    const email = 'guest-' + unique() + '@example.invalid';
    const sent = () => mail.mock.calls.map(([message]) => message);
    /** Everything a second spot, a second hold or a payment would show in. */
    const stateOf = async () => {
      const funding = (await request(app).get('/api/qr/projects/' + ev.projectId + '/funding').set(asHost).expect(200)).body.funding as Record<string, string>;
      return {
        passes: (await prisma.claimPass.findMany({ where: { projectId: ev.projectId } }))
          .map((pass) => [pass.id, pass.status, pass.reservedAmount.toString(), pass.expiresAt.toISOString()]),
        money: ['fundedAtomic', 'reservedAtomic', 'availableAtomic', 'paidAtomic', 'excessAtomic', 'refundedAtomic'].map((key) => [key, funding[key]]),
        tickets: (await prisma.qrCode.findMany({ where: { eventId: ev.eventId }, orderBy: { id: 'asc' } })).map((code) => [code.id, code.status]),
        payouts: await prisma.outbox.count({ where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: ev.projectId } } }),
      };
    };

    await saveSpot(ev, ticket.code, email).expect(200);
    const pass = await passOf(ev.projectId, email);
    const reference = mailReference(pass.id) as string;
    const [first] = sent();
    expect([first.to, first.subject]).toEqual([email, 'Your spot is saved: ' + ev.name]);
    expect(referenceIn(first.text)).toBe(reference);
    expect(first.html).toContain('>Reference</th>');
    expect(first.html).toContain('>' + reference + '</td>');
    // The pass, not the ticket it holds: the spot's reminder is about the same pass and shows the same reference.
    expect(mailReference(ticket.id)).not.toBe(reference);
    const deadline = lineIn(first.text, 'Collect by');
    expect(deadline).toMatch(/ at \d+:\d\d [AP]M UTC$/);
    const held = await stateOf();
    expect([held.passes.length, held.money[1], held.payouts]).toEqual([1, ['reservedAtomic', '30000000'], 0]);

    // Half an hour later the guest has lost the link. A signed-out guest cannot request a replacement link.
    offset += HOUR / 2;
    const resend = '/api/qr/projects/' + ev.projectId + '/claim-passes/' + pass.id + '/resend';
    await request(app).post('/api/qr/passes/resend').send({ projectId: ev.projectId, email }).expect(404);
    await request(app).post(resend).send({}).expect(401);
    expect([sent().length, await stateOf()]).toEqual([1, held]);
    // The host sends it.
    const again = await request(app).post(resend).set(asHost).send({}).expect(200);
    const second = sent()[1];
    expect([second.to, referenceIn(second.text), lineIn(second.text, 'Collect by')]).toEqual([email, reference, deadline]);
    expect(again.body.expiresAt).toBe(pass.expiresAt.toISOString());
    // A new link, of the same pass.
    expect(tokenIn(second.text)).not.toBe(tokenIn(first.text));
    expect(sha(tokenIn(second.text))).toBe((await passOf(ev.projectId, email)).tokenHash);
    expect(await stateOf()).toEqual(held);

    // The host moves the end of collection a day out and sends the link once more: the spot keeps the deadline it was given.
    await prisma.qrEvent.update({ where: { id: ev.eventId }, data: { redemptionEndsAt: new Date(Date.now() + 72 * HOUR) } });
    offset += HOUR / 4;
    const byHost = await request(app).post(resend).set(asHost).send({}).expect(200);
    const third = sent()[2];
    expect([third.to, referenceIn(third.text), lineIn(third.text, 'Collect by')]).toEqual([email, reference, deadline]);
    expect(byHost.body.expiresAt).toBe(pass.expiresAt.toISOString());
    expect(tokenIn(third.text)).not.toBe(tokenIn(second.text));
    expect(sha(tokenIn(third.text))).toBe((await passOf(ev.projectId, email)).tokenHash);
    expect(sent()).toHaveLength(3);
    expect(await stateOf()).toEqual(held);
  });
});
