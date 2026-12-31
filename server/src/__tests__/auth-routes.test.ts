import { describe, it, expect, vi, afterAll, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

vi.hoisted(() => {
  // sep10.ts reads these when it loads; no server secret means a fresh server key for this file.
  vi.stubEnv('WEB_AUTH_HOME_DOMAIN', 'novagift.test');
  vi.stubEnv('WEB_AUTH_DOMAIN', 'novagift.test');
  vi.stubEnv('WEB_AUTH_SERVER_SECRET', '');
  vi.stubEnv('NETWORK_PASSPHRASE', 'Test SDF Network ; September 2015');
  vi.stubEnv('JWT_SECRET', 'sep10-route-test-secret');
});

// verify records each used challenge in the database (the UsedChallenge table);
// this stand-in enforces its primary key as PostgreSQL does.
// A simulated 404 allows the unfunded fixture to sign in with VERIFIED_NAMES enabled.
vi.mock('../lib/funding.js', () => ({ horizonGet: async () => null }));

vi.mock('../db/client.js', () => {
  const used = new Set<string>();
  return {
    prisma: {
      usedChallenge: {
        deleteMany: async () => ({ count: 0 }),
        create: async ({ data }: { data: { hash: string } }) => {
          if (used.has(data.hash)) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
          used.add(data.hash);
          return data;
        },
      },
    },
  };
});

import authRoutes from '../routes/auth.js';
import { verifySession } from '../lib/jwt.js';
import { getServerAccountId, issueChallenge } from '../lib/sep10.js';

const app = express().use(express.json()).use('/auth', authRoutes);
const wallet = Keypair.random();

async function challengeFor(account = wallet.publicKey()) {
  const res = await request(app).post('/auth/sep10/challenge').send({ account });
  expect(res.status).toBe(200);
  return res.body.xdr as string;
}

function sign(xdr: string, ...signers: Keypair[]) {
  const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
  signers.forEach((kp) => tx.sign(kp));
  return tx.toXDR();
}

const verify = (signedXDR: unknown) => request(app).post('/auth/sep10/verify').send({ signedXDR });

afterEach(() => vi.useRealTimers());
afterAll(() => vi.unstubAllEnvs());

describe('POST /auth/sep10/challenge', () => {
  it('answers 400 with a readable message for an account that is not a Stellar public key', async () => {
    for (const account of ['not-a-key', 'G' + 'A'.repeat(55), 'SB' + 'A'.repeat(54), '']) {
      const res = await request(app).post('/auth/sep10/challenge').send({ account });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'invalid_account', message: 'account must be a Stellar public key: 56 characters starting with G.' });
    }
  });

  it('answers 400 when the account is missing', async () => {
    const res = await request(app).post('/auth/sep10/challenge').send({});
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: 'bad_request', message: expect.any(String) });
  });

  it("refuses a challenge for the server's own account (review claim 10)", async () => {
    const res = await request(app).post('/auth/sep10/challenge').send({ account: getServerAccountId() });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'server_account', message: "This is NovaGift's own sign-in account, not a wallet. Sign in with your own wallet." });
  });

  it('issues a challenge for a valid account', async () => {
    const res = await request(app).post('/auth/sep10/challenge').send({ account: wallet.publicKey() });
    expect(res.body).toMatchObject({ xdr: expect.any(String), homeDomain: 'novagift.test', networkPassphrase: Networks.TESTNET });
  });
});

describe('POST /auth/sep10/verify', () => {
  it('signs the wallet in once per challenge', async () => {
    const signed = sign(await challengeFor(), wallet);
    const first = await verify(signed);
    expect(first.status).toBe(200);
    expect(verifySession(first.body.token).sub).toBe(wallet.publicKey());

    const again = await verify(signed);
    expect(again.status).toBe(401);
    expect(again.body).toEqual({ error: 'challenge_used', message: 'This sign-in request was already used. Start signing in again.' });
  });

  it('refuses a challenge signed by a different wallet', async () => {
    const res = await verify(sign(await challengeFor(), Keypair.random()));
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ error: 'wrong_signer', message: expect.stringContaining('not signed by the wallet') });
  });

  it("refuses a challenge naming the server's own account, which carries only the server's signature (review claim 10)", async () => {
    // What the challenge route handed out before it refused that account: its one signature is the server's.
    const { xdr } = issueChallenge({ account: getServerAccountId(), nonce: 'server-as-client' });
    const res = await verify(xdr);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'server_account', message: "This is NovaGift's own sign-in account, not a wallet. Sign in with your own wallet." });
    expect(res.body.token).toBeUndefined();
  });

  it('refuses an unsigned challenge', async () => {
    const res = await verify(await challengeFor());
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('wrong_signer');
  });

  it('refuses an expired challenge, allowing a minute of clock drift', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const issuedAt = Date.parse('2026-12-19T12:00:00Z');
    vi.setSystemTime(issuedAt);
    const signed = sign(await challengeFor(), wallet);
    const late = sign(await challengeFor(), wallet);

    vi.setSystemTime(issuedAt + (300 + 59) * 1000);
    expect((await verify(late)).status).toBe(200);

    vi.setSystemTime(issuedAt + (300 + 61) * 1000);
    const res = await verify(signed);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'challenge_expired', message: 'This sign-in request expired. Start signing in again.' });
  });

  it('refuses a challenge this server did not issue', async () => {
    const otherServer = Keypair.random();
    const now = Math.floor(Date.now() / 1000);
    const forged = new TransactionBuilder(new Account(otherServer.publicKey(), '0'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
      timebounds: { minTime: now, maxTime: now + 300 },
    })
      .addOperation(Operation.manageData({ name: 'novagift.test auth', value: 'nonce', source: wallet.publicKey() }))
      .build();
    forged.sign(otherServer, wallet);
    const res = await verify(forged.toXDR());
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('not_issued_here');
  });

  it('answers 400 for something that is not a signed challenge', async () => {
    for (const body of ['garbage', 'AAAA', sign(await challengeFor(), wallet).slice(0, 40)]) {
      const res = await verify(body);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ error: 'malformed_challenge', message: expect.any(String) });
    }
    const missing = await request(app).post('/auth/sep10/verify').send({});
    expect(missing.status).toBe(400);
    expect(missing.body).toMatchObject({ error: 'bad_request', message: 'Send the signed challenge as signedXDR.' });
  });
});
