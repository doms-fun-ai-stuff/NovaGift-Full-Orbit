import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock session module
vi.mock('../session', () => ({
  authHeaders: vi.fn(() => ({ Authorization: 'Bearer test-token' })),
  setSessionToken: vi.fn(),
  getSessionToken: vi.fn(() => 'test-token'),
  clearSessionToken: vi.fn(),
  expireSession: vi.fn(),
  sessionWithheld: vi.fn(() => false),
}));

// Mock auth module — authenticatedFetch should NOT import this anymore
vi.mock('../auth', () => ({
  loginWithWallet: vi.fn(),
  AuthError: class AuthError extends Error {
    code: string;
    constructor(msg: string, code: string) {
      super(msg);
      this.code = code;
    }
  },
}));

import { authenticatedFetch } from './projects';
import { loginWithWallet } from '../auth';
import { clearSessionToken, expireSession } from '../session';

describe('authenticatedFetch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('attaches Authorization header and returns response for 200', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));

    const res = await authenticatedFetch('/api/test');

    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledWith('/api/test', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
    }));

    fetchSpy.mockRestore();
  });

  it('throws AUTH_REQUIRED on 401 without calling confirm or loginWithWallet', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('', { status: 401 }));

    await expect(authenticatedFetch('/api/test')).rejects.toThrow('Session expired');

    // Must NOT have called loginWithWallet (no auto re-auth)
    expect(loginWithWallet).not.toHaveBeenCalled();
    // The session the request was sent with is the one that ends (review round 3, finding 3).
    expect(expireSession).toHaveBeenCalledWith('test-token');
    expect(clearSessionToken).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });

  it('returns a 403 (no access) for the caller to explain, never as an expired session', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('', { status: 403 }));

    const res = await authenticatedFetch('/api/test');
    expect(res.status).toBe(403);
    expect(loginWithWallet).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });

  it('returns a 403 skin_locked refusal for the caller to explain, body intact', async () => {
    const refusal = { error: 'skin_locked', skinId: 'emerald', minAuraPoints: 50, auraPoints: 40 };
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(refusal), { status: 403 }));

    const res = await authenticatedFetch('/api/qr/events', { method: 'POST' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(refusal);

    fetchSpy.mockRestore();
  });

  it('returns a 403 forbidden and a 404 not found as they are (only 401 means the session expired)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'project_not_found' }), { status: 404 }));

    expect((await authenticatedFetch('/api/test')).status).toBe(403);
    expect((await authenticatedFetch('/api/test')).status).toBe(404);

    fetchSpy.mockRestore();
  });

  it('returns non-auth error responses without throwing', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('', { status: 500 }));

    const res = await authenticatedFetch('/api/test');
    expect(res.status).toBe(500);

    fetchSpy.mockRestore();
  });
});
