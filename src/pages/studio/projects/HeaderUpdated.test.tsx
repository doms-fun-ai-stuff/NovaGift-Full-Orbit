import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, screen } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import { HOST, confirmedPayout, makeFunding, makePayout, makeProjectResponse, mockApi } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

/**
 * Round 6, R1c (hands-on finding H4): the header's "Updated … ago" was worked out only when the page re-rendered,
 * and read "Updated 0s ago" 77 to 100 s after the last reading. It must follow the same readings as "Figures as of".
 */
describe('the header says how long ago the figures were read, and keeps counting (round 6, R1c, H4)', () => {
  afterEach(() => {
    cleanup();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a page whose figures are final is not "Updated 0s ago" a minute and a half later', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const funding = makeFunding({ funded: 6, paid: 3, refunded: 3 });
    const refund = makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, amountAtomic: '30000000', status: 'confirmed', txHash: 'c'.repeat(64) });
    mockApi({
      'GET /api/qr/projects/proj_1': { body: makeProjectResponse({ status: 'ENDED', funding }) },
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [refund, confirmedPayout()] } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
    });
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByText(/^Updated \d+s ago$/)).toHaveTextContent(/^Updated [01]s ago$/);
    for (let s = 0; s < 90; s++) await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByText(/^Updated /)).toHaveTextContent('Updated 1m ago');
    expect(screen.queryByText(/updates by itself/), 'it does not any more').toBeNull();
  });

  // The box starts unticked, and a page that reads its money figures by itself looked as if it did not.
  it('a page that reads by itself says so, and its box is offered as what it is: an extra', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const funding = makeFunding({ funded: 6 });
    mockApi({
      'GET /api/qr/projects/proj_1': { body: makeProjectResponse({ status: 'ACTIVE', funding }) },
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
    });
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByText(/^Updated /).parentElement).toHaveTextContent(/^Updated \ds ago · updates by itself$/);
    expect(screen.getByRole('checkbox', { name: "Keep checking the event's details (30s)" })).not.toBeChecked();
  });
});
