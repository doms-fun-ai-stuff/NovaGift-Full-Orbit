// Rehearsal, gap row 4: a used SEP-10 challenge must stay used across API
// processes that share one database, and across a restart. Each "process" is a
// fresh import of the auth routes (its own memory); the UsedChallenge table is
// an in-memory stand-in that outlives them, enforcing the primary key as
// PostgreSQL does. The real-process version is tests/reliability/restart.test.mjs.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';

const table = vi.hoisted(() => ({ rows: new Map<string, Date>(), down: false }));

// One server key for this file, made at run time: every fresh import below (each
// "process") reads the same key, as API processes sharing one settings file do.
// Nothing imports the auth routes before these are set (apiProcess imports them).
vi.stubEnv('WEB_AUTH_HOME_DOMAIN', 'novagift.test');
vi.stubEnv('WEB_AUTH_DOMAIN', 'novagift.test');
vi.stubEnv('WEB_AUTH_SERVER_SECRET', Keypair.random().secret());
vi.stubEnv('NETWORK_PASSPHRASE', 'Test SDF Network ; September 2015');
vi.stubEnv('JWT_SECRET', 'rehearsal-auth-replay-' + Keypair.random().publicKey().slice(1, 17));

// A simulated 404 allows the unfunded fixture to sign in with VERIFIED_NAMES enabled.
vi.mock('../lib/funding.js', () => ({ horizonGet: async () => null }));

vi.mock('../db/client.js', () => ({
  prisma: {
    usedChallenge: {
      deleteMany: async ({ where }: { where: { expiresAt: { lt: Date } } }) => {
        if (table.down) throw new Error('database unavailable');
        let count = 0;
        for (const [hash, expiresAt] of table.rows) {
          if (expiresAt < where.expiresAt.lt) {
            table.rows.delete(hash);
            count++;
          }
        }
        return { count };
      },
      create: async ({ data }: { data: { hash: string; expiresAt: Date } }) => {
        if (table.down) throw new Error('database unavailable');
        if (table.rows.has(data.hash)) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        table.rows.set(data.hash, data.expiresAt);
        return data;
      },
    },
  },
}));

const USED = { error: 'challenge_used', message: 'This sign-in request was already used. Start signing in again.' };
const wallet = Keypair.random();

/** A freshly started API process: its own module state, the shared table. */
async function apiProcess() {
  vi.resetModules();
  const { default: authRoutes } = await import('../routes/auth.js');
  return express().use(express.json()).use('/auth', authRoutes);
}

async function signedChallenge(app: express.Express) {
  const res = await request(app).post('/auth/sep10/challenge').send({ account: wallet.publicKey() });
  expect(res.status).toBe(200);
  const tx = TransactionBuilder.fromXDR(res.body.xdr, Networks.TESTNET);
  tx.sign(wallet);
  return tx.toXDR();
}

const verify = (app: express.Express, signedXDR: string) => request(app).post('/auth/sep10/verify').send({ signedXDR });

beforeEach(() => {
  table.rows.clear();
  table.down = false;
});
afterAll(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
});

describe('rehearsal: sign-in replay across API processes and restarts', () => {
  it('refuses on a second process a challenge already used on the first', async () => {
    const [first, second] = [await apiProcess(), await apiProcess()];
    const signed = await signedChallenge(first);
    expect((await verify(first, signed)).status).toBe(200);
    const replay = await verify(second, signed);
    expect([replay.status, replay.body]).toEqual([401, USED]);
  });

  it('refuses a used challenge after the process restarts', async () => {
    let api = await apiProcess();
    const signed = await signedChallenge(api);
    expect((await verify(api, signed)).status).toBe(200);
    api = await apiProcess();
    const replay = await verify(api, signed);
    expect([replay.status, replay.body]).toEqual([401, USED]);
  });

  it('signs in once when two processes receive the same challenge at the same time', async () => {
    const [first, second] = [await apiProcess(), await apiProcess()];
    const signed = await signedChallenge(first);
    const answers = await Promise.all([verify(first, signed), verify(second, signed)]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 401]);
    expect(answers.find((a) => a.status === 401)?.body).toEqual(USED);
  });

  it('issues no session when the shared record cannot be written, and the challenge stays usable', async () => {
    const api = await apiProcess();
    const signed = await signedChallenge(api);
    table.down = true;
    const failed = await verify(api, signed);
    expect(failed.status).toBe(500);
    expect(failed.body.error).toBe('verification_failed');
    expect(failed.body.token).toBeUndefined();
    table.down = false;
    expect((await verify(api, signed)).status).toBe(200);
  });

  it('keeps each used challenge until a minute after it expires, then forgets it', async () => {
    const api = await apiProcess();
    const signed = await signedChallenge(api);
    expect((await verify(api, signed)).status).toBe(200);
    const [kept] = [...table.rows.values()];
    const maxTime = Number(TransactionBuilder.fromXDR(signed, Networks.TESTNET).timeBounds?.maxTime);
    expect(kept.getTime()).toBe((maxTime + 60) * 1000);
    table.rows.set('stale', new Date(Date.now() - 1000));
    expect((await verify(api, await signedChallenge(api))).status).toBe(200);
    expect(table.rows.has('stale')).toBe(false);
  });
});
