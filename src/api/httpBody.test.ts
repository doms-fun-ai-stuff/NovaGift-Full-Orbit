import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { requestJson } from './http';

describe('an answer whose body does not arrive', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['runs into the time limit after the headers', () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError'))],
    ['is cut off', () => Promise.reject(new TypeError('terminated'))],
  ])('%s: a lost answer (a network error), never a raw browser error', async (_how, json) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json }) as unknown as Response));
    const error = await requestJson('/api/qr/passes/tok/redeem', { method: 'POST', body: { wallet: 'G' } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).isNetworkError).toBe(true);
  });

  it('a body that arrived and is not JSON is passed on as it was: callers that name that case still see it', async () => {
    const notJson = new SyntaxError('Unexpected token < in JSON');
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), json: () => Promise.reject(notJson) }) as unknown as Response));
    await expect(requestJson('/api/qr/projects/p/funding')).rejects.toBe(notJson);
  });
});
