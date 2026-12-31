import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render as rtlRender, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import userEvent from '@testing-library/user-event';
import { HOST, makeFunding, mockApi, requestsOf } from '@/test/apiMocks';
import { FundingPanel } from './FundingPanel';
import { storePendingDeposit } from './pendingDeposit';

const mocks = vi.hoisted(() => {
  const wallet = { connected: true, publicKey: '', connect: vi.fn(), liveAddress: vi.fn() };
  wallet.liveAddress.mockImplementation(async () => wallet.publicKey);
  return { sendPreparedXlm: vi.fn(), wallet };
});
vi.mock('@/services/xlm', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/services/xlm')>()), sendPreparedXlm: mocks.sendPreparedXlm }));
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => mocks.wallet } }));

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const render = (ui: ReactElement) => rtlRender(ui, { wrapper });
const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const PREPARE = 'POST /api/qr/projects/proj_1/deposits/prepare';
const TIME = /\d{1,2}:\d{2}:\d{2}(?:\s?[AP]M)?/;

/**
 * Round 6, R1 point 5: before any wallet request the panel reads what is still due. When that read is refused by a
 * temporary request limit (HTTP 429), the host is told it is temporary and when to try again, and the wallet is
 * never asked without a fresh figure.
 */
describe('Fund with wallet when what is due cannot be read because of a temporary limit', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    storePendingDeposit('proj_1', null);
  });

  it('says the limit is temporary and when to try again, and does not ask the wallet', async () => {
    mocks.sendPreparedXlm.mockReset();
    mocks.wallet.publicKey = HOST;
    const api = mockApi({
      [`GET /accounts/${HOST}`]: { body: {} },
      [FUNDING]: { status: 429, body: 'Too many requests, please try again later.', headers: { 'Retry-After': '20' } },
    });
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    const alert = await screen.findByTestId('funding-error');
    expect(alert).toHaveTextContent('your wallet was not asked');
    expect(alert).toHaveTextContent(/temporary/i);
    expect(alert).toHaveTextContent(new RegExp(`try again at ${TIME.source}`, 'i'));
    expect(alert).not.toHaveTextContent('Please try again.');
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
    expect(requestsOf(api).filter((r) => r.key === FUNDING)).toHaveLength(1);
    expect(requestsOf(api).filter((r) => r.key === PREPARE), 'and nothing is prepared without a fresh figure').toHaveLength(0);
  });

  it('any other failed read keeps the plain refusal, and still asks no wallet', async () => {
    mocks.sendPreparedXlm.mockReset();
    mocks.wallet.publicKey = HOST;
    mockApi({ [`GET /accounts/${HOST}`]: { body: {} }, [FUNDING]: { status: 500, body: { error: 'internal' } } });
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    await userEvent.click(screen.getByTestId('fund-with-wallet'));
    expect(await screen.findByTestId('funding-error')).toHaveTextContent('NovaGift could not check what is still due, so your wallet was not asked. Please try again.');
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });
});
