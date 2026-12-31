import { randomUUID } from 'node:crypto';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  project: { findUnique: vi.fn(), update: vi.fn() },
  recipient: { findMany: vi.fn(), update: vi.fn(), create: vi.fn(), count: vi.fn() },
  qrEvent: { findUnique: vi.fn(), update: vi.fn() },
  claimPass: { create: vi.fn(), findUnique: vi.fn() },
  claimPassToken: { findUnique: vi.fn() },
  outbox: { create: vi.fn(), findFirst: vi.fn() },
  $queryRaw: vi.fn(),
}));
const hold = vi.hoisted(() => vi.fn());
vi.mock('../config/env.js', () => ({ env: { QR_BASE_URL: 'http://127.0.0.1' } }));
vi.mock('../db/client.js', () => ({ prisma: { ...mocks, $transaction: (run: (tx: unknown) => unknown) => run(mocks) } }));
vi.mock('../lib/funding.js', async load => ({
  ...await load<typeof import('../lib/funding.js')>(),
  loadFunding: async () => ({}), holdCapacity: hold,
  lockEventForSpend: async () => (await mocks.project.findUnique()).qrEvent,
}));
import standard from '../routes/standard.js';
import { mintSession } from '../lib/jwt.js';

const app = express().use(express.json()).use('/api/qr', standard);
const network = Networks.TESTNET;
const ownerWallet = Keypair.random().publicKey();
const wallets = Array.from({ length: 10 }, () => Keypair.random().publicKey());
const expected = wallets.map((wallet, i) => ({ email: '', wallet, amountAtomic: '30000000', network, username: 'Maya_' + i }));
const send = (shown: object[] = expected) => request(app).post('/api/qr/projects/p/standard/send')
  .auth(mintSession(ownerWallet, 'active'), { type: 'bearer' }).send({ expected: shown });
const fetchAccount = vi.fn();
const account = (id: string, signers = [{ key: id, type: 'ed25519_public_key', weight: 1 }]) =>
  Response.json({ account_id: id, signers, thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 } });
const rows = () => expected.map(({ wallet, username }, i) => ({
  id: 'r' + i, wallet, email: null, claimPassId: null, amount: { toFixed: () => '3' },
  metadata: { other: 'keep', bound: { network, username } },
}));
let visible: string[];
const lock = vi.fn();
beforeEach(() => {
  vi.stubEnv('JWT_SECRET', randomUUID());
  vi.stubEnv('VERIFIED_NAMES', 'true');
  vi.stubEnv('BOUND_GIFTS', 'true');
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:24080');
  vi.stubGlobal('fetch', fetchAccount.mockImplementation(async (url: string) => account(url.split('/').pop()!)));
  const project = {
    kind: 'STANDARD', id: 'p', ownerWallet, qrEvent: {
      id: 'q', projectId: 'p', eventType: 'DIRECT', poolSize: 1,
      amountAtomic: 300000000n, fundedAtomic: 300000000n, refundedAtomic: 0n,
    },
  };
  mocks.project.findUnique.mockResolvedValue(project);
  mocks.recipient.findMany.mockResolvedValue(rows());
  mocks.claimPass.create.mockResolvedValue({ id: 'pass' });
  visible = wallets;
  mocks.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) => {
    if (sql.join('').includes('FROM "Project"')) return [project];
    lock(sql.join(''));
    return expected.filter(e => visible.includes(e.wallet)).map(e => ({ wallet: e.wallet, name: e.username }));
  });
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('ten names, one send, ten destination reads and ten holds after the visibility lock', async () => {
  expect((await send()).body.sent).toBe(10);
  expect(fetchAccount).toHaveBeenCalledTimes(10);
  expect(lock).toHaveBeenCalledWith(expect.stringMatching(/"discoverable" = true.*FOR SHARE/s));
  expect(lock.mock.invocationCallOrder[0]).toBeLessThan(hold.mock.invocationCallOrder[0]);
  expect(mocks.claimPass.create.mock.calls.map(([input]) => input.data.boundWallet)).toEqual(wallets);
});

it('U9 refuses the whole send with every mismatched id before any hold', async () => {
  visible = wallets.slice(2);
  const result = await send();
  expect(result.status).toBe(409);
  expect(result.body).toMatchObject({ error: 'username_changed', ids: ['r0', 'r1'] });
  expect(hold).not.toHaveBeenCalled();
  expect(mocks.claimPass.create).not.toHaveBeenCalled();
});

it('compares exact spelling, including omission, and refuses a changed wallet on reconfirmation', async () => {
  for (const changes of [{ username: undefined }, { username: 'maya_0' }, { username: undefined, walletOnly: true, wallet: ownerWallet }]) {
    const result = await send([{ ...expected[0], ...changes }, ...expected.slice(1)]);
    expect(result.body.error).toBe('recipients_changed');
    expect(result.body.recipients[0].username).toBe('Maya_0');
  }
  expect(hold).not.toHaveBeenCalled();
  expect(mocks.recipient.update).not.toHaveBeenCalled();
});

it('after rollback refuses unsent names, then accepts explicit address-only confirmation without changing a wallet', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'false');
  const result = await send();
  expect(result.body).toMatchObject({ error: 'username_changed', ids: rows().map(r => r.id) });
  expect(hold).not.toHaveBeenCalled();
  expect(mocks.recipient.update).not.toHaveBeenCalled();
  expect((await send(expected.map(row => ({ ...row, username: undefined, walletOnly: true })))).body.sent).toBe(10);
  for (const row of rows()) {
    expect(mocks.recipient.update).toHaveBeenCalledWith({
      where: { id: row.id }, data: { metadata: { other: 'keep', bound: { network } } },
    });
  }
  expect(lock).not.toHaveBeenCalled();
});

it('does not check or remove a sent name on replay after rollback', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'false');
  mocks.recipient.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce(rows().map(r => ({ ...r, claimPassId: 'issued' })));
  expect((await send()).body.sent).toBe(0);
  expect(lock).not.toHaveBeenCalled();
  expect(fetchAccount).not.toHaveBeenCalled();
  expect(mocks.recipient.update).not.toHaveBeenCalled();
});

it.each(['ledger', 'directory'])('a %s outage before a named hold returns matching retry times and no send', async service => {
  if (service === 'ledger') fetchAccount.mockRejectedValueOnce(new Error('offline'));
  else mocks.$queryRaw.mockResolvedValueOnce([await mocks.project.findUnique()]).mockRejectedValueOnce(new Error('offline'));
  const answer = await send();
  expect(answer.status).toBe(503);
  expect(answer.headers['retry-after']).toBe('5');
  expect(answer.body).toMatchObject({ error: service === 'ledger' ? 'horizon_unavailable' : 'not_checked', retryAfterSeconds: 5 });
  expect(mocks.claimPass.create).not.toHaveBeenCalled();
  expect(hold).not.toHaveBeenCalled();
});

it.each(['wallet', 'legacy wallet', 'email'])('keeps the first %s recipient out of the second guest’s mail, reminder, pass and receipt', async kind => {
  const { default: qr } = await import('../routes/qr.js');
  const { renderClaimReminderEmail } = await import('../lib/studio-emails.js');
  const guest = express().use('/api/qr', qr);
  const first = 'maya@example.test';
  const second = 'ari@example.test';
  const project = await mocks.project.findUnique();
  const shortened = wallets[0].slice(0, 4) + '…' + wallets[0].slice(-4);
  project.name = kind === 'wallet' ? 'Gift to a wallet'
    : kind === 'legacy wallet' ? `Gift for Maya (${shortened})` : 'Gift for ' + first;
  project.assetCode = 'XLM';
  Object.assign(project.qrEvent, { amountAtomic: 60000000n, startAt: new Date(), endAt: new Date(), graceMinutes: 0 });
  const emailRow = (email: string) => ({ id: email, email, claimPassId: null, amount: { toFixed: () => '3' } });
  const seen = (email: string) => ({ email, amountAtomic: '30000000' });
  mocks.recipient.findMany.mockResolvedValue([
    kind !== 'email' ? { ...rows()[0], name: 'Maya' } : emailRow(first), emailRow(second),
  ]);
  expect((await send([kind !== 'email' ? expected[0] : seen(first), seen(second)])).body.sent).toBe(2);
  const mail = mocks.outbox.create.mock.calls.map(([arg]) => arg.data.payload).find(job => job.to === second);
  expect(mail.template).toBe('standard_gift');
  const pass = mocks.claimPass.create.mock.calls.map(([arg]) => arg.data).find(data => data.email === second);
  const reminder = renderClaimReminderEmail({
    kind: 'last_day', passKind: 'GIFT', eventName: project.name, amount: '3', assetCode: 'XLM',
    claimUrl: 'http://127.0.0.1/claim-pass/', expiresAt: pass.expiresAt,
  });
  const privateParts = ['Gift to a wallet', 'Maya', 'Maya_0', wallets[0], shortened, first];
  const check = (value: unknown) => {
    const text = JSON.stringify(value);
    for (const part of privateParts) expect(text.includes(part)).toBe(false);
  };
  check(mail.data);
  check(reminder);
  for (const status of ['ISSUED', 'REDEEMED']) {
    mocks.claimPass.findUnique.mockResolvedValue({ ...pass, id: 'second', project, status, issuedAt: new Date() });
    const result = await request(guest).get('/api/qr/passes/' + randomUUID());
    expect(result.status).toBe(200);
    expect(result.body.status).toBe(status);
    check(result.body);
    expect(result.body.projectName).toBeNull();
    if (status === 'REDEEMED') expect(result.body.eventName).toBeNull();
  }
});

it('a second signer after the named add does not change the wallet that gets the hold', async () => {
  const { default: recipients } = await import('../routes/recipients.js');
  const adding = express().use(express.json()).use('/api/recipients', recipients);
  const project = await mocks.project.findUnique();
  project.id = 'c' + randomUUID().replace(/-/g, '');
  project.qrEvent.projectId = project.id;
  project.qrEvent.amountAtomic = 30000000n;
  const { username, wallet } = expected[0];
  const signers = [{ key: wallet, type: 'ed25519_public_key', weight: 1 }];
  const counts: number[] = [];
  fetchAccount.mockImplementation(async () => {
    counts.push(signers.length);
    return account(wallet, signers);
  });
  mocks.$queryRaw.mockResolvedValue([{ network, wallet, name: username }]);
  mocks.recipient.findMany.mockResolvedValue([]);
  mocks.recipient.count.mockResolvedValue(0);
  mocks.recipient.create.mockImplementation(({ data }) => ({ ...data, id: 'r0', claimPassId: null }));
  const added = await request(adding).post('/api/recipients').auth(mintSession(ownerWallet, 'active'), { type: 'bearer' })
    .send({ projectId: project.id, name: 'Maya', username, wallet, network, amount: '3' });
  expect(added.status).toBe(200);
  expect(added.body.recipient.metadata.bound).toEqual({ username, network });
  signers.push({ key: Keypair.random().publicKey(), type: 'ed25519_public_key', weight: 1 });
  mocks.recipient.findMany.mockResolvedValue([{ ...added.body.recipient, amount: { toFixed: () => '3' } }]);
  mocks.$queryRaw.mockResolvedValueOnce([project]);
  const answer = await request(app).post('/api/qr/projects/' + project.id + '/standard/send')
    .auth(mintSession(ownerWallet, 'active'), { type: 'bearer' }).send({ expected: [expected[0]] });
  expect(counts).toEqual([1, 2]);
  expect(answer.body.sent).toBe(1);
  expect(hold).toHaveBeenCalledTimes(1);
  expect(mocks.claimPass.create.mock.calls[0][0].data.boundWallet).toBe(wallet);
});
