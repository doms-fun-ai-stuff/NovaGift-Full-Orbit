import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPending, doorStore, loadPending, savePending } from '@/api/ticketGate';
import { useDoorController } from './doorController';

// Exercise the controller, pairGate and requestJson. Only the HTTP transport is simulated.
const post = vi.fn<typeof fetch>();
const retryable = { k: 'pairFailed', canRetry: true, message: expect.stringMatching(/wait.*try again/i) };
let sequence = 0;
function openLink(setup = 'fixture-' + ++sequence) {
  window.history.replaceState(null, '', '/door#' + setup);
  const hook = renderHook(useDoorController, { wrapper: StrictMode });
  expect(window.location.hash).toBe('');
  return { ...hook, setup };
}

function reply(status: number, gate = 'East') {
  if (status !== 200) return Response.json({ error: 'forbidden' }, { status });
  return Response.json({
    session: gate, eventId: 'test', gate, open: true,
    serverTime: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(),
  });
}

function delayNext() {
  let resolve!: (response: Response) => void;
  post.mockReturnValueOnce(new Promise<Response>(done => { resolve = done; }));
  return (response: Response) => act(async () => { resolve(response); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', post);
});
afterEach(() => {
  cleanup();
  clearPending();
  doorStore.remove('session');
  doorStore.remove('setup');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  post.mockReset();
});

describe('door pairing under network pressure', () => {
  it.each(['text', 'json'])('keeps setup and offers manual retry for a %s 429', async (format) => {
    post.mockResolvedValueOnce(format === 'text' ? new Response('Busy', { status: 429 }) : reply(429));
    const { result, setup } = openLink();
    await act(async () => { await vi.advanceTimersByTimeAsync(125_000); });
    expect(result.current.phase).toEqual(retryable);
    expect(doorStore.get('setup')).toBe(setup);
    expect(doorStore.get('session')).toBeNull();
    expect(result.current.canScan).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);

    const finish = delayNext();
    act(() => {
      result.current.retryPair();
      result.current.retryPair();
    });
    expect(result.current.phase.k).toBe('pairing');
    expect(result.current.canScan).toBe(false);
    expect(post).toHaveBeenCalledTimes(2);
    for (const [path, init] of post.mock.calls) {
      expect(path).toBe('/api/tickets/gate/pair');
      expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ setup }) });
    }
    await finish(reply(200));
    expect(result.current.canScan).toBe(true);
    expect(doorStore.get('session')).toBe('East');
    expect(doorStore.get('setup')).toBeNull();
  });

  it('does not resubmit on remount or after repeated throttling', async () => {
    post.mockResolvedValueOnce(reply(429)).mockResolvedValueOnce(reply(429));
    const first = openLink();
    await act(async () => {});
    first.unmount();
    const { result } = renderHook(useDoorController, { wrapper: StrictMode });
    await act(async () => {});
    expect(post).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toEqual(retryable);
    await act(async () => result.current.retryPair());
    await act(async () => { await vi.advanceTimersByTimeAsync(125_000); });
    expect(post).toHaveBeenCalledTimes(2);
    expect(result.current.phase).toEqual(retryable);
    expect(doorStore.get('setup')).toBe(first.setup);
  });

  it.each([401, 403])('rejects a terminal %i even with a misleading body', async (status) => {
    post.mockResolvedValueOnce(Response.json({ error: 'rate_limited' }, { status }));
    const { result, unmount } = openLink();
    await act(async () => {});
    expect(result.current.phase).toMatchObject({ k: 'pairFailed', canRetry: false, message: expect.stringMatching(/revoked/) });
    expect(doorStore.get('setup')).toBeNull();
    expect(doorStore.get('session')).toBeNull();
    unmount();
    expect(renderHook(useDoorController).result.current.phase.k).toBe('noAccess');
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([200, 403, 429])('ignores a late %i while a newer link is connecting', async (status) => {
    const finishOld = delayNext();
    openLink().unmount();
    const finishNew = delayNext();
    const { result, setup } = openLink();
    await finishOld(reply(status, 'West'));
    expect(result.current.phase.k).toBe('pairing');
    expect(doorStore.get('setup')).toBe(setup);
    expect(doorStore.get('session')).toBeNull();
    await finishNew(reply(200));
    expect(result.current.canScan).toBe(true);
    expect(doorStore.get('session')).toBe('East');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('ignores a late 429 after the newer link has connected', async () => {
    const finish = delayNext();
    openLink().unmount();
    post.mockResolvedValueOnce(reply(200));
    const { result } = openLink();
    await act(async () => {});
    await finish(reply(429));
    expect(result.current.canScan).toBe(true);
    expect(doorStore.get('session')).toBe('East');
    expect(doorStore.get('setup')).toBeNull();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 429])('does not switch back to the old gate on focus after %i', async (status) => {
    doorStore.set('session', 'West');
    post.mockResolvedValueOnce(reply(status)).mockResolvedValueOnce(reply(200, 'West'));
    const { result } = openLink();
    await act(async () => {});
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(result.current.canScan).toBe(false);
    expect(result.current.phase).toMatchObject({ k: 'pairFailed', canRetry: status === 429 });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('never opens a previously paired gate on focus while the new setup is pending', async () => {
    doorStore.set('session', 'West');
    const finish = delayNext();
    post.mockResolvedValueOnce(reply(200, 'West'));
    const { result } = openLink();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(result.current.canScan).toBe(false);
    expect(result.current.phase.k).toBe('pairing');
    expect(post).toHaveBeenCalledTimes(1);
    await finish(reply(200));
    expect(result.current.gate?.gate).toBe('East');
    expect(result.current.canScan).toBe(true);
  });

  it.each([408, 503])('keeps the existing manual recovery path for %i', async (status) => {
    post.mockResolvedValueOnce(reply(status));
    const { result, setup } = openLink();
    await act(async () => {});
    expect(result.current.phase).toMatchObject({ k: 'pairFailed', canRetry: true });
    expect(doorStore.get('setup')).toBe(setup);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403])('does not restore a previous gate after rejection %i and reload', async (status) => {
    doorStore.set('session', 'West');
    const pending = { session: 'West', method: 'QR' as const, attemptId: 'unsettled', savedAt: Date.now() };
    savePending(pending);
    post.mockResolvedValueOnce(reply(status)).mockResolvedValueOnce(reply(200, 'West'));
    const first = openLink();
    await act(async () => {});
    expect(first.result.current.phase.k).toBe('pairFailed');
    expect(first.result.current.activity).toMatchObject({ k: 'unresolved', recovering: false, ended: true });
    expect(doorStore.get('session')).toBeNull();
    first.unmount();
    const { result, unmount } = renderHook(useDoorController, { wrapper: StrictMode });
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(result.current.phase.k).toBe('noAccess');
    expect(result.current.activity).toMatchObject({ k: 'unresolved', recovering: false, ended: true });
    expect(result.current.canScan).toBe(false);
    expect(loadPending()).toEqual(pending);
    expect(post).toHaveBeenCalledTimes(1);
    unmount();
    post.mockReset().mockResolvedValueOnce(reply(200, 'East'));
    const next = openLink();
    await act(async () => {});
    expect(next.result.current.gate?.gate).toBe('East');
    expect(next.result.current.activity).toMatchObject({ k: 'unresolved', ended: true });
    expect(loadPending()).toEqual(pending);
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe('door setup remounts in the same document', () => {
  it.each(['paired', 'rejected', 'late success'])('revalidates A after B when A first %s', async (first) => {
    const finishA = delayNext();
    const a = openLink();
    if (first !== 'late success') await finishA(reply(first === 'paired' ? 200 : 403, 'East'));
    a.unmount();

    post.mockResolvedValueOnce(reply(200, 'West'));
    const b = openLink();
    await act(async () => {});
    if (first === 'late success') await finishA(reply(200, 'East'));
    expect(b.result.current.gate?.gate).toBe('West');
    expect(doorStore.get('session')).toBe('West');
    b.unmount();

    const recheck = delayNext();
    const { result } = openLink(a.setup);
    await act(async () => {});
    await act(async () => result.current.onCode('NGT1' + 'Q'.repeat(43)));
    expect(post.mock.calls.some(([url]) => url === '/api/tickets/gate/scan')).toBe(false);
    expect(result.current.phase.k).toBe('pairing');
    expect(result.current.canScan).toBe(false);
    expect(post).toHaveBeenCalledTimes(3);
    expect(post).toHaveBeenLastCalledWith('/api/tickets/gate/pair', expect.objectContaining({
      body: JSON.stringify({ setup: a.setup }),
    }));
    await recheck(reply(403));
    expect(result.current.phase).toMatchObject({ k: 'pairFailed', canRetry: false });
    expect(doorStore.get('session')).toBeNull();
    expect(doorStore.get('setup')).toBeNull();
    expect(result.current.canScan).toBe(false);
  });

  it('does not reuse approval when the same consumed link is reopened', async () => {
    post.mockResolvedValueOnce(reply(200)).mockResolvedValueOnce(reply(403));
    const first = openLink();
    await act(async () => {});
    expect(first.result.current.canScan).toBe(true);
    first.unmount();
    const { result } = openLink(first.setup);
    await act(async () => {});
    expect(result.current.canScan).toBe(false);
    expect(result.current.phase).toMatchObject({ k: 'pairFailed', canRetry: false });
    expect(doorStore.get('session')).toBeNull();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('shares a pending request across StrictMode and a same-link remount', async () => {
    const finish = delayNext();
    const first = openLink();
    first.unmount();
    const { result } = openLink(first.setup);
    await finish(reply(200));
    expect(post).toHaveBeenCalledTimes(1);
    expect(result.current.canScan).toBe(true);
    expect(doorStore.get('session')).toBe('East');
  });

  it.each([429, 503])('waits for a staff retry after %i even across another pairing', async status => {
    post.mockResolvedValueOnce(reply(status)).mockResolvedValueOnce(reply(200, 'West'));
    const a = openLink();
    await act(async () => {});
    a.unmount();
    const b = openLink();
    await act(async () => {});
    b.unmount();
    const { result } = openLink(a.setup);
    await act(async () => { await vi.advanceTimersByTimeAsync(125_000); });
    expect(result.current.phase).toMatchObject({ k: 'pairFailed', canRetry: true });
    expect(result.current.canScan).toBe(false);
    expect(post).toHaveBeenCalledTimes(2);
    post.mockResolvedValueOnce(reply(200));
    await act(async () => result.current.retryPair());
    expect(post).toHaveBeenCalledTimes(3);
    expect(result.current.gate?.gate).toBe('East');
    expect(doorStore.get('session')).toBe('East');
    expect(doorStore.get('setup')).toBeNull();
  });
});
