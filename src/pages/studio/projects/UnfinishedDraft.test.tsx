import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeProjectResponse, makeStandardProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import { rememberUnfinishedDraft, unfinishedDraft } from '@/lib/projectDraft';
import ProjectDetails from './ProjectDetails';
import { storePendingDeposit } from '@/components/studio/pendingDeposit';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: false }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

/** A QR event project whose event step failed: the API returns it without its event and without funding. */
function qrDraft() {
  const response = makeProjectResponse({ funding: null });
  return { ...response, project: { ...response.project, qrEvent: null } };
}
const openProject = (id: string) => renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: `/studio/projects/${id}` });

describe('an unfinished draft on its project page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('offers to finish the QR event on this project and creates no other', async () => {
    const api = mockApi({
      'GET /api/qr/projects/proj_1': [{ body: qrDraft() }, { body: makeProjectResponse() }],
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'POST /api/qr/events': { body: { event: { id: 'evt_1' } } },
      'POST /api/qr/events/evt_1/codes': { body: { created: 2 } },
      'GET /api/qr/projects/proj_1/funding': { body: { funding: null } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
    });
    const user = userEvent.setup();
    openProject('proj_1');
    expect(await screen.findByTestId('draft-unfinished')).toHaveTextContent('Nothing was funded');
    expect(screen.queryByTestId('draft-use-standard')).not.toBeInTheDocument();
    // Nothing to fund or follow yet: no funding or saved-spot lookups for an event that does not exist.
    expect(requestsOf(api).map((r) => r.key)).not.toContain('GET /api/qr/projects/proj_1/funding');
    expect(requestsOf(api).map((r) => r.key)).not.toContain('GET /api/qr/projects/proj_1/claim-passes');

    await user.click(screen.getByTestId('draft-finish'));
    expect(screen.getByText('QR Event Details')).toBeInTheDocument();
    expect(screen.getByTestId('wizard-draft-note')).toHaveTextContent('Volunteer Night');
    await user.clear(screen.getByTestId('wizard-pool-size'));
    await user.type(screen.getByTestId('wizard-pool-size'), '2');
    await user.clear(screen.getByTestId('wizard-amount'));
    await user.type(screen.getByTestId('wizard-amount'), '3');
    await user.click(screen.getByTestId('wizard-next'));
    await user.click(screen.getByTestId('wizard-submit'));

    expect(await screen.findByTestId('funding-status')).toBeInTheDocument();
    const keys = requestsOf(api).map((r) => r.key);
    expect(keys).not.toContain('POST /api/qr/projects');
    expect(requestsOf(api).find((r) => r.key === 'POST /api/qr/events')?.body).toMatchObject({ projectId: 'proj_1', poolSize: 2, amount: '3' });
  });

  it('once its event exists, the draft read before is no longer offered, also when the page cannot be read again', async () => {
    const lost = () => {
      throw new TypeError('Failed to fetch');
    };
    const api = mockApi({
      'GET /api/qr/projects/proj_1': [{ body: qrDraft() }, lost],
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'POST /api/qr/events': { body: { event: { id: 'evt_1' } } },
      'POST /api/qr/events/evt_1/codes': lost,
    });
    const user = userEvent.setup();
    openProject('proj_1');
    await user.click(await screen.findByTestId('draft-finish'));
    await user.clear(screen.getByTestId('wizard-pool-size'));
    await user.type(screen.getByTestId('wizard-pool-size'), '2');
    await user.click(screen.getByTestId('wizard-next'));
    await user.click(screen.getByTestId('wizard-submit'));

    expect(await screen.findByRole('button', { name: 'Retry' }, { timeout: 8_000 })).toBeInTheDocument();
    for (const offer of ['draft-finish', 'draft-delete', 'wizard-submit']) expect(screen.queryByTestId(offer)).not.toBeInTheDocument();
    expect(requestsOf(api).filter((r) => r.key.startsWith('POST'))).toHaveLength(2);
  }, 15_000);

  it('lets a draft left as a Standard project be used as one', async () => {
    rememberUnfinishedDraft({ id: 'proj_std', name: 'Team Thanks', budget: '9' });
    mockApi({
      'GET /api/qr/projects/proj_std': { body: makeStandardProjectResponse({ recipients: [] }) },
      'GET /api/outbox/projects/proj_std/payouts': { body: { payouts: [] } },
    });
    openProject('proj_std');
    await userEvent.click(await screen.findByTestId('draft-use-standard'));
    await waitFor(() => expect(screen.getByTestId('standard-total-due')).toBeInTheDocument());
    expect(screen.queryByTestId('draft-unfinished')).not.toBeInTheDocument();
    expect(unfinishedDraft('proj_std')).toBeNull();
  });

  it('shows an ordinary new Standard project normally', async () => {
    mockApi({
      'GET /api/qr/projects/proj_std': { body: makeStandardProjectResponse({ recipients: [] }) },
      'GET /api/outbox/projects/proj_std/payouts': { body: { payouts: [] } },
    });
    openProject('proj_std');
    expect(await screen.findByTestId('standard-total-due')).toBeInTheDocument();
    expect(screen.queryByTestId('draft-unfinished')).not.toBeInTheDocument();
  });

  it('refuses to delete a draft while a payment for it is being confirmed (funds review, finding 1 c)', async () => {
    const api = mockApi({
      'GET /api/qr/projects/proj_1': { body: qrDraft() },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
    });
    storePendingDeposit('proj_1', { hash: 'c'.repeat(64), validUntil: Date.now() + 60_000 });
    openProject('proj_1');
    await userEvent.click(await screen.findByTestId('draft-delete'));
    await userEvent.click(screen.getByTestId('draft-delete-confirm'));
    expect(await screen.findByRole('alert')).toHaveTextContent('a payment for this project is being confirmed'.replace(/^a/, 'A'));
    expect(requestsOf(api).map((r) => r.key)).not.toContain('DELETE /api/qr/projects/proj_1');
    storePendingDeposit('proj_1', null);
  });

  it.each([
    [502, { error: 'horizon_unavailable' }, 'could not check Stellar for a payment to it'],
    [409, { error: 'project_not_deletable', reason: 'deposit_found' }, 'cannot be counted (it came from another wallet)'],
    [409, { error: 'project_not_deletable', reason: 'deposits_unverified' }, "could not read Stellar's history far enough back"],
    [429, { error: 'scan_throttled', retryAfterSeconds: 9 }, 'checked for a payment a moment ago, so it was kept. Try again in 9 seconds'],
    // Deposit reservation: a payment the server prepared for it may still arrive, or has reached the ledger.
    [409, { error: 'project_not_deletable', reason: 'payment_in_progress', message: 'server words' }, 'The draft was not deleted. A payment for it may still be on its way, so it was kept. Try again in a few minutes.'],
    [409, { error: 'project_not_deletable', reason: 'has_money_history', message: 'server words' }, 'The draft was not deleted. A payment for it reached Stellar, so it is kept.'],
  ])('keeps the draft and says why when the delete is refused (%i %j)', async (status, body, words) => {
    mockApi({
      'GET /api/qr/projects/proj_1': { body: qrDraft() },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'DELETE /api/qr/projects/proj_1': { status, body },
    });
    rememberUnfinishedDraft({ id: 'proj_1', name: 'Volunteer Night', budget: '9' });
    openProject('proj_1');
    await userEvent.click(await screen.findByTestId('draft-delete'));
    await userEvent.click(screen.getByTestId('draft-delete-confirm'));
    expect(await screen.findByRole('alert')).toHaveTextContent(`The draft was not deleted. `);
    expect(screen.getByRole('alert')).toHaveTextContent(words);
    expect(screen.getByTestId('draft-unfinished')).toBeInTheDocument();
  });

  it('reloads the project as funded when the check before deleting recorded its deposit', async () => {
    const api = mockApi({
      'GET /api/qr/projects/proj_1': [{ body: qrDraft() }, { body: makeProjectResponse() }],
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'GET /api/qr/projects/proj_1/funding': { body: { funding: makeProjectResponse().funding } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
      'DELETE /api/qr/projects/proj_1': { status: 409, body: { error: 'project_not_deletable', reason: 'funded' } },
    });
    openProject('proj_1');
    await userEvent.click(await screen.findByTestId('draft-delete'));
    await userEvent.click(screen.getByTestId('draft-delete-confirm'));
    await waitFor(() => expect(screen.queryByTestId('draft-unfinished')).not.toBeInTheDocument());
    expect(await screen.findByTestId('funding-status')).toBeInTheDocument();
    expect(requestsOf(api).filter((r) => r.key === 'GET /api/qr/projects/proj_1').length).toBeGreaterThanOrEqual(2);
  });
});
