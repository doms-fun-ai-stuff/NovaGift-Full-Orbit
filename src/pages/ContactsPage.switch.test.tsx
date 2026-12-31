/**
 * Account isolation, review round 3, finding 3: wallet A's Contacts request is answered 401 after wallet B took
 * over the tab and signed in. The late answer must not sign B out. Real session, wallet store and wallet scope.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import ContactsPage from './ContactsPage';
import { getSessionToken, setSessionToken } from '@/lib/session';
import { watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { GUEST_A as B, HOST as A } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';

describe('ContactsPage across a wallet change (review round 3, finding 3)', () => {
  beforeEach(() => {
    localStorage.clear();
    useWalletStore.setState({ connected: true, publicKey: A, walletType: 'freighter' });
    setSessionToken(fakeSessionToken(A));
    watchWalletScope();
  });
  afterEach(() => {
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("a 401 for wallet A's held request does not remove wallet B's session", async () => {
    const answers: Array<(response: Response) => void> = [];
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (!String(input).includes('/api/contacts')) return Promise.resolve(new Response('{}'));
      return new Promise<Response>((resolve) => answers.push(resolve));
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = render(<ContactsPage />);
    await waitFor(() => expect(answers).toHaveLength(1)); // A's contacts request is on its way

    // B takes over the tab (the pages mount afresh) and signs in before A's answer arrives.
    act(() => useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined }));
    view.unmount();
    act(() => useWalletStore.setState({ connected: true, publicKey: B, walletType: 'freighter' }));
    setSessionToken(fakeSessionToken(B));

    await act(async () => {
      answers[0](new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(getSessionToken(), "B's session is still there").toBe(fakeSessionToken(B));
    expect(localStorage.getItem('auth_token')).toBe(fakeSessionToken(B));
  });
});
