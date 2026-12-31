import { randomUUID } from 'node:crypto';
import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import express, { type Request, type Response } from 'express';
import request from 'supertest';
import { afterAll, expect, it, vi } from 'vitest';

const { find, collect, reply, read } = vi.hoisted(() => {
  vi.stubEnv('VERIFIED_NAMES', 'true');
  vi.stubEnv('BOUND_GIFTS', 'true');
  vi.stubEnv('WEB_AUTH_HOME_DOMAIN', 'identity.invalid');
  vi.stubEnv('WEB_AUTH_DOMAIN', 'identity.invalid');
  vi.stubEnv('WEB_AUTH_SERVER_SECRET', '');
  return { find: vi.fn(), collect: vi.fn(), reply: vi.fn(), read: vi.fn() };
});
vi.mock('../db/client.js', () => ({ prisma: {
  claimPass: { findUnique: find }, outbox: { findUnique: async () => null },
  usedChallenge: { deleteMany: vi.fn(), create: vi.fn() },
} }));
vi.mock('../config/env.js', () => ({ env: {} }));
vi.mock('../lib/funding.js', () => ({ horizonGet: read, networkPassphrase: () => Networks.TESTNET }));
vi.mock('../routes/qr.js', () => ({ redeemPass: collect }));
vi.mock('../routes/thanks.js', () => ({ giftReply: reply }));

import auth from '../routes/auth.js';
import bound from '../routes/bound-gift.js';
import { mintSession, verifySession } from '../lib/jwt.js';

vi.stubEnv('JWT_SECRET', randomUUID());
vi.useFakeTimers({ toFake: ['performance'] });
afterAll(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
const server = express().set('trust proxy', 'loopback').use(express.json()).use('/auth', auth).use('/api/bound-gifts', bound);
const signer = Keypair.random();
const wallet = signer.publicKey();
const locator = randomUUID().replaceAll('-', '');
const path = '/api/bound-gifts/' + locator;

const address = { 'not checked': '192.0.2.1', 'pending activation': '192.0.2.2', active: '192.0.2.3', 'unsupported signers': '192.0.2.4' };

it.each(['not checked', 'pending activation', 'active', 'unsupported signers'] as const)(
  'a session with the status "%s" can read, collect and reply only as the bound wallet', async status => {
    // Each case comes from an address of its own, for the claim limit of ten in five minutes.
    const app = express().use((req, _res, next) => { req.headers['x-forwarded-for'] = address[status]; next(); }).use(server);
    vi.advanceTimersByTime(900_000); // past the 15 minutes a passing check is remembered
    if (status === 'not checked') read.mockRejectedValueOnce(new Error('offline'));
    else read.mockResolvedValueOnce(status === 'pending activation' ? null : {
      account_id: wallet, signers: [wallet, ...(status === 'unsupported signers' ? [Keypair.random().publicKey()] : [])]
        .map(key => ({ key, type: 'ed25519_public_key', weight: 1 })),
      thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
    });
    const challenge = await request(app).post('/auth/sep10/challenge').send({ account: wallet });
    const tx = TransactionBuilder.fromXDR(challenge.body.xdr, Networks.TESTNET);
    tx.sign(signer);
    const signed = await request(app).post('/auth/sep10/verify').send({ signedXDR: tx.toXDR() });
    expect(signed.status).toBe(200);
    expect(verifySession(signed.body.token).accountStatus).toBe(status);

    const gift = {
      id: 'fixture', boundLocator: locator, boundNetwork: Networks.TESTNET, boundWallet: wallet,
      status: 'ISSUED', reservedAmount: 3, expiresAt: new Date(Date.now() + 60_000),
      project: { assetCode: 'XLM', qrEvent: null },
    };
    find.mockResolvedValue(gift);
    collect.mockReset().mockImplementation(() => { gift.status = 'REDEEMED'; });
    reply.mockReset().mockImplementation((_req: Request, res: Response) => res.json({ allowed: true }));
    const other = Keypair.random().publicKey();
    const wrong = { Authorization: 'Bearer ' + mintSession(other, status) };
    const own = { Authorization: 'Bearer ' + signed.body.token };
    expect((await request(app).get(path).set(wrong)).body.access).toBe('sign_in');
    for (const suffix of ['/collect', '/reply']) {
      expect((await request(app).post(path + suffix).set(wrong)).status).toBe(401);
    }
    expect((await request(app).get(path + '/reply').set(wrong)).status).toBe(401);
    expect((await request(app).post(path + '/collect').set(own).send({ wallet: other })).status).toBe(403);
    expect(collect).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
    expect((await request(app).get(path).set(own)).body.access).toBe('recipient');
    expect((await request(app).post(path + '/collect').set(own)).body.status).toBe('REDEEMED');
    expect(collect.mock.calls[0][0].body).toEqual({ wallet, receiveAsset: 'XLM' });
    expect((await request(app).get(path + '/reply').set(own)).body.allowed).toBe(true);
    expect((await request(app).post(path + '/reply').set(own)).body.allowed).toBe(true);
    expect(reply.mock.calls.map(call => call[2])).toEqual([gift.id, gift.id]);
  });
