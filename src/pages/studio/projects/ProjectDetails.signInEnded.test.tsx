/**
 * Review D2. The organizer approved a payment in the wallet; the asking of the server that follows was refused 401
 * because the sign-in had ended. The session module ends the session, and the project page replaces itself with the
 * connect panel: the funding panel, and the sentence that says the approved payment was NOT sent, are gone. After
 * signing in again the funding panel must say it, once. (The connect panel is shared with other pages and is not
 * touched; neither is the project page: the note is the funding panel's own.)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HOST, makeFunding, makeProjectResponse, mockApi, TX_HASH } from '@/test/apiMocks';
import { PREPARE, prepared, walletSigns } from '@/test/preparedDeposit';
import { renderRoute } from '@/test/renderRoute';

const mocks = vi.hoisted(() => {
  const wallet = { connected: true, publicKey: '', connect: vi.fn(), liveAddress: vi.fn() };
  wallet.liveAddress.mockImplementation(async () => wallet.publicKey);
  const auth = { hasSession: true, listeners: new Set<() => void>() };
  return { wallet, auth, sendPreparedXlm: vi.fn() };
});
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => mocks.wallet } }));
vi.mock('@/services/xlm', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/services/xlm')>()), sendPreparedXlm: mocks.sendPreparedXlm }));
// The connect panel is shared with other pages and is not part of this test: only that the page shows it.
vi.mock('@/components/studio/ConnectWalletPanel', () => ({ ConnectWalletPanel: () => null }));
// The page's own session state, as the real hook reports it: signed in, then signed out by the 401, then signed in again.
vi.mock('@/hooks/useStudioAuthBootstrap', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (notify: () => void) => {
    mocks.auth.listeners.add(notify);
    return () => mocks.auth.listeners.delete(notify);
  };
  return { useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: useSyncExternalStore(subscribe, () => mocks.auth.hasSession), authError: null, retry: vi.fn() }) };
});

import ProjectDetails from './ProjectDetails';

const setSession = (has: boolean) =>
  act(() => {
    mocks.auth.hasSession = has;
    mocks.auth.listeners.forEach((notify) => notify());
  });
const NOT_SENT_SIGNED_IN_AGAIN =
  'Your sign-in ended before the payment you approved could be confirmed with NovaGift, so it was not sent by NovaGift (if your wallet sent it by itself, Check again finds it). You are signed in again: press once more and your wallet will be asked again.';

describe('the project page after a sign-in that ended between the approval and the sending (review D2)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mocks.wallet.publicKey = HOST;
    mocks.auth.hasSession = true;
    mocks.sendPreparedXlm.mockReset().mockImplementation(walletSigns());
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('says once, after signing in again, that the approved payment was not sent', async () => {
    const funding = makeFunding();
    let submitted = false;
    mocks.sendPreparedXlm.mockImplementation(walletSigns({ submit: () => (submitted = true) }));
    mockApi({
      'GET /api/qr/projects/proj_1': { body: makeProjectResponse({ status: 'DRAFT', funding }) },
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      ['GET /accounts/' + HOST]: { body: {} },
      [PREPARE]: [prepared(TX_HASH), { status: 401, body: { error: 'unauthorized' } }],
    });
    const page = renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await userEvent.click(await screen.findByTestId('fund-with-wallet'));
    await waitFor(() => expect(mocks.sendPreparedXlm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('funding-error')).toHaveTextContent(/^Your sign-in ended/));
    expect(submitted, 'the approved payment was not sent').toBe(false);

    // The 401 ended the session: the page shows the connect panel, and the funding panel with its sentence is gone.
    await setSession(false);
    expect(screen.queryByTestId('funding-error')).not.toBeInTheDocument();
    expect(screen.getByText('Connect your wallet to manage this event')).toBeInTheDocument();

    // Signed in again: the page is back, and says what happened to the payment that was approved.
    await setSession(true);
    await waitFor(() => expect(screen.getByTestId('funding-error')).toHaveTextContent(NOT_SENT_SIGNED_IN_AGAIN));
    expect(screen.getAllByText(NOT_SENT_SIGNED_IN_AGAIN)).toHaveLength(1);
    expect(mocks.sendPreparedXlm, 'saying it asks no wallet').toHaveBeenCalledTimes(1);

    // Once: a page opened again later does not repeat it.
    page.unmount();
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await screen.findByTestId('fund-with-wallet');
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(screen.queryByText(NOT_SENT_SIGNED_IN_AGAIN)).not.toBeInTheDocument();
  });
});
