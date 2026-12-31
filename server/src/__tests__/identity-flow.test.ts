import { randomUUID } from 'node:crypto';
import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubEnv('VERIFIED_NAMES', 'true');
  vi.stubEnv('WEB_AUTH_HOME_DOMAIN', 'identity.invalid');
  vi.stubEnv('WEB_AUTH_DOMAIN', 'identity.invalid');
  vi.stubEnv('WEB_AUTH_SERVER_SECRET', '');
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:24080');
});
vi.mock('../db/client.js', async () => {
  const { createMemoryDb } = await import('./helpers/memory-db.js');
  return { prisma: { ...createMemoryDb(), usedChallenge: { create: vi.fn(), deleteMany: vi.fn() } } };
});

import { prisma } from '../db/client.js';
import type { MemoryDb } from './helpers/memory-db.js';
import auth from '../routes/auth.js';
import contacts from '../routes/contacts.js';
import names from '../routes/verified-names.js';
import { verifySession } from '../lib/jwt.js';
import { resolveNameForGift } from '../lib/gift-name.js';

const app = express().use(express.json()).use('/auth', auth).use('/api/contacts', contacts).use('/api/names', names);
const key = Keypair.random();
const wallet = key.publicKey();
const name = 'Flow_01';

function active(address: string, ...others: string[]) {
  return Response.json({
    account_id: address, signers: [address, ...others].map(key => ({ key, weight: 1, type: 'ed25519_public_key' })),
    thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
  });
}

async function signIn(signer = key) {
  const challenge = await request(app).post('/auth/sep10/challenge').send({ account: signer.publicKey() });
  const tx = TransactionBuilder.fromXDR(challenge.body.xdr, Networks.TESTNET);
  tx.sign(signer);
  return request(app).post('/auth/sep10/verify').send({ signedXDR: tx.toXDR() });
}

beforeAll(() => {
  vi.stubEnv('JWT_SECRET', randomUUID());
  vi.useFakeTimers({ toFake: ['performance'] });
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('A-11 shares two starts across sign-in, reservation, Contacts and gift checks, observed at fetch', async () => {
  vi.advanceTimersByTime(1000);
  const start = performance.now();
  const starts: number[] = [];
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    starts.push(performance.now() - start);
    if (url !== 'http://127.0.0.1:24080/accounts/' + wallet || (options.method ?? 'GET') !== 'GET') {
      throw new Error('unexpected request');
    }
    return active(wallet);
  });

  const signed = await signIn();
  expect(signed.status).toBe(200);
  const headers = { Authorization: 'Bearer ' + signed.body.token };
  expect((await request(app).post('/api/names/me').set(headers).send({ name })).status).toBe(201);
  expect((await request(app).put('/api/names/visibility').set(headers).send({ discoverable: true })).status).toBe(200);
  const saved = await request(app).post('/api/contacts').set(headers).send({ displayName: 'Fixture', name, wallet });
  expect(saved.body).toMatchObject({ label: 'verified', ageSeconds: 0 });
  vi.advanceTimersByTime(999);
  expect((await resolveNameForGift(name, wallet, Networks.TESTNET, verifySession(signed.body.token))).status).toBe('not checked');
  expect((await signIn()).body.accountStatus).toBe('active');
  const unchecked = await signIn(Keypair.random());
  expect(unchecked.status).toBe(200);
  expect(verifySession(unchecked.body.token).accountStatus).toBe('not checked');
  expect((await request(app).post('/api/names/me').auth(unchecked.body.token, { type: 'bearer' })
    .send({ name: 'Another' })).status).toBe(403);
  expect(starts).toEqual([0, 0]);

  vi.advanceTimersByTime(1);
  expect((await request(app).get('/api/contacts').set(headers)).body.items[0].label).toBe('verified');
  expect((await resolveNameForGift(name, wallet, Networks.TESTNET, verifySession(signed.body.token))).status).toBe('match');
  expect((await signIn()).body.accountStatus).toBe('active');
  expect(starts).toEqual([0, 0, 1000]);
});

it('A-5 uses the pending session for contacts but refuses its reservation even after activation', async () => {
  vi.advanceTimersByTime(1000);
  const lookup = vi.fn(async () => new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', lookup);
  const pending = Keypair.random();
  const address = pending.publicKey();
  const signed = await signIn(pending);
  expect(signed.body.accountStatus).toBe('pending activation');
  const headers = { Authorization: 'Bearer ' + signed.body.token };
  const saved = await request(app).post('/api/contacts').set(headers).send({ displayName: 'Fixture', wallet: address });
  expect(saved.body.label).toBe('pending activation');
  vi.advanceTimersByTime(1000);
  lookup.mockResolvedValue(active(address));
  expect((await request(app).post('/api/names/me').set(headers).send({ name: 'New_01' })).status).toBe(403);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect((await signIn(pending)).body.accountStatus).toBe('active');
  expect(lookup).toHaveBeenCalledTimes(2);
});

it('A-4 a wallet with a second signer is signed in and reaches no name, checked or not; its older name is verified for nobody', async () => {
  const holder = Keypair.random();
  const address = holder.publicKey();
  const other = Keypair.random();
  const signers: string[] = [];
  const ledger = vi.fn(async (url: string) => {
    const id = url.split('/').pop()!;
    return id === address ? active(id, ...signers) : active(id);
  });
  vi.stubGlobal('fetch', ledger);
  const as = async (key: Keypair) => {
    vi.advanceTimersByTime(60_000);
    const { status, body } = await signIn(key);
    expect(status).toBe(200);
    return { status: body.accountStatus as string, headers: { Authorization: 'Bearer ' + body.token }, session: verifySession(body.token) };
  };
  const post = (path: string, who: { headers: object }, body: object) => request(app).post(path).set({ ...who.headers }).send(body);

  const before = await as(holder);
  expect((await post('/api/names/me', before, { name: 'Holder_1' })).status).toBe(201);
  expect((await request(app).put('/api/names/visibility').set(before.headers).send({ discoverable: true })).status).toBe(200);
  const viewer = await as(other);
  const { id } = (await post('/api/contacts', viewer, { displayName: 'Fixture', name: 'Holder_1', wallet: address })).body;
  vi.advanceTimersByTime(1000);
  expect((await post('/api/contacts/' + id + '/check', viewer, {})).body.label).toBe('verified');

  signers.push(Keypair.random().publicKey());
  vi.advanceTimersByTime(900_000);
  expect((await post('/api/contacts/' + id + '/check', viewer, {})).body.label).toBe('active');
  vi.advanceTimersByTime(1000);
  expect((await resolveNameForGift('Holder_1', address, Networks.TESTNET, viewer.session)).status).toBe('not verified');

  const noNames = async (who: Awaited<ReturnType<typeof as>>, error: string) => {
    expect((await post('/api/names/lookup', who, { name })).body.error).toBe(error);
    expect((await post('/api/names/me', who, { name: 'Holder_2' })).status).toBe(403);
    expect((await post('/api/contacts', who, { displayName: 'Fixture', name, wallet })).body.error).toBe(error);
    expect((await resolveNameForGift(name, wallet, Networks.TESTNET, who.session)).status).toBe('not checked');
    expect((await post('/api/contacts', who, { displayName: 'Fixture', wallet: Keypair.random().publicKey() })).status).toBe(201);
  };
  const several = await as(holder);
  expect(several.status).toBe('unsupported signers');
  await noNames(several, 'sole_signer_required');
  // The same wallet at a busy moment: its session says only that nothing was checked, and that opens no name either.
  ledger.mockRejectedValueOnce(new Error('busy'));
  const unchecked = await as(holder);
  expect(unchecked.status).toBe('not checked');
  await noNames(unchecked, 'checked_session_required');
  signers.length = 0;
  expect((await as(holder)).status).toBe('active');
});

describe('A-4 the wallet’s own key on the ledger, at sign-in, at a renewal and when a name is used', () => {
  const db = prisma as unknown as MemoryDb;
  const second = Keypair.random().publicKey();
  let holder: Keypair, address: string;
  let own = 1, medium = 0, others: string[] = [];
  const ledger = vi.fn();
  beforeEach(() => {
    holder = Keypair.random(); // one wallet may sign in ten times a minute
    address = holder.publicKey();
    own = 1; medium = 0; others = [];
    vi.advanceTimersByTime(3_600_000);
    ledger.mockReset().mockImplementation(async (url: string) => {
      const id = url.split('/').pop()!;
      if (id !== address) return active(id);
      return Response.json({
        account_id: id, thresholds: { low_threshold: 0, med_threshold: medium, high_threshold: medium },
        signers: [{ key: id, weight: own }, ...others.map(key => ({ key, weight: 1 }))].map(row => ({ ...row, type: 'ed25519_public_key' })),
      });
    });
    vi.stubGlobal('fetch', ledger);
  });
  const sessionOf = (body: { token: string; accountStatus: string }) =>
    ({ status: body.accountStatus, headers: { Authorization: 'Bearer ' + body.token }, session: verifySession(body.token) });
  const signedIn = async (key = holder) => {
    const { status, body } = await signIn(key);
    expect(status).toBe(200);
    return sessionOf(body);
  };
  type Who = ReturnType<typeof sessionOf>;
  const post = (path: string, who: Who, body: object) => request(app).post(path).set(who.headers).send(body);
  const reserved = async (who: Who, wanted: string) => {
    vi.advanceTimersByTime(1000);
    const { status, body } = await post('/api/names/me', who, { name: wanted });
    return [status, body.error];
  };
  const shared = () => { others = [second]; medium = 2; };
  const retired = () => { others = [second]; own = 0; };

  it('a signer added after sign-in: the running session keeps what it had, and no name of the wallet is given out or called verified', async () => {
    const running = await signedIn();
    expect(running.status).toBe('active');
    others = [second];
    // Its own new name: read at once, whatever the session says.
    expect(await reserved(running, 'Later_1')).toEqual([403, 'sole_signer_required']);
    shared();
    expect(await reserved(running, 'Later_1')).toEqual([403, 'sole_signer_required']);
    // Until it ends, the session still finds another person's name and keeps contacts.
    expect((await post('/api/names/lookup', running, { name })).status).toBe(200);
    expect((await post('/api/contacts', running, { displayName: 'Fixture', wallet: Keypair.random().publicKey() })).status).toBe(201);
    // A name it reserved before counts for nobody the next time somebody uses it.
    db.verifiedName.seed({ network: Networks.TESTNET, name: 'Early_1', normalized: 'early_l', wallet: address, discoverable: true });
    vi.advanceTimersByTime(1000);
    const viewer = await signedIn(Keypair.random());
    vi.advanceTimersByTime(1000);
    expect((await resolveNameForGift('Early_1', address, Networks.TESTNET, viewer.session)).status).toBe('not verified');
    const saved = await post('/api/contacts', viewer, { displayName: 'Fixture', name: 'Early_1', wallet: address });
    vi.advanceTimersByTime(1000);
    const checked = await post('/api/contacts/' + saved.body.id + '/check', viewer, {});
    expect(checked.body.label).toBe('active');
    expect(checked.body).not.toHaveProperty('name');
  });

  it('a renewed session follows the same rule: a passing check counts for 15 minutes, then the ledger is read again', async () => {
    expect((await signedIn()).status).toBe('active');
    others = [second];
    vi.advanceTimersByTime(898_000);
    const early = await signedIn(); // renewed inside those 15 minutes
    expect(early.status).toBe('active');
    expect(await reserved(early, 'Later_2')).toEqual([403, 'sole_signer_required']);
    vi.advanceTimersByTime(2_000);
    expect((await signedIn()).status).toBe('unsupported signers');
    vi.advanceTimersByTime(1_000);
    expect((await signedIn()).status).toBe('unsupported signers');
    for (const change of [shared, retired]) {
      change();
      for (let i = 0; i < 2; i++) {
        vi.advanceTimersByTime(1_000);
        const { status, body } = await signIn(holder);
        expect([status, body.error, body.token]).toEqual([403, 'unsupported_signers', undefined]);
      }
    }
    own = 1; medium = 0; others = [];
    vi.advanceTimersByTime(1_000);
    expect((await signedIn()).status).toBe('active');
  });

  it.each([['shared wallet', shared], ['retired key', retired]])(
    'a %s that came through without a check reaches nothing of usernames', async (_which, change) => {
      change();
      expect((await signIn(holder)).status).toBe(403);
      const ways = {
        'over the budget': async () => { await signedIn(Keypair.random()); }, // somebody else's sign-in took this second
        'ledger not readable': async () => { ledger.mockRejectedValueOnce(new Error('offline')); },
      };
      for (const [way, prepare] of Object.entries(ways)) {
        vi.advanceTimersByTime(60_000);
        await prepare();
        const who = await signedIn();
        expect([way, who.status]).toEqual([way, 'not checked']);
        expect(await reserved(who, 'Later_3')).toEqual([403, 'active_session_required']);
        expect((await post('/api/names/lookup', who, { name })).body.error).toBe('checked_session_required');
        const shown = await request(app).put('/api/names/visibility').set(who.headers).send({ discoverable: true });
        expect([shown.status, shown.body.error]).toEqual([403, 'checked_session_required']);
        expect((await post('/api/contacts', who, { displayName: 'Fixture', name, wallet })).body.error).toBe('checked_session_required');
        expect((await resolveNameForGift(name, wallet, Networks.TESTNET, who.session)).status).toBe('not checked');
      }
    });
});
