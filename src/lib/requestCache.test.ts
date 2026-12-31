/**
 * "Clear cached data" in Settings forgets answers read from the server, and nothing else. Everything below must
 * still be there afterwards: losing any of it could lose a gift, a reply, or lead to a second payment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MutationObserver, QueryObserver } from '@tanstack/react-query';
import { makeQueryClient } from '@/test-utils';
import { HOST } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';
import { readReplyKey, storeReplyKey } from '@/api/thanks.api';
import { starter } from '@/components/gift/useDesign';
import { readPendingDeposit, storePendingDeposit } from '@/components/studio/pendingDeposit';
import { depositNoteWaiting, keptReservationKey, leaveDepositNote } from '@/components/studio/reservationKey';
import { useWalletStore } from '@/stores/useWalletStore';
import { readGiftDraft, readLastGift, rememberLastGift, saveGiftDraft, type GiftDraft } from './giftDraft';
import { rememberUnfinishedDraft, unfinishedDraft } from './projectDraft';
import { clearRequestCache } from './requestCache';
import { clearSessionToken, getSessionToken, sessionGeneration, setSessionToken } from './session';

const everythingStored = () => ({ local: { ...localStorage }, tab: { ...sessionStorage } });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  storePendingDeposit('proj_1', null);
  useWalletStore.setState({ connected: false, publicKey: '' });
  clearSessionToken();
  localStorage.clear();
  sessionStorage.clear();
});

describe('clearRequestCache', () => {
  it('forgets every answer no page is showing', async () => {
    const client = makeQueryClient();
    client.setQueryDefaults([], { gcTime: Infinity });
    client.setQueryData(['project', 'proj_1'], { id: 'proj_1' });
    client.setQueryData(['studio', 'projects'], []);
    clearRequestCache(client);
    expect(client.getQueryCache().getAll()).toEqual([]);
  });

  it('reads again what is on screen, keeping the old answer until the new one arrives', async () => {
    const client = makeQueryClient();
    let answer = 'old';
    const queryFn = vi.fn(async () => answer);
    const seen: unknown[] = [];
    const observer = new QueryObserver(client, { queryKey: ['bell'], queryFn });
    const stop = observer.subscribe((result) => seen.push(result.data));
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe('old'));
    seen.length = 0;
    answer = 'new';
    clearRequestCache(client);
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe('new'));
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(seen).not.toContain(undefined);
    stop();
  });

  it('leaves a request that is still on its way to whoever asked for it', async () => {
    const client = makeQueryClient();
    let arrive!: (value: string) => void;
    const asked = client.fetchQuery({ queryKey: ['late'], queryFn: () => new Promise<string>((resolve) => { arrive = resolve; }) });
    clearRequestCache(client);
    arrive('answer');
    await expect(asked).resolves.toBe('answer');
  });

  it('keeps the draft, the last gift, the reply key, the payments under way and the wallet session', async () => {
    const draft: GiftDraft = { amount: '5', email: 'ari@example.test', senderName: 'Jules', note: 'Thanks', expiresInMinutes: 60,
      owner: HOST, idempotencyKey: 'gift-saved-key', presentation: starter, projectId: 'proj_1' };
    const pending = { hash: 'a'.repeat(64), validUntil: Date.now() + 60_000 };
    const token = fakeSessionToken(HOST);
    useWalletStore.setState({ connected: true, publicKey: HOST });
    setSessionToken(token);
    saveGiftDraft(draft);
    rememberLastGift(HOST, { projectId: 'proj_0', email: 'maya@example.test', amount: '3' });
    rememberUnfinishedDraft({ id: 'proj_2', name: 'Launch night', budget: '10' });
    expect(storeReplyKey('a-test-credential', 'c'.repeat(64))).toBe(true);
    storePendingDeposit('proj_1', pending as Parameters<typeof storePendingDeposit>[1]);
    const reservation = keptReservationKey('proj_1', HOST, () => 'reservation-key-1');
    leaveDepositNote('proj_1', HOST, 'sign_in_ended');
    const before = everythingStored();
    const generation = sessionGeneration();

    const client = makeQueryClient();
    client.setQueryDefaults([], { gcTime: Infinity });
    client.setQueryData(['project', 'proj_1'], { id: 'proj_1' });
    // A signed payment on its way: its answer must still find the page that sent it.
    let confirmed!: (hash: string) => void;
    const answer = new Promise<string>((resolve) => { confirmed = resolve; });
    const paying = new MutationObserver(client, { mutationFn: () => answer });
    const paid = paying.mutate();
    clearRequestCache(client);

    expect(client.getQueryData(['project', 'proj_1'])).toBeUndefined();
    expect(everythingStored()).toEqual(before);
    expect(readGiftDraft(HOST)).toEqual(draft);
    expect(readLastGift(HOST)).toMatchObject({ projectId: 'proj_0' });
    expect(unfinishedDraft('proj_2')).toMatchObject({ name: 'Launch night' });
    expect(readReplyKey('a-test-credential')).toBe('c'.repeat(64));
    expect(readPendingDeposit('proj_1')).toMatchObject(pending);
    expect(keptReservationKey('proj_1', HOST, () => 'another')).toBe(reservation);
    expect(depositNoteWaiting('proj_1', HOST)).toBe(true);
    expect(getSessionToken()).toBe(token);
    expect(sessionGeneration()).toBe(generation);
    expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: HOST });
    expect(client.getMutationCache().getAll()).toHaveLength(1);
    confirmed('done');
    await expect(paid).resolves.toBe('done');
  });
});
