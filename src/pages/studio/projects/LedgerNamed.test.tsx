import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import {
  confirmedPayout, HOST, makeFunding, makePayout, makeProjectResponse, makeRecipientRow, makeStandardProjectResponse, mockApi, SETTINGS_KEY, TEST_SETTINGS,
} from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const HASH = 'e'.repeat(64);
const refund = confirmedPayout({ id: 'job_refund', kind: 'REFUND', codeId: null, destination: HOST, txHash: HASH, explorerUrl: null });
/** A payment that was signed and could not be confirmed: its row offers Try again. */
const failed = makePayout({ id: 'job_failed', status: 'failed', txHash: 'f'.repeat(64) });
const PAGES: Record<string, { id: string; project: unknown; funding: unknown }> = {
  'an event': (() => {
    const funding = makeFunding({ funded: 6, paid: 3, refunded: 3 });
    return { id: 'proj_1', funding, project: makeProjectResponse({ status: 'ENDED', funding }) };
  })(),
  'a gift project': (() => {
    const funding = makeFunding({ required: 9, funded: 9, paid: 6, refunded: 3 });
    return { id: 'proj_std', funding, project: makeStandardProjectResponse({ status: 'ACTIVE', funding, recipients: [makeRecipientRow(1, { status: 'EXPIRED' })] }) };
  })(),
};
/** Opens the page. `network` is what the server's settings name; null: they have not answered. */
function open(page: string, network: 'simulated' | 'testnet' | null) {
  const { id, project, funding } = PAGES[page];
  const api = mockApi({
    [`GET /api/qr/projects/${id}`]: { body: project },
    [`GET /api/qr/projects/${id}/funding`]: { body: { funding } },
    [`GET /api/qr/projects/${id}/claim-passes`]: { body: { claimPasses: [] } },
    [`GET /api/outbox/projects/${id}/payouts`]: { body: { payouts: [refund, failed] } },
    [`GET /accounts/${HOST}`]: { body: {} },
    [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, network } },
  });
  const answers = api.getMockImplementation()!;
  if (network === null) api.mockImplementation((input, init) => (String(input).endsWith('/api/qr/settings') ? new Promise(() => {}) : answers(input, init)));
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: `/studio/projects/${id}` });
}

/**
 * Nothing simulated is presented as real: on the local simulation the refund was "confirmed on Stellar", and so were the
 * payouts under Paid. The page takes the ledger from the server's settings, and names none until they have answered.
 */
describe.each(Object.keys(PAGES))('the page of %s says which ledger its payments are on', (page) => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([
    ['simulated', ' on the local simulation', 'the local simulation'],
    ['testnet', ' on Stellar', 'Stellar'],
    [null, '', 'the ledger'],
  ] as const)('%s', async (network, onLedger, ledger) => {
    open(page, network);
    await waitFor(() => expect(screen.getByTestId('refund-status')).toHaveTextContent(`Refund of 3 XLM: confirmed${onLedger}. Transaction ${HASH}`));
    expect(screen.getByTestId('refund-status')).toHaveAttribute('data-status', 'confirmed');
    expect(screen.getByTestId('studio-paid').parentElement!.textContent).toMatch(new RegExp(`XLMPayouts confirmed${onLedger}$`));
    const row = screen.getAllByTestId('payout-row').find((r) => within(r).queryByTestId('payout-retry'));
    expect(row).toHaveTextContent(`Try again asks ${ledger} first`);
  });
});
