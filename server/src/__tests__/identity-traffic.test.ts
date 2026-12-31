import { randomUUID } from 'node:crypto';
import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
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
import auth from '../routes/auth.js';
import contacts from '../routes/contacts.js';
import names from '../routes/verified-names.js';
import { resolveNameForGift } from '../lib/gift-name.js';
import { mintSession, verifySession } from '../lib/jwt.js';
import type { MemoryDb } from './helpers/memory-db.js';

const db = prisma as unknown as MemoryDb;
const app = express().use(express.json()).use('/auth', auth).use('/api/contacts', contacts).use('/api/names', names);
const starts: number[] = [];
let refused: string;
vi.useFakeTimers({ toFake: ['performance'] });
beforeEach(() => {
  db.reset();
  vi.stubEnv('VERIFIED_NAMES', 'true');
  vi.stubEnv('JWT_SECRET', randomUUID());
  vi.advanceTimersByTime(3_600_000);
  starts.length = 0;
  refused = '';
  vi.stubGlobal('fetch', async (url: string) => {
    starts.push(performance.now());
    const wallet = url.split('/').pop()!;
    return Response.json({
      account_id: wallet, thresholds: { low_threshold: 0, med_threshold: 1, high_threshold: 1 },
      signers: wallet === refused ? [] : [{ key: wallet, type: 'ed25519_public_key', weight: 1 }],
    });
  });
});
afterAll(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function sign(signer: Keypair) {
  const challenge = await request(app).post('/auth/sep10/challenge').send({ account: signer.publicKey() });
  const tx = TransactionBuilder.fromXDR(challenge.body.xdr, Networks.TESTNET);
  tx.sign(signer);
  return tx.toXDR();
}
const verify = (signedXDR: string) => request(app).post('/auth/sep10/verify').send({ signedXDR });
const signIn = async (key = Keypair.random()) => verify(await sign(key));
async function legitimate() {
  const key = Keypair.random();
  const result = await signIn(key);
  expect(result.status).toBe(200);
  expect(verifySession(result.body.token).sub).toBe(key.publicKey());
  return result.body.accountStatus;
}

it('B1 consumes a refused challenge once, even when replayed in a loop', async () => {
  const key = Keypair.random();
  refused = key.publicKey();
  const signed = await sign(key);
  expect((await verify(signed)).status).toBe(403);
  for (let i = 0; i < 20; i++) expect((await verify(signed)).body.error).toBe('challenge_used');
  expect(starts).toHaveLength(1);
  await legitimate();
  expect(starts.length).toBeLessThanOrEqual(2);
});

it('B1 limits verification by signed wallet only when enabled, without blocking a neighbour', async () => {
  const key = Keypair.random();
  for (let i = 0; i < 10; i++) expect((await signIn(key)).status).toBe(200);
  const limited = await signIn(key);
  expect(limited.status).toBe(429);
  expect(limited.body.error).toBe('verify_limit');
  expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  expect(limited.body.retryAfterSeconds).toBe(Number(limited.headers['retry-after']));
  await legitimate();
  vi.stubEnv('VERIFIED_NAMES', 'false');
  expect((await signIn(key)).status).toBe(200);
});

it('B1 fresh random keys behind one address cannot spend the hour or block another sign-in', async () => {
  for (let i = 0; i < 15; i++) {
    vi.advanceTimersByTime(1000);
    expect((await signIn()).status).toBe(200);
  }
  expect(await legitimate()).toBe('not checked');
  expect(starts).toHaveLength(10);
});

const viewer = () => ({ Authorization: 'Bearer ' + mintSession(Keypair.random().publicKey(), 'active') });
const book = async (headers: ReturnType<typeof viewer>) => {
  const page = await request(app).get('/api/contacts').set(headers);
  expect(page.status).toBe(200);
  expect(page.body.items).toHaveLength(1);
  return page.body.items[0];
};
const unchecked = { label: 'not checked', ageSeconds: null };

it('U8 keeps B’s sign-in and its age out of A’s saved contact while allowing B’s own row', async () => {
  const a = viewer();
  const b = Keypair.random();
  const row = { displayName: 'Fixture', wallet: b.publicKey() };
  expect((await request(app).post('/api/contacts').set(a).send(row)).status).toBe(201);
  expect(await book(a)).toMatchObject(unchecked);
  const signed = await signIn(b);
  expect(signed.body.accountStatus).toBe('active');
  vi.advanceTimersByTime(7_000);
  expect.soft(await book(a)).toMatchObject(unchecked);
  const self = await request(app).post('/api/contacts').auth(signed.body.token, { type: 'bearer' }).send(row);
  expect(self.body).toMatchObject({ label: 'active', ageSeconds: 7 });
  vi.advanceTimersByTime(120_000);
  expect.soft(await book(a)).toMatchObject(unchecked);
  expect(starts).toHaveLength(1);
});

it('U8 isolates a reservation, public links and explicit checks of B by A and C', async () => {
  const a = viewer(), c = viewer();
  const b = Keypair.random();
  const row = { displayName: 'Fixture', wallet: b.publicKey() };
  const name = 'Fixture_B';
  const saved = await request(app).post('/api/contacts').set(a).send(row);
  const owner = { Authorization: 'Bearer ' + (await signIn(b)).body.token };
  vi.advanceTimersByTime(2_000);
  expect((await request(app).post('/api/names/me').set(owner).send({ name })).status).toBe(201);
  expect.soft(await book(a)).toMatchObject(unchecked);
  expect((await request(app).put('/api/names/visibility').set(owner).send({ discoverable: true })).status).toBe(200);
  const link = await request(app).put('/api/contacts/' + saved.body.id).set(a).send({ ...row, name });
  const other = await request(app).post('/api/contacts').set(c).send({ ...row, name });
  for (const result of [link, other]) {
    expect.soft(result.body).toMatchObject(unchecked);
    expect.soft(result.body.name).toBeUndefined();
  }
  expect(starts).toHaveLength(2);
  const check = (id: string, headers: ReturnType<typeof viewer>) =>
    request(app).post('/api/contacts/' + id + '/check').set(headers);
  vi.advanceTimersByTime(3_000);
  expect((await check(other.body.id, c)).body).toMatchObject({ label: 'verified', name, ageSeconds: 0 });
  expect(starts).toHaveLength(3);
  vi.advanceTimersByTime(7_000);
  const unseen = await book(a);
  expect.soft(unseen).toMatchObject(unchecked);
  expect.soft(unseen.name).toBeUndefined();
  expect((await check(saved.body.id, a)).body).toMatchObject({ label: 'verified', name, ageSeconds: 0 });
  expect(starts).toHaveLength(4);
  vi.advanceTimersByTime(120_000);
  expect(await book(a)).toMatchObject({ label: 'verified', name, ageSeconds: 120 });
  expect.soft(await book(c)).toMatchObject({ label: 'verified', name, ageSeconds: 127 });
  expect((await check(other.body.id, c)).body).toMatchObject({ label: 'verified', name, ageSeconds: 0 });
  vi.advanceTimersByTime(7_000);
  expect.soft(await book(a)).toMatchObject({ label: 'verified', name, ageSeconds: 127 });
  expect(starts).toHaveLength(5);
});

it.each(['contact', 'gift'])('a %s read cannot prime or evict the owner’s sign-in result', async purpose => {
  const owner = Keypair.random();
  const wallet = owner.publicKey();
  const name = 'Target';
  const headers = viewer();
  const saved = await request(app).post('/api/contacts').set(headers).send({ displayName: 'Fixture', wallet });
  const sender = { sub: Keypair.random().publicKey(), network: Networks.TESTNET, accountStatus: 'active' } as const;
  db.verifiedName.seed({ network: sender.network, wallet, name, discoverable: true });
  async function read() {
    if (purpose === 'contact') {
      const answer = await request(app).post('/api/contacts/' + saved.body.id + '/check').set(headers);
      expect(answer.body).toMatchObject({ label: 'active', ageSeconds: 0 });
    } else {
      expect((await resolveNameForGift(name, wallet, sender.network, sender)).status).toBe(refused ? 'not verified' : 'match');
      expect.soft(await book(headers)).toMatchObject(unchecked);
    }
  }
  await read();
  vi.advanceTimersByTime(1_000);
  expect((await signIn(owner)).body.accountStatus).toBe('active');
  expect.soft(starts).toHaveLength(2);
  vi.advanceTimersByTime(1_000);
  refused = wallet;
  await read();
  expect((await signIn(owner)).body.accountStatus).toBe('active');
  expect(starts).toHaveLength(3);
});

it('limits contact checks across rows and sessions before they can take another sign-in start', async () => {
  const ownerWallet = Keypair.random().publicKey();
  const check = (id: string, viewer = ownerWallet) => request(app).post('/api/contacts/' + id + '/check')
    .auth(mintSession(viewer, 'active'), { type: 'bearer' });
  const wallet = Keypair.random().publicKey();
  const first = db.contact.seed({ ownerWallet, wallet, displayName: 'First' });
  const second = db.contact.seed({ ownerWallet, wallet: Keypair.random().publicKey(), displayName: 'Second' });
  for (let i = 0; i < 10; i++) {
    expect((await check(i % 2 ? first.id : second.id)).body.label).toBe('active');
    vi.advanceTimersByTime(1000);
  }
  const limited = await check(first.id);
  expect(limited.status).toBe(429);
  expect(limited.body).toEqual({ error: 'contact_check_limit', retryAfterSeconds: Number(limited.headers['retry-after']) });
  expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  expect(limited.body.retryAfterSeconds).toBe(Number(limited.headers['retry-after']));
  expect(limited.headers['cache-control']).toContain('no-store');
  expect(starts).toHaveLength(10);
  expect(await legitimate()).toBe('active');
  vi.advanceTimersByTime(1000);
  const neighbour = Keypair.random().publicKey();
  const own = db.contact.seed({ ownerWallet: neighbour, wallet, displayName: 'Neighbour' });
  expect((await check(own.id, neighbour)).body.label).toBe('active');
  expect(starts).toHaveLength(12);
  vi.stubEnv('VERIFIED_NAMES', 'false');
  expect((await check(first.id)).status).toBe(404);
});

it('B1/B2 browses ten wallet contacts once a second for an hour alongside real sign-ins', async () => {
  const ownerWallet = Keypair.random().publicKey();
  const headers = { Authorization: 'Bearer ' + mintSession(ownerWallet, 'active') };
  for (let i = 0; i < 10; i++) {
    const key = Keypair.random();
    db.contact.seed({ ownerWallet, wallet: key.publicKey(), displayName: 'Fixture ' + i });
    expect((await signIn(key)).body.accountStatus).toBe('active');
    vi.advanceTimersByTime(1000);
  }
  const cold = await request(app).get('/api/contacts').set(headers);
  expect(cold.body.items).toHaveLength(10);
  expect(starts).toHaveLength(10);
  for (const row of cold.body.items) {
    expect(row).toMatchObject(unchecked);
    const answer = await request(app).post('/api/contacts/' + row.id + '/check').set(headers);
    expect(answer.body).toMatchObject({ label: 'active', ageSeconds: 0 });
    vi.advanceTimersByTime(1000);
  }
  expect(starts).toHaveLength(20);
  const baseline = starts.length;
  for (let second = 0; second < 3600; second++) {
    const before = starts.length;
    const page = await request(app).get('/api/contacts').set(headers);
    expect(page.status).toBe(200);
    expect(page.body.items).toHaveLength(10);
    expect(starts).toHaveLength(before);
    for (const row of page.body.items) {
      expect(['not checked', 'active']).toContain(row.label);
      if (second < 890) expect(row.label).toBe('active');
      if (second >= 900) expect(row.label).toBe('not checked');
      if (row.label === 'active') expect(row.ageSeconds).toBeGreaterThanOrEqual(second);
      else expect(row.ageSeconds).toBeNull();
    }
    if (second % 60 === 59) expect(await legitimate()).toBe('active');
    vi.advanceTimersByTime(1000);
  }
  expect(starts).toHaveLength(baseline + 60);
  expect(starts.length).toBeLessThanOrEqual(1350);
  for (let i = 2; i < starts.length; i++) expect(starts[i] - starts[i - 2]).toBeGreaterThanOrEqual(1000);
}, 60_000);
