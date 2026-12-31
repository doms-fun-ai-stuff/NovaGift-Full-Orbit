import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import qr from '../routes/qr.js';
import thanks from '../routes/thanks.js';
import { matches } from './helpers/memory-db.js';

const lookup = vi.hoisted(() => vi.fn());
const db = vi.hoisted(() => ({
  $transaction: vi.fn(), claimPass: { findUnique: vi.fn() }, notification: { create: vi.fn() },
  claimPassToken: { findUnique: vi.fn() }, outbox: { findFirst: vi.fn(), findUnique: vi.fn() },
}));
vi.mock('../db/client.js', () => ({ prisma: db }));
vi.mock('../config/env.js', () => ({ env: {} }));
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../lib/funding.js', async (load) => ({
  ...await load<typeof import('../lib/funding.js')>(),
  horizonGet: lookup, distributionAddress: () => null, networkPassphrase: () => 'local simulation',
}));

const app = express().use(express.json()).use('/api/qr', qr).use('/api/thanks', thanks);
const hex = () => randomBytes(32).toString('hex');
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const valid = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
afterEach(() => vi.restoreAllMocks());

function fixture(count = 1, ticket = false) {
  lookup.mockReset().mockResolvedValue({});
  const wallet = Keypair.random().publicKey();
  const original = hex();
  const reminder = hex();
  const expiresAt = new Date(Date.now() + 3600000);
  const event = {
    id: 'event', projectId: 'project', eventType: ticket ? 'POOL' : 'DIRECT', poolSize: count,
    startAt: new Date(Date.now() - 60000), endAt: new Date(Date.now() + 60000), graceMinutes: 0,
    redemptionMode: 'DURING_EVENT_AND_AFTER', redemptionEndsAt: expiresAt,
    amountAtomic: 30_000_000n, fundedAtomic: 30_000_000n, paidAtomic: 0n, refundedAtomic: 0n, spentAtomic: 0n,
  };
  const project = {
    id: event.projectId, name: 'Gift', kind: ticket ? 'QR_EVENT' : 'STANDARD', assetCode: 'XLM',
    ownerWallet: Keypair.random().publicKey(), qrEvent: event, _count: { recipients: count },
  };
  const recipient = { id: 'guest', email: 'guest@example.invalid', amount: new Prisma.Decimal(3), channel: 'EMAIL', status: 'ISSUED', projectId: project.id };
  const pass = {
    id: 'pass', projectId: project.id, email: recipient.email, tokenHash: sha(original), status: 'ISSUED', replyKeyHash: null as string | null,
    issuedAt: new Date(), expiresAt, qrCodeId: ticket ? 'ticket' : null, claimTxHash: null as string | null,
    reservedAmount: new Prisma.Decimal('3'),
  };
  const token = { id: 'reminder', tokenHash: sha(reminder), usedAt: null as Date | null, expiresAt };
  const jobs: Record<string, unknown>[] = [];
  const notes: { text: string; createdAt: Date }[] = [];
  db.notification.create.mockImplementation(async ({ data }) => {
    const saved = { text: data.thankYou.create.text, createdAt: new Date() };
    notes.push(saved);
    return { thankYou: saved };
  });
  const read = () => ({ ...pass, project, recipient, thankYou: notes[0] ?? null });
  const find = async ({ where }: { where: Record<string, unknown> }) => matches(pass, where) ? read() : null;
  db.claimPass.findUnique.mockImplementation(find);
  db.claimPassToken.findUnique.mockImplementation(async ({ where }) =>
    matches(token, where) ? { ...token, claimPass: read() } : null);
  db.outbox.findFirst.mockImplementation(async () => jobs[0] ?? null);
  db.outbox.findUnique.mockImplementation(async () => jobs[0] ?? null);
  const queue = vi.fn();
  const attempted: { replyKeyHash?: string }[] = [];
  // Stage writes until the transaction callback succeeds. No real DB, mail or network.
  db.$transaction.mockImplementation(async (run) => {
    const changes: (() => void)[] = [];
    const outcome = await run({
      $queryRaw: async () => [event],
      claimPassToken: {
        ...db.claimPassToken,
        updateMany: async ({ data }: any) => { changes.push(() => Object.assign(token, data)); return { count: 1 }; },
      },
      claimPass: {
        ...db.claimPass, aggregate: async () => ({ _sum: { reservedAmount: null } }),
        updateMany: async ({ where, data }: any) => {
          if (!matches(pass, where)) return { count: 0 };
          attempted.push(data);
          changes.push(() => Object.assign(pass, data));
          return { count: 1 };
        },
      },
      qrEvent: { update: async () => {} }, qrCode: { updateMany: async () => ({ count: 1 }) },
      recipient: {
        findUnique: async () => recipient, count: async () => count,
        update: async ({ data }: any) => { changes.push(() => Object.assign(recipient, data)); },
      },
      outbox: { create: async ({ data }: any) => {
        await queue();
        changes.push(() => jobs.push({ id: 'job', ...data, txHash: null }));
      } },
    });
    changes.forEach((commit) => commit());
    return outcome;
  });
  const confirm = () => {
    pass.claimTxHash = hex();
    event.paidAtomic = event.amountAtomic;
    Object.assign(jobs[0], { confirmedAt: new Date(), txHash: pass.claimTxHash });
  };
  const url = (value: string) => '/api/qr/passes/' + value;
  const redeem = (value = original, target = wallet) => request(app).post(url(value) + '/redeem').send({ wallet: target });
  const receipt = (value = original) => request(app).get(url(value));
  const status = (value: string) => request(app).get('/api/thanks/gifts/job').set('Authorization', 'GiftReply ' + value);
  const send = (key: string, text: string) => request(app).post('/api/thanks/gifts/job').set('Authorization', 'GiftReply ' + key).send({ text });
  return { pass, recipient, token, original, reminder, jobs, attempted, queue, confirm, redeem, receipt, status, notes, send };
}

describe('reply key issuance', () => {
  it.each(['original', 'reminder'] as const)('only returns a key once when collecting by %s', async (via) => {
    const f = fixture();
    const before = await f.receipt();
    const collected = await f.redeem(f[via]);
    expect([before.status, collected.status, collected.body.success]).toEqual([200, 200, true]);
    const key = collected.body.replyKey;
    expect(valid(key)).toBe(true);
    expect([f.original, f.reminder].includes(key)).toBe(false);
    expect(f.pass.replyKeyHash === sha(key)).toBe(true);
    expect(f.token.usedAt !== null).toBe(via === 'reminder');
    expect((await f.status(key)).status).toBe(409);
    f.confirm();
    // Lost success response, back, refresh, original email and reminder all show at most the receipt.
    const again = await f.redeem();
    const other = await f.redeem(f.reminder);
    expect([again.status, again.body.error, other.status, other.body.error])
      .toEqual([400, 'already_redeemed', 400, via === 'reminder' ? 'token_used' : 'already_redeemed']);
    const responses = [await f.receipt(), await f.receipt(f.reminder), await f.status(key),
      await f.status(f.original), await f.status(f.reminder)];
    expect(responses.map(r => r.status)).toEqual([200, 200, 200, 401, 401]);
    expect(responses[0].body.payout.status).toBe('confirmed');
    expect(f.jobs).toHaveLength(1);
    const stored = JSON.stringify([f.pass, f.jobs, f.recipient, f.token, f.attempted]);
    expect(stored.includes(key)).toBe(false);
    for (const res of [before, again, other, ...responses]) {
      expect(res.text.includes(key) || res.text.includes(sha(key)) || 'replyKey' in res.body).toBe(false);
    }
  });

  it('keeps the faster tab’s key and first note after a typo, a slow wallet lookup and a lost Send', async () => {
    const f = fixture();
    const typo = await f.redeem(f.original, 'mistyped');
    expect([typo.status, 'replyKey' in typo.body, f.attempted.length]).toEqual([400, false, 0]);
    let notify!: () => void, resume!: () => void;
    const checking = new Promise<void>(resolve => { notify = resolve; });
    lookup.mockImplementationOnce(() => new Promise(resolve => {
      resume = () => resolve({});
      notify();
    }));
    const slow = Promise.resolve(f.redeem());
    await checking;
    const refresh = await f.receipt();
    const target = Keypair.random().publicKey();
    const fast = await f.redeem(f.reminder, target);
    resume();
    const late = await slow;
    expect([refresh.body.status, fast.status, late.status, late.body.error, 'replyKey' in late.body])
      .toEqual(['ISSUED', 200, 400, 'already_redeemed', false]);
    const key = fast.body.replyKey;
    expect(valid(key) && sha(key) === f.pass.replyKeyHash).toBe(true);
    expect(f.jobs.length).toBe(1);
    await f.send(key, 'Too early').expect(409);
    f.confirm();
    await f.send(key, 'Wonderful surprise').expect(200); // discard the response
    const recovered = await f.status(key).expect(200);
    expect(recovered.body).toEqual({ senderName: null, reply: { createdAt: expect.any(String) } });
    expect((await f.send(key, 'Other tab')).body).toEqual({ ...recovered.body, created: false });
    expect(f.notes.map(n => n.text)).toEqual(['Wonderful surprise']);
    for (const receipt of [await f.receipt(), await f.receipt(f.reminder)]) {
      expect(receipt.body.walletAddress === target && receipt.body.payout.destination === target).toBe(true);
      expect(receipt.text.includes(key) || receipt.text.includes(f.notes[0].text)).toBe(false);
    }
  });

  it('never stores or returns the provisional key if payout creation rolls back, then permits a fresh retry', async () => {
    const f = fixture();
    f.queue.mockRejectedValueOnce(new Error('queue unavailable'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = await f.redeem(f.reminder);
    expect([failed.status, 'replyKey' in failed.body, f.jobs.length, f.pass.status, f.pass.replyKeyHash,
      f.token.usedAt, f.recipient.status]).toEqual([500, false, 0, 'ISSUED', null, null, 'ISSUED']);
    expect(valid(f.attempted[0]?.replyKeyHash)).toBe(true);
    expect(JSON.stringify(error.mock.calls).includes(f.attempted[0].replyKeyHash!)).toBe(false);
    const retry = await f.redeem();
    expect([retry.status, valid(retry.body.replyKey), f.attempted[0].replyKeyHash === f.pass.replyKeyHash])
      .toEqual([200, true, false]);
    expect(f.pass.replyKeyHash === sha(retry.body.replyKey)).toBe(true);
  });

  it.each(['group', 'ticket'])('does not issue a key for a %s pass', async kind => {
    const f = fixture(kind === 'group' ? 2 : 1, kind === 'ticket');
    const response = await f.redeem();
    expect([response.status, 'replyKey' in response.body, f.pass.replyKeyHash]).toEqual([200, false, null]);
  });

  // Walk 2.1: the receipt said "only from the browser that collected this gift", in that very browser.
  it('the receipt says whether the gift went to several people, which is why there is no thank-you for it', async () => {
    const several = fixture(2);
    await several.redeem().expect(200);
    several.confirm();
    expect((await several.receipt()).body.sentToSeveral).toBe(true);
    const alone = fixture();
    await alone.redeem().expect(200);
    alone.confirm();
    expect((await alone.receipt()).body).not.toHaveProperty('sentToSeveral');
    alone.pass.replyKeyHash = null; // a gift to one person whose key was never given out: another reason, not this one
    expect((await alone.receipt()).body).not.toHaveProperty('sentToSeveral');
  });

  it('prevents caching on pass read and redeem, including errors, repeats and throttling', async () => {
    const f = fixture();
    const results = [await f.receipt(hex()), await f.redeem(hex()), await f.receipt(), await f.redeem(), await f.receipt()];
    for (let i = 0; i < 10; i++) results.push(await f.redeem());
    expect(results.map(r => r.status).slice(0, 5)).toEqual([404, 404, 200, 200, 200]);
    expect(results.at(-1)?.status).toBe(429);
    expect(results.every(r => r.headers['cache-control'] === 'private, no-store')).toBe(true);
  });
});

it.each(['LINK', 'QR'])('R2 one emailed %s gift gets a usable reply key after confirmation', async channel => {
  const f = fixture();
  f.recipient.channel = channel;
  f.recipient.email = ' Guest@Example.Invalid ';
  const collected = await f.redeem().expect(200);
  const key = collected.body.replyKey;
  expect(valid(key)).toBe(true);
  f.confirm();
  expect([(await f.status(key)).status, (await f.send(key, 'Thanks')).status, f.notes.length]).toEqual([200, 200, 1]);
});

it('R2 an unrelated recipient email cannot turn a pass into a personal email gift', async () => {
  const f = fixture();
  f.recipient.email = 'unrelated@example.invalid';
  const collected = await f.redeem().expect(200);
  expect([collected.body.success, f.pass.status, f.jobs.length]).toEqual([true, 'REDEEMED', 1]);
  expect('replyKey' in collected.body).toBe(false);
  expect(f.pass.replyKeyHash === null).toBe(true);
});
