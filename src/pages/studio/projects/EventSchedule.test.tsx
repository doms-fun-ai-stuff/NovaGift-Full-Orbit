import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import { HOST, makeProjectResponse, mockApi } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const openEvent = async (event: Record<string, unknown>) => {
  const response = makeProjectResponse({ status: 'ACTIVE' });
  Object.assign(response.project.qrEvent, event);
  mockApi({
    'GET /api/qr/projects/proj_1': { body: response },
    'GET /api/qr/projects/proj_1/funding': { body: { funding: response.funding } },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
    [`GET /accounts/${HOST}`]: { body: {} },
  });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
  return (await screen.findByText('EVENT SCHEDULE')).parentElement!;
};

describe('the event schedule in words and hours a host knows', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("an event of one evening: the hours beside the dates, in the host's own zone, with the zone named", async () => {
    vi.stubEnv('TZ', 'America/Toronto');
    // 27 December in Toronto, already the 28th in UTC: the date must be the host's as well.
    const card = await openEvent({ startAt: '2026-12-28T00:30:00.000Z', endAt: '2026-12-28T03:00:00.000Z' });
    expect(card).toHaveTextContent('Starts: Dec 27, 2026, 19:30 (America/Toronto)');
    expect(card).toHaveTextContent('Ends: Dec 27, 2026, 22:00 (America/Toronto)');
  });

  it.each([
    ['POOL', 'First come, first served'],
    ['CHECKIN', 'Check-in'],
    ['ASSIGNED', 'Assigned tickets'],
  ])('%s is called %s', async (eventType, words) => {
    const card = await openEvent({ eventType });
    expect(card).toHaveTextContent(`Event Type: ${words}`);
    expect(card).not.toHaveTextContent(eventType);
  });
});

// Walk 1.4 and 4.3: the wizard's figure (6) stood above "Budget 4 XLM" of the funding card, and as "6 XLM XLM".
describe('the budget of an event on its own page', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('is what the gifts cost, once, with the gifts beside it', async () => {
    const schedule = await openEvent({ poolSize: 1500, amountAtomic: '20000000' });
    const card = screen.getByTestId('event-budget').parentElement!;
    expect(card.textContent).toBe(`BUDGET${(3000).toLocaleString()} XLM${(1500).toLocaleString()} gifts of 2 XLM`);
    expect(schedule).toBeInTheDocument();
  });
});
