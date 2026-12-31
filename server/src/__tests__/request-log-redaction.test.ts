import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

// What the request log may hold. The log line of a request (pino-http) carries its headers; the
// Idempotency-Key is the key of the window that prepared a payment (only its SHA-256 is stored), so it
// must be censored there like the session.
// The server's own logger is used unchanged; only where it writes is replaced, to read the lines back.

const lines = vi.hoisted(() => [] as string[]);
vi.mock('pino', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown> & { default: (options: unknown, stream: { write(line: string): void }) => unknown };
  const real = actual.default;
  const toMemory = (options: unknown) => real(options, { write: (line: string) => { lines.push(line); } });
  return { ...actual, default: Object.assign(toMemory, real) };
});

import { httpLogger, logger } from '../lib/log.js';

describe('the request log', () => {
  it('does not hold the Idempotency-Key of a request in clear', async () => {
    const app = express().use(httpLogger).post('/api/qr/projects/:id/deposits/prepare', (_req, res) => {
      res.json({ ok: true });
    });
    lines.length = 0;
    await request(app)
      .post('/api/qr/projects/cproject0000000000000001/deposits/prepare')
      .set('Idempotency-Key', 'window-key-never-to-be-logged')
      .set('Authorization', 'Bearer session-never-to-be-logged')
      .send({ expectedDueAtomic: '60000000' })
      .expect(200);
    const line = lines.find((entry) => entry.includes('request completed'));
    expect(line).toBeDefined();
    const logged = JSON.parse(line as string) as { req: { headers: Record<string, string> } };
    expect(logged.req.headers['idempotency-key']).toBe('[REDACTED]');
    expect(logged.req.headers.authorization).toBe('[REDACTED]');
    expect(lines.join('')).not.toContain('window-key-never-to-be-logged');
    expect(lines.join('')).not.toContain('session-never-to-be-logged');
  });

  it('censors it wherever a request object is logged', () => {
    lines.length = 0;
    logger.info({ req: { headers: { 'idempotency-key': 'another-window-key', accept: 'application/json' } } }, 'a request, logged by hand');
    expect(lines.join('')).not.toContain('another-window-key');
    expect(JSON.parse(lines[0]).req.headers).toEqual({ 'idempotency-key': '[REDACTED]', accept: 'application/json' });
  });
});
