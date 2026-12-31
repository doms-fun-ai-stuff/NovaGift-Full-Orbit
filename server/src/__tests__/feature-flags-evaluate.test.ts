import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const { evaluate } = vi.hoisted(() => ({ evaluate: vi.fn(async (key: string) => ({ key, enabled: true })) }));
vi.mock('../services/feature-flags.js', () => ({ featureFlags: { evaluate }, FLAGS: {} }));

import featureFlagsRoutes from '../routes/feature-flags.js';

const app = express().use(express.json()).use('/api/feature-flags', featureFlagsRoutes);
const evaluateWith = (body?: unknown) => {
  const req = request(app).post('/api/feature-flags/evaluate');
  return body === undefined ? req : req.send(body as object);
};

describe('POST /api/feature-flags/evaluate', () => {
  it('answers 400 with a readable message for an empty or wrong body, without evaluating anything', async () => {
    for (const body of [undefined, {}, { flags: [] }, { flags: 'studio_v2' }, { flags: [''] }, { flags: Array.from({ length: 51 }, (_, i) => 'f' + i) }]) {
      const res = await evaluateWith(body);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        ok: false,
        error: 'invalid_request',
        message: 'Send flags as a list of 1 to 50 flag names, for example {"flags": ["studio_v2"]}.',
      });
      expect(Array.isArray(res.body.details)).toBe(true);
    }
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('evaluates the flags it is given', async () => {
    const res = await evaluateWith({ flags: ['studio_v2'], context: { environment: 'test' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, flags: { studio_v2: { enabled: true } } });
  });
});
