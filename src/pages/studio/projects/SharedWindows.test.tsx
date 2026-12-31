import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { ToastProvider } from '@/hooks/useToast';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { confirmedPayout, GUEST_A, HOST, makeFunding, makeProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { fakeBrowser } from '@/lib/sharedReader.fake';
import { openSharedReader } from '@/lib/sharedReader';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const ORGANIZER = ['GET /api/qr/projects/proj_1', 'GET /api/qr/projects/proj_1/funding', 'GET /api/outbox/projects/proj_1/payouts', 'GET /api/qr/projects/proj_1/claim-passes'];

/** A session token for `wallet` (only its subject and expiry are read in the browser). */
function sessionFor(wallet: string) {
  const part = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: wallet, exp: Math.floor(Date.now() / 1000) + 3600 })}.signature`;
}

/** A busy 100 x 3 XLM event: a guest's payout confirms every 4 s. */
function busyEvent() {
  const start = Date.now();
  const paid = () => Math.min(300, Math.floor((Date.now() - start) / 4_000) * 3);
  const funding = () => makeFunding({ required: 300, funded: 300, paid: paid() });
  const api = mockApi({
    [ORGANIZER[0]]: () => ({ body: makeProjectResponse({ status: 'ACTIVE', funding: funding() }) }),
    [ORGANIZER[1]]: () => ({ body: { funding: funding() } }),
    [ORGANIZER[2]]: () => ({ body: { payouts: Array.from({ length: paid() / 3 }, (_, i) => confirmedPayout({ id: `job_${i}`, codeId: `code_${i}` })) } }),
    [ORGANIZER[3]]: { body: { claimPasses: [] } },
  });
  return () => requestsOf(api).filter((r) => ORGANIZER.includes(r.key)).length;
}

const open = () => renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });

async function oneMinute() {
  for (let s = 0; s < 60; s++) await act(() => vi.advanceTimersByTimeAsync(1_000));
}

describe('windows of one browser share one reader (round 6, R1)', () => {
  afterEach(() => {
    cleanup();
    focusManager.setFocused(undefined);
    clearSessionToken();
    delete (navigator as { locks?: unknown }).locks;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('two windows on a busy event together cost about what one costs, and show the same reading', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const browser = fakeBrowser();
    vi.stubGlobal('BroadcastChannel', browser.BroadcastChannel);
    Object.defineProperty(navigator, 'locks', { configurable: true, value: browser.locks });
    setSessionToken(sessionFor(HOST));
    const reads = busyEvent();
    open();
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    open();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getAllByTestId('funding-status')).toHaveLength(2);
    const before = reads();
    await oneMinute();
    expect(reads() - before, 'organizer reads in one minute, two windows together').toBeLessThanOrEqual(14);
    // Both windows show the latest reading: the same Paid figure, matching each window's own payout rows.
    const paid = screen.getAllByTestId('studio-paid').map((el) => el.textContent);
    expect(paid[0]).toBe(paid[1]);
    const rows = screen.getAllByText('PAYOUTS').map((el) => el.closest('section')!.querySelectorAll('[data-testid="payout-row"][data-status="confirmed"]').length);
    expect(paid).toEqual(rows.map((n) => `${n * 3} XLM`));
    expect(screen.queryAllByTestId('money-stale')).toHaveLength(0);
  });

  it('without Web Locks (old browsers, this test environment by default), each window reads for itself and stays correct', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setSessionToken(sessionFor(HOST));
    const reads = busyEvent();
    open();
    await screen.findByTestId('funding-status');
    open();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    const before = reads();
    await oneMinute();
    expect(reads() - before).toBeGreaterThan(14);
    const paid = screen.getAllByTestId('studio-paid').map((el) => el.textContent);
    const rows = screen.getAllByText('PAYOUTS').map((el) => el.closest('section')!.querySelectorAll('[data-testid="payout-row"][data-status="confirmed"]').length);
    expect(paid).toEqual(rows.map((n) => `${n * 3} XLM`));
  });

  it('round 6, R1b (F5): shared messages carry no ticket code and no email, and each window still shows its own', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const browser = fakeBrowser();
    vi.stubGlobal('BroadcastChannel', browser.BroadcastChannel);
    Object.defineProperty(navigator, 'locks', { configurable: true, value: browser.locks });
    setSessionToken(sessionFor(HOST));
    const start = Date.now();
    const paid = () => Math.min(3, Math.floor((Date.now() - start) / 15_000) * 3);
    const funding = () => makeFunding({ required: 300, funded: 300, paid: paid(), reserved: 3 });
    const spot = { id: 'pass_1', email: 'saver@example.test', status: 'ISSUED', reservedAmount: '3', issuedAt: '2026-12-19T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z', redeemedAt: null, walletAddress: null };
    const project = () => {
      const body = makeProjectResponse({ status: 'ACTIVE', funding: funding() });
      (body.project.qrEvent.codes[1] as { assignedContact: string | null }).assignedContact = 'invitee@example.test';
      return { body: { ...body, claimPassStats: { issued: 1, redeemed: 0, expired: 0, total: 1, reservedAmount: 3 } } };
    };
    mockApi({
      [ORGANIZER[0]]: project,
      [ORGANIZER[1]]: () => ({ body: { funding: funding() } }),
      [ORGANIZER[2]]: () => ({ body: { payouts: Array.from({ length: paid() / 3 }, (_, i) => confirmedPayout({ id: `job_${i}`, codeId: `code_${i}` })) } }),
      [ORGANIZER[3]]: { body: { claimPasses: [spot] } },
    });
    open();
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    open();
    await oneMinute();
    expect(browser.posted.length, 'readings were shared').toBeGreaterThan(3);
    expect(browser.posted.some((m) => m.includes('"part":"project"')), 'the project was shared').toBe(true);
    for (const secret of ['TICKET1', 'TICKET2', 'saver@example.test', 'invitee@example.test']) {
      expect(browser.posted.filter((m) => m.includes(secret)), secret).toEqual([]);
    }
    // Both windows still show the codes, the invited address and the guest's email, from their own reads.
    for (const row of screen.getAllByTestId('saved-spot-row')) expect(row).toHaveTextContent('saver@example.test');
    expect(screen.getAllByTestId('saved-spot-row')).toHaveLength(2);
    const codes = screen.getAllByTestId('ticket-row').map((r) => r.getAttribute('data-code'));
    expect(codes.sort()).toEqual(['TICKET1', 'TICKET1', 'TICKET2', 'TICKET2']);
    expect(screen.getAllByText('invitee@example.test').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByTestId('studio-paid').map((el) => el.textContent)).toEqual(['3 XLM', '3 XLM']);
  });

  /** A window of this browser that holds the reading lock but never sends anything (a hung tab). */
  async function silentReader(browser: ReturnType<typeof fakeBrowser>) {
    const reader = openSharedReader({ wallet: HOST, projectId: 'proj_1' }, { onMessage: () => {}, onLeadChange: () => {} }, browser.env);
    reader.setCandidate(true);
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(reader.leading).toBe(true);
    return reader;
  }

  function sharedBrowser() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const browser = fakeBrowser();
    vi.stubGlobal('BroadcastChannel', browser.BroadcastChannel);
    Object.defineProperty(navigator, 'locks', { configurable: true, value: browser.locks });
    setSessionToken(sessionFor(HOST));
    return browser;
  }

  it('round 6, R1b (T1): a window whose reading window never answers reads for itself after 3 s', async () => {
    const browser = sharedBrowser();
    const reader = await silentReader(browser);
    const reads = busyEvent();
    open();
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(reads(), 'only the project, read on opening').toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(reads(), 'then the funding and the payouts, read by this window').toBeGreaterThanOrEqual(3);
    expect(screen.getByText('PAYOUTS').closest('section')!.querySelector('[data-testid="money-as-of"]')).not.toBeNull();
    reader.close();
  });

  it('round 6, R1b (F6): when the reading window goes quiet, this window reads for itself, so "reading them again" stays true', async () => {
    const browser = sharedBrowser();
    const reader = await silentReader(browser);
    const reads = busyEvent();
    open();
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    const afterFallback = reads();
    await oneMinute();
    expect(reads() - afterFallback, 'readings by this window while the reader says nothing').toBeGreaterThanOrEqual(6);
    const paid = screen.getByTestId('studio-paid').textContent;
    const rows = screen.getByText('PAYOUTS').closest('section')!.querySelectorAll('[data-testid="payout-row"][data-status="confirmed"]').length;
    expect(paid).toBe(`${rows * 3} XLM`);
    expect(screen.queryAllByTestId('money-stale')).toHaveLength(0);
    reader.close();
  });

  it('round 6, R1b (F6): a window that is not the reader retries its own refused Refresh when its note says it will', async () => {
    const browser = sharedBrowser();
    void browser;
    // Nothing is live (everything paid and confirmed), so the reading window has no reason to read again.
    const s = { refuse: false };
    const funding = makeFunding({ funded: 6, paid: 6 });
    const refused = { status: 429, body: 'Too many requests, please try again later.', headers: { 'Retry-After': '20' } };
    const answer = (reply: () => { body: unknown }) => () => (s.refuse ? refused : reply());
    const api = mockApi({
      [ORGANIZER[0]]: answer(() => ({ body: makeProjectResponse({ status: 'ACTIVE', funding }) })),
      [ORGANIZER[1]]: answer(() => ({ body: { funding } })),
      [ORGANIZER[2]]: answer(() => ({ body: { payouts: [confirmedPayout(), confirmedPayout({ id: 'job_2' })] } })),
      [ORGANIZER[3]]: answer(() => ({ body: { claimPasses: [] } })),
    });
    const reads = () => requestsOf(api).filter((r) => ORGANIZER.includes(r.key)).length;
    open();
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    open();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    s.refuse = true;
    const before = reads();
    // The second window's Refresh is refused.
    await act(async () => {
      screen.getAllByRole('button', { name: 'Refresh' })[1].click();
    });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    const second = () => screen.getAllByText('PAYOUTS')[1].closest('section')!;
    expect(second().querySelector('[data-testid="money-stale"]')?.textContent).toMatch(/try again at/);
    const afterRefusal = reads();
    expect(afterRefusal).toBeGreaterThan(before);
    await act(() => vi.advanceTimersByTimeAsync(18_000));
    expect(reads(), 'nothing before Retry-After').toBe(afterRefusal);
    s.refuse = false;
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(reads(), 'this window tried again, as its note said').toBeGreaterThan(afterRefusal);
    expect(second().querySelector('[data-testid="money-stale"]')).toBeNull();
  });

  it('round 6, R1b (T1): a window whose session moved to another wallet ignores what the windows of the first wallet share', async () => {
    const browser = sharedBrowser();
    void browser;
    const reads = busyEvent();
    open();
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    open();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    void reads;
    const paidOf = () => screen.getAllByTestId('studio-paid').map((el) => el.textContent);
    const [, followerBefore] = paidOf();
    // This browser's session now belongs to another wallet (signed in again elsewhere in this tab's memory).
    setSessionToken(sessionFor(GUEST_A));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    const [leaderNow, followerNow] = paidOf();
    expect(leaderNow, 'the reading window kept reading').not.toBe(followerBefore);
    expect(followerNow, 'the other window applied nothing shared for the first wallet').toBe(followerBefore);
  });

  it('round 6, R1b (F6): a saved spot this window has never seen makes it read the list itself, and retry that read as its note says', async () => {
    sharedBrowser();
    const s = { reserved: 0, spots: [] as unknown[], spotCalls: 0, refuseCall: -1 };
    const spot = { id: 'pass_9', email: 'late@example.test', status: 'ISSUED', reservedAmount: '3', issuedAt: '2026-12-19T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z', redeemedAt: null, walletAddress: null };
    const funding = () => makeFunding({ required: 300, funded: 300, reserved: s.reserved });
    const refused = { status: 429, body: 'Too many requests, please try again later.', headers: { 'Retry-After': '20' } };
    const api = mockApi({
      [ORGANIZER[0]]: () => ({ body: { ...makeProjectResponse({ status: 'ACTIVE', funding: funding() }), claimPassStats: { issued: s.spots.length, redeemed: 0, expired: 0, total: s.spots.length, reservedAmount: s.reserved } } }),
      [ORGANIZER[1]]: () => ({ body: { funding: funding() } }),
      [ORGANIZER[2]]: { body: { payouts: [] } },
      [ORGANIZER[3]]: () => (++s.spotCalls === s.refuseCall ? refused : { body: { claimPasses: s.spots } }),
    });
    open();
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    open();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    const spotsReads = () => requestsOf(api).filter((r) => r.key === ORGANIZER[3]).length;
    const before = spotsReads();
    // A guest saves a spot. The reader reads the list; the other window's own read of it is refused once.
    s.refuseCall = s.spotCalls + 2;
    s.reserved = 3;
    s.spots = [spot];
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(spotsReads() - before).toBe(2);
    const sections = () => screen.getAllByText('SAVED SPOTS').map((el) => el.closest('section')!);
    const marked = sections().map((sec) => sec.querySelector('[data-testid="money-stale"]')?.textContent ?? '');
    expect(marked.filter((t) => /try again at/.test(t)), 'the window that was refused says when it tries again').toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(spotsReads() - before, 'nothing before Retry-After, though the reader keeps sending readings').toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(spotsReads() - before, 'and it did').toBe(3);
    expect(screen.getAllByTestId('saved-spot-row').map((r) => r.textContent?.includes('late@example.test'))).toEqual([true, true]);
  });

  it('round 6, R1c (H2): the reading window freezes; the other window reads for itself within about 30 s, and its note stays true', async () => {
    const browser = sharedBrowser();
    const reads = busyEvent();
    open();
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    open();
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    void reads;
    // The first window keeps the reading lock but nothing it reads reaches the second (a debugger pause, a stopped tab).
    browser.mute();
    const second = () => screen.getAllByText('PAYOUTS')[1].closest('section')!;
    const notes: string[] = [];
    for (let s = 0; s < 60; s++) {
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      const note = second().querySelector('[data-testid="money-stale"]')?.textContent;
      if (note) notes.push(note);
    }
    // Whatever it said while it waited was about age only, and it did read again: its figures are current now.
    expect(notes.every((n) => /may be out of date\. NovaGift is reading them again\./.test(n))).toBe(true);
    expect(second().querySelector('[data-testid="money-stale"]')).toBeNull();
    const asOf = Number(second().querySelector('[data-testid="money-as-of"]')!.getAttribute('data-at'));
    expect(Date.now() - asOf, 'the second window read for itself in the last 10 s').toBeLessThan(11_000);
    const paid = screen.getAllByTestId('studio-paid')[1].textContent;
    const rows = second().querySelectorAll('[data-testid="payout-row"][data-status="confirmed"]').length;
    expect(paid).toBe(`${rows * 3} XLM`);
  });

  it('round 6, R1c (H2): the reading window cannot reach the server; the other window, which can, reads for itself', async () => {
    const browser = sharedBrowser();
    // A window of this browser holds the lock and reports, every 5 s, that it could not read (network failure).
    const offline = openSharedReader<Record<string, unknown>>({ wallet: HOST, projectId: 'proj_1' }, { onMessage: () => {}, onLeadChange: () => {} }, browser.env);
    offline.setCandidate(true);
    await act(() => vi.advanceTimersByTimeAsync(10));
    let n = 1_000;
    const failing = setInterval(() => {
      n += 1;
      offline.publish({ core: { stamp: { n, w: 'zz' }, age: 60_000, checkedAge: null, failure: { age: 0, retryIn: 20_000, rateLimited: false } }, spots: null, parts: [], seen: { totals: null, payouts: null, spots: null } });
    }, 5_000);
    try {
      const reads = busyEvent();
      open();
      await screen.findByTestId('funding-status');
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      const afterFirst = reads();
      for (let s = 0; s < 60; s++) await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(reads() - afterFirst, 'this window kept reading for itself').toBeGreaterThanOrEqual(6);
      expect(screen.queryAllByTestId('money-stale').map((el) => el.textContent), 'its own figures are current, so no note').toEqual([]);
      const paid = screen.getByTestId('studio-paid').textContent;
      const rows = document.querySelectorAll('[data-testid="payout-row"][data-status="confirmed"]').length;
      expect(paid).toBe(`${rows * 3} XLM`);
    } finally {
      clearInterval(failing);
      offline.close();
    }
  });

  it('round 6, R1c (N1): a hidden window reads nothing for a saved spot it has not seen, and catches up when shown', async () => {
    const browser = sharedBrowser();
    const reader = openSharedReader<Record<string, unknown>>({ wallet: HOST, projectId: 'proj_1' }, { onMessage: () => {}, onLeadChange: () => {} }, browser.env);
    reader.setCandidate(true);
    await act(() => vi.advanceTimersByTimeAsync(10));
    const funding = makeFunding({ required: 300, funded: 300, reserved: 3 });
    const spot = { id: 'pass_7', email: 'seen-later@example.test', status: 'ISSUED', reservedAmount: '3', issuedAt: '2026-12-19T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z', redeemedAt: null, walletAddress: null };
    const s = { spots: [] as unknown[] };
    const api = mockApi({
      [ORGANIZER[0]]: () => ({ body: makeProjectResponse({ status: 'ACTIVE', funding }) }),
      [ORGANIZER[1]]: () => ({ body: { funding } }),
      [ORGANIZER[2]]: { body: { payouts: [] } },
      [ORGANIZER[3]]: () => ({ body: { claimPasses: s.spots } }),
    });
    const spotsReads = () => requestsOf(api).filter((r) => r.key === ORGANIZER[3]).length;
    open();
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(4_000)); // its own first read: the reader never answered
    const before = spotsReads();
    act(() => focusManager.setFocused(false));
    // The reader shares a saved spot this window has never seen (its email is not shared).
    s.spots = [spot];
    const shared: Record<string, unknown> = { ...spot };
    delete shared.email;
    reader.publish({ core: null, spots: { stamp: { n: 900, w: 'zz' }, age: 0, checkedAge: 0, failure: null }, parts: [{ part: 'saved-spots', value: [shared], stamp: { n: 900, w: 'zz' } }], seen: { totals: null, payouts: null, spots: null } });
    for (let t = 0; t < 30; t++) await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(spotsReads() - before, 'nothing read while hidden').toBe(0);
    act(() => focusManager.setFocused(true));
    const section = () => screen.getByText('SAVED SPOTS').closest('section') as HTMLElement;
    expect(section().querySelector('[data-testid="money-stale"]')?.textContent ?? '', 'on return it says it is catching up').toMatch(/catching up/);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(spotsReads() - before, 'then it reads once').toBe(1);
    expect(screen.getByTestId('saved-spot-row')).toHaveTextContent('seen-later@example.test');
    expect(section().querySelector('[data-testid="money-stale"]')).toBeNull();
    reader.close();
  });

  it('round 6, R1c (N3): a fresh answer written in this window wins a tie with an older reading from another window', async () => {
    const browser = sharedBrowser();
    const reader = openSharedReader<Record<string, unknown>>({ wallet: HOST, projectId: 'proj_1' }, { onMessage: () => {}, onLeadChange: () => {} }, browser.env);
    reader.setCandidate(true);
    await act(() => vi.advanceTimersByTimeAsync(10));
    const [f0, f1, fresh] = [makeFunding({ funded: 6 }), makeFunding({ funded: 6, paid: 3 }), makeFunding({ required: 12, funded: 12, paid: 3 })];
    mockApi({
      [ORGANIZER[0]]: () => ({ body: makeProjectResponse({ status: 'ACTIVE', funding: f0 }) }),
      [ORGANIZER[1]]: () => ({ body: { funding: f0 } }),
      [ORGANIZER[2]]: { body: { payouts: [] } },
      [ORGANIZER[3]]: { body: { claimPasses: [] } },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <ToastProvider>
            <MemoryRouter initialEntries={['/studio/projects/proj_1']}>
              <Routes>
                <Route path="/studio/projects/:id" element={<ProjectDetails />} />
              </Routes>
            </MemoryRouter>
          </ToastProvider>
        </ThemeProvider>
      </QueryClientProvider>,
    );
    await screen.findByTestId('funding-status');
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    const message = (n: number, w: string, funding: unknown) => ({ core: { stamp: { n, w }, age: 0, checkedAge: null, failure: null }, spots: null, parts: [{ part: 'funding', value: funding, stamp: { n, w } }], seen: { totals: null, payouts: null, spots: null } });
    reader.publish(message(50, 'zz', f1));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByTestId('studio-paid')).toHaveTextContent('3 XLM');
    // A deposit answer arrives in this window (as Fund with wallet writes it), then an older reading from the reader.
    act(() => client.setQueryData(['funding', 'proj_1'], fresh));
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(screen.getByTestId('studio-funded')).toHaveTextContent('12 XLM');
    reader.publish(message(51, 'zzzzzzzzzzzzzzzz', f1));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByTestId('studio-funded'), "this window's own fresh answer is kept").toHaveTextContent('12 XLM');
    reader.close();
  });
});
