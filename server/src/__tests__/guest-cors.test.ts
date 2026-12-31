import { afterAll, expect, it, vi } from 'vitest';
import request from 'supertest';

vi.mock('../db/client.js', () => ({ prisma: {} }));
afterAll(() => vi.unstubAllEnvs());

it('a Studio on another origin may send the proof of an opened ticket wherever the guest pages send it', async () => {
  const studio = 'http://127.0.0.1:9';
  for (const name of ['HORIZON_URL', 'SOROBAN_RPC_URL', 'APP_BASE_URL']) vi.stubEnv(name, studio);
  for (const name of ['WEB_AUTH_HOME_DOMAIN', 'WEB_AUTH_DOMAIN']) vi.stubEnv(name, 'localhost');
  for (const name of ['DATABASE_URL', 'JWT_SECRET', 'LINK_SIGNING_KEY']) vi.stubEnv(name, 'unused');
  vi.stubEnv('SKIP_SECRET_VALIDATION', 'true');
  vi.stubEnv('CORS_ALLOWED_ORIGINS', studio);
  const { default: app } = await import('../server.js');
  const ask = (method: string, path: string) => request(app).options(path).set('Origin', studio)
    .set('Access-Control-Request-Method', method).set('Access-Control-Request-Headers', 'content-type,x-ticket-proof');
  for (const [method, path] of [
    ['GET', '/api/qr/TICKET1'], ['POST', '/api/qr/claim'], ['GET', '/api/qr/payout-options'], ['POST', '/api/qr/passes/issue'],
    ['GET', '/api/qr/passes/' + 'ab'.repeat(32)], ['POST', '/api/qr/passes/' + 'ab'.repeat(32) + '/redeem'],
  ]) {
    const answer = await ask(method, path);
    expect([path, answer.headers['access-control-allow-origin']]).toEqual([path, studio]);
    expect([path, answer.headers['access-control-allow-headers']]).toEqual([path, 'Content-Type,Authorization,X-Ticket-Proof']);
  }
  // ... and read how long to wait, on the page of a saved spot as well.
  const looked = await request(app).get('/api/qr/passes/' + 'ab'.repeat(32)).set('Origin', studio);
  expect(looked.headers['access-control-expose-headers']).toBe('Retry-After');
  expect((await ask('GET', '/api/qr/events')).headers['access-control-allow-headers']).toBe('Content-Type,Authorization');
});
