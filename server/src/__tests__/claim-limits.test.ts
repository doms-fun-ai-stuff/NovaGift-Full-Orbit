import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { claimLimits } from '../routes/claimLimits.js';
import { rateLimiters } from '../lib/rate-limiter.js';
import { apiLimiter, generalLimit } from '../middlewares/rate.js';

// Use the real middleware and a different test network for each case.
// The funded venue rehearsal separately checks real ticket and payout behaviour.
const app = express();
app.set('trust proxy', 1);
app.use(express.json(), apiLimiter);
app.post('/api/qr/claim', ...claimLimits, (_req, res) => res.sendStatus(204));
app.post('/api/qr/passes/:token/redeem', rateLimiters.claim, (_req, res) => res.sendStatus(204));

const claim = (ip: string, code: unknown) =>
  request(app).post('/api/qr/claim').set('X-Forwarded-For', ip).send({ code });
const redeem = (ip: string, token: string) =>
  request(app).post('/api/qr/passes/' + token + '/redeem').set('X-Forwarded-For', ip);

describe('POST /api/qr/claim only', () => {
  afterEach(() => vi.useRealTimers());

  it('allows twelve guests, counts retries for one ticket and expires its own window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const ip = '192.0.2.31';
    for (let i = 0; i < 12; i++) await claim(ip, 'TICKET' + i).expect(204);
    for (let i = 1; i < 10; i++) await claim(ip, 'TICKET0').expect(204);
    vi.advanceTimersByTime(272_001);
    const r = await claim(ip, 'TICKET0').expect(429);
    expect(r.headers['retry-after']).toBe('28');
    expect(r.body).toEqual({
      error: 'claim_rate_limited',
      message: 'Too many attempts to claim this ticket on this network. Try again in 28 seconds.',
    });
    await claim(ip, 'TICKET1').expect(204);
    await claim('198.51.100.31', 'TICKET0').expect(204);
    vi.advanceTimersByTime(27_999);
    await claim(ip, 'TICKET0').expect(204);
  });

  it('counts all 60 attempts including refusals and keeps the original general headers', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const ip = '192.0.2.32';
    for (let i = 0; i < 10; i++) await claim(ip, 'REPEAT').expect(204);
    await claim(ip, 'REPEAT').expect(429);
    for (let i = 12; i <= 60; i++) await claim(ip, 'UNIQUE' + i).expect(204);
    const r = await claim(ip, 'UNUSED').expect(429);
    expect(r.headers['ratelimit-limit']).toBe(String(generalLimit()));
    expect(r.headers['ratelimit-remaining']).toBe(String(generalLimit() - 61));
    expect(r.headers['retry-after']).toBe('300');
    expect(r.body).toEqual({
      error: 'claim_rate_limited',
      message: 'Too many claim attempts on this network. Try again in 300 seconds.',
    });
    await claim('198.51.100.32', 'UNUSED').expect(204);
    await redeem(ip, 'still-available').expect(204);
    vi.advanceTimersByTime(300_000);
    await claim(ip, 'UNUSED').expect(204);
  });

  it('keeps redemption counts per pass, even with mixed traffic from the same address', async () => {
    const ip = '192.0.2.33';
    for (let i = 0; i < 10; i++) {
      await redeem(ip, 'first').expect(204);
      await claim(ip, 'TICKET').expect(204);
    }
    const blocked = await redeem(ip, 'first').expect(429);
    expect(blocked.body).toEqual({ error: 'rate_limited', message: 'Too many requests' });
    expect(blocked.headers['retry-after']).toBeUndefined();
    await claim(ip, 'NEXTONE').expect(204);
    await redeem(ip, 'second').expect(204);
    expect((await claim(ip, 'TICKET').expect(429)).body.error).toBe('claim_rate_limited');
  });

  it('uses the trusted client and groups IPv6 addresses like the general limiter', async () => {
    for (let i = 0; i < 10; i++) await claim('192.0.2.' + i + ', 2001:db8:ab::1', 'TICKET').expect(204);
    await claim('2001:db8:ab::2', 'TICKET').expect(429);
    await claim('2001:db8:ac::1', 'TICKET').expect(204);
  });

  it('keeps malformed ticket keys bounded and separate from valid tickets', async () => {
    const ip = '192.0.2.34';
    for (let i = 0; i < 10; i++) await claim(ip, 'TOO-LONG-TO-BE-A-CODE-' + i).expect(204);
    await claim(ip, null).expect(429);
    await claim(ip, 'VALIDONE').expect(204);
  });
});
