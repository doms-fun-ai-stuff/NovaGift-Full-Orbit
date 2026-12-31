import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, screen, within } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import { confirmedPayout, makeFunding, makeProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const PROJECT = 'GET /api/qr/projects/proj_1';
const FUNDING = 'GET /api/qr/projects/proj_1/funding';
const PAYOUTS = 'GET /api/outbox/projects/proj_1/payouts';
const SPOTS = 'GET /api/qr/projects/proj_1/claim-passes';
const ORGANIZER = [PROJECT, FUNDING, PAYOUTS, SPOTS];
/** What the API's organizer limit answers: HTTP 429, a plain-text body and Retry-After in seconds. */
const REFUSED = { status: 429, body: 'Too many requests, please try again later.', headers: { 'Retry-After': '20' } };
const TIME = /\d{1,2}:\d{2}:\d{2}(?:\s?(?:[AP]M|[ap]\.m\.))?/;

/**
 * A live 100 x 3 XLM event on a stand-in server: `paid` XLM confirmed, one payout row per 3 XLM. A route listed in
 * `refuse` answers 429; one listed in `hang` never answers.
 */
function liveEvent() {
  const server = { paid: 0, paidNow: null as null | (() => number), refuse: new Set<string>(), hang: new Set<string>() };
  const paid = () => (server.paidNow ? server.paidNow() : server.paid);
  const funding = () => makeFunding({ required: 300, funded: 300, paid: paid() });
  const payouts = () => Array.from({ length: paid() / 3 }, (_, i) => confirmedPayout({ id: `job_${i}`, codeId: `code_${i}` }));
  const answer = (key: string, reply: () => { body: unknown }) => () => (server.refuse.has(key) ? REFUSED : reply());
  const api = mockApi({
    [PROJECT]: answer(PROJECT, () => ({ body: makeProjectResponse({ status: 'ACTIVE', funding: funding() }) })),
    [FUNDING]: answer(FUNDING, () => ({ body: { funding: funding() } })),
    [PAYOUTS]: answer(PAYOUTS, () => ({ body: { payouts: payouts() } })),
    [SPOTS]: answer(SPOTS, () => ({ body: { claimPasses: [] } })),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${new URL(String(input), 'http://localhost').pathname}`;
      return server.hang.has(key) ? new Promise<Response>(() => {}) : api(input, init);
    }),
  );
  const reads = () => requestsOf(api).filter((r) => ORGANIZER.includes(r.key)).length;
  const readsOf = (key: string) => requestsOf(api).filter((r) => r.key === key).length;
  return { server, reads, readsOf };
}

async function openLiveEvent() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const event = liveEvent();
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
  await screen.findByTestId('funding-status');
  await act(() => vi.advanceTimersByTimeAsync(500));
  return event;
}

/** Moves the clock in half-second steps until `done` holds (or `maxMs` passes); returns the time it held. */
async function advanceUntil(done: () => boolean, maxMs: number): Promise<number> {
  for (let waited = 0; waited < maxMs && !done(); waited += 500) await act(() => vi.advanceTimersByTimeAsync(500));
  return Date.now();
}

const counters = () => screen.getByTestId('studio-funded').closest('section') as HTMLElement;
const payoutsSection = () => screen.getByText('PAYOUTS').closest('section') as HTMLElement;
const confirmedRows = () => screen.queryAllByTestId('payout-row').filter((row) => row.getAttribute('data-status') === 'confirmed').length;

describe('Studio money figures never look current while they are not (round 6, R1)', () => {
  afterEach(() => {
    cleanup();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a refused read is said beside the figures, with the time of the last good reading and when NovaGift reads again, and nothing is asked again before Retry-After', async () => {
    const { server, reads } = await openLiveEvent();
    expect(within(counters()).queryByTestId('money-stale')).toBeNull();
    const lastGood = within(counters()).queryByTestId('money-as-of')?.textContent ?? 'no time shown';
    // A payout confirms, and from now on the API refuses every organizer read.
    server.paid = 3;
    for (const key of ORGANIZER) server.refuse.add(key);
    const before = reads();
    await advanceUntil(() => reads() > before, 15_000);
    await act(() => vi.advanceTimersByTimeAsync(500));
    const afterRefusal = reads();

    const stale = within(counters()).queryByTestId('money-stale');
    expect(stale, 'the counters say they may be out of date').not.toBeNull();
    expect(stale).toHaveTextContent(/too many requests/);
    expect(stale).toHaveTextContent(new RegExp(`try again at ${TIME.source}`));
    expect(within(payoutsSection()).queryByTestId('money-stale'), 'so does the payouts list').not.toBeNull();
    expect(lastGood).toMatch(TIME);
    expect(stale).toHaveTextContent(lastGood.replace('Figures as of ', ''));
    // The last good figures stay, marked; nothing new is invented.
    expect(screen.getByTestId('studio-paid')).toHaveTextContent('0 XLM');

    // Retry-After says 20 s: nothing is asked before then, however long the page stays open.
    await act(() => vi.advanceTimersByTimeAsync(18_500));
    expect(reads(), 'no read before Retry-After').toBe(afterRefusal);
    server.refuse.clear();
    await advanceUntil(() => reads() > afterRefusal, 3_000);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(reads()).toBeGreaterThan(afterRefusal);
    expect(within(counters()).queryByTestId('money-stale')).toBeNull();
    expect(screen.getByTestId('studio-paid')).toHaveTextContent('3 XLM');
    expect(confirmedRows()).toBe(1);
  });

  it('saved spots that did not change are not marked out of date while the totals are read again and again', async () => {
    const { reads } = await openLiveEvent();
    const before = reads();
    for (let s = 0; s < 40; s++) await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(reads()).toBeGreaterThan(before);
    const marked = screen.queryAllByTestId('money-stale').map((el) => el.closest('section')?.textContent?.slice(0, 12));
    expect(marked, 'no section is marked out of date').toEqual([]);
  });

  it('figures that stop arriving are marked as possibly out of date, with the time of the last good reading', async () => {
    const { server } = await openLiveEvent();
    for (const key of ORGANIZER) server.hang.add(key);
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    const stale = within(counters()).queryByTestId('money-stale');
    expect(stale, 'figures 40 s old are not shown as current').not.toBeNull();
    expect(stale).toHaveTextContent(new RegExp(`These figures are from ${TIME.source} and may be out of date`));
  });

  it('the Paid counter and the payouts list never show readings from different moments without saying so', async () => {
    const { server, reads } = await openLiveEvent();
    // The funding read would succeed with a newly confirmed payout, but the payouts read is refused.
    server.paid = 3;
    server.refuse.add(PAYOUTS);
    const before = reads();
    await advanceUntil(() => reads() > before, 15_000);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    const paidShown = screen.getByTestId('studio-paid').textContent;
    const marked = within(counters()).queryByTestId('money-stale') !== null;
    expect({ paidShown, rows: confirmedRows(), marked }).toEqual({ paidShown: `${confirmedRows() * 3} XLM`, rows: confirmedRows(), marked: true });
  });

  it('a refused first load waits as the server says and then loads, instead of ending on an error', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { server, reads } = liveEvent();
    server.refuse.add(PROJECT);
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await advanceUntil(() => reads() > 0, 2_000);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(reads(), 'the refused project read is not repeated before Retry-After').toBe(1);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByText(/too many requests/)).toHaveTextContent(new RegExp(`try again at ${TIME.source}`));
    server.refuse.clear();
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(await screen.findByTestId('funding-status')).toBeInTheDocument();
  });
});

describe('Studio reads its money figures far less often (round 6, R1)', () => {
  afterEach(() => {
    cleanup();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a busy event: one window needs well under half of the 47 organizer reads a minute it needed on 7fd0186', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const start = Date.now();
    const { server, reads } = liveEvent();
    // A guest's payout confirms every 4 s, so the totals have moved at every reading.
    server.paidNow = () => Math.min(300, Math.floor((Date.now() - start) / 4_000) * 3);
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    const before = reads();
    for (let s = 0; s < 60; s++) await act(() => vi.advanceTimersByTimeAsync(1_000));
    const perMinute = reads() - before;
    expect(perMinute, 'organizer reads in one minute').toBeLessThanOrEqual(18);
    // Fewer reads, still one reading: the Paid counter matches the payouts list beside it, and is recent.
    expect(screen.getByTestId('studio-paid')).toHaveTextContent(`${confirmedRows() * 3} XLM`);
    expect(confirmedRows()).toBeGreaterThan(0);
    expect(within(counters()).queryByTestId('money-stale')).toBeNull();
  });

  it('a refused read is not retried by React Query either: one refused request, then nothing until Retry-After', async () => {
    const { server, reads } = await openLiveEvent();
    for (const key of ORGANIZER) server.refuse.add(key);
    const before = reads();
    await advanceUntil(() => reads() > before, 15_000);
    await act(() => vi.advanceTimersByTimeAsync(500));
    const refused = reads() - before;
    // One reading is at most the counters and the payouts list, asked together.
    expect(refused).toBeLessThanOrEqual(2);
    await act(() => vi.advanceTimersByTimeAsync(19_000));
    expect(reads() - before).toBe(refused);
  });

  // Round 6, R1b and R1c: every reading is the project (which carries the funding totals and the event's status) and
  // the payouts list, so neither is ever shown with another reading's time, and an End made elsewhere shows.
  it('a quiet event (nothing moving, nothing on its way) reads the project and the payouts list, never the saved spots', async () => {
    const { reads, readsOf } = await openLiveEvent();
    const before = reads();
    const [projectBefore, payoutsBefore, spotsBefore] = [readsOf(PROJECT), readsOf(PAYOUTS), readsOf(SPOTS)];
    for (let s = 0; s < 60; s++) await act(() => vi.advanceTimersByTimeAsync(1_000));
    const readings = readsOf(PAYOUTS) - payoutsBefore;
    expect(readsOf(PROJECT) - projectBefore).toBe(readings);
    expect(readsOf(SPOTS) - spotsBefore).toBe(0);
    expect(reads() - before).toBe(2 * readings);
    expect(reads() - before).toBeLessThanOrEqual(12);
  });
});
