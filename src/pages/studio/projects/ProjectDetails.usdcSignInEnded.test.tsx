/**
 * The organizer approved a conversion in the wallet; the asking of the server that follows was refused 401 because the
 * sign-in had ended. The session module ends the session, and the event page replaces itself with the connect panel: the
 * funding card, and what it had to say about the approval, are gone. After signing in again the card must say it, once,
 * as it does for a payment (ProjectDetails.signInEnded.test.tsx). Only the wallet's and Horizon's part of the approval
 * is a stand-in here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { HOST, makeProjectResponse, mockApi, SETTINGS_KEY } from '@/test/apiMocks';
import { fundingWithConversion, makeAttempt, PASSPHRASE, SETTINGS_USDC_ON, SIM_HORIZON } from '@/test/conversionMocks';
import { renderRoute } from '@/test/renderRoute';
import type { ConversionSteps } from '@/services/usdcConversion';

const mocks = vi.hoisted(() => {
  const wallet = { connected: true, publicKey: '', walletType: 'dev', connect: vi.fn(), liveAddress: vi.fn(), signXdr: vi.fn() };
  wallet.liveAddress.mockImplementation(async () => wallet.publicKey);
  const auth = { hasSession: true, listeners: new Set<() => void>() };
  return { wallet, auth, asked: vi.fn(), submitted: vi.fn() };
});
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (state: typeof mocks.wallet) => unknown) => select(mocks.wallet), { getState: () => mocks.wallet, subscribe: () => () => {} }),
}));
vi.mock('@/lib/session', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/session')>()), storedSessionWallet: () => (mocks.auth.hasSession ? HOST : null) }));
vi.mock('@/lib/wallet/rigWallet', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/wallet/rigWallet')>()), rigWalletInUse: () => true }));
vi.mock('@/components/studio/ConnectWalletPanel', () => ({ ConnectWalletPanel: () => null }));
// The wallet signs, and the page asks the server again, as approveConversion does; nothing is ever submitted here.
vi.mock('@/services/usdcConversion', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/usdcConversion')>();
  return {
    ...actual,
    approveConversion: async (_prepared: unknown, _expected: unknown, steps: ConversionSteps) => {
      if (steps.mayAsk && !steps.mayAsk()) throw new actual.ApprovalNotSentError('left', false);
      mocks.asked();
      await steps.afterWalletAnswer?.(true);
      try {
        await steps.recheck();
      } catch (cause) {
        throw new actual.ApprovalNotSentError('unconfirmed', true, cause);
      }
      mocks.submitted();
      return { hash: 'c'.repeat(64), submitted: 'accepted' as const };
    },
  };
});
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
  act(async () => {
    mocks.auth.hasSession = has;
    mocks.auth.listeners.forEach((notify) => notify());
  });
const C = 'POST /api/qr/projects/proj_1/funding/conversions';
const SAID =
  'Your sign-in ended before the conversion in your wallet could be confirmed with NovaGift, so it was not sent to Stellar by NovaGift. If your wallet sent it by itself, NovaGift finds it: it keeps checking Stellar for this conversion. You are signed in again.';

describe('the event page after a sign-in that ended between the approval of a conversion and its sending', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mocks.wallet.publicKey = HOST;
    mocks.auth.hasSession = true;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('says once, after signing in again, that NovaGift did not send the approved conversion, and asks no wallet for it', async () => {
    const quoted = fundingWithConversion();
    const prepared = makeAttempt('PREPARED', { validUntil: new Date(Date.now() + 30_000).toISOString() });
    let held = quoted;
    let preparations = 0;
    const funding = () => ({ body: { funding: held } });
    mockApi({
      [SETTINGS_KEY]: { body: SETTINGS_USDC_ON },
      ['GET /accounts/' + HOST]: { body: {} },
      'GET /api/qr/projects/proj_1': () => ({ body: makeProjectResponse({ status: 'DRAFT', funding: held }) }),
      'GET /api/qr/projects/proj_1/funding': funding,
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      [C + '/quote']: { status: 201, body: { attempt: makeAttempt('QUOTED'), funding: quoted, serverTime: new Date().toISOString() } },
      [C + '/att_1/prepare']: () => {
        preparations += 1;
        held = fundingWithConversion({ attempt: prepared });
        if (preparations === 1) return { body: { attempt: prepared, xdr: 'unsigned', networkPassphrase: PASSPHRASE, horizonUrl: SIM_HORIZON, serverTime: new Date().toISOString() } };
        mocks.auth.hasSession = false; // the 401 ends the session
        return { status: 401, body: { error: 'unauthorized' } };
      },
      [C + '/att_1/confirm']: () => ({ body: { attempt: prepared, funding: held, serverTime: new Date().toISOString() } }),
    });
    const page = renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    fireEvent.click(await screen.findByTestId('funding-source-usdc'));
    await waitFor(() => expect(screen.getByTestId('usdc-get-quote')).toBeEnabled());
    fireEvent.click(screen.getByTestId('usdc-get-quote'));
    await waitFor(() => expect(screen.getByTestId('usdc-convert')).toBeEnabled());
    fireEvent.click(screen.getByTestId('usdc-convert'));
    await waitFor(() => expect(preparations).toBe(2));
    expect(mocks.submitted, 'the approved conversion was not sent').not.toHaveBeenCalled();

    // The page shows the connect panel: the card is gone, whatever it had to say.
    await setSession(false);
    expect(screen.getByText('Connect your wallet to manage this event')).toBeInTheDocument();
    expect(screen.queryByTestId('usdc-panel')).toBeNull();

    // Signed in again: the page is back, with the conversion the server holds and what became of the approval.
    await setSession(true);
    expect(await screen.findByTestId('usdc-refusal')).toHaveTextContent(SAID);
    expect(screen.getByTestId('usdc-checking')).toBeInTheDocument();
    expect(mocks.asked, 'saying it asks no wallet').toHaveBeenCalledTimes(1);

    // Once: a page opened again later does not repeat it.
    page.unmount();
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await screen.findByTestId('usdc-checking');
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(screen.queryByTestId('usdc-refusal')).toBeNull();
  });
});
