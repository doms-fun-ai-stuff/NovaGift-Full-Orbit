/**
 * Review round 5, item 2: a removal made on purpose in one tab (Forget this payment, Dismiss) holds in every tab.
 * Two tabs are two module instances sharing one localStorage; a StorageEvent is what the other tab receives.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { HOST, makeFunding, mockApi as mockAllApis, TX_HASH } from '@/test/apiMocks';
import { FundingPanel } from './FundingPanel';
import { readPendingDeposit, storePendingDeposit } from './pendingDeposit';

const mocks = vi.hoisted(() => ({ sendPreparedXlm: vi.fn() }));
vi.mock('@/services/xlm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/xlm')>()),
  sendPreparedXlm: mocks.sendPreparedXlm,
}));
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({ connected: true, liveAddress: async () => HOST }) } }));

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const render = (ui: ReactElement) => rtlRender(ui, { wrapper });
const KEY = 'novagift.pendingDeposit.proj_1';
const SUPERSEDED_KEY = 'novagift.supersededDeposits.proj_1';
const CLOSED = 'Gifts were sent, so this project takes no more funding.';
/** What the other tab's page receives when this tab changes storage. */
const storageEvent = (key: string) => act(() => void window.dispatchEvent(new StorageEvent('storage', { key })));
/** Another tab: its own copy of the module (its own in-memory records), the same storage. */
async function otherTab() {
  vi.resetModules();
  return import('./pendingDeposit');
}

describe('a removal in one tab holds in every tab (review round 5, item 2)', () => {
  beforeEach(() => {
    localStorage.clear();
    storePendingDeposit('proj_1', null);
    mocks.sendPreparedXlm.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('the cause: a tab that wrote a record keeps an in-memory copy, which it reads back once storage no longer has it', async () => {
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() - 60_000, unresolved: true }); // this tab
    const tabA = await otherTab();
    expect(tabA.readPendingDeposit('proj_1')).toMatchObject({ hash: TX_HASH });
    tabA.storePendingDeposit('proj_1', null); // Forget this payment, in tab A
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(readPendingDeposit('proj_1')).toBeNull(); // this tab must not bring it back from memory
  });

  it('Forget in another tab: this tab drops the unresolved payment at once and never writes it back', async () => {
    mockAllApis({ ['GET /accounts/' + HOST]: { body: {} } });
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() - 60_000, unresolved: true });
    render(<FundingPanel projectId="proj_1" funding={makeFunding({ funded: 6, paid: 6 })} ownerWallet={HOST} onRecorded={vi.fn()} closed={CLOSED} />);
    expect(screen.getByTestId('funding-unresolved')).toBeInTheDocument();
    const tabA = await otherTab();
    tabA.storePendingDeposit('proj_1', null);
    await storageEvent(KEY);
    await waitFor(() => expect(screen.queryByTestId('funding-unresolved')).not.toBeInTheDocument());
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('an older tab still checking a payment by itself does not write back a record another tab removed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockAllApis({
      ['GET /accounts/' + HOST]: { body: {} },
      'POST /api/qr/projects/proj_1/deposits': { status: 404, body: { error: 'deposit_not_found' } },
      'POST /api/qr/projects/proj_1/deposits/scan': { body: { recorded: 0, funding: makeFunding() } },
    });
    // Past its time limit, not yet marked: this tab's next automatic check would mark it unresolved (a write).
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() - 60_000 });
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    const tabA = await otherTab();
    tabA.storePendingDeposit('proj_1', null); // removed on purpose in tab A, before this tab's check runs
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(localStorage.getItem(KEY)).toBeNull(); // after a reload, no unresolved notice comes back
  });

  it('Dismiss in another tab is not undone: this tab, which still showed the payment, no longer offers Pay again for it', async () => {
    mockAllApis({ ['GET /accounts/' + HOST]: { body: {} } });
    storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: Date.now() - 60_000, unresolved: true });
    render(<FundingPanel projectId="proj_1" funding={makeFunding()} ownerWallet={HOST} onRecorded={vi.fn()} />);
    expect(screen.getByTestId('deposit-pay-again')).toBeInTheDocument();
    // Tab A: Pay again set it aside (recorded as replaced), then the host dismissed it there.
    const tabA = await otherTab();
    tabA.addSupersededDeposit('proj_1', { hash: TX_HASH, replacedAt: Date.now() });
    tabA.storePendingDeposit('proj_1', null);
    tabA.removeSupersededDeposits('proj_1', [TX_HASH]);
    await storageEvent(KEY);
    await storageEvent(SUPERSEDED_KEY);
    await waitFor(() => expect(screen.queryByTestId('deposit-pay-again')).not.toBeInTheDocument());
    expect(localStorage.getItem(SUPERSEDED_KEY)).toBeNull();
    expect(mocks.sendPreparedXlm).not.toHaveBeenCalled();
  });

  it('when storage cannot be written at all, this page still remembers the payment in memory', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    try {
      storePendingDeposit('proj_1', { hash: TX_HASH, validUntil: null });
      expect(readPendingDeposit('proj_1')).toMatchObject({ hash: TX_HASH });
    } finally {
      setItem.mockRestore();
      storePendingDeposit('proj_1', null);
    }
  });
});
