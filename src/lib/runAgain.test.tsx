import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { StartsFrom } from '@/api/runAgain.api';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { carriedDesign, carriedFor, useCarried, wizardSuggestion } from './runAgain';

const LOOK = { version: 1, assetVersion: 1, skin: 'coral', reveal: 'unfold', celebration: 'starlight' } as const;
const start = (over: Partial<StartsFrom> = {}): StartsFrom => ({
  presentation: LOOK, note: null, senderName: null, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null, ...over,
});
const draft = (over: Record<string, unknown> = {}) => ({ id: 'draft_1', status: 'DRAFT', qrEvent: undefined, funding: null, startsFrom: start(), ...over });

describe('what a Run it again draft starts from, read from the draft the server returned', () => {
  afterEach(() => {
    signOutHost();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('is the stored start of the project, while nothing was set up on it', () => {
    expect(carriedFor(draft())).toEqual(start());
    expect(carriedFor(draft({ startsFrom: null }))).toBeNull();
    expect(carriedFor(draft({ startsFrom: undefined }))).toBeNull();
    expect(carriedFor(null)).toBeNull();
  });

  it('gives the look in the edition issued today: an earlier Red Seal as today\'s seal, a retired postcard as the first free one', () => {
    const earlier = (wrap: 'wax' | 'card', skin: 'signature') => carriedFor(draft({ startsFrom: start({ presentation: { ...LOOK, assetVersion: 2, wrap, skin } }) }))?.presentation;
    expect(earlier('wax', 'signature')).toEqual({ ...LOOK, assetVersion: 5, wrap: 'wax', skin: 'signature' });
    expect(earlier('card', 'signature')).toEqual({ ...LOOK, assetVersion: 3, wrap: 'card', skin: 'silver' });
  });

  it('stops applying once the draft has an event or a ledger, or is no longer a draft: the record stays on the server, the page no longer uses it', () => {
    expect(carriedFor(draft({ qrEvent: { id: 'evt_1' } }))).toBeNull();
    expect(carriedFor(draft({ funding: { fundedAtomic: '0' } }))).toBeNull();
    expect(carriedFor(draft({ status: 'ACTIVE' }))).toBeNull();
  });

  it('keeps nothing in this browser: no storage is read or written', () => {
    localStorage.setItem('novagift:run-again', JSON.stringify({ draft_1: { owner: 'G-HOST', at: 1, carried: { ...start(), note: 'from an older copy' } } }));
    expect(carriedFor(draft({ startsFrom: null }))).toBeNull();
    expect(carriedFor(draft())).toEqual(start());
    expect(Object.keys(localStorage)).toEqual(['novagift:run-again']);
  });

  it('reads a value that is not what it should be as absent, and a start with nothing in it as none', () => {
    expect(carriedFor(draft({ startsFrom: 'not an object' }))).toBeNull();
    expect(carriedFor(draft({ startsFrom: [start()] }))).toBeNull();
    expect(carriedFor(draft({ startsFrom: { presentation: { skin: 'not-a-skin' }, note: 7, senderName: '', suggestedAmount: 3, suggestedCount: 'three', wordsLeftBehind: 'because' } }))).toBeNull();
    expect(carriedFor(draft({ startsFrom: { ...start(), presentation: { skin: 'not-a-skin' }, suggestedCount: 1.5, email: 'maya@inbox.test' } }))).toEqual(
      start({ presentation: null, suggestedCount: null }),
    );
    expect(carriedFor(draft({ startsFrom: { wordsLeftBehind: 'names_recipient' } }))).toEqual(
      { presentation: null, note: null, senderName: null, suggestedAmount: null, suggestedCount: null, wordsLeftBehind: 'names_recipient' },
    );
  });

  it('useCarried gives it to the page; forgetting asks the server to empty it and shows the draft without it at once', async () => {
    signInHost();
    const api = mockApi({ 'DELETE /api/qr/projects/draft_1/run-again': { body: { cleared: true } } });
    const client = new QueryClient();
    client.setQueryData(['project', 'draft_1'], draft());
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const page = renderHook(({ project }) => useCarried(project), { initialProps: { project: draft() }, wrapper });
    expect(page.result.current.carried).toEqual(start());
    await act(() => page.result.current.forget());
    expect(requestsOf(api)).toEqual([{ key: 'DELETE /api/qr/projects/draft_1/run-again', body: undefined }]);
    await waitFor(() => expect((client.getQueryData(['project', 'draft_1']) as { startsFrom: unknown }).startsFrom).toBeNull());
  });

  it('useCarried leaves the draft as it is when the server refuses, and lets the page say so', async () => {
    signInHost();
    mockApi({ 'DELETE /api/qr/projects/draft_1/run-again': { status: 409, body: { error: 'not_a_draft', message: 'This project is no longer a draft, so the record of what it started from is kept' } } });
    const client = new QueryClient();
    client.setQueryData(['project', 'draft_1'], draft());
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const page = renderHook(() => useCarried(draft()), { wrapper });
    await expect(page.result.current.forget()).rejects.toThrow(/no longer a draft/);
    expect((client.getQueryData(['project', 'draft_1']) as { startsFrom: unknown }).startsFrom).toEqual(start());
  });

  it('useCarried saves the words the host typed: the server stores them, and the draft is shown with what the server answered', async () => {
    signInHost();
    const stored = start({ note: 'Thank you all.', senderName: 'The desk' });
    const api = mockApi({ 'PATCH /api/qr/projects/draft_1/run-again': { body: { startsFrom: stored } } });
    const client = new QueryClient();
    client.setQueryData(['project', 'draft_1'], draft());
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const page = renderHook(() => useCarried(draft()), { wrapper });
    await act(() => page.result.current.saveWords({ note: ' Thank you all. ', senderName: 'The desk' }));
    expect(requestsOf(api)).toEqual([{ key: 'PATCH /api/qr/projects/draft_1/run-again', body: { note: ' Thank you all. ', senderName: 'The desk' } }]);
    expect((client.getQueryData(['project', 'draft_1']) as { startsFrom: unknown }).startsFrom).toEqual(stored);
  });

  it('useCarried is harmless before the project has loaded', async () => {
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
    const page = renderHook(() => useCarried(undefined), { wrapper });
    expect(page.result.current.carried).toBeNull();
    await act(() => page.result.current.forget());
    await act(() => page.result.current.saveWords({ note: null, senderName: null }));
  });

  it('wizardSuggestion fills the event wizard with the count, the amount and the design, when there are any', () => {
    expect(wizardSuggestion(start())).toEqual({ poolSize: 3, perClaimAmount: '3', skin: 'coral' });
    expect(wizardSuggestion(start({ presentation: null }))).toEqual({ poolSize: 3, perClaimAmount: '3', skin: undefined });
    // A design of the collection is more than its finish: it is carried whole.
    const postcard = { ...LOOK, assetVersion: 3, wrap: 'card', skin: 'silver' } as const;
    expect(wizardSuggestion(start({ presentation: postcard }))).toEqual({ poolSize: 3, perClaimAmount: '3', skin: 'silver', presentation: postcard });
    expect(wizardSuggestion(start({ suggestedAmount: null }))).toBeNull();
    expect(wizardSuggestion(start({ suggestedCount: null }))).toBeNull();
    expect(wizardSuggestion(null)).toBeNull();
  });

  it('carriedDesign is what Prepare funding sends: the look and the words that were carried, and nothing when there are none', () => {
    expect(carriedDesign(start({ note: 'Thank you.', senderName: 'The desk' }))).toEqual({ presentation: LOOK, note: 'Thank you.', senderName: 'The desk' });
    expect(carriedDesign(start())).toEqual({ presentation: LOOK });
    expect(carriedDesign(start({ presentation: null }))).toEqual({});
    expect(carriedDesign(null)).toEqual({});
  });
});
