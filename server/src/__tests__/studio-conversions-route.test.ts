import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';

// POST /api/qr/projects/:id/funding/conversions/quote, /:attemptId/prepare and /:attemptId/confirm over
// HTTP: who may ask, what a request must carry, how every answer is written, and where the router is
// mounted. The real session check, router and library on the in-memory database and the fake Horizon.

const ADMIN = vi.hoisted(() => {
  process.env.JWT_SECRET = 'studio-conversions-route-test';
  process.env.ADMIN_WALLETS = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';
  return process.env.ADMIN_WALLETS;
});

import { SIM, T0, XLM, conversionWorld, issuer } from './helpers/conversion-sim.js';
import { mintSession } from '../lib/jwt.js';
import { depositAttemptRouter } from '../routes/deposit-attempts.js';
import { studioConversionRouter } from '../routes/studio-conversions.js';

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const stranger = Keypair.random().publicKey();

function world() {
  const w = conversionWorld();
  const deps = { db: w.db.client, horizon: w.horizon.reader, clock: () => w.time.now, lookIntervalMs: 0, heldLookupIntervalMs: 0 };
  // Mounted as server.ts mounts them: the reservation's routes, then the conversion's.
  const app = express().use(express.json()).use('/api/qr', depositAttemptRouter(deps)).use('/api/qr', studioConversionRouter(deps));
  const base = (projectId = w.project.projectId) => '/api/qr/projects/' + projectId + '/funding/conversions';
  const send = (path: string, ask: { wallet?: string | null; key?: string | null; body?: unknown } = {}) => {
    let call = request(app).post(path);
    if (ask.wallet !== null) call = call.set('Authorization', 'Bearer ' + mintSession(ask.wallet ?? w.owner));
    if (ask.key !== null && ask.key !== undefined) call = call.set('Idempotency-Key', ask.key);
    return call.send((ask.body ?? {}) as object);
  };
  const quoteBody = (fields: Record<string, unknown> = {}) => ({ expectedDueAtomic: XLM(6).toString(), sourceAsset: { code: 'USDC', issuer }, ...fields });
  const quote = (ask: { wallet?: string | null; key?: string | null; body?: unknown; projectId?: string } = {}) =>
    send(base(ask.projectId) + '/quote', { key: 'quote-key-0001', body: quoteBody(), ...ask });
  const prepare = (attemptId: string, ask: { wallet?: string | null; key?: string | null; body?: unknown } = {}) =>
    send(base() + '/' + attemptId + '/prepare', { key: 'window-A-key', ...ask });
  const confirm = (attemptId: string, ask: { wallet?: string | null; key?: string | null; body?: unknown } = {}) => send(base() + '/' + attemptId + '/confirm', ask);
  return { ...w, app, base, send, quote, quoteBody, prepare, confirm };
}

/** Every time, amount and hash anywhere in an answer is written the one way the contract states. Returns how many it checked. */
function checkFormats(value: unknown, key = ''): number {
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + checkFormats(item, key), 0);
  if (value !== null && typeof value === 'object') return Object.entries(value).reduce((sum, [name, inner]) => sum + checkFormats(inner, name), 0);
  if (value === null) return 0;
  if (key.endsWith('Atomic')) expect([key, typeof value, /^(0|[1-9]\d*)$/.test(String(value))]).toEqual([key, 'string', true]);
  else if (/(At|Until|Time|Now)$/.test(key)) expect([key, ISO.test(String(value))]).toEqual([key, true]);
  else if (/[hH]ash$/.test(key)) expect([key, /^[0-9a-f]{64}$/.test(String(value))]).toEqual([key, true]);
  else return 0;
  return 1;
}

describe('the conversion routes over HTTP', () => {
  it('quote answers 201, prepare and confirm 200; each is private, says the server\'s time, and writes times, amounts and hashes one way', async () => {
    const w = world();
    const quote = await w.quote();
    expect([quote.status, Object.keys(quote.body).sort()]).toEqual([201, ['attempt', 'funding', 'serverTime']]);
    const id = quote.body.attempt.id as string;
    const prepared = await w.prepare(id);
    expect([prepared.status, Object.keys(prepared.body).sort()]).toEqual([200, ['attempt', 'horizonUrl', 'networkPassphrase', 'serverTime', 'xdr']]);
    expect(prepared.body.horizonUrl).toBe(SIM);
    const confirmed = await w.confirm(id, { key: 'window-A-key' });
    expect([confirmed.status, Object.keys(confirmed.body).sort()]).toEqual([200, ['attempt', 'funding', 'serverTime']]);
    for (const answer of [quote, prepared, confirmed]) {
      expect(answer.headers['cache-control']).toBe('private, no-store');
      expect(answer.body.serverTime).toBe(new Date(T0).toISOString());
      expect(checkFormats(answer.body)).toBeGreaterThan(8);
    }
    expect(Object.keys(quote.body.attempt).sort()).toEqual([
      'actualSourceAtomic', 'deposit', 'depositFailures', 'depositNetworkFeeAtomic', 'destAtomic', 'estimatedSourceAtomic', 'expiresAt', 'failureCode',
      'feeChargedAtomic', 'id', 'ledger', 'networkFeeAtomic', 'previous', 'quotedAt', 'resolvedAt', 'sendMaxAtomic', 'simulated', 'sourceAsset', 'state',
      'toleranceBps', 'txHash', 'validUntil',
    ]);
    expect(quote.body.funding.conversion).toMatchObject({ enabled: true, ownerWallet: w.owner, attempt: null });
    expect(Object.keys(quote.body.funding.conversion).sort()).toEqual([
      'attempt', 'eligible', 'enabled', 'network', 'ownerWallet', 'policy', 'reason', 'serverNow', 'simulated', 'sourceAsset',
    ]);
  });

  it('only the wallet that owns the project may ask; nobody else is told anything of a conversion', async () => {
    const w = world();
    const quote = await w.quote();
    const id = quote.body.attempt.id as string;
    const prepared = await w.prepare(id);
    w.reads();
    for (const call of [() => w.quote({ wallet: null }), () => w.prepare(id, { wallet: null }), () => w.confirm(id, { wallet: null })]) {
      const answer = await call();
      expect([answer.status, answer.body.error]).toEqual([401, 'missing_token']);
    }
    for (const wallet of [stranger, ADMIN]) {
      for (const call of [() => w.quote({ wallet, key: 'quote-key-0002' }), () => w.prepare(id, { wallet }), () => w.confirm(id, { wallet })]) {
        const answer = await call();
        expect([answer.status, answer.body.error, Object.keys(answer.body).sort()]).toEqual([403, 'forbidden', ['error', 'message', 'serverTime']]);
        expect(answer.text).not.toContain(prepared.body.attempt.txHash);
        expect(answer.headers['cache-control']).toBe('private, no-store');
      }
    }
    const missing = await w.quote({ projectId: 'cnoprojectwiththisid00000' });
    expect([missing.status, missing.body.error]).toEqual([404, 'project_not_found']);
    // An attempt that is not this project's, or does not exist: as if it were not the asker's.
    for (const attemptId of ['cnoattemptwiththisid00000', 'x']) {
      for (const answer of [await w.prepare(attemptId), await w.confirm(attemptId)]) expect([answer.status, answer.body.error]).toEqual([403, 'forbidden']);
    }
    expect(w.reads()).toMatchObject({ made: [], paths: 0 });
  });

  it('quote and prepare need a well-formed Idempotency-Key, confirm takes one or none; bodies carry exactly what the contract names', async () => {
    const w = world();
    for (const key of [null, 'short-7', 'has a space in it', 'k'.repeat(129)]) {
      const refused = await w.quote({ key });
      expect([key, refused.status, refused.body.error, typeof refused.body.message, typeof refused.body.serverTime]).toEqual([key, 400, 'invalid_idempotency_key', 'string', 'string']);
    }
    for (const body of [{}, w.quoteBody({ destination: stranger }), w.quoteBody({ expectedDueAtomic: '6.0' }), w.quoteBody({ sourceAsset: { code: 'EURC', issuer } }),
      w.quoteBody({ sourceAsset: { code: 'USDC', issuer, memo: 'x' } }), w.quoteBody({ acknowledgeConversionId: true })]) {
      const refused = await w.quote({ body });
      expect([refused.status, refused.body.error]).toEqual([400, 'validation_failed']);
    }
    expect([w.db.conversions().length, w.reads().paths]).toEqual([0, 0]);

    const quote = await w.quote();
    const id = quote.body.attempt.id as string;
    for (const key of [null, 'short-7']) expect([(await w.prepare(id, { key })).status, (await w.prepare(id, { key })).body.error]).toEqual([400, 'invalid_idempotency_key']);
    expect((await w.prepare(id, { body: { again: true } })).body.error).toBe('validation_failed'); // no "again": the key says who asks
    expect((await w.prepare(id, { body: { destination: stranger } })).body.error).toBe('validation_failed');
    expect(w.db.attempts().length).toBe(0);
    expect((await w.prepare(id)).status).toBe(200);
    expect((await w.confirm(id, { key: 'short-7' })).body.error).toBe('invalid_idempotency_key');
    expect((await w.confirm(id, { body: { txHash: 'a'.repeat(64) } })).body.error).toBe('validation_failed');
    for (const key of [null, 'window-A-key', 'window-B-key']) expect((await w.confirm(id, { key })).status).toBe(200);
  });

  it('answers only its own three paths, with POST only, and leaves the deposit routes to the reservation', async () => {
    const w = world();
    const session = 'Bearer ' + mintSession(w.owner);
    for (const call of [
      request(w.app).get(w.base() + '/quote'), request(w.app).post(w.base() + '/uncounted'), request(w.app).post(w.base() + '/some-attempt/deposit/prepare'),
      request(w.app).post(w.base()), request(w.app).get('/api/qr/projects/' + w.project.projectId + '/funding'),
    ]) {
      const answer = await call.set('Authorization', session).set('Idempotency-Key', 'window-A-key').send({});
      expect([answer.status, answer.body]).toEqual([404, {}]); // express's own "no such route": this router passed it on
    }
    // The second approval is the reservation's own route.
    const deposit = await request(w.app).post('/api/qr/projects/' + w.project.projectId + '/deposits/prepare').set('Authorization', session)
      .set('Idempotency-Key', 'window-A-key').send({ expectedDueAtomic: XLM(6).toString() });
    expect([deposit.status, deposit.body.attempt.kind, deposit.body.attempt.route]).toEqual([200, 'DEPOSIT', 'XLM']);
  });

  it('answers 500 without detail when something unexpected fails, and 404 when the draft is deleted meanwhile', async () => {
    const w = world();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    w.payByHand(1n, { target: { ...w.project, memo: 'unrelated' } }); // a position is stored only on a record
    w.db.hooks.failCursorUpsert = new Error('connection reset by peer at 10.0.0.7');
    const failed = await w.quote();
    expect([failed.status, failed.body]).toEqual([500, {
      error: 'internal_server_error', message: 'Something went wrong on our side. Please try again.', serverTime: new Date(T0).toISOString(),
    }]);
    expect(failed.text).not.toContain('10.0.0.7');
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();

    const racing = world();
    racing.horizon.before.set('feeStats', () => {
      racing.horizon.before.delete('feeStats');
      racing.db.deleteDraft(racing.project.projectId);
    });
    const gone = await racing.quote();
    expect([gone.status, gone.body.error]).toEqual([404, 'project_not_found']);
  });
});

describe('where the router is mounted', () => {
  it('server.ts mounts it on /api/qr after the reservation\'s routes and before the Studio routes', () => {
    const server = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'server.ts'), 'utf8');
    const at = (line: string) => server.indexOf(line);
    const order = [at("app.use('/api/qr', depositAttemptRoutes)"), at("app.use('/api/qr', studioConversionRoutes)"), at("app.use('/api/qr', qrRoutes)")];
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(server).toContain("import studioConversionRoutes from './routes/studio-conversions.js';");
  });
});
