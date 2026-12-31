import { randomUUID } from 'node:crypto';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mintSession, type AccountStatus } from '../lib/jwt.js';

const checkSigner = vi.hoisted(() => vi.fn());
vi.mock('../lib/identity-signer.js', () => ({ checkSigner }));
vi.mock('../db/client.js', async () => {
  const { createMemoryDb } = await import('./helpers/memory-db.js');
  return { prisma: createMemoryDb() };
});
import { prisma } from '../db/client.js';
import type { MemoryDb } from './helpers/memory-db.js';

const db = prisma as unknown as MemoryDb;
const network = Networks.TESTNET;
let owner: string;
let guest: string;
const name = 'Test_F10w';
const session = (wallet = owner, state: AccountStatus = 'active') => mintSession(wallet, state);
const app = express().use(express.json());
let mounted: Promise<unknown> | undefined;

beforeEach(async () => {
  vi.stubEnv('JWT_SECRET', randomUUID());
  vi.stubEnv('VERIFIED_NAMES', 'true');
  checkSigner.mockReset().mockResolvedValue('active');
  db.reset();
  owner = Keypair.random().publicKey();
  guest = Keypair.random().publicKey();
  mounted ??= import('../routes/verified-names.js').then(m => app.use('/api/names', m.default));
  await mounted;
});
afterAll(() => vi.unstubAllEnvs());

const reserve = (value: string, auth = session()) => request(app).post('/api/names/me').auth(auth, { type: 'bearer' }).send({ name: value });
const get = (auth = session()) => request(app).get('/api/names/me').auth(auth, { type: 'bearer' });
const visibility = (discoverable: boolean, auth = session()) =>
  request(app).put('/api/names/visibility').auth(auth, { type: 'bearer' }).send({ discoverable });
const lookup = (value: string, auth = session(guest)) =>
  request(app).post('/api/names/lookup').auth(auth, { type: 'bearer' }).send({ name: value });

it('U1 requires a signed session for the whole directory and exposes no address checker', async () => {
  for (const call of [request(app).get('/api/names/me'), request(app).post('/api/names/me'),
    request(app).put('/api/names/visibility'), request(app).post('/api/names/lookup')]) {
    expect((await call).status).toBe(401);
  }
  expect((await request(app).post('/api/names/check').auth(session(), { type: 'bearer' })).status).toBe(404);
  const forged = await request(app).post('/api/names/me').auth(session(), { type: 'bearer' })
    .send({ name, wallet: guest, network: 'local simulation', discoverable: true });
  expect(forged.status).toBe(400);
  expect(db.verifiedName.rows()).toHaveLength(0);
});

it('A-1 and A-2 keep the original spelling and refuse both a case collision and a second name', async () => {
  expect((await get()).body).toEqual({ wallet: owner, network, profile: null });
  const expected = { wallet: owner, network, profile: { name, discoverable: false } };
  const result = await reserve(name);
  expect(result.status).toBe(201);
  expect(result.body).toEqual(expected);
  expect((await reserve(name.toLowerCase(), session(guest))).status).toBe(409);
  expect((await reserve('Another')).status).toBe(409);
  expect((await get()).body).toEqual(expected);
  expect((await get(session(guest))).body.profile).toBeNull();
  expect(db.verifiedName.rows()[0].normalized).toBe('test_flow');
});

it('A-3 normalizes digits and i, and refuses each reserved word and its look-alikes', async () => {
  for (const word of ['NovaGift', 'NovaGiftStudio', 'admin', 'support', 'official', 'help', 'security', 'team']) {
    for (const variant of [word, word.toLowerCase().replaceAll('o', '0').replace(/[il]/g, '1'), word.toUpperCase().replace(/[IL]/g, 'L')]) {
      expect((await reserve(variant, session(Keypair.random().publicKey()))).body.error).toBe('reserved_name');
    }
  }
  expect(checkSigner).not.toHaveBeenCalled();
  expect((await reserve('P0l1_i')).status).toBe(201);
  expect((await reserve('Poll_L', session(guest))).status).toBe(409);
});

it('U3 enforces ASCII and both length boundaries before any ledger read', async () => {
  for (const value of ['a', 'a'.repeat(25), '@xy', 'xy ', 'a-b', 'éx', 'a\nb']) {
    expect((await reserve(value, session(Keypair.random().publicKey()))).status).toBe(400);
  }
  expect(checkSigner).not.toHaveBeenCalled();
  expect((await reserve('0_')).status).toBe(201);
  expect((await reserve('Z'.repeat(24), session(guest))).status).toBe(201);
});

it('A-5 needs a passing sign-in and a still active wallet, including after a rollback', async () => {
  for (const auth of [session(owner, 'pending activation'), mintSession(owner)]) {
    expect((await reserve(name, auth)).status).toBe(403);
  }
  expect(checkSigner).not.toHaveBeenCalled();
  for (const [now, status, error] of [
    ['pending activation', 403, 'active_session_required'], ['unsupported signers', 403, 'sole_signer_required'], ['not checked', 503, 'not_checked'],
  ]) {
    checkSigner.mockResolvedValueOnce(now);
    const answer = await reserve(name);
    expect([answer.status, answer.body.error]).toEqual([status, error]);
  }
  expect(db.verifiedName.rows()).toHaveLength(0);
});

it('A-6 returns identical private and absent misses, exact matches only, and lets only the owner opt in', async () => {
  await reserve(name);
  const hidden = await lookup(name.toLowerCase());
  const missing = await lookup('Absent');
  expect([hidden.status, hidden.body]).toEqual([404, { error: 'no_match' }]);
  expect([missing.status, missing.text]).toEqual([hidden.status, hidden.text]);
  expect(hidden.headers['cache-control']).toContain('no-store');
  expect((await visibility(true, session(guest))).status).toBe(404);
  expect((await visibility(true)).body.profile).toEqual({ name, discoverable: true });
  expect((await lookup(name)).body).toEqual({ network, name, wallet: owner });
  expect((await lookup(name.toLowerCase())).body).toEqual({ network, name, wallet: owner });
  for (const other of [name.slice(0, -1), 'Test_Flow', 'Test_Fl0w', 'Test_Fi0w', 'Test_F1ow', 'TestxF10w']) {
    expect((await lookup(other)).status).toBe(404);
  }
  await visibility(false);
  expect((await lookup(name)).status).toBe(404);
  expect((await lookup(name.toUpperCase())).text).toBe(missing.text);
  expect((await get(session(owner, 'pending activation'))).body.profile.name).toBe(name);
});

describe('A-4 who gets anything to do with names', () => {
  // A token from before the feature was on, or with a status this server does not know, has none.
  const unknown = () => jwt.sign({ sub: owner, network, accountStatus: 'something new' }, process.env.JWT_SECRET!);
  it.each([
    ['unsupported signers', () => session(owner, 'unsupported signers'), 'sole_signer_required'],
    ['not checked', () => session(owner, 'not checked'), 'checked_session_required'],
    ['no status', () => mintSession(owner), 'checked_session_required'],
    ['an unknown status', unknown, 'checked_session_required'],
  ] as const)('%s: no lookup, no reservation and no being found, whatever the ledger would say now', async (_status, auth, error) => {
    db.verifiedName.seed({ network, name: 'Maya_2', normalized: 'maya_2', wallet: guest, discoverable: true });
    for (const wanted of ['Maya_2', 'Absent']) {
      const found = await lookup(wanted, auth());
      expect([found.status, found.body.error]).toEqual([403, error]);
      expect(found.text).not.toContain(guest);
    }
    const reserved = await reserve(name, auth());
    expect([reserved.status, reserved.body.error]).toEqual([403, error === 'sole_signer_required' ? error : 'active_session_required']);
    expect(checkSigner).not.toHaveBeenCalled();
    expect(db.verifiedName.rows()).toHaveLength(1);
    // A name from before stays reserved. Its holder can hide it, and cannot show it.
    db.verifiedName.seed({ network, name, normalized: 'test_flow', wallet: owner, discoverable: true });
    expect((await get(auth())).body.profile).toEqual({ name, discoverable: true });
    expect((await visibility(false, auth())).body.profile).toEqual({ name, discoverable: false });
    const shown = await visibility(true, auth());
    expect([shown.status, shown.body.error]).toEqual([403, error]);
    expect((await get(auth())).body.profile.discoverable).toBe(false);
  });

  it('says why in words, and does not call it a failed sign-in', async () => {
    const { message } = (await lookup('Maya_2', session(owner, 'unsupported signers'))).body;
    expect(message).toMatch(/only signer/);
    expect(message).not.toMatch(/sign in|sign-in/i);
  });
});

it('A-4 refuses a reservation when the wallet’s own key can no longer pay alone, though the session is still active', async () => {
  checkSigner.mockResolvedValueOnce('own key cannot pay');
  const answer = await reserve(name);
  expect([answer.status, answer.body.error]).toEqual([403, 'sole_signer_required']);
  expect(db.verifiedName.rows()).toHaveLength(0);
});

it('A-6 limits misses by session and wallet, independently of IP', async () => {
  const auth = session();
  for (let i = 0; i < 30; i++) expect((await lookup('Absent', auth)).status).toBe(404);
  const limited = await lookup('Absent', auth);
  expect(limited.status).toBe(429);
  expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  expect(limited.body.retryAfterSeconds).toBe(Number(limited.headers['retry-after']));
  expect((await lookup('Absent', session())).status).toBe(429);
  expect((await lookup('Absent', session(guest))).status).toBe(404);
});

it('A-12 hides all new routes after rollback without any ledger calls', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'false');
  for (const call of [get(), visibility(true), reserve(name), lookup(name)]) expect((await call).status).toBe(404);
  expect(checkSigner).not.toHaveBeenCalled();
});

it('S2 ignores underscores for reserved words and blocks the product anywhere, including look-alikes', async () => {
  for (const value of ['Nova_Gift', 'NovaGift_Official', 'NovaGiftSupport', 'X_n0va_g1ft_x', 'admin_', '_support', 's_e_c_u_r_1_t_y']) {
    expect((await reserve(value, session(Keypair.random().publicKey()))).body.error, value).toBe('reserved_name');
  }
  expect(checkSigner).not.toHaveBeenCalled();
  for (const value of ['teamwork', 'helper']) {
    expect((await reserve(value, session(Keypair.random().publicKey()))).status).toBe(201);
  }
});

it('S1 returns an existing owner conflict without spending another start', async () => {
  expect((await reserve(name)).status).toBe(201);
  checkSigner.mockResolvedValue('not checked');
  const result = await reserve('Another');
  expect(result.status).toBe(409);
  expect(result.body.error).toBe('name_unavailable');
  expect(checkSigner).toHaveBeenCalledTimes(1);
});

it('S1 limits taken-name guesses across sessions of one wallet before ledger work', async () => {
  expect((await reserve(name, session(guest))).status).toBe(201);
  checkSigner.mockClear();
  for (let i = 0; i < 5; i++) expect((await reserve(name)).status).toBe(409);
  const blocked = await reserve('NewName');
  expect(blocked.status).toBe(429);
  expect(blocked.body.error).toBe('reservation_limit');
  expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  expect(blocked.body.retryAfterSeconds).toBe(Number(blocked.headers['retry-after']));
  expect(checkSigner).toHaveBeenCalledTimes(5);
  expect((await reserve('NewName', session(Keypair.random().publicKey()))).status).toBe(201);
});

it('advises when to retry on a failed fresh read or a directory outage', async () => {
  checkSigner.mockResolvedValueOnce('not checked');
  const failed = await reserve(name);
  vi.spyOn(db, '$queryRaw').mockRejectedValueOnce(new Error('offline'));
  const unavailable = await lookup(name);
  for (const result of [failed, unavailable]) {
    expect(result.status).toBe(503);
    expect(Number(result.headers['retry-after'])).toBeGreaterThan(0);
    expect(result.body.retryAfterSeconds).toBe(Number(result.headers['retry-after']));
  }
});
