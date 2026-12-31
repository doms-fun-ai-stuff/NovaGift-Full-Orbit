import { randomUUID } from 'node:crypto';
import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

const clock = vi.hoisted(() => ({ time: 0 }));
const read = vi.hoisted(() => {
  vi.stubEnv('WEB_AUTH_HOME_DOMAIN', 'identity.invalid');
  vi.stubEnv('WEB_AUTH_DOMAIN', 'identity.invalid');
  vi.stubEnv('WEB_AUTH_SERVER_SECRET', '');
  return vi.fn();
});
vi.mock('../db/client.js', () => ({ prisma: { usedChallenge: { deleteMany: vi.fn(), create: vi.fn() } } }));
vi.mock('../lib/funding.js', () => ({ horizonGet: read }));
vi.mock('../lib/identity-ledger.js', async (load) => {
  const ledger = await load<typeof import('../lib/identity-ledger.js')>();
  return { ...ledger, readIdentityAccount: ledger.makeAccountReader(() => clock.time) };
});

import auth from '../routes/auth.js';
import { checkSigner } from '../lib/identity-signer.js';
import { verifySession } from '../lib/jwt.js';

const app = express().use(express.json()).use('/auth', auth);
let signer = Keypair.random();
const own = { weight: 2, type: 'ed25519_public_key' };
const extra = { ...own, key: Keypair.random().publicKey() };
const thresholds = { low_threshold: 0, med_threshold: 1, high_threshold: 2 };
const account = () => ({ account_id: signer.publicKey(), thresholds, signers: [{ ...own, key: signer.publicKey() }] });

beforeEach(() => {
  vi.stubEnv('JWT_SECRET', randomUUID());
  vi.stubEnv('VERIFIED_NAMES', 'true');
  signer = Keypair.random();
  clock.time += 3_600_000;
  read.mockReset().mockResolvedValue(account());
});
afterAll(() => vi.unstubAllEnvs());

async function signIn() {
  clock.time += 1_000;
  const challenge = await request(app).post('/auth/sep10/challenge').send({ account: signer.publicKey() });
  const tx = TransactionBuilder.fromXDR(challenge.body.xdr, Networks.TESTNET);
  tx.sign(signer);
  return request(app).post('/auth/sep10/verify').send({ signedXDR: tx.toXDR() });
}

it('A-4 remembers only passing policy for 15 minutes and signs the result into each session', async () => {
  for (let i = 0; i < 2; i++) {
    const res = await signIn();
    expect(res.status).toBe(200);
    expect(res.body.accountStatus).toBe('active');
    expect(verifySession(res.body.token).accountStatus).toBe('active');
  }
  expect(read).toHaveBeenCalledTimes(1);
  clock.time += 897_999;
  expect((await signIn()).body.accountStatus).toBe('active');
  expect(read).toHaveBeenCalledTimes(1);
  read.mockResolvedValueOnce({ ...account(), signers: [] });
  expect((await signIn()).status).toBe(403);
  expect(read).toHaveBeenCalledTimes(2);
  expect((await signIn()).body.accountStatus).toBe('active');
  expect(read).toHaveBeenCalledTimes(3);
});

it('does not reuse a passing sign-in on a different network', async () => {
  const source = { signIn: 'client' };
  expect(await checkSigner(signer.publicKey(), source)).toBe('active');
  clock.time += 1000;
  try {
    vi.stubEnv('NETWORK_PASSPHRASE', 'local simulation');
    read.mockResolvedValueOnce(null);
    expect(await checkSigner(signer.publicKey(), source)).toBe('pending activation');
  } finally {
    vi.stubEnv('NETWORK_PASSPHRASE', Networks.TESTNET);
  }
  expect(await checkSigner(signer.publicKey(), source)).toBe('active');
  expect(read).toHaveBeenCalledTimes(2);
});

it.each([
  ['another signer', { signers: [own, extra] }],
  ['another signer and a medium threshold its own key just meets', { signers: [own, extra], thresholds: { ...thresholds, med_threshold: own.weight } }],
  ['a low threshold above its own key', { thresholds: { ...thresholds, low_threshold: own.weight + 1 } }],
  ['a high threshold above its own key', { thresholds: { ...thresholds, high_threshold: own.weight + 1 } }],
])('A-4 signs a wallet with %s in, and marks it as one without a right to a name', async (_reason, change) => {
  const updated = { ...account(), ...change };
  read.mockResolvedValue({ ...updated, signers: updated.signers.map(row => ({ key: signer.publicKey(), ...row })) });
  // The second sign-in is the renewal after 15 minutes, or an early one: it reads the ledger again and says the same.
  for (let i = 0; i < 2; i++) {
    const res = await signIn();
    expect(res.status).toBe(200);
    expect(res.body.accountStatus).toBe('unsupported signers');
    expect(verifySession(res.body.token)).toMatchObject({ sub: signer.publicKey(), accountStatus: 'unsupported signers' });
  }
  expect(read).toHaveBeenCalledTimes(2);
  read.mockResolvedValue(account());
  expect((await signIn()).body.accountStatus).toBe('active');
});

it.each([
  ['a medium threshold its own key just misses', { thresholds: { ...thresholds, med_threshold: own.weight + 1 } }],
  ['the same and another signer', { signers: [own, extra], thresholds: { ...thresholds, med_threshold: own.weight + 1 } }],
  ['a retired own key', { signers: [{ ...own, weight: 0 }, extra] }],
  ['a retired own key and every threshold 0', {
    signers: [{ ...own, weight: 0 }], thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
  }],
  ['only a different signer', { signers: [extra] }],
  ['no signer', { signers: [] }],
])('A-4 refuses a wallet with %s: its own key alone could not pay from it', async (_reason, change) => {
  const updated = { ...account(), ...change };
  read.mockResolvedValue({ ...updated, signers: updated.signers.map(row => ({ key: signer.publicKey(), ...row })) });
  for (let i = 0; i < 2; i++) {
    const res = await signIn();
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('unsupported_signers');
    expect(res.body.message).toBe('This wallet cannot sign in, because its own key alone cannot approve a payment from it.');
    expect(Boolean(res.body.token)).toBe(false);
  }
  // Nothing about a refusal is remembered: once the wallet is changed, the next sign-in is an ordinary one.
  read.mockResolvedValue(account());
  expect((await signIn()).body.accountStatus).toBe('active');
});

it('reads a status it does not know as none, never as one of those it knows', () => {
  for (const accountStatus of ['Active', 'active ', 'unsupported', '', true, ['active'], { toString: 'active' }, undefined]) {
    const token = jwt.sign({ sub: signer.publicKey(), network: Networks.TESTNET, accountStatus }, process.env.JWT_SECRET!);
    expect(verifySession(token).accountStatus).toBeUndefined();
  }
});

it('A-5 signs an absent wallet in as pending activation', async () => {
  read.mockResolvedValue(null);
  const res = await signIn();
  expect(res.status).toBe(200);
  expect(res.body.accountStatus).toBe('pending activation');
  expect(verifySession(res.body.token).accountStatus).toBe('pending activation');
});

it('U10 signs in as not checked on timeout or malformed records and retries on the next sign-in', async () => {
  read.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({ ...account(), thresholds: {} })
    .mockResolvedValueOnce({ ...account(), signers: [{ key: signer.publicKey() }] });
  for (let i = 0; i < 3; i++) {
    const res = await signIn();
    expect(res.status).toBe(200);
    expect(res.body.accountStatus).toBe('not checked');
    expect(verifySession(res.body.token).accountStatus).toBe('not checked');
  }
  expect((await signIn()).body.accountStatus).toBe('active');
  expect(read).toHaveBeenCalledTimes(4);
});

it('A-12 keeps the old response and makes no ledger call when disabled', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'false');
  const res = await signIn();
  expect(res.status).toBe(200);
  expect(Object.keys(res.body).sort()).toEqual(['server', 'sub', 'token']);
  expect(verifySession(res.body.token).accountStatus).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});
