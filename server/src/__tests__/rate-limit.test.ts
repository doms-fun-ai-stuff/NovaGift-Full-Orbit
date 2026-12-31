import { describe, it, expect } from 'vitest';
import express, { type Request } from 'express';
import request from 'supertest';
import { createRateLimiter } from '../lib/rate-limiter.js';
import { apiLimiter, generalLimit } from '../middlewares/rate.js';

/** An app with the given trust setting and a limiter of 2 requests on its own path. */
function appWith(trust: false | number | string[], path: string) {
  const app = express();
  app.set('trust proxy', trust);
  app.get(path, createRateLimiter(2, 60_000), (req: Request, res) => res.json({ ip: req.ip }));
  return app;
}

const hit = (app: express.Express, path: string, forwardedFor?: string) => {
  const req = request(app).get(path);
  return forwardedFor ? req.set('X-Forwarded-For', forwardedFor) : req;
};

describe('per-client rate limits behind a proxy', () => {
  it('ignores a forged X-Forwarded-For when no proxy is trusted: every request shares the socket bucket', async () => {
    const app = appWith(false, '/off');
    expect((await hit(app, '/off', '203.0.113.1')).status).toBe(200);
    expect((await hit(app, '/off', '203.0.113.2')).status).toBe(200);
    const third = await hit(app, '/off', '203.0.113.3');
    expect(third.status).toBe(429);
    expect(third.body).toEqual({ error: 'rate_limited', message: 'Too many requests' });
  });

  it('with loopback trusted, a request arriving from loopback is bucketed by its forwarded client address', async () => {
    const app = appWith(['loopback'], '/loopback');
    const first = await hit(app, '/loopback', '203.0.113.7');
    expect(first.body.ip).toBe('203.0.113.7');
    expect((await hit(app, '/loopback', '203.0.113.7')).status).toBe(200);
    expect((await hit(app, '/loopback', '203.0.113.7')).status).toBe(429);
    expect((await hit(app, '/loopback', '198.51.100.9')).status).toBe(200);
  });

  it('with one trusted hop, only the address the proxy appended counts, not values the client put before it', async () => {
    const app = appWith(1, '/hop');
    expect((await hit(app, '/hop', '10.9.9.1, 203.0.113.8')).body.ip).toBe('203.0.113.8');
    expect((await hit(app, '/hop', '10.9.9.2, 203.0.113.8')).status).toBe(200);
    expect((await hit(app, '/hop', '10.9.9.3, 203.0.113.8')).status).toBe(429);
  });

  it('keys the general API limiter on req.ip too', async () => {
    const app = express();
    app.set('trust proxy', ['loopback']);
    app.use(apiLimiter);
    app.get('/api/thing', (_req, res) => res.json({ ok: true }));
    const limit = generalLimit();
    for (let i = 0; i < limit; i += 1) expect((await hit(app, '/api/thing', '192.0.2.10')).status).toBe(200);
    expect((await hit(app, '/api/thing', '192.0.2.10')).status).toBe(429);
    expect((await hit(app, '/api/thing', '192.0.2.11')).status).toBe(200);
  });

  it('raises the general limit only for the local rig with NODE_ENV named explicitly', () => {
    expect(generalLimit({ RIG_MODE: 'sim', NODE_ENV: 'development' })).toBe(1000);
    expect(generalLimit({ RIG_MODE: 'docker', NODE_ENV: 'test' })).toBe(1000);
    expect(generalLimit({ RIG_MODE: 'sim' })).toBe(100);
    expect(generalLimit({ RIG_MODE: 'sim', NODE_ENV: 'production' })).toBe(100);
    expect(generalLimit({ NODE_ENV: 'development' })).toBe(100);
  });
});
