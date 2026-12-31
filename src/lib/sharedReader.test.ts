import { describe, it, expect, vi } from 'vitest';
import { openSharedReader, type SharedReaderEnv, type SharedReaderHandlers } from './sharedReader';
import { fakeBrowser } from './sharedReader.fake';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const W1 = 'GAPWPEZ5IMHAH7KO5QVJENKN2PMRC6ILAFX75RLF52C6EG6ULPFP23JP';
const W2 = 'GAGDBQADRAQIMTQNAKTFBFCJ7PD2F4ELRBTACGN5BRHB4EWQDKGHQ2BS';

function window_<T>(scope: { wallet: string; projectId: string }, env: SharedReaderEnv | undefined) {
  const handlers = { onMessage: vi.fn(), onLeadChange: vi.fn(), onPeerJoined: vi.fn() } satisfies SharedReaderHandlers<T>;
  const reader = openSharedReader<T>(scope, handlers, env);
  return { reader, handlers };
}

describe('one reader for the windows of one browser (round 6, R1)', () => {
  it('two windows on the same wallet and project: one reads, the other receives what it read', async () => {
    const browser = fakeBrowser();
    const a = window_<{ paid: string }>({ wallet: W1, projectId: 'proj_1' }, browser.env);
    const b = window_<{ paid: string }>({ wallet: W1, projectId: 'proj_1' }, browser.env);
    a.reader.setCandidate(true);
    b.reader.setCandidate(true);
    await flush();
    expect([a.reader.leading, b.reader.leading].filter(Boolean)).toHaveLength(1);
    const [leader, follower] = a.reader.leading ? [a, b] : [b, a];
    leader.reader.publish({ paid: '30000000' });
    await flush();
    expect(follower.handlers.onMessage).toHaveBeenCalledWith({ paid: '30000000' });
    expect(leader.handlers.onMessage).not.toHaveBeenCalled();
  });

  it('when the reading window steps back (hidden) or closes, a visible one takes over', async () => {
    const browser = fakeBrowser();
    const a = window_({ wallet: W1, projectId: 'proj_1' }, browser.env);
    a.reader.setCandidate(true);
    await flush();
    const b = window_({ wallet: W1, projectId: 'proj_1' }, browser.env);
    b.reader.setCandidate(true);
    await flush();
    expect([a.reader.leading, b.reader.leading]).toEqual([true, false]);
    a.reader.setCandidate(false); // hidden
    await flush();
    expect([a.reader.leading, b.reader.leading]).toEqual([false, true]);
    const c = window_({ wallet: W1, projectId: 'proj_1' }, browser.env);
    c.reader.setCandidate(true);
    await flush();
    b.reader.close();
    await flush();
    expect(c.reader.leading).toBe(true);
  });

  it('a window that opens asks for the latest result, and the reading window is told', async () => {
    const browser = fakeBrowser();
    const a = window_({ wallet: W1, projectId: 'proj_1' }, browser.env);
    a.reader.setCandidate(true);
    await flush();
    window_({ wallet: W1, projectId: 'proj_1' }, browser.env).reader.setCandidate(true);
    await flush();
    expect(a.handlers.onPeerJoined).toHaveBeenCalledTimes(1);
  });

  it('nothing crosses wallets or projects, even a message forged with another wallet on the same channel', async () => {
    const browser = fakeBrowser();
    const a = window_({ wallet: W1, projectId: 'proj_1' }, browser.env);
    const sameScope = window_({ wallet: W1, projectId: 'proj_1' }, browser.env);
    const otherWallet = window_({ wallet: W2, projectId: 'proj_1' }, browser.env);
    const otherProject = window_({ wallet: W1, projectId: 'proj_2' }, browser.env);
    for (const w of [a, sameScope, otherWallet, otherProject]) w.reader.setCandidate(true);
    await flush();
    // Each other wallet or project reads for itself: it shares no lock with the first pair.
    expect([otherWallet.reader.leading, otherProject.reader.leading]).toEqual([true, true]);
    const leader = a.reader.leading ? a : sameScope;
    const follower = leader === a ? sameScope : a;
    leader.reader.publish({ paid: '1' });
    await flush();
    expect(follower.handlers.onMessage).toHaveBeenCalledTimes(1);
    expect(otherWallet.handlers.onMessage).not.toHaveBeenCalled();
    expect(otherProject.handlers.onMessage).not.toHaveBeenCalled();
    // A message on the first pair's channel that names another wallet or project is ignored.
    for (const forged of [{ wallet: W2, projectId: 'proj_1' }, { wallet: W1, projectId: 'proj_2' }]) {
      browser.forge(`novagift-studio-money:${W1}:proj_1`, { app: 'novagift-studio-money', v: 1, kind: 'data', ...forged, payload: { paid: '999' } });
    }
    await flush();
    expect(follower.handlers.onMessage).toHaveBeenCalledTimes(1);
    expect(follower.handlers.onMessage).not.toHaveBeenCalledWith({ paid: '999' });
  });

  it('without Web Locks or BroadcastChannel (old browsers, the unit-test environment), every window reads for itself', async () => {
    for (const env of [{ locks: null, channel: fakeBrowser().env.channel }, { locks: fakeBrowser().env.locks, channel: null }]) {
      const a = window_({ wallet: W1, projectId: 'proj_1' }, env);
      const b = window_({ wallet: W1, projectId: 'proj_1' }, env);
      a.reader.setCandidate(true);
      b.reader.setCandidate(true);
      await flush();
      expect([a.reader.leading, b.reader.leading, a.reader.shared]).toEqual([true, true, false]);
      expect(() => a.reader.publish({ paid: '1' })).not.toThrow();
      a.reader.setCandidate(false);
      expect(a.reader.leading).toBe(false);
    }
  });

  it('round 6, R1b (F6): when the browser refuses every Web Lock request, the window reads for itself', async () => {
    const refusing = { locks: { request: () => Promise.reject(new DOMException('denied', 'SecurityError')) }, channel: fakeBrowser().env.channel };
    const a = window_({ wallet: W1, projectId: 'proj_1' }, refusing);
    a.reader.setCandidate(true);
    await flush();
    expect(a.reader.leading).toBe(true);
    a.reader.setCandidate(false);
    expect(a.reader.leading).toBe(false);
    a.reader.setCandidate(true);
    expect(a.reader.leading).toBe(true);
  });
});
