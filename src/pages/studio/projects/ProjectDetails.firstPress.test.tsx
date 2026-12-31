/**
 * The page offers Convert in my wallet in the moment in which the quote is on screen, so a press in that very moment
 * must be taken as well. It was lost when the hook read the quote from a note that was written only after the browser had
 * painted: nothing was asked, nothing was said, and the organizer had to press again. A test found it on a slow machine.
 * Only the wallet's and Horizon's part of the approval is a stand-in here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, getConfig, screen, waitFor } from '@testing-library/react';
import { HOST, makeProjectResponse, mockApi, SETTINGS_KEY } from '@/test/apiMocks';
import { fundingWithConversion, makeAttempt, PASSPHRASE, SETTINGS_USDC_ON, SIM_HORIZON } from '@/test/conversionMocks';
import { renderRoute } from '@/test/renderRoute';

const mocks = vi.hoisted(() => {
  const wallet = { connected: true, publicKey: '', walletType: 'dev', connect: vi.fn(), liveAddress: vi.fn(), signXdr: vi.fn() };
  wallet.liveAddress.mockImplementation(async () => wallet.publicKey);
  return { wallet, asked: vi.fn() };
});
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (state: typeof mocks.wallet) => unknown) => select(mocks.wallet), { getState: () => mocks.wallet, subscribe: () => () => {} }),
}));
vi.mock('@/lib/session', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/session')>()), storedSessionWallet: () => HOST }));
vi.mock('@/lib/wallet/rigWallet', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/wallet/rigWallet')>()), rigWalletInUse: () => true }));
vi.mock('@/services/usdcConversion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/usdcConversion')>()),
  approveConversion: async () => {
    mocks.asked();
    return { hash: 'c'.repeat(64), submitted: 'accepted' as const };
  },
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

import ProjectDetails from './ProjectDetails';

const C = 'POST /api/qr/projects/proj_1/funding/conversions';

/** Presses the button in the same moment in which the page puts it on screen, before anything else of the page runs. */
const pressAtFirstSight = (testId: string) =>
  getConfig().asyncWrapper(
    () =>
      new Promise<void>((pressed) => {
        const look = () => {
          const button = screen.queryByTestId(testId) as HTMLButtonElement | null;
          if (!button || button.disabled) return;
          observer.disconnect();
          button.click();
          pressed();
        };
        const observer = new MutationObserver(look);
        observer.observe(document.body, { subtree: true, childList: true, attributes: true });
        look();
      }),
  );

describe('the first moment of a quote on the event page', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mocks.wallet.publicKey = HOST;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('takes a press of Convert in my wallet in the very moment in which the quote appears', async () => {
    const quoted = fundingWithConversion();
    const prepared = makeAttempt('PREPARED', { validUntil: new Date(Date.now() + 30_000).toISOString() });
    let held = quoted;
    let preparations = 0;
    mockApi({
      [SETTINGS_KEY]: { body: SETTINGS_USDC_ON },
      ['GET /accounts/' + HOST]: { body: {} },
      'GET /api/qr/projects/proj_1': () => ({ body: makeProjectResponse({ status: 'DRAFT', funding: held }) }),
      'GET /api/qr/projects/proj_1/funding': () => ({ body: { funding: held } }),
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      [C + '/quote']: { status: 201, body: { attempt: makeAttempt('QUOTED'), funding: quoted, serverTime: new Date().toISOString() } },
      [C + '/att_1/prepare']: () => {
        preparations += 1;
        held = fundingWithConversion({ attempt: prepared });
        return { body: { attempt: prepared, xdr: 'unsigned', networkPassphrase: PASSPHRASE, horizonUrl: SIM_HORIZON, serverTime: new Date().toISOString() } };
      },
      [C + '/att_1/confirm']: () => ({ body: { attempt: prepared, funding: held, serverTime: new Date().toISOString() } }),
    });
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    fireEvent.click(await screen.findByTestId('funding-source-usdc'));
    await waitFor(() => expect(screen.getByTestId('usdc-get-quote')).toBeEnabled());
    fireEvent.click(screen.getByTestId('usdc-get-quote'));

    await pressAtFirstSight('usdc-convert');
    await waitFor(() => expect(mocks.asked, 'the wallet is asked for this conversion').toHaveBeenCalledTimes(1));
    expect(preparations, 'prepared once, for this press').toBe(1);
  });
});
