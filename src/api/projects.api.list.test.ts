import { describe, it, expect, vi } from 'vitest';

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }));
vi.mock('@/lib/api/projects', () => ({ authenticatedFetch: mockFetch }));

import { fetchProject, fetchProjects } from './projects.api';

const json = (body: unknown) => ({ ok: true, json: async () => body });

describe('fetchProjects list mapping', () => {
  it('reads recipient counts and the project issue date for standard projects', async () => {
    mockFetch.mockResolvedValue(json({ projects: [
      { id: 'a', name: 'Std', kind: 'STANDARD', assetCode: 'XLM', budget: '400', status: 'ACTIVE', issueAt: '2026-12-10T15:00:00.000Z', _count: { recipients: 8 }, qrEvent: null },
      { id: 'b', name: 'Empty', kind: 'STANDARD', assetCode: 'XLM', budget: '10', status: 'DRAFT', issueAt: null, _count: { recipients: 0 }, qrEvent: null },
    ] }));
    const [std, empty] = await fetchProjects();
    expect(std.recipientsCount).toBe(8);
    expect(std.schedule.issueAt).toBe('2026-12-10');
    expect(empty.recipientsCount).toBe(0);
    expect(empty.schedule.issueAt).toBe('Not scheduled');
  });

  it('carries the instant of the schedule, for the list to show in the host\'s own time zone', async () => {
    const row = (id: string, over: Record<string, unknown>) => ({
      id, name: id, kind: 'STANDARD', assetCode: 'XLM', budget: '3', status: 'ACTIVE', issueAt: null, _count: { recipients: 1 }, qrEvent: null, ...over,
    });
    mockFetch.mockResolvedValue(json({ projects: [
      row('event', { kind: 'QR_EVENT', qrEvent: { startAt: '2026-12-28T00:30:00.000Z', endAt: '2026-12-28T03:00:00.000Z' } }),
      row('gift', { issueAt: '2026-12-27T15:00:00.000Z' }),
      row('draft', {}),
    ] }));
    expect((await fetchProjects()).map((p) => p.schedule.startsAt)).toEqual(['2026-12-28T00:30:00.000Z', '2026-12-27T15:00:00.000Z', undefined]);
  });

  // Review 6, N5: the server marks the day a gift was sent; its ledger starts on the day the payment was prepared.
  it('dates a sent gift by the day it was sent, not by the day it was prepared', async () => {
    const ledger = { startAt: '2026-12-21T15:00:00.000Z', endAt: '2026-12-23T15:00:00.000Z' };
    mockFetch.mockResolvedValue(json({ projects: [
      { id: 'sent', name: 'Sent', kind: 'STANDARD', assetCode: 'XLM', budget: '3', status: 'ACTIVE', issueAt: '2026-12-23T15:00:00.000Z', _count: { recipients: 1 }, qrEvent: ledger },
      { id: 'prepared', name: 'Prepared', kind: 'STANDARD', assetCode: 'XLM', budget: '3', status: 'DRAFT', issueAt: null, _count: { recipients: 1 }, qrEvent: ledger },
    ] }));
    expect((await fetchProjects()).map((p) => p.schedule.startsAt)).toEqual(['2026-12-23T15:00:00.000Z', '2026-12-21T15:00:00.000Z']);
  });

  it('knows from the counts it already carries when every gift is collected and its payment confirmed', async () => {
    const gifts = (id: string, recipients: number, counts: Record<string, unknown>, kind = 'STANDARD') => ({
      id, name: id, kind, assetCode: 'XLM', budget: '9', status: 'ACTIVE', _count: { recipients }, qrEvent: null, ...counts,
    });
    mockFetch.mockResolvedValue(json({ projects: [
      gifts('all', 3, { paidGifts: 3, expiredGifts: 0 }),
      gifts('one open', 3, { paidGifts: 2, expiredGifts: 0 }),
      gifts('one expired', 3, { paidGifts: 2, expiredGifts: 1 }),
      gifts('empty', 0, { paidGifts: 0, expiredGifts: 0 }),
      // An API that does not count confirmed payments cannot say it, whatever was claimed.
      gifts('not counted', 1, { qrEvent: { startAt: '2026-12-01T00:00:00.000Z', endAt: '2026-12-02T00:00:00.000Z', redeemed: 1 } }),
      gifts('event', 0, {}, 'QR_EVENT'),
    ] }));
    expect((await fetchProjects()).filter((p) => p.allCollected).map((p) => p.id)).toEqual(['all']);
  });

  // Walk 1.9: the stored status stays; what the list shows is whether the money is there now.
  it('shows a project as funded when the server says its money covers it, and as a draft when it does not', async () => {
    const row = (id: string, status: string, paidFor?: boolean) => ({ id, name: id, kind: 'STANDARD', assetCode: 'XLM', budget: '3', status, paidFor, _count: { recipients: 1 }, qrEvent: null });
    mockFetch.mockResolvedValue(json({ projects: [
      row('paid draft', 'DRAFT', true), row('part paid or refunded', 'DRAFT', false), row('refunded since', 'FUNDED', false),
      row('sent', 'ACTIVE'), row('ended', 'ENDED'), row('older server', 'FUNDED'),
    ] }));
    const rows = await fetchProjects();
    expect(rows.map((p) => p.shown)).toEqual(['FUNDED', 'DRAFT', 'DRAFT', 'ACTIVE', 'ENDED', 'FUNDED']);
    expect(rows.map((p) => p.status)).toEqual(['DRAFT', 'DRAFT', 'FUNDED', 'ACTIVE', 'ENDED', 'FUNDED']);
  });

  // Walk 1.4: one meaning for "budget": what the event's gifts cost, as its funding card says.
  it("an event's budget is what its gifts cost, not the figure typed in the wizard; its money is what was deposited less what went back", async () => {
    const qrEvent = { startAt: '2026-12-01T00:00:00.000Z', endAt: '2026-12-02T00:00:00.000Z', poolSize: 2, amountAtomic: '20000000', fundedAtomic: '40000000', refundedAtomic: '10000000' };
    mockFetch.mockResolvedValue(json({ projects: [
      { id: 'q', name: 'QR', kind: 'QR_EVENT', assetCode: 'XLM', budget: '6', status: 'ACTIVE', _count: { recipients: 0 }, qrEvent },
      { id: 'd', name: 'Draft', kind: 'QR_EVENT', assetCode: 'XLM', budget: '10', status: 'DRAFT', _count: { recipients: 0 }, qrEvent: null },
    ] }));
    expect((await fetchProjects()).map((p) => [p.budget, p.fundedAtomic])).toEqual([[4, '30000000'], [10, '0']]);
    mockFetch.mockResolvedValue(json({ project: { id: 'q', name: 'QR', kind: 'QR_EVENT', assetCode: 'XLM', budget: '6', status: 'ACTIVE', qrEvent: { ...qrEvent, codes: [] } }, funding: null }));
    expect((await fetchProject('q')).budget).toBe(4);
  });

  it('reads the code count the server sends for QR events', async () => {
    mockFetch.mockResolvedValue(json({ projects: [
      { id: 'q', name: 'QR', kind: 'QR_EVENT', assetCode: 'XLM', budget: '100', status: 'ACTIVE', _count: { recipients: 0 },
        qrEvent: { startAt: '2026-12-01T00:00:00.000Z', endAt: '2026-12-02T00:00:00.000Z', _count: { codes: 12 }, generated: 12, redeemed: 3 } },
    ] }));
    const [qr] = await fetchProjects();
    expect(qr.recipientsCount).toBe(12);
    expect(qr.schedule.issueAt).toBe('2026-12-01');
  });

  it('counts an expired emailed gift as expired, not pending, as the project page does', async () => {
    // Three 3 XLM gifts: one claimed and paid, one expired, one still waiting.
    const confirmed = { id: 'job_1', kind: 'GIFT', status: 'confirmed', destination: 'G', amountAtomic: '30000000', txHash: 'b'.repeat(64) };
    const recipient = (id: string, status: string, pass: Record<string, unknown>) => ({
      id, name: id, email: `${id}@example.test`, amount: '3', assetCode: 'XLM', channel: 'EMAIL', status,
      pass: { expiresAt: '2026-12-20T10:00:00.000Z', redeemedAt: null, walletAddress: null, payout: null, ...pass },
    });
    const ledgerRow = { startAt: '2026-12-20T09:00:00.000Z', endAt: '2026-12-20T09:00:00.000Z', eventType: 'DIRECT', generated: 0, redeemed: 1, amountAtomic: '90000000' };
    mockFetch.mockResolvedValueOnce(json({ projects: [
      { id: 's', name: 'Thanks', kind: 'STANDARD', assetCode: 'XLM', budget: '9', status: 'ACTIVE', _count: { recipients: 3 }, qrEvent: ledgerRow, expiredGifts: 1, paidGifts: 1 },
    ] }));
    mockFetch.mockResolvedValueOnce(json({ project: {
      id: 's', name: 'Thanks', kind: 'STANDARD', assetCode: 'XLM', budget: '9', status: 'ACTIVE', qrEvent: ledgerRow,
      recipients: [
        recipient('r1', 'OPENED', { status: 'REDEEMED', redeemedAt: '2026-12-20T09:30:00.000Z', walletAddress: 'G', payout: confirmed }),
        recipient('r2', 'EXPIRED', { status: 'EXPIRED' }),
        recipient('r3', 'ISSUED', { status: 'ISSUED' }),
      ],
    } }));
    const [row] = await fetchProjects();
    const page = await fetchProject('s');
    expect(page.stats).toEqual({ opened: 1, pending: 1, expired: 1 });
    expect(row.stats).toEqual(page.stats);
  });

  it('keeps counting gifts as pending when the server reports none expired', async () => {
    mockFetch.mockResolvedValue(json({ projects: [
      { id: 's', name: 'Thanks', kind: 'STANDARD', assetCode: 'XLM', budget: '9', status: 'ACTIVE', _count: { recipients: 3 },
        qrEvent: { startAt: '2026-12-20T09:00:00.000Z', endAt: '2026-12-20T09:00:00.000Z', generated: 0, redeemed: 1 }, expiredGifts: 0 },
    ] }));
    const [row] = await fetchProjects();
    expect(row.stats).toEqual({ opened: 1, pending: 2, expired: 0 });
  });

  it('counts a claimed emailed gift as opened only once its payout is confirmed, as the project page does', async () => {
    const queued = { id: 'job_1', kind: 'GIFT', status: 'queued', destination: 'G', amountAtomic: '30000000', txHash: null };
    const ledgerRow = { startAt: '2026-12-20T09:00:00.000Z', endAt: '2026-12-20T09:00:00.000Z', eventType: 'DIRECT', generated: 0, redeemed: 1, amountAtomic: '60000000' };
    mockFetch.mockResolvedValueOnce(json({ projects: [
      { id: 's', name: 'Thanks', kind: 'STANDARD', assetCode: 'XLM', budget: '6', status: 'ACTIVE', _count: { recipients: 2 }, qrEvent: ledgerRow, expiredGifts: 0, paidGifts: 0 },
    ] }));
    mockFetch.mockResolvedValueOnce(json({ project: {
      id: 's', name: 'Thanks', kind: 'STANDARD', assetCode: 'XLM', budget: '6', status: 'ACTIVE', qrEvent: ledgerRow,
      recipients: [
        { id: 'r1', name: 'r1', amount: '3', assetCode: 'XLM', channel: 'EMAIL', status: 'OPENED', pass: { status: 'REDEEMED', expiresAt: null, redeemedAt: '2026-12-20T09:30:00.000Z', walletAddress: 'G', payout: queued } },
        { id: 'r2', name: 'r2', amount: '3', assetCode: 'XLM', channel: 'EMAIL', status: 'ISSUED', pass: { status: 'ISSUED', expiresAt: null, redeemedAt: null, walletAddress: null, payout: null } },
      ],
    } }));
    const [row] = await fetchProjects();
    const page = await fetchProject('s');
    expect(page.stats).toEqual({ opened: 0, pending: 2, expired: 0 });
    expect(row.stats).toEqual(page.stats);
  });
});

/**
 * A QR event as the list and the project page receive it: three 3 XLM tickets, one claimed. The
 * event's end time is far in the future by this browser's clock, so only the server's window status
 * can say that it closed (as when the simulator's clock was moved forward).
 */
function qrEventFixtures({ paid, savedSpots, windowStatus, status = 'ACTIVE' }: { paid: number; savedSpots: number; windowStatus: string; status?: string }) {
  const qrEvent = {
    id: 'e', startAt: '2026-12-20T09:00:00.000Z', endAt: '2099-12-31T00:00:00.000Z', eventType: 'POOL', poolSize: 3,
    generated: 3, redeemed: 1, amountAtomic: '30000000', paidAtomic: String(paid * 30_000_000), spentAtomic: '30000000', codes: [], _count: { codes: 3 },
  };
  const listRow = { id: 'q', name: 'Night', kind: 'QR_EVENT', assetCode: 'XLM', budget: '9', status, _count: { recipients: 0 }, qrEvent, savedSpots, windowStatus };
  const detail = {
    project: { id: 'q', name: 'Night', kind: 'QR_EVENT', assetCode: 'XLM', budget: '9', status, recipients: [], qrEvent },
    claimPassStats: { issued: savedSpots, redeemed: 0, expired: 0, total: savedSpots, reservedAmount: 3 * savedSpots },
    windowStatus: { status: windowStatus, message: '' },
    funding: { paidAtomic: String(paid * 30_000_000) },
  };
  return { listRow, detail };
}

describe('QR event progress: the list and the project page agree', () => {
  const both = async (fixtures: ReturnType<typeof qrEventFixtures>) => {
    mockFetch.mockResolvedValueOnce(json({ projects: [fixtures.listRow] }));
    mockFetch.mockResolvedValueOnce(json(fixtures.detail));
    const [row] = await fetchProjects();
    const page = await fetchProject('q');
    expect(row.stats).toEqual(page.stats);
    return page.stats;
  };

  it('claimed but payout not confirmed yet: pending on both, not opened', async () => {
    expect(await both(qrEventFixtures({ paid: 0, savedSpots: 0, windowStatus: 'active' }))).toEqual({ opened: 0, pending: 3, expired: 0 });
  });

  it('a saved spot after the end, inside the grace period: pending, and nothing expired', async () => {
    expect(await both(qrEventFixtures({ paid: 1, savedSpots: 1, windowStatus: 'grace' }))).toEqual({ opened: 1, pending: 2, expired: 0 });
  });

  it('a saved spot after the grace period: still pending; the untouched ticket expired', async () => {
    expect(await both(qrEventFixtures({ paid: 1, savedSpots: 1, windowStatus: 'redemption-only' }))).toEqual({ opened: 1, pending: 1, expired: 1 });
  });

  it('an event the host ended: closed even though its scheduled end is in the future', async () => {
    expect(await both(qrEventFixtures({ paid: 1, savedSpots: 0, windowStatus: 'ended', status: 'ENDED' }))).toEqual({ opened: 1, pending: 0, expired: 2 });
  });

  it('the simulator clock moved forward, the browser clock not: the server\'s window status decides', async () => {
    // endAt is in 2099 by this browser's clock; the server reports the event closed.
    expect(await both(qrEventFixtures({ paid: 1, savedSpots: 0, windowStatus: 'redemption-only' }))).toEqual({ opened: 1, pending: 0, expired: 2 });
  });
});

// Queued item 7: the gift's own page shows the sender's note. The server's answer carries it with the event's stored
// words; the page model keeps the two strings and nothing else of what is stored there.
describe('fetchProject: the words of an emailed gift', () => {
  const ledgerRow = { id: 'evt', startAt: '2026-12-20T09:00:00.000Z', endAt: '2026-12-20T09:00:00.000Z', eventType: 'DIRECT', generated: 0, redeemed: 0, amountAtomic: '30000000' };
  const project = (metadata: unknown) => json({ project: { id: 's', name: 'Gift', kind: 'STANDARD', assetCode: 'XLM', budget: '3', status: 'ACTIVE', recipients: [], qrEvent: { ...ledgerRow, metadata } } });

  it('keeps the note and the name it was signed with', async () => {
    mockFetch.mockResolvedValueOnce(project({ note: 'Happy birthday, Bob!\nFrom all of us.', senderName: 'Alice', presentation: { skin: 'emerald' }, timeZone: 'Europe/Paris' }));
    const page = await fetchProject('s');
    expect(page.qrEvent?.note).toBe('Happy birthday, Bob!\nFrom all of us.');
    expect(page.qrEvent?.senderName).toBe('Alice');
    expect(JSON.stringify(page.qrEvent), 'nothing else of the stored words is carried along').not.toContain('Europe/Paris');
  });

  it.each([
    ['nothing is stored', null],
    ['the note is empty or only spaces', { note: '   ', senderName: '' }],
    ['what is stored is not text', { note: 42, senderName: { name: 'x' } }],
  ])('has no note when %s', async (_what, metadata) => {
    mockFetch.mockResolvedValueOnce(project(metadata));
    const page = await fetchProject('s');
    expect([page.qrEvent?.note, page.qrEvent?.senderName]).toEqual([null, null]);
  });
});
