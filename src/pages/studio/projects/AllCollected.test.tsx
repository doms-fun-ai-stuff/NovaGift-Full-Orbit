import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { confirmedPayout, HOST, makeFunding, makePayout, makeProjectResponse, makeRecipientRow, makeStandardProjectResponse, mockApi } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const pass = (payout: unknown, status = 'REDEEMED') => ({ status, expiresAt: '2026-12-30T00:00:00.000Z', redeemedAt: '2026-12-24T00:00:00.000Z', walletAddress: HOST, payout });
const waiting = (status: string) => ({ ...pass(null, status), redeemedAt: null, walletAddress: null });
const paid = (n: number) => makeRecipientRow(n, { status: 'OPENED', pass: pass(confirmedPayout({ kind: 'GIFT', codeId: null, recipientId: `rec_${n}` })) });
const openWith = async (recipients: unknown[], status = 'ACTIVE') => {
  const funding = makeFunding({ required: 9, funded: 9, paid: 6 });
  mockApi({
    'GET /api/qr/projects/proj_std': { body: makeStandardProjectResponse({ status, funding, recipients }) },
    'GET /api/qr/projects/proj_std/funding': { body: { funding } },
    'GET /api/outbox/projects/proj_std/payouts': { body: { payouts: [] } },
    [`GET /accounts/${HOST}`]: { body: {} },
  });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_std' });
  await screen.findByRole('heading', { level: 1, name: 'Team Thanks' });
};

describe('a gift project says when every gift is collected and every payment confirmed', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('says so beside the status, which reads Ended, and the timeline reaches its last step', async () => {
    await openWith([paid(1), paid(2), paid(3)]);
    expect(screen.getByTestId('project-all-collected')).toHaveTextContent('All gifts collected');
    expect(screen.getByText('Standard Project • XLM • ENDED')).toBeInTheDocument();
    expect(screen.getByText('Ended').closest('li')).toHaveAttribute('aria-current', 'step');
  });

  it('one gift still open: Active, at Issued', async () => {
    await openWith([paid(1), paid(2), makeRecipientRow(3, { status: 'ISSUED', pass: waiting('ISSUED') })]);
    expect(screen.getByText('Standard Project • XLM • ACTIVE')).toBeInTheDocument();
    expect(screen.getByText('Issued').closest('li')).toHaveAttribute('aria-current', 'step');
  });

  it.each<[string, unknown]>([
    ['not sent', makeRecipientRow(3)],
    ['open', makeRecipientRow(3, { status: 'ISSUED', pass: waiting('ISSUED') })],
    ['expired', makeRecipientRow(3, { status: 'EXPIRED', pass: waiting('EXPIRED') })],
    ['cancelled', makeRecipientRow(3, { status: 'CANCELED' })],
    ['collected, with no payment yet', makeRecipientRow(3, { status: 'OPENED', pass: pass(null) })],
    ['collected, its payment queued', makeRecipientRow(3, { status: 'OPENED', pass: pass(makePayout()) })],
    ['collected, its payment sent but not confirmed', makeRecipientRow(3, { status: 'OPENED', pass: pass(makePayout({ status: 'submitted' })) })],
    ['collected, its payment failed', makeRecipientRow(3, { status: 'OPENED', pass: pass(makePayout({ status: 'failed' })) })],
  ])('one gift %s: no such word', async (_what, last) => {
    await openWith([paid(1), paid(2), last]);
    expect(screen.queryByTestId('project-all-collected')).toBeNull();
  });

  it('no recipients at all: no such word', async () => {
    await openWith([], 'DRAFT');
    expect(screen.queryByTestId('project-all-collected')).toBeNull();
  });

  it('an event never carries it: its tickets have words of their own', async () => {
    const funding = makeFunding({ funded: 6, paid: 6 });
    mockApi({
      'GET /api/qr/projects/proj_1': { body: makeProjectResponse({ status: 'ACTIVE', funding }) },
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      [`GET /accounts/${HOST}`]: { body: {} },
    });
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await screen.findByTestId('funding-status');
    expect(screen.queryByTestId('project-all-collected')).toBeNull();
  });
});
