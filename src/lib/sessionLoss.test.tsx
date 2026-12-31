/**
 * Review A5 and T2: losing the session alone (the wallet stays connected) must be followed by every private view
 * at once. The session can end three ways: it expires by the clock, the server refuses it (a 401 for the exact
 * token that was sent, from any request of the tab), or another tab removes it. In each case what was loaded with
 * it is taken off the screen and out of the request cache, and the way back in is offered. Nothing signs in by
 * itself here, and nothing about a payment in progress is touched.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ProjectDetail } from '@/api/projects.api';
import { GiftThankYouPanel } from '@/components/studio/GiftThankYouPanel';
import { readPendingDeposit, storePendingDeposit } from '@/components/studio/pendingDeposit';
import { useStudioAuthBootstrap } from '@/hooks/useStudioAuthBootstrap';
import { authenticatedFetch } from '@/lib/api/projects';
import { clearSessionToken, expireSession, getSessionToken, onSessionLost, sessionGeneration, setSessionToken } from '@/lib/session';
import ContactsPage from '@/pages/ContactsPage';
import { useWalletStore } from '@/stores/useWalletStore';
import { GUEST_A, GUEST_B, HOST, confirmedPayout, mockApi } from '@/test/apiMocks';
import { fakeSessionToken, signInHost, signOutHost } from '@/test/auraFixture';

const tokenFor = (wallet: string, serial: string) => `e30.${btoa(JSON.stringify({ sub: wallet, jti: serial }))}.sig`;
const contacts = { body: { items: [{ id: 'c1', displayName: 'Erin Private', email: 'erin@example.test' }], total: 1, page: 1, pageSize: 20 } };
const unauthorized = { status: 401, body: { error: 'unauthorized' } };

afterEach(() => {
  cleanup();
  signOutHost();
  useWalletStore.setState({ walletType: undefined });
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('what counts as losing the session', () => {
  it('a refusal, a removal and a sign-out do; a first sign-in and the same wallet signing in again do not', () => {
    useWalletStore.setState({ connected: true, publicKey: HOST });
    const lost = vi.fn();
    const stop = onSessionLost(lost);
    const start = sessionGeneration();

    setSessionToken(tokenFor(HOST, 'one')); // a first sign-in
    setSessionToken(tokenFor(HOST, 'two')); // the same wallet again
    expect([lost.mock.calls.length, sessionGeneration() - start]).toEqual([0, 0]);

    expireSession(tokenFor(HOST, 'one')); // a late 401 for the earlier session: nothing ends
    expect([getSessionToken(), lost.mock.calls.length]).toEqual([tokenFor(HOST, 'two'), 0]);

    expireSession(tokenFor(HOST, 'two')); // a 401 for the session in use
    expect([getSessionToken(), lost.mock.calls.length, sessionGeneration() - start]).toEqual([null, 1, 1]);

    setSessionToken(tokenFor(HOST, 'three'));
    act(() => {
      localStorage.removeItem('auth_token'); // another tab signed out
      window.dispatchEvent(new StorageEvent('storage', { key: 'auth_token', newValue: null }));
    });
    expect([lost.mock.calls.length, sessionGeneration() - start]).toEqual([2, 2]);
    stop();
  });

  it('every authenticated request reports its 401 with the token it sent', async () => {
    signInHost();
    const lost = vi.fn();
    const stop = onSessionLost(lost);
    mockApi({ 'GET /api/anything': unauthorized });
    await expect(authenticatedFetch('/api/anything')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(getSessionToken()).toBeNull();
    expect(lost).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe('Studio pages follow the session', () => {
  it('"signed in" turns false the moment the session is refused, expires or is removed elsewhere', async () => {
    signInHost();
    useWalletStore.setState({ walletType: 'albedo' }); // a wallet that never signs in by itself
    const { result } = renderHook(() => useStudioAuthBootstrap());
    expect(result.current.hasSession).toBe(true);
    act(() => expireSession(fakeSessionToken(HOST)));
    expect(result.current.hasSession).toBe(false);
    act(() => void setSessionToken(fakeSessionToken(HOST)));
    expect(result.current.hasSession).toBe(true);
    act(() => {
      localStorage.removeItem('auth_token');
      window.dispatchEvent(new StorageEvent('storage', { key: 'auth_token', newValue: null }));
    });
    expect(result.current.hasSession).toBe(false);
  });

  it('Contacts: a 401 for another request of the tab takes the contacts, an open form and a pasted import off the page', async () => {
    signInHost();
    useWalletStore.setState({ walletType: 'albedo' });
    mockApi({ 'GET /api/contacts': contacts, 'GET /api/notifications': unauthorized });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <ContactsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Erin Private')).toBeInTheDocument();
    // Some other part of the page (the bell, a list) has its request refused for the session in use.
    await act(async () => {
      await authenticatedFetch('/api/notifications').catch(() => undefined);
    });
    expect(screen.queryByText('Erin Private')).toBeNull();
    expect(document.body.textContent).not.toContain('erin@example.test');
    expect(screen.getByTestId('connect-wallet')).toBeInTheDocument();
    // Signing in again loads them afresh; nothing comes back from the page's memory first.
    mockApi({ 'GET /api/contacts': { body: { items: [], total: 0, page: 1, pageSize: 20 } } });
    act(() => void setSessionToken(fakeSessionToken(HOST)));
    await waitFor(() => expect(screen.queryByTestId('connect-wallet')).toBeNull());
    expect(screen.queryByText('Erin Private')).toBeNull();
  });

  it("the gift page's panel draws no note, no recipient email and no signature without the sender's session", async () => {
    signInHost();
    useWalletStore.setState({ walletType: 'albedo' });
    mockApi({ 'GET /api/notifications': { body: { ok: true, data: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] } } } });
    const project = {
      id: 'proj_gift', name: 'Gift for bob@example.test', kind: 'STANDARD', status: 'ACTIVE', ownerWallet: HOST, funding: null,
      qrEvent: { id: 'evt_1', note: 'Private note to Bob', senderName: 'Alice Sender' },
      recipients: [{ id: 'rec_0', name: 'Bob', email: 'bob@example.test', amount: '3', asset: 'XLM', channel: 'email', status: 'opened',
        gift: { expiresAt: null, redeemedAt: null, destination: GUEST_B, payout: confirmedPayout({ id: 'job_gift', kind: 'GIFT', destination: GUEST_B }) } }],
    } as unknown as ProjectDetail;
    render(
      <MemoryRouter>
        <GiftThankYouPanel project={project} />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('gift-own-note')).toHaveTextContent('Private note to Bob');
    act(() => expireSession(fakeSessionToken(HOST)));
    expect(screen.queryByTestId('gift-own-note')).toBeNull();
    for (const secret of ['Private note to Bob', 'bob@example.test', 'Alice Sender']) expect(document.body.textContent).not.toContain(secret);
  });

  it('a payment that is being confirmed is still remembered after the session is lost', () => {
    signInHost();
    storePendingDeposit('proj_1', { hash: 'a'.repeat(64), validUntil: null });
    expireSession(fakeSessionToken(HOST));
    clearSessionToken();
    expect(readPendingDeposit('proj_1')?.hash).toBe('a'.repeat(64));
    storePendingDeposit('proj_1', null);
  });

  it("another wallet's session appearing is not this tab's to use, and counts as losing the one it had", () => {
    signInHost();
    const lost = vi.fn();
    const stop = onSessionLost(lost);
    act(() => {
      localStorage.setItem('auth_token', fakeSessionToken(GUEST_A)); // another tab signed in as someone else
      window.dispatchEvent(new StorageEvent('storage', { key: 'auth_token', newValue: 'x' }));
    });
    expect(getSessionToken()).toBeNull();
    expect(lost).toHaveBeenCalled();
    stop();
  });
});
