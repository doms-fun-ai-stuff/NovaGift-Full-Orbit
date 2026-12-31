import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createHmac } from 'node:crypto';

const { env, create, Resend } = vi.hoisted(() => ({
  env: { REFLECTOR_WEBHOOK_SECRET: '' } as Record<string, string>,
  create: vi.fn(async () => ({ id: 'log-1' })),
  Resend: vi.fn(),
}));
vi.mock('../config/env.js', () => ({ env }));
vi.mock('../lib/prisma.js', () => ({ prisma: { eventLog: { create } } }));
vi.mock('resend', () => ({ Resend }));

import hooksRoutes from '../routes/hooks.js';

const app = express().use(express.json({ limit: '1mb' })).use('/hooks', hooksRoutes);
const SECRET = 'reflector-hook-test-secret';
const EVENT = { event: 'price_update', asset: 'XLM', price: '0.1186' };

/** The header a sender makes: t=<seconds>,v1=<HMAC-SHA256 of "<t>.<body>">. */
function signature(body: unknown, secret = SECRET, at = Math.floor(Date.now() / 1000)) {
  return 't=' + at + ',v1=' + createHmac('sha256', secret).update(at + '.' + JSON.stringify(body)).digest('hex');
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  request(app).post('/hooks/reflector').set(headers).send(body as object);

beforeEach(() => {
  env.REFLECTOR_WEBHOOK_SECRET = SECRET;
  vi.stubEnv('RESEND_API_KEY', 're_test_only');
  create.mockClear();
  Resend.mockClear();
});

afterAll(() => vi.unstubAllEnvs());

describe('POST /hooks/reflector', () => {
  it('is turned off without a secret and stores nothing', async () => {
    env.REFLECTOR_WEBHOOK_SECRET = '';
    const res = await post(EVENT, { 'x-webhook-signature': signature(EVENT) });
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ ok: false, error: 'webhook_disabled', message: expect.any(String) });
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses a request without a valid, recent signature and stores nothing', async () => {
    const tenMinutesAgo = Math.floor(Date.now() / 1000) - 600;
    for (const headers of [
      {},
      { 'x-webhook-signature': 'garbage' },
      { 'x-webhook-signature': signature(EVENT, 'another-secret') },
      { 'x-webhook-signature': signature({ ...EVENT, price: '9' }) },
      { 'x-webhook-signature': signature(EVENT, SECRET, tenMinutesAgo) },
    ]) {
      expect((await post(EVENT, headers)).status).toBe(401);
    }
    expect(create).not.toHaveBeenCalled();
  });

  it('stores a signed event and never emails it', async () => {
    const res = await post(EVENT, { 'x-webhook-signature': signature(EVENT) });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ data: { type: 'reflector_hook', payload: EVENT } });
    expect(Resend).not.toHaveBeenCalled();
  });

  it('refuses a signed body that is not an object or is too large', async () => {
    const list = [EVENT];
    expect((await post(list, { 'x-webhook-signature': signature(list) })).status).toBe(400);
    const big = { blob: 'x'.repeat(17 * 1024) };
    expect((await post(big, { 'x-webhook-signature': signature(big) })).status).toBe(413);
    expect(create).not.toHaveBeenCalled();
  });
});
