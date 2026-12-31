import { randomUUID } from 'node:crypto';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, expect, it, vi } from 'vitest';
import { mintSession, verifySession } from '../lib/jwt.js';
import { requireAuth } from '../middlewares/requireAuth.js';

const sub = Keypair.random().publicKey();
const network = Networks.TESTNET;
const secret = randomUUID();
vi.stubEnv('JWT_SECRET', secret);
vi.stubEnv('NETWORK_PASSPHRASE', network);
afterAll(() => vi.unstubAllEnvs());

const app = express().get('/', requireAuth, (_req, res) => res.sendStatus(204));
const check = async (value: string) => (await request(app).get('/').auth(value, { type: 'bearer' })).status;

it('U2 signs the network and distinguishes two sessions minted in the same second', async () => {
  const value = mintSession(sub);
  const first = verifySession(value);
  expect(first.network).toBe(network);
  expect(first.jti).toBeTruthy();
  expect(verifySession(mintSession(sub)).jti !== first.jti).toBe(true);
  expect(await check(value)).toBe(204);
});

it.each([
  ['missing network', { sub }], ['different network', { sub, network: 'local simulation' }],
  ['missing wallet', { network }], ['empty wallet', { sub: ' ', network }],
  ['invalid wallet type', { sub: 42, network }],
])('U2 refuses a signed session with %s on existing routes', async (_case, claims) => {
  expect(await check(jwt.sign(claims, secret))).toBe(401);
});

it('U2 refuses a session after a server network change', async () => {
  const value = mintSession(sub);
  vi.stubEnv('NETWORK_PASSPHRASE', 'local simulation');
  try {
    expect(await check(value)).toBe(401);
  } finally {
    vi.stubEnv('NETWORK_PASSPHRASE', network);
  }
});
