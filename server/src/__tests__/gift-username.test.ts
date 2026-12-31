import { randomUUID } from 'node:crypto';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MemoryDb } from './helpers/memory-db.js';

vi.mock('../db/client.js', async () => {
  const { createMemoryDb } = await import('./helpers/memory-db.js');
  return { prisma: createMemoryDb() };
});
const clock = vi.hoisted(() => ({ time: 0 }));
vi.mock('../lib/identity-ledger.js', async load => {
  const module = await load<typeof import('../lib/identity-ledger.js')>();
  return { ...module, readIdentityAccount: module.makeAccountReader(() => clock.time) };
});
import { prisma } from '../db/client.js';
import { resolveNameForGift } from '../lib/gift-name.js';
import { readIdentityAccount } from '../lib/identity-ledger.js';
import { mintSession, type AccountStatus } from '../lib/jwt.js';
import { normalizeName } from '../lib/verified-names.js';
import recipients from '../routes/recipients.js';

const db = prisma as unknown as MemoryDb;
const app = express().use(express.json()).use('/api/recipients', recipients);
const network = Networks.TESTNET;
const wallet = Keypair.random().publicKey();
const username = 'Maya_2';
const gift = { wallet, network, username, name: 'Maya', amount: '3' };
const lookup = vi.fn();
/** An account as the ledger lists it: its own key signs alone, unless other keys are given. */
const account = (id: string, data?: object, others: string[] = []) => Response.json({
  account_id: id, data, thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
  signers: [id, ...others].map(key => ({ key, weight: 1, type: 'ed25519_public_key' })),
});
let ownerWallet: string, projectId: string;
const add = (fields: object, status: AccountStatus = 'active') => request(app).post('/api/recipients')
  .auth(mintSession(ownerWallet, status), { type: 'bearer' }).send({ projectId, ...fields });
const bulk = (...rows: object[]) => request(app).post('/api/recipients/bulk')
  .auth(mintSession(ownerWallet, 'active'), { type: 'bearer' }).send({ projectId, recipients: rows });

beforeEach(() => {
  clock.time += 3_600_000; // a fresh budget per test, no time passes between rows
  vi.stubEnv('JWT_SECRET', randomUUID());
  vi.stubEnv('VERIFIED_NAMES', 'true');
  vi.stubEnv('BOUND_GIFTS', 'true');
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:24080');
  vi.stubEnv('MIN_XLM_ACTIVATION', '3');
  vi.stubGlobal('fetch', lookup.mockReset().mockImplementation(async (url: string) => account(url.split('/').pop()!)));
  db.reset();
  ownerWallet = Keypair.random().publicKey();
  projectId = db.project.seed({ ownerWallet }).id;
  db.verifiedName.seed({ name: username, network, wallet, discoverable: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([add, bulk])('U9 stores the canonical spelling beside the immutable address after one fresh read (%#)', async create => {
  const answer = await create(gift);
  expect(answer.status).toBe(200);
  expect(lookup).toHaveBeenCalledTimes(1);
  const [row] = db.recipient.rows();
  expect(row).toMatchObject({ wallet, name: 'Maya', metadata: { bound: { network, username } } });
  expect(row).not.toHaveProperty('username');
  const patch = (changes: object) => request(app).patch('/api/recipients/' + row.id)
    .auth(mintSession(ownerWallet, 'active'), { type: 'bearer' }).send(changes);
  for (const changes of [{ wallet: Keypair.random().publicKey() }, { network: 'other simulation' }]) {
    expect((await patch(changes)).body.error).toBe('binding_locked');
  }
  expect((await patch({ network, wallet, name: 'Lee' })).body.recipient.metadata.bound).toEqual({ network, username });
});

function namedGift(name: string) {
  const wallet = Keypair.random().publicKey();
  db.verifiedName.seed({ name, normalized: normalizeName(name), network, wallet, discoverable: true });
  return { name, username: name, wallet, network, amount: '3' };
}
const addresses = (count: number) => Array.from({ length: count }, () => ({
  name: 'Lee', wallet: Keypair.random().publicKey(), network, amount: '3',
}));

it('refuses three usernames before reading even a leading address or storing any recipient', async () => {
  const answer = await bulk(...addresses(1), gift, namedGift('Noor'), namedGift('Ari'));
  expect(answer.status).toBe(400);
  expect(answer.body).toEqual({
    error: 'too_many_username_recipients', limit: 2, message: 'Add up to 2 recipients by username at a time.',
  });
  expect(lookup).not.toHaveBeenCalled();
  expect(db.recipient.rows()).toHaveLength(0);
});

it('accepts two usernames among ten wallet recipients and keeps the ten-wallet limit', async () => {
  const rows = [gift, ...addresses(8), namedGift('Noor')];
  const over = await bulk(...rows, ...addresses(1));
  expect(over.status).toBe(400);
  expect(over.body).toEqual({
    error: 'too_many_wallet_recipients', limit: 10,
    message: 'At most 10 recipients can be added by wallet in one request. Add the others in a further request.',
  });
  expect(lookup).not.toHaveBeenCalled();
  expect(db.recipient.rows()).toHaveLength(0);
  const answer = await bulk(...rows);
  expect(answer.status).toBe(200);
  expect(answer.body.created).toBe(10);
  expect(lookup).toHaveBeenCalledTimes(10);
  expect(db.recipient.rows()).toHaveLength(10);
});

it('B-2 refuses absent, private, different spelling, different wallet and a change during the read without storing any row', async () => {
  for (const changes of [{ username: 'Noor' }, { username: 'maya_2' }, { wallet: Keypair.random().publicKey() }]) {
    expect((await add({ ...gift, ...changes })).body.error).toBe('username_changed');
  }
  expect(lookup).not.toHaveBeenCalled();
  lookup.mockImplementationOnce(async () => {
    db.verifiedName.rows()[0].discoverable = false;
    return account(wallet);
  });
  expect((await bulk({ name: 'Ari', amount: '3' }, gift)).body.error).toBe('username_changed');
  expect((await add(gift)).body.error).toBe('username_changed');
  expect(db.recipient.rows()).toHaveLength(0);
});

it('G1 requires a wallet and network, a checked sender, both settings and someone else’s wallet', async () => {
  for (const changes of [{ wallet: undefined }, { network: undefined }]) {
    expect((await add({ ...gift, ...changes })).body.error).toBe('username_binding_required');
  }
  expect((await add({ ...gift, network: 'other simulation' })).body.error).toBe('network_mismatch');
  expect((await add({ ...gift, wallet: ownerWallet })).body.error).toBe('recipient_is_sender');
  expect((await add(gift, 'not checked')).body.error).toBe('checked_session_required');
  const unsupported = await add(gift, 'unsupported signers');
  expect([unsupported.status, unsupported.body.error]).toEqual([403, 'sole_signer_required']);
  expect(unsupported.body.message).toMatch(/only signer/);
  vi.stubEnv('BOUND_GIFTS', 'false');
  expect((await add(gift)).body.error).toBe('bound_gifts_disabled');
  vi.stubEnv('BOUND_GIFTS', 'true');
  vi.stubEnv('VERIFIED_NAMES', 'false');
  expect((await bulk(gift)).body.error).toBe('usernames_disabled');
  expect(db.recipient.rows()).toHaveLength(0);
  expect(lookup).not.toHaveBeenCalled();
  expect((await add({ ...gift, username: undefined })).status).toBe(200);
});

it('A-4 a sender without a right to names still adds the same wallet by its address', async () => {
  expect((await add({ ...gift, username: undefined }, 'unsupported signers')).status).toBe(200);
  expect(db.recipient.rows()).toHaveLength(1);
});

it.each([add, bulk])('A-4 refuses a username whose wallet has another signer now, before anything is stored, and takes the address (%#)', async create => {
  lookup.mockResolvedValueOnce(account(wallet, undefined, [Keypair.random().publicKey()]));
  const answer = await create(gift);
  expect([answer.status, answer.body.error]).toEqual([409, 'username_not_verified']);
  expect(answer.body.message).toMatch(/wallet address/);
  expect(db.recipient.rows()).toHaveLength(0);
  clock.time += 1000;
  expect((await create({ ...gift, username: undefined })).status).toBe(200);
});

it('A-7 and G9 refuse an outage, memo requirement or insufficient opening amount before storage', async () => {
  lookup.mockRejectedValueOnce(new Error('offline'));
  const failed = await add(gift);
  expect(failed.status).toBe(503);
  expect(failed.body).toMatchObject({ error: 'not_checked', retryAfterSeconds: 5 });
  expect(failed.headers['retry-after']).toBe('5');
  lookup.mockResolvedValueOnce(account(wallet, { 'config.memo_required': 'MQ==' }));
  expect((await add(gift)).body.error).toBe('destination_requires_memo');
  clock.time += 1000; // two starts used by the outage and memo checks
  lookup.mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect((await add({ ...gift, amount: '2' })).body.error).toBe('wallet_not_activated');
  expect(db.recipient.rows()).toHaveLength(0);
  lookup.mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect((await add(gift)).status).toBe(200);
});

for (const [route, create] of [['single', add], ['bulk', bulk]] as const) {
  it.each(['duplicate_wallet', 'duplicate_email', 'recipients_locked'])(
    route + ' rejects %s before spending an account read', async reason => {
      const email = 'maya@example.test';
      db.recipient.seed({
        projectId,
        ...(reason === 'duplicate_wallet' ? { wallet, metadata: { bound: { network } } }
          : reason === 'duplicate_email' ? { email } : { claimPassId: 'issued' }),
      });
      const response = await create({ ...gift, email });
      expect([response.status, response.body.error]).toEqual([409, reason]);
      expect(lookup).not.toHaveBeenCalled();
      expect(db.recipient.rows()).toHaveLength(1);
    },
  );

  it(route + ' checks the project again if a gift is sent during the read', async () => {
    lookup.mockImplementationOnce(async () => {
      db.recipient.seed({ projectId, claimPassId: 'issued' });
      return account(wallet);
    });
    const response = await create(gift);
    expect([response.status, response.body.error]).toEqual([409, 'recipients_locked']);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(db.recipient.rows()).toHaveLength(1);
  });
}

it.each(['address', 'username'])('a private name later in the batch prevents even the first %s read', async first => {
  const hidden = namedGift('Lee');
  db.verifiedName.rows().find(r => r.wallet === hidden.wallet)!.discoverable = false;
  const result = await bulk(first === 'address' ? addresses(1)[0] : gift, hidden);
  expect([result.status, result.body.error]).toEqual([409, 'username_changed']);
  expect(lookup).not.toHaveBeenCalled();
  expect(db.recipient.rows()).toHaveLength(0);
});

it.each([add, bulk])('refuses an addition when the name becomes private at transaction entry (%#)', async create => {
  vi.spyOn(db, '$transaction').mockImplementationOnce(async run => {
    db.verifiedName.rows()[0].discoverable = false;
    return run(db);
  });
  const answer = await create(gift);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect([answer.status, answer.body.error]).toEqual([409, 'username_changed']);
  expect(db.recipient.rows()).toHaveLength(0);
});

it('spends both starts in one batch with the clock standing still', async () => {
  expect((await bulk(gift, namedGift('Noor'))).status).toBe(200);
  const third = await add(namedGift('Lee'));
  expect([third.status, third.body.error]).toEqual([503, 'not_checked']);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(db.recipient.rows()).toHaveLength(2);
});

// Fill through the same resolution used by add, without hitting the separate
// 30 HTTP lookups/minute limiter in a test with a simulated ledger clock.
async function useReads(count: number) {
  const sender = { sub: ownerWallet, network, accountStatus: 'active' } as const;
  for (let i = 0; i < count; i++, clock.time += 24_000) {
    expect((await resolveNameForGift(username, wallet, network, sender)).status).toBe('match');
  }
  expect(lookup).toHaveBeenCalledTimes(count);
}

function limited(answer: request.Response, seconds: number) {
  expect(answer.status).toBe(429);
  expect(answer.headers['retry-after']).toBe(String(seconds));
  expect(answer.body).toEqual({ error: 'username_wallet_limit', retryAfterSeconds: seconds });
}

it('allows 120 per sender across fresh sessions, refuses whole batches and frees only expired starts', async () => {
  const start = clock.time;
  await useReads(119);
  const other = namedGift('Noor');
  clock.time = start + 2_939_001;
  limited(await bulk(...addresses(1), gift, other), 661);
  expect(db.recipient.rows()).toHaveLength(0);
  expect(lookup).toHaveBeenCalledTimes(119);

  expect((await add(gift)).status).toBe(200);
  limited(await add(other), 661); // add mints a fresh session every time
  limited(await bulk(other), 661);
  expect(db.recipient.rows()).toHaveLength(1);
  expect(lookup).toHaveBeenCalledTimes(120);
  expect((await add(addresses(1)[0])).status).toBe(200);

  const original = { ownerWallet, projectId };
  ownerWallet = Keypair.random().publicKey();
  projectId = db.project.seed({ ownerWallet }).id;
  expect((await bulk(gift)).status).toBe(200);
  ({ ownerWallet, projectId } = original);
  clock.time = start + 3_599_999;
  limited(await add(other), 1);
  clock.time++;
  limited(await bulk(other, namedGift('Ari')), 24);
  expect((await add(other)).status).toBe(200);
  limited(await add(namedGift('Lee')), 24);
  expect(lookup).toHaveBeenCalledTimes(123);
});

it('separates reservations, sign-ins and contacts and counts failed starts even across simultaneous additions', async () => {
  await useReads(118);
  const viewer = { sub: ownerWallet, network, accountStatus: 'active' } as const;
  await readIdentityAccount.readSigner(ownerWallet);
  await readIdentityAccount.readSigner(ownerWallet, { signIn: 'client' });
  clock.time += 1000;
  await readIdentityAccount.checkContact(viewer, 'contact', wallet, 'client');
  clock.time += 1000;
  lookup.mockRejectedValueOnce(new Error('offline'));
  expect((await add(gift)).status).toBe(503);
  clock.time += 1000;
  const results = await Promise.all([add(gift), bulk(namedGift('Noor'))]);
  expect(results.map(r => r.status).sort()).toEqual([200, 429]);
  expect(db.recipient.rows()).toHaveLength(1);
  expect(lookup).toHaveBeenCalledTimes(123);
  clock.time += 1000;
  expect((await readIdentityAccount.readSigner(ownerWallet)).status).toBe('active');
});

it('does not start half a batch when another caller has used a shared start', async () => {
  await readIdentityAccount.readSigner(ownerWallet);
  const answer = await bulk(gift, namedGift('Noor'));
  expect([answer.status, answer.body.error]).toEqual([503, 'not_checked']);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(db.recipient.rows()).toHaveLength(0);
});
