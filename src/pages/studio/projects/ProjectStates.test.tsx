import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, screen } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import { makeFunding, makeProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: false }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const PROJECT = 'GET /api/qr/projects/proj_1';
const open = () => renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });

describe('the project page for a missing, foreign or changing project', () => {
  afterEach(() => {
    cleanup();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('says Project not found for a 404, with a way back and no retry loop (bug bash M3)', async () => {
    const api = mockApi({ [PROJECT]: { status: 404, body: { error: 'project_not_found', message: 'Not found' } } });
    open();
    const notFound = await screen.findByTestId('project-not-found');
    expect(notFound).toHaveTextContent('Project not found');
    expect(screen.getByRole('link', { name: 'Back to Projects' })).toHaveAttribute('href', '/studio/projects');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByText(/Session expired/)).toBeNull();
    expect(requestsOf(api).filter((r) => r.key === PROJECT)).toHaveLength(1); // not retried
  });

  it("says You do not have access for someone else's project (403), never Session expired", async () => {
    mockApi({ [PROJECT]: { status: 403, body: { error: 'forbidden', message: 'Forbidden' } } });
    open();
    expect(await screen.findByTestId('project-forbidden')).toHaveTextContent('You do not have access to this project');
    expect(screen.queryByText(/Session expired/)).toBeNull();
  });

  it('shows an active event past its end time as closed for new claims, and what End does then (bug bash m7)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2037-01-02T12:00:00Z')); // the fixture event ends 2036-12-31
    const funding = makeFunding({ funded: 6 });
    mockApi({
      [PROJECT]: { body: makeProjectResponse({ status: 'ACTIVE', funding }) },
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
    });
    open();
    const state = await screen.findByTestId('event-window-state');
    expect(state).toHaveAttribute('data-state', 'closed');
    expect(state).toHaveTextContent("Closed for new claims: the event's end time");
    expect(screen.getByTestId('end-event-effect')).toHaveTextContent('Claims already closed at the event');
  });

  it('past its end time: the header, the window card and the tickets all read closed, in the viewer\'s zone (Docker review 3, 6)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2037-01-02T12:00:00Z')); // the fixture event ends 2036-12-31
    const funding = makeFunding({ funded: 6 });
    mockApi({
      [PROJECT]: { body: makeProjectResponse({ status: 'ACTIVE', funding }) },
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
    });
    open();
    expect(await screen.findByTestId('event-window-badge')).toHaveTextContent('Closed for new claims');
    expect(screen.getByText(/QR Event Project • XLM • CLOSED FOR NEW CLAIMS/)).toBeInTheDocument();
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    expect(screen.getByTestId('event-window-message')).toHaveTextContent(`(${zone})`);
    expect(screen.getByTestId('event-window-message').textContent).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    const rows = screen.getAllByTestId('ticket-row');
    expect(rows.find((r) => r.dataset.code === 'TICKET2')).toHaveAttribute('data-status', 'closed'); // unclaimed
    expect(rows.find((r) => r.dataset.code === 'TICKET1')).toHaveAttribute('data-status', 'used');
  });

  it.each([
    ['AFTER_EVENT', 'After the event only'],
    ['DURING_EVENT_AND_AFTER', 'During the event and after'],
  ])('the window card says when saved spots can be collected (%s), beside the time tickets are open', async (redemptionMode, words) => {
    const funding = makeFunding({ funded: 6 });
    const answer = makeProjectResponse({ status: 'ACTIVE', funding });
    mockApi({
      [PROJECT]: { body: { ...answer, project: { ...answer.project, qrEvent: { ...answer.project.qrEvent, redemptionMode } } } },
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
    });
    open();
    expect(await screen.findByTestId('event-window-message')).toHaveTextContent('Open for claims');
    expect(screen.getByText('Saved spots can be collected').nextElementSibling).toHaveTextContent(words);
    expect(screen.queryByText('Redemption Mode')).toBeNull();
  });

  it('an event that is not open yet shows no progress percentages (Docker review: "Pending 100% (2)" on a draft)', async () => {
    mockApi({
      [PROJECT]: { body: makeProjectResponse({ status: 'DRAFT', funding: makeFunding() }) },
      'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding() } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
    });
    open();
    expect(await screen.findByTestId('progress-not-open')).toHaveTextContent('Progress appears once the event is active');
    expect(screen.queryByText(/Pending/)).toBeNull();
  });

  it('an ended event reads Ended everywhere, and offers no invites or new tickets (Docker review 2, 3, 6)', async () => {
    const funding = makeFunding({ funded: 6, paid: 3, refunded: 3 });
    mockApi({
      // The server's own window still says active (times only): the page follows the host's End.
      [PROJECT]: { body: { ...makeProjectResponse({ status: 'ENDED', funding }), windowStatus: { status: 'active', message: 'Event active until 2036-12-31T00:00:00.000Z' } } },
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
    });
    open();
    expect(await screen.findByTestId('event-window-badge')).toHaveTextContent('Ended');
    expect(screen.getByTestId('event-window-message')).toHaveTextContent('The host ended this event.');
    expect(screen.queryByText(/Event active until/)).toBeNull();
    expect(screen.getByText(/QR Event Project • XLM • ENDED/)).toBeInTheDocument();
    expect(screen.getAllByTestId('ticket-row').find((r) => r.dataset.code === 'TICKET2')).toHaveAttribute('data-status', 'closed');
    expect(screen.queryByTestId('invite-send')).toBeNull();
    expect(screen.queryByTestId('invite-email-input')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Generate More' })).toBeNull();
    expect(screen.getByTestId('invites-closed')).toHaveTextContent('no more tickets can be generated or emailed');
  });

  it('looks again when the tab regains focus, so a second tab sees an End made elsewhere (bug bash m7)', async () => {
    const funding = makeFunding({ funded: 6 });
    const api = mockApi({
      [PROJECT]: [{ body: makeProjectResponse({ status: 'ACTIVE', funding }) }, { body: makeProjectResponse({ status: 'ENDED', funding }) }],
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
    });
    open();
    await screen.findByTestId('end-event');
    act(() => focusManager.setFocused(false));
    vi.setSystemTime(Date.now() + 11_000); // what was read in the last ten seconds is not asked again (queryDefaults)
    act(() => focusManager.setFocused(true));
    expect(await screen.findByText(/Event ended: new claims are closed/)).toBeInTheDocument();
    expect(requestsOf(api).filter((r) => r.key === PROJECT).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByTestId('end-event')).toBeNull();
  });
});
