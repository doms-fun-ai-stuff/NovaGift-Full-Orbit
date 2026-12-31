import './setup';
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { Account, Keypair, Networks, Operation, StrKey, TransactionBuilder, nativeToScVal } from '@stellar/stellar-sdk';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * The older paths that no page of the app calls are closed: each answers like a path that never was, for whoever asks,
 * and changes nothing. The whole server as it is started, on PostgreSQL, asked about records that exist and with
 * requests that are complete; the network service is a stand-in.
 * Only on the throwaway database of scripts/rehearsal/db-suites.mjs.
 */
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
const hex = () => randomBytes(32).toString('hex');
const someone = () => Keypair.random().publicKey();

vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => Object.assign((_req: unknown, _res: unknown, next: () => void) => next(), { getKey: async () => undefined });
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});
vi.mock('@stellar/stellar-sdk/rpc', async (importOriginal) => {
  const original = await importOriginal<typeof import('@stellar/stellar-sdk/rpc')>();
  class Server {
    async getAccount(address: string) { return new Account(address, '1'); }
    async sendTransaction(tx: { hash(): Buffer }) { return { status: 'PENDING', hash: tx.hash().toString('hex') }; }
    async getTransaction() { return { status: original.Api.GetTransactionStatus.SUCCESS, returnValue: nativeToScVal(7, { type: 'u64' }), ledger: 7 }; }
  }
  return { ...original, Server };
});

/** The 51, as they were mounted. */
const CLOSED = `
POST /api/activity/:id/resend
POST /api/activity/:id/return
GET /api/activity/export
GET /api/claim/:id
POST /api/claim/:id/build
POST /api/claim/:id/confirm
POST /api/claim/invite
GET /api/envelope-mvp/:id
GET /api/envelope-mvp/activity
POST /api/envelope-mvp/claim
GET /api/envelope-mvp/contracts
POST /api/envelope-mvp/create
POST /api/envelope-mvp/refund
POST /api/envelope-mvp/submit
GET /api/envelope/:id
POST /api/envelope/:id/refund
POST /api/envelope/cancel
POST /api/envelope/create
POST /api/envelope/fund
GET /api/envelope/health
POST /api/envelope/open
GET /api/envelope/skins
POST /api/feature-flags
DELETE /api/feature-flags/:key
PATCH /api/feature-flags/:key
GET /api/feature-flags/:key/stats
GET /api/feature-flags/check/:key
GET /api/feature-flags/constants
POST /api/feature-flags/evaluate
GET /api/feature-flags/list
POST /api/gift
GET /api/gift/:id
GET /api/gift/pool/:qrCodeId/claim
POST /api/km/award
GET /api/notifications/:walletAddress
POST /api/notify/envelope-funded
GET /api/prices/single/:symbol
DELETE /api/profile
GET /api/profile
PUT /api/profile
POST /api/profile/consent
POST /api/qr/passes/resend
POST /api/stellar/submit
GET /api/studio/me
POST /api/swap/quote
POST /api/test/happy-path/envelope-xlm
GET /api/test/health
POST /api/test/refund/after-expiry
POST /api/webhooks/escrow
GET /api/webhooks/escrow/health
POST /hooks/reflector`.trim().split('\n').map((line) => line.split(' ') as [string, string]);

describe.skipIf(!RUN_DB_TESTS)('the older paths that no page calls', () => {
  let app: Express;
  let prisma: PrismaClient;
  const owner = Keypair.random();
  const gift = hex();
  const mailed = 'c' + hex().slice(0, 24);
  let asOwner: { Authorization: string };

  beforeAll(async () => {
    for (const name of ['HORIZON_URL', 'SOROBAN_RPC_URL', 'APP_BASE_URL']) vi.stubEnv(name, 'http://127.0.0.1:9');
    for (const name of ['WEB_AUTH_HOME_DOMAIN', 'WEB_AUTH_DOMAIN']) vi.stubEnv(name, 'localhost');
    for (const name of ['JWT_SECRET', 'LINK_SIGNING_KEY']) vi.stubEnv(name, hex());
    vi.stubEnv('SKIP_SECRET_VALIDATION', 'true');
    vi.stubEnv('NETWORK_PASSPHRASE', Networks.TESTNET);
    vi.stubEnv('ADMIN_WALLETS', owner.publicKey());
    app = (await import('../server.js')).default;
    ({ prisma } = await import('../db/client.js'));
    asOwner = { Authorization: 'Bearer ' + (await import('../lib/jwt.js')).mintSession(owner.publicKey()) };
    for (const id of [gift, mailed]) {
      await prisma.envelope.create({ data: { id, status: 'FUNDED', asset: 'XLM', decimals: 7, amount: '3', sender: owner.publicKey(), recipient: someone(), hash: hex(), expiryTs: Math.floor(Date.now() / 1000) + 86_400 } });
    }
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.$disconnect();
  });

  /** One sum over the contents of each table: a row added, changed or taken away shows. */
  async function contents() {
    const tables = await prisma.$queryRaw<{ name: string }[]>`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`;
    expect(tables.length).toBeGreaterThan(20);
    const sums: Record<string, string> = {};
    for (const { name } of tables) {
      const [row] = await prisma.$queryRawUnsafe<{ sum: string }[]>(`SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS sum FROM "${name}" t`);
      sums[name] = row.sum;
    }
    return sums;
  }
  /** What the older routes ask for, all at once: each finds what it needs in it. */
  function body(path: string) {
    const wallet = owner.publicKey();
    const tx = new TransactionBuilder(new Account(wallet, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.bumpSequence({ bumpTo: '1' })).setTimeout(60).build();
    tx.sign(owner);
    const signed = tx.toXDR();
    return {
      id: gift, envelopeId: path === '/api/claim/invite' ? mailed : gift, email: 'anybody@example.invalid', recipientEmail: 'anybody@example.invalid', projectId: mailed,
      wallet, sender: wallet, creator: wallet, recipient: someone(), signer: wallet, xdr: signed, signedXDR: signed,
      metadata: { creator: wallet, recipient: someone(), asset: StrKey.encodeContract(randomBytes(32)), amount: '3', decimals: 7 },
      amount: '3', amountUsd: 1, expiresInMinutes: 60, deltaKm: 1, deltaUsd: 1, consentGiven: true, language: 'fr',
      key: 'older', name: 'Older', enabled: true, flags: ['older'], from: 'XLM', to: 'USDC', txId: hex(), txHash: hex(), preimage: hex(),
    };
  }
  const ask = (method: string, path: string, signedIn: boolean) => {
    const call = request(app)[method.toLowerCase() as 'get'](path).set('x-wallet', owner.publicKey());
    if (signedIn) call.set(asOwner);
    return method === 'GET' || method === 'DELETE' ? call : call.send(body(path));
  };
  /** A path beside it that never was. Two of the 51 lie where a page's own path takes any last part. */
  const beside = (method: string, path: string) =>
    path.startsWith('/api/notifications/') ? '/api/notifications/no/such'
      : path === '/api/qr/passes/resend' && method === 'GET' ? '/api/qr/passes/' + hex()
        : '/api/no-such-path';

  it('answer like a path that never was, signed in or not, and change nothing', async () => {
    expect(CLOSED).toHaveLength(51);
    const before = await contents();
    const different: string[] = [];
    const asked = new Set(CLOSED.flatMap(([method, path]) => [method, 'GET', 'POST'].map((m) => m + ' ' + path)));
    for (const line of asked) {
      const [method, pattern] = line.split(' ');
      const path = pattern.replace(/:id|:qrCodeId/, gift).replace(':key', 'older').replace(':walletAddress', owner.publicKey()).replace(':symbol', 'XLM');
      for (const signedIn of [false, true]) {
        const other = beside(method, path);
        const [answer, never] = [await ask(method, path, signedIn), await ask(method, other, signedIn)];
        const same = answer.status === never.status && answer.text.replaceAll(path, '') === never.text.replaceAll(other, '');
        if (!same || ![401, 404].includes(answer.status)) different.push(line + (signedIn ? ' signed in: ' : ': ') + answer.status);
      }
    }
    expect(different).toEqual([]);
    const after = await contents();
    expect(Object.keys(after).filter((table) => after[table] !== before[table])).toEqual([]);
  });
});
