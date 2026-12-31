import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager } from '@tanstack/react-query';
import type { Funding, Payout } from '@/api/funding.api';
import { confirmedPayout, makeFunding, makePayout, makeProjectResponse, mockApi, requestsOf, GUEST_A } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import { decodeQrDataUrl } from '@/test/qrDecode';
import ProjectDetails from './ProjectDetails';

// The CSV is captured instead of downloaded (jsdom cannot save a file).
const csvDownloads = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/csvExport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/csvExport')>()),
  downloadCsv: (_fileName: string, csv: string) => csvDownloads.push(csv),
}));

// The test setup's canvas draws nothing: without one a ticket picture is its QR code alone, which these tests read back.
beforeEach(() => void vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null));

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

/**
 * Renders the event page and returns a counter of its money readings. Since round 6 (R1b, R1c) every reading includes
 * the payouts list, and timer readings take the funding figures from the project, so the payouts list counts them.
 */
async function openEvent({ status = 'ACTIVE', funding, payouts }: { status?: string; funding: Funding; payouts: Payout[] }) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const api = mockApi({
    'GET /api/qr/projects/proj_1': { body: makeProjectResponse({ status, funding }) },
    'GET /api/qr/projects/proj_1/funding': { body: { funding } },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts } },
  });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
  await screen.findByTestId('funding-status');
  await act(() => vi.advanceTimersByTimeAsync(100));
  const count = (key: string) => requestsOf(api).filter((r) => r.key === key).length;
  return Object.assign(() => count('GET /api/outbox/projects/proj_1/payouts'), { funding: () => count('GET /api/qr/projects/proj_1/funding') });
}

/** After a refund the server measures the shortfall against deposits minus refunds, so an amount is "due" again. */
function afterRefund(over: { required: number; funded: number; paid: number; refunded: number }): Funding {
  const base = makeFunding(over);
  const due = String(over.refunded * 10_000_000);
  return { ...base, shortfallAtomic: due, isFullyFunded: false, deposit: base.deposit && { ...base.deposit, amountDueAtomic: due } };
}

const allPaid = { funding: makeFunding({ funded: 6, paid: 6 }), payouts: [confirmedPayout(), confirmedPayout({ id: 'job_2' })] };

describe('ProjectDetails after the event ended', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('offers no funding once the money was taken back, and shows what was funded, paid and refunded', async () => {
    await openEvent({
      status: 'ENDED',
      funding: afterRefund({ required: 6, funded: 6, paid: 3, refunded: 3 }),
      payouts: [confirmedPayout(), confirmedPayout({ id: 'job_refund', kind: 'REFUND', amountAtomic: '30000000' })],
    });
    expect(screen.getByTestId('funding-status')).toHaveTextContent('Funding closed');
    expect(screen.getByTestId('funding-closed')).toHaveTextContent('This event has ended, so it takes no more funding.');
    expect(screen.getByTestId('funding-settled')).toHaveTextContent(/Funded6 XLM.*Paid to guests3 XLM.*Refunds requested3 XLM/);
    expect(screen.getByTestId('funding-settled')).not.toHaveTextContent(/Refunded to you/);
    for (const id of ['fund-with-wallet', 'funding-amount-due', 'funding-destination', 'funding-memo']) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
    // Review round 4 (A1): a missing payment can still be looked for, which asks no wallet and pays nothing.
    expect(screen.getByTestId('deposit-scan')).toHaveTextContent('Look for a missing payment');
    // Review 6: that look reaches only the recent payments, so the hash of one that was made can be given here too.
    expect(screen.getByTestId('deposit-hash-input')).toBeInTheDocument();
  });
});

describe('ProjectDetails: a refund that failed for good (round 4, C4a)', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is never described as returned or being returned', async () => {
    const failedRefund = makePayout({ id: 'job_refund', kind: 'REFUND', status: 'failed', amountAtomic: '30000000', txHash: null });
    await openEvent({
      status: 'ENDED',
      funding: afterRefund({ required: 6, funded: 6, paid: 3, refunded: 3 }),
      payouts: [confirmedPayout(), failedRefund],
    });
    expect(screen.getByTestId('refund-status')).toHaveAttribute('data-status', 'failed');
    const settled = screen.getByTestId('funding-settled');
    expect(settled).toHaveTextContent(/Refunds requested3 XLM/);
    expect(settled).not.toHaveTextContent(/returned/i);
    const counter = screen.getByTestId('studio-refunded').parentElement!;
    expect(counter).toHaveTextContent('Refunds requested');
    expect(counter).not.toHaveTextContent(/returned|on its way/i);
  });
});

describe('ProjectDetails live updates', () => {
  afterEach(() => {
    cleanup(); // unmount first, so restoring focus cannot trigger a refetch
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // Round 6, R1: every 10 s (it was 5 s), so one window stays well inside the organizer budget.
  it('polls every 10 s while funds are available', async () => {
    const lookups = await openEvent({ funding: makeFunding({ funded: 6 }), payouts: [] });
    const before = lookups();
    await act(() => vi.advanceTimersByTimeAsync(21_000));
    expect(lookups() - before).toBeGreaterThanOrEqual(2);
  });

  it('keeps polling while a payout is still on its way', async () => {
    const lookups = await openEvent({ funding: makeFunding({ funded: 6, paid: 3 }), payouts: [makePayout()] });
    const before = lookups();
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(lookups()).toBeGreaterThan(before);
  });

  // Round 6, R1c: an event that is not ended can still be ended, funded or refunded from another device, so its page
  // keeps reading, at a slower pace, instead of stopping.
  it('slows to every 30 s once nothing is reserved or available and every payout is settled', async () => {
    const lookups = await openEvent(allPaid);
    const before = lookups();
    await act(() => vi.advanceTimersByTimeAsync(25_000));
    expect(lookups()).toBe(before);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(lookups()).toBe(before + 1);
  });

  it('does not poll an ended event once every payout and refund has settled', async () => {
    const refund = confirmedPayout({ id: 'job_r', kind: 'REFUND', codeId: null });
    const lookups = await openEvent({ status: 'ENDED', funding: makeFunding({ funded: 6, paid: 3, refunded: 3 }), payouts: [refund, confirmedPayout()] });
    const before = lookups();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(lookups()).toBe(before);
  });

  // The refund is in the figures and not in the list: the list is behind, so the refund has not settled for this page.
  it('keeps polling an ended event while the list does not have the refund its figures count', async () => {
    const lookups = await openEvent({ status: 'ENDED', funding: makeFunding({ funded: 6, paid: 3, refunded: 3 }), payouts: [confirmedPayout()] });
    const before = lookups();
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(lookups()).toBeGreaterThan(before);
  });

  it('keeps polling an ended event while its refund is still on its way (bug bash m2)', async () => {
    const refund = makePayout({ id: 'job_r', kind: 'REFUND', codeId: null });
    const lookups = await openEvent({ status: 'ENDED', funding: makeFunding({ funded: 6, paid: 3, refunded: 3 }), payouts: [confirmedPayout(), refund] });
    const before = lookups();
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(lookups()).toBeGreaterThan(before);
  });

  it('pauses while the tab is hidden', async () => {
    const lookups = await openEvent({ funding: makeFunding({ funded: 6 }), payouts: [] });
    act(() => focusManager.setFocused(false));
    const before = lookups();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(lookups()).toBe(before);
  });

  it('fetches funding and payouts again on a manual refresh', async () => {
    const lookups = await openEvent(allPaid);
    const fundingReads = () => document.querySelectorAll('[data-testid="studio-funded"]').length && lookups.funding();
    const before = [lookups(), fundingReads()];
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: 'Refresh' }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect([lookups(), fundingReads()]).toEqual([before[0] + 1, before[1] + 1]);
  });
});

describe('ProjectDetails saved spots', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const SPOTS = 'GET /api/qr/projects/proj_1/claim-passes';
  const spot = { id: 'pass_1', email: 'b@example.test', status: 'ISSUED', reservedAmount: '3', issuedAt: '2026-12-19T00:00:00Z', expiresAt: '2026-12-31T00:00:00Z', redeemedAt: null, walletAddress: null };

  /** The event page where a guest saves a spot after it was opened: funding first shows nothing reserved, then 3 XLM. */
  async function openWithSavedSpot(funding: Funding[]) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi({
      // As the server answers: the project carries the same funding, and its saved-spot counts follow the list.
      'GET /api/qr/projects/proj_1': funding.map((f) => {
        const held = f.reservedAtomic === '0' ? 0 : 1;
        return { body: { ...makeProjectResponse({ status: 'ACTIVE', funding: f }), claimPassStats: { issued: held, redeemed: 0, expired: 0, total: held, reservedAmount: 3 * held } } };
      }),
      'GET /api/qr/projects/proj_1/funding': funding.map((f) => ({ body: { funding: f } })),
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      [SPOTS]: [{ body: { claimPasses: [] } }, { body: { claimPasses: [spot] } }],
    });
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    await screen.findByText('No one has saved a spot yet.');
    return () => requestsOf(api).filter((r) => r.key === SPOTS).length;
  }

  it('the Refresh button reloads the saved-spots table too', async () => {
    const lookups = await openWithSavedSpot([makeFunding({ funded: 6 })]);
    const before = lookups();
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: 'Refresh' }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(lookups()).toBe(before + 1);
    expect(await screen.findByTestId('saved-spot-row')).toHaveTextContent('b@example.test');
  });

  it('round 4, C1b: Release spot reloads both the funding figures and the saved-spots list', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const waiting = { ...spot, expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString() };
    const released = { ...waiting, status: 'EXPIRED' };
    const api = mockApi({
      'GET /api/qr/projects/proj_1': { body: makeProjectResponse({ status: 'ACTIVE', funding: makeFunding({ funded: 6, reserved: 3 }) }) },
      'GET /api/qr/projects/proj_1/funding': [{ body: { funding: makeFunding({ funded: 6, reserved: 3 }) } }, { body: { funding: makeFunding({ funded: 6 }) } }],
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      [SPOTS]: [{ body: { claimPasses: [waiting] } }, { body: { claimPasses: [released] } }],
      'POST /api/qr/projects/proj_1/claim-passes/pass_1/revoke': { body: { success: true, message: 'Claim Pass revoked successfully' } },
    });
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await screen.findByTestId('saved-spot-release'));
    const count = (key: string) => requestsOf(api).filter((r) => r.key === key).length;
    const fundingBefore = count('GET /api/qr/projects/proj_1/funding');
    const spotsBefore = count(SPOTS);
    await user.click(screen.getByTestId('saved-spot-release-confirm'));
    await waitFor(() => expect(screen.getByTestId('saved-spot-row')).toHaveAttribute('data-status', 'expired'));
    expect(count('POST /api/qr/projects/proj_1/claim-passes/pass_1/revoke')).toBe(1);
    expect(count('GET /api/qr/projects/proj_1/funding')).toBeGreaterThan(fundingBefore);
    expect(count(SPOTS)).toBeGreaterThan(spotsBefore);
    await waitFor(() => expect(screen.getByTestId('studio-reserved')).toHaveTextContent('0 XLM'));
    expect(screen.queryByTestId('saved-spot-release')).not.toBeInTheDocument();
  });

  it('review follow-up: a refused release (the guest claimed meanwhile) closes the confirmation, keeps the message and reloads the list and the figures', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const waiting = { ...spot, expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString() };
    const claimed = { ...waiting, status: 'REDEEMED', redeemedAt: new Date().toISOString(), walletAddress: GUEST_A };
    const api = mockApi({
      'GET /api/qr/projects/proj_1': { body: makeProjectResponse({ status: 'ACTIVE', funding: makeFunding({ funded: 6, reserved: 3 }) }) },
      'GET /api/qr/projects/proj_1/funding': [{ body: { funding: makeFunding({ funded: 6, reserved: 3 }) } }, { body: { funding: makeFunding({ funded: 6, paid: 3 }) } }],
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      [SPOTS]: [{ body: { claimPasses: [waiting] } }, { body: { claimPasses: [claimed] } }],
      'POST /api/qr/projects/proj_1/claim-passes/pass_1/revoke': { status: 400, body: { error: 'pass_redeemed', message: 'Cannot revoke a redeemed pass' } },
    });
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(await screen.findByTestId('saved-spot-release'));
    const count = (key: string) => requestsOf(api).filter((r) => r.key === key).length;
    const fundingBefore = count('GET /api/qr/projects/proj_1/funding');
    const spotsBefore = count(SPOTS);
    await user.click(screen.getByTestId('saved-spot-release-confirm'));
    const message = 'The guest has already claimed this spot, so it can no longer be released.';
    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('saved-spot-row')).toHaveAttribute('data-status', 'redeemed'));
    expect(screen.getByTestId('saved-spot-row')).toHaveTextContent('Claimed');
    expect(screen.queryByTestId('saved-spot-release-confirm')).not.toBeInTheDocument();
    expect(screen.queryByTestId('saved-spot-release')).not.toBeInTheDocument();
    expect(count('GET /api/qr/projects/proj_1/funding')).toBeGreaterThan(fundingBefore);
    expect(count(SPOTS)).toBeGreaterThan(spotsBefore);
    await waitFor(() => expect(screen.getByTestId('studio-paid')).toHaveTextContent('3 XLM'));
    expect(screen.getByText(message)).toBeInTheDocument(); // the true message stays after the reload
  });

  it('when the money totals change (3 XLM newly reserved), the table is fetched again and shows the saved spot', async () => {
    const lookups = await openWithSavedSpot([makeFunding({ funded: 6 }), makeFunding({ funded: 6, reserved: 3 })]);
    const before = lookups();
    await act(() => vi.advanceTimersByTimeAsync(11_000)); // one funding poll (every 10 s since round 6)
    expect(lookups()).toBeGreaterThan(before);
    expect(await screen.findByTestId('saved-spot-row')).toHaveTextContent('Waiting for claim');
  });
});

describe('ProjectDetails: a ticket emailed a moment ago is never handed out in bulk', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    csvDownloads.length = 0;
  });

  /**
   * The event page with three tickets (one used, two free). After the host emails TICKET2, the page's next
   * reads of the tickets are held back until release(): the export must not use the list shown before the email.
   */
  async function openAndInvite() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const funding = makeFunding({ funded: 9, required: 9 });
    const before = makeProjectResponse({ status: 'ACTIVE', funding });
    before.project.qrEvent.codes.push({ id: 'code_3', code: 'TICKET3', status: 'ACTIVE', claimTxHash: null, assignedContact: null });
    const after = JSON.parse(JSON.stringify(before));
    after.project.qrEvent.codes[1].assignedContact = 'guest@example.test';
    const api = mockApi({
      'GET /api/qr/projects/proj_1': [{ body: before }, { body: after }],
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'POST /api/qr/events/evt_1/invites': { body: { invited: true } },
      // The server hands out (and records as exported) only the ticket that is still free.
      'POST /api/qr/events/evt_1/handouts': { body: { codes: [{ id: 'code_3', code: 'TICKET3', exportedAt: '2026-12-20T10:00:00.000Z' }] } },
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let projectReads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input), 'http://localhost').pathname;
        if (path === '/api/qr/projects/proj_1' && (init?.method ?? 'GET') === 'GET' && ++projectReads > 1) await held;
        return api(input, init);
      }),
    );
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.type(await screen.findByTestId('invite-email-input'), 'guest@example.test');
    await user.click(screen.getByTestId('invite-send'));
    await screen.findByText('Invitation for ticket TICKET2 sent to guest@example.test.');
    return { user, release };
  }

  it('the emailed ticket leaves the shareable set at once, and Export CSV waits for the current tickets', async () => {
    const { user, release } = await openAndInvite();
    // Before the page has read the tickets again, the emailed ticket is already marked and no longer offered.
    const row = screen.getAllByTestId('ticket-row').find((r) => r.getAttribute('data-code') === 'TICKET2')!;
    expect(row).toHaveTextContent('guest@example.test');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['TICKET3']);
    // Export without waiting for that read.
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(csvDownloads).toHaveLength(0); // it waits for the current tickets
    release();
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(csvDownloads).toHaveLength(1);
    expect(csvDownloads[0]).toContain('TICKET3');
    expect(csvDownloads[0]).not.toContain('TICKET2');
  });

  it('Download all, pressed right after the invite, gives only the ticket that is still free', async () => {
    const hrefs: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      if (this.href.startsWith('data:image/png')) hrefs.push(this.href);
    });
    try {
      const { user, release } = await openAndInvite();
      await user.click(screen.getByTestId('qr-download-all'));
      release();
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(hrefs.map((h) => decodeQrDataUrl(h))).toEqual([`${window.location.origin}/qr-claim?code=TICKET3`]);
    } finally {
      click.mockRestore();
    }
  });
});

/**
 * Round 3, defect 3: a ticket must never be both emailed to one guest and handed out as a file (to someone else).
 * A small stand-in for the server keeps the tickets: handouts records the free ones as exported and answers with
 * them; an invite of an exported ticket is refused unless the host confirms nobody has it.
 */
describe('ProjectDetails: a ticket is never both emailed and handed out as a file (round 3)', () => {
  type Ticket = { id: string; code: string; status: string; claimTxHash: null; assignedContact: string | null; exportedAt: string | null };
  const AT = '2026-12-20T10:00:00.000Z';
  let tickets: Ticket[];
  let hrefs: string[];
  let click: ReturnType<typeof vi.spyOn>;

  afterEach(() => {
    click?.mockRestore();
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    csvDownloads.length = 0;
  });

  function open({ handouts }: { handouts?: { status: number; body: unknown } } = {}) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    hrefs = [];
    click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      if (this.href.startsWith('data:image/png')) hrefs.push(this.href);
    });
    const funding = makeFunding({ funded: 9, required: 9 });
    tickets = [1, 2, 3].map((n) => ({ id: `code_${n}`, code: `TICKET${n}`, status: 'ACTIVE', claimTxHash: null, assignedContact: null, exportedAt: null }));
    const project = () => {
      const body = makeProjectResponse({ status: 'ACTIVE', funding });
      body.project.qrEvent.codes = JSON.parse(JSON.stringify(tickets));
      return { body };
    };
    const api = mockApi({
      'GET /api/qr/projects/proj_1': project,
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
      'POST /api/qr/events/evt_1/handouts':
        handouts ??
        ((body) => {
          const ids = (body as { codeIds?: string[] } | undefined)?.codeIds;
          const out = tickets.filter((t) => t.status === 'ACTIVE' && !t.assignedContact && (!ids || ids.includes(t.id)));
          for (const t of out) t.exportedAt ??= AT;
          return { body: { codes: out.map(({ id, code, exportedAt }) => ({ id, code, exportedAt })) } };
        }),
      'POST /api/qr/events/evt_1/invites': (body) => {
        const { codeId, email, allowExported } = body as { codeId: string; email: string; allowExported?: boolean };
        const t = tickets.find((x) => x.id === codeId)!;
        if (t.assignedContact && t.assignedContact !== email) return { status: 409, body: { error: 'ticket_already_invited' } };
        if (t.exportedAt && !allowExported) return { status: 409, body: { error: 'ticket_already_exported', message: 'exported' } };
        t.assignedContact = email;
        return { body: { invited: true } };
      },
    });
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const files = () => hrefs.map((h) => new URL(decodeQrDataUrl(h) ?? '').searchParams.get('code'));
    const invites = () => requestsOf(api).filter((r) => r.key === 'POST /api/qr/events/evt_1/invites');
    return { user, files, invites, api };
  }

  it('the reviewer\'s sequence: Download all three, then try to email the third mid-download: no ticket gets both a file and an email', async () => {
    const { user, files, invites } = open();
    // The server's handouts answer is held, so the export is running while the page still shows all three free.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const inner = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/handouts')) await held;
        return inner(input, init);
      }),
    );
    await user.type(await screen.findByTestId('invite-email-input'), 'guest@example.test');
    await user.click(screen.getByTestId('qr-download-all'));
    await user.selectOptions(screen.getByTestId('invite-ticket-select'), 'code_3');
    expect(screen.getByTestId('invite-send')).toBeDisabled();
    fireEvent.submit(screen.getByTestId('invite-send').closest('form')!);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(invites()).toEqual([]);
    release();
    await waitFor(() => expect(hrefs.length).toBeGreaterThanOrEqual(1), { timeout: 3000 });
    // Mid-download: the three tickets are already recorded as exported, so the form offers none of them,
    // and emailing waits for the export anyway.
    expect(hrefs.length).toBeLessThan(3);
    expect(screen.queryByRole('option', { name: 'TICKET3' })).not.toBeInTheDocument();
    expect(screen.getByTestId('invite-send')).toBeDisabled();
    await user.click(screen.getByTestId('invite-send'));
    await waitFor(() => expect(files()).toHaveLength(3), { timeout: 5000 });
    expect(files()).toEqual(['TICKET1', 'TICKET2', 'TICKET3']);
    expect(invites()).toEqual([]);
    // Afterwards every ticket reads as exported, and none is offered without the explicit confirmation.
    expect(screen.getAllByTestId('ticket-exported')).toHaveLength(3);
    expect(screen.getByTestId('invite-only-exported')).toBeInTheDocument();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    const emailed = new Set(tickets.filter((t) => t.assignedContact).map((t) => t.code));
    expect(files().filter((c) => emailed.has(c!))).toEqual([]);
  });

  it('shares one busy state: while an invite is being sent, no file can be made, and the emailed ticket is then left out', async () => {
    const { user, files } = open();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const inner = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/invites')) await held;
        return inner(input, init);
      }),
    );
    await user.type(await screen.findByTestId('invite-email-input'), 'guest@example.test');
    await user.click(screen.getByTestId('invite-send'));
    expect(screen.getByTestId('qr-download-all')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
    for (const row of screen.getAllByTestId('ticket-row')) expect(within(row).getByTestId('qr-download-png')).toBeDisabled();
    release();
    await screen.findByText('Invitation for ticket TICKET1 sent to guest@example.test.');
    await waitFor(() => expect(screen.getByTestId('qr-download-all')).toBeEnabled());
    await user.click(screen.getByTestId('qr-download-all'));
    await waitFor(() => expect(files()).toHaveLength(2), { timeout: 5000 });
    await act(() => vi.advanceTimersByTimeAsync(700));
    expect(files()).toEqual(['TICKET2', 'TICKET3']);
  });

  it('Export CSV records its tickets first and carries codes only for them', async () => {
    const { user, api } = open();
    tickets[0].assignedContact = 'guest@example.test'; // emailed from another tab after the page loaded
    await user.click(await screen.findByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(csvDownloads).toHaveLength(1));
    expect(requestsOf(api).filter((r) => r.key === 'POST /api/qr/events/evt_1/handouts')).toEqual([{ key: 'POST /api/qr/events/evt_1/handouts', body: {} }]);
    expect(csvDownloads[0]).not.toContain('TICKET1');
    expect(csvDownloads[0]).toContain('TICKET2');
    expect(csvDownloads[0]).toContain('TICKET3');
  });

  it('when the handout cannot be recorded, nothing is exported and the host is told', async () => {
    const { user } = open({ handouts: { status: 500, body: { error: 'internal' } } });
    await user.click(await screen.findByTestId('qr-download-all'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not check which tickets are still free to hand out, so nothing was exported.');
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(hrefs).toEqual([]);
    expect(csvDownloads).toEqual([]);
  });

  it('an invite refused because the ticket was exported in another tab explains it and refreshes the tickets', async () => {
    const { user, invites } = open();
    await user.type(await screen.findByTestId('invite-email-input'), 'guest@example.test');
    for (const t of tickets) t.exportedAt = AT; // exported from another tab after the page loaded
    await user.click(screen.getByTestId('invite-send'));
    expect(await screen.findByRole('alert')).toHaveTextContent('This ticket was already exported (downloaded or in a CSV)');
    await waitFor(() => expect(screen.getAllByTestId('ticket-exported')).toHaveLength(3));
    expect(screen.getByTestId('invite-only-exported')).toBeInTheDocument();
    expect(invites()).toHaveLength(1);
    expect(tickets.every((t) => !t.assignedContact)).toBe(true);
  });
});

describe('ProjectDetails: the count of saved spots that ended', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  // A spot that the organizer released is stored, and so counted, as one that ended, with those whose time ran out.
  it('is not called "Expired" alone: a released spot is in it, and the table below says "Released"', async () => {
    const funding = makeFunding({ funded: 6, paid: 3 });
    const released = {
      id: 'pass_1', email: 'released@example.test', status: 'EXPIRED', reservedAmount: '3', issuedAt: '2026-12-19T00:00:00Z',
      expiresAt: '2036-12-31T00:00:00Z', redeemedAt: null, walletAddress: null, endedEarly: true,
    };
    mockApi({
      'GET /api/qr/projects/proj_1': {
        body: { ...makeProjectResponse({ status: 'ACTIVE', funding }), claimPassStats: { issued: 0, redeemed: 0, expired: 1, total: 1, reservedAmount: 0 } },
      },
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [released] } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
    });
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    expect(await screen.findByTestId('saved-spot-row')).toHaveTextContent('Released');
    const card = screen.getByText('SAVE MY SPOT (CLAIM PASSES)').parentElement!;
    expect(card.textContent).toBe('SAVE MY SPOT (CLAIM PASSES)1Total0Issued0Redeemed1Expired or released');
  });
});
