import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'node:crypto';

const { tx, prisma } = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    claimPass: { findFirst: vi.fn() },
    claimPassToken: { create: vi.fn() },
    outbox: { create: vi.fn() },
    qrEvent: { updateMany: vi.fn() },
  };
  const prisma = {
    claimPass: { findMany: vi.fn() },
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    $disconnect: vi.fn(),
  };
  return { tx, prisma };
});

vi.mock('../db/client.js', () => ({ prisma }));
vi.mock('../config/env.js', () => ({ env: { QR_BASE_URL: 'http://127.0.0.1:25173' } }));

import { reminderDue, runClaimPassReminders } from '../jobs/claimpass-reminders.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// A business time far from real time, as when the rig moves the clock forward.
const at = new Date('2030-06-01T12:00:00Z');

const current = new Map<string, ReturnType<typeof candidate>>();
function pass(...args: Parameters<typeof candidate>) {
  const row = candidate(...args);
  current.set(row.id, row);
  return row;
}

function candidate(id: string, expiresInMs: number, event: { endAt?: Date; graceMinutes?: number | null; eventType?: string } = {}) {
  return {
    id, projectId: 'project', status: 'ISSUED',
    email: id + '@example.test',
    reservedAmount: { toString: () => '3' },
    expiresAt: new Date(at.getTime() + expiresInMs),
    project: {
      name: 'Volunteer Night',
      assetCode: 'XLM',
      qrEvent: {
        id: 'event-1', projectId: 'project', remindersEnabled: true,
        startAt: new Date(at.getTime() - 4 * DAY), redemptionMode: 'AFTER_EVENT',
        redemptionEndsAt: new Date(at.getTime() + 7 * DAY),
        endAt: event.endAt ?? new Date(at.getTime() - HOUR),
        graceMinutes: event.graceMinutes ?? null,
        eventType: event.eventType ?? 'POOL',
        timeZone: 'America/New_York',
      },
    },
  };
}

describe('reminderDue', () => {
  const event = { endAt: new Date(at.getTime() - HOUR), graceMinutes: null };

  it('is nothing before the event ends or during its grace period', () => {
    expect(reminderDue({ endAt: new Date(at.getTime() + 1), graceMinutes: null }, { expiresAt: new Date(at.getTime() + 5 * DAY) }, at)).toBeNull();
    expect(reminderDue({ endAt: new Date(at.getTime() - HOUR), graceMinutes: 61 }, { expiresAt: new Date(at.getTime() + 5 * DAY) }, at)).toBeNull();
  });

  it('is "open" after the grace period while more than a day remains', () => {
    expect(reminderDue({ endAt: new Date(at.getTime() - HOUR), graceMinutes: 60 }, { expiresAt: new Date(at.getTime() + 5 * DAY) }, at)).toBe('open');
    expect(reminderDue(event, { expiresAt: new Date(at.getTime() + DAY + 1) }, at)).toBe('open');
  });

  it('is "last_day" within the final 24 hours', () => {
    expect(reminderDue(event, { expiresAt: new Date(at.getTime() + DAY) }, at)).toBe('last_day');
    expect(reminderDue(event, { expiresAt: new Date(at.getTime() + 1) }, at)).toBe('last_day');
  });

  it('sends a sent gift (DIRECT ledger) no "open" email, only the last-day one when it lives longer than a day', () => {
    const sentThreeDaysAgo = { endAt: new Date(at.getTime() - 3 * DAY), graceMinutes: 0, eventType: 'DIRECT' };
    expect(reminderDue(sentThreeDaysAgo, { expiresAt: new Date(at.getTime() + 2 * DAY) }, at)).toBeNull();
    expect(reminderDue(sentThreeDaysAgo, { expiresAt: new Date(at.getTime() + HOUR) }, at)).toBe('last_day');
    // A gift sent an hour ago that expires within the day: the gift email was enough.
    const sentAnHourAgo = { endAt: new Date(at.getTime() - HOUR), graceMinutes: 0, eventType: 'DIRECT' };
    expect(reminderDue(sentAnHourAgo, { expiresAt: new Date(at.getTime() + 2 * HOUR) }, at)).toBeNull();
  });

  it('is nothing once the pass has expired', () => {
    expect(reminderDue(event, { expiresAt: at }, at)).toBeNull();
    expect(reminderDue(event, { expiresAt: new Date(at.getTime() - 1) }, at)).toBeNull();
  });
});

describe('runClaimPassReminders', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    current.clear();
    tx.$queryRaw.mockResolvedValue([{ id: 'event-1' }]);
    tx.claimPass.findFirst.mockImplementation(async ({ where }) => {
      const row = current.get(where.id);
      return row?.status === where.status ? row : null;
    });
    prisma.claimPass.findMany.mockResolvedValue([]);
  });

  it('R2 first last-day reminder creation takes the event lock before referencing the pass', async () => {
    const gift = pass('first', HOUR, { endAt: new Date(at.getTime() - 2 * DAY), eventType: 'DIRECT' });
    prisma.claimPass.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([gift]);
    expect((await runClaimPassReminders(at)).lastDay).toBe(1);
    expect(tx.$queryRaw.mock.calls[0]?.[0].join(' ')).toMatch(/FROM "QrEvent".*FOR UPDATE/);
    expect(tx.$queryRaw.mock.calls[0][1]).toBe(gift.project.qrEvent.id);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.claimPassToken.create.mock.invocationCallOrder[0]);
  });

  it.each(['redemption', 'reschedule', 'disabled'])('R2 rechecks a candidate after waiting behind %s', async change => {
    const row = pass('busy', 3 * DAY);
    prisma.claimPass.findMany.mockResolvedValueOnce([row]);
    const fresh = structuredClone(row.project);
    if (change === 'reschedule') fresh.qrEvent.redemptionEndsAt = new Date(at.getTime() - 1);
    if (change === 'disabled') fresh.qrEvent.remindersEnabled = false;
    current.set(row.id, { ...row, project: fresh, status: change === 'redemption' ? 'REDEEMED' : 'ISSUED' });
    expect(await runClaimPassReminders(at)).toEqual({ open: 0, lastDay: 0 });
    expect(tx.claimPassToken.create).not.toHaveBeenCalled();
    expect(tx.outbox.create).not.toHaveBeenCalled();
  });

  it('R3 a short deadline controls selection and both email formats while the token keeps the original expiry', async () => {
    const row = pass('short', 3 * DAY);
    const end = new Date(at.getTime() + 2 * HOUR);
    row.project.qrEvent.redemptionEndsAt = end;
    prisma.claimPass.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([row]);
    expect(await runClaimPassReminders(at)).toEqual({ open: 0, lastDay: 1 });
    expect(tx.claimPassToken.create.mock.calls[0][0].data.expiresAt).toEqual(row.expiresAt);
    const mail = tx.outbox.create.mock.calls[0][0].data.payload.data;
    for (const part of [mail.text, mail.html]) expect(part.includes('June 1, 2030 at 10:00 AM EDT')).toBe(true);
  });

  it('R3 uses one selection cutoff when the open sweep crosses into the last day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(at);
      const row = pass('crossing', DAY + 1000);
      prisma.claimPass.findMany.mockImplementation(async ({ where }) => {
        if (!where.OR) return tx.claimPassToken.create.mock.calls.length ? [] : [row];
        return row.expiresAt <= where.OR[0].expiresAt.lte ? [row] : [];
      });
      tx.outbox.create.mockImplementationOnce(async () => vi.setSystemTime(at.getTime() + 2000));
      expect(await runClaimPassReminders()).toEqual({ open: 1, lastDay: 0 });
      const [open, last] = prisma.claimPass.findMany.mock.calls;
      expect(last[0].where.expiresAt.gt).toEqual(open[0].where.expiresAt.gt);
      expect(tx.outbox.create).toHaveBeenCalledTimes(1);
      expect(await runClaimPassReminders()).toEqual({ open: 0, lastDay: 1 });
      expect(tx.claimPassToken.create.mock.calls.map(([{ data }]) => data.purpose))
        .toEqual(['REMINDER_OPEN', 'REMINDER_LAST_DAY']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('R3 defers a change of reminder kind during a slow read until the next selection', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(at);
      const row = pass('delayed', DAY + 1000);
      prisma.claimPass.findMany.mockImplementationOnce(async () => {
        vi.setSystemTime(at.getTime() + 2000);
        return [row];
      });
      expect(await runClaimPassReminders()).toEqual({ open: 0, lastDay: 0 });
      expect(tx.$queryRaw).toHaveBeenCalledOnce();
      expect(tx.outbox.create).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('R2 skips a closed window even when the original pass has days left', async () => {
    const row = pass('closed', 3 * DAY);
    row.project.qrEvent.redemptionEndsAt = new Date(at.getTime() - 1);
    prisma.claimPass.findMany.mockResolvedValueOnce([row]);
    expect(await runClaimPassReminders(at)).toEqual({ open: 0, lastDay: 0 });
    expect(tx.outbox.create).not.toHaveBeenCalled();
  });

  it('enqueues one email per due pass with a fresh link token, on real time', async () => {
    prisma.claimPass.findMany
      .mockResolvedValueOnce([pass('a', 5 * DAY), pass('b', 2 * HOUR), pass('c', 5 * DAY, { graceMinutes: 120 })])
      .mockResolvedValueOnce([]);
    const before = Date.now();

    await expect(runClaimPassReminders(at)).resolves.toEqual({ open: 1, lastDay: 1 });

    const jobs = tx.outbox.create.mock.calls.map(([args]) => args.data);
    expect(jobs.map((job) => job.dedupeKey)).toEqual(['claimpass_reminder:open:a', 'claimpass_reminder:last_day:b']);
    expect(jobs[0]).toMatchObject({ type: 'EMAIL_SEND', payload: { template: 'claimpass_reminder', to: 'a@example.test' } });
    expect(jobs[0].payload.data.subject).toBe('Redemption Now Open: Volunteer Night');
    expect(jobs[1].payload.data.subject).toBe('Last Day to Redeem: Volunteer Night');
    expect(jobs[0].payload.data.text).toContain('Gift: 3 XLM');
    // The worker must not wait out the test clock offset.
    for (const job of jobs) expect(job.runAfter.getTime()).toBeGreaterThanOrEqual(before);
    for (const job of jobs) expect(job.runAfter.getTime()).toBeLessThan(at.getTime());

    const token = jobs[0].payload.data.html.match(/claim-pass\/([0-9a-f]{64})/)[1];
    const stored = tx.claimPassToken.create.mock.calls[0][0].data;
    expect(stored).toMatchObject({ claimPassId: 'a', purpose: 'REMINDER_OPEN', expiresAt: pass('a', 5 * DAY).expiresAt });
    expect(stored.tokenHash).toBe(crypto.createHash('sha256').update(token).digest('hex'));
    expect(tx.qrEvent.updateMany).toHaveBeenCalledWith({
      where: { id: 'event-1', reminderOpenSentAt: null },
      data: { reminderOpenSentAt: at },
    });
  });

  it('asks the database only for unexpired, unreminded passes on finished events', async () => {
    await runClaimPassReminders(at);
    const [open, lastDay] = prisma.claimPass.findMany.mock.calls.map(([args]) => args.where);
    const finished = { qrEvent: { is: { remindersEnabled: true, endAt: { lte: at } } } };
    expect(open).toMatchObject({ status: 'ISSUED', expiresAt: { gt: at }, project: finished });
    expect(open.tokens).toEqual({ none: { purpose: { in: ['REMINDER_OPEN', 'REMINDER_LAST_DAY'] } } });
    expect(lastDay).toMatchObject({ status: 'ISSUED', expiresAt: { gt: at }, project: finished });
    const cutoff = new Date(at.getTime() + DAY);
    expect(lastDay.OR).toEqual([
      { expiresAt: { lte: cutoff } },
      { project: { qrEvent: { is: { redemptionEndsAt: { lte: cutoff } } } } },
      { project: { qrEvent: { is: { redemptionEndsAt: null, endAt: { lte: new Date(at.getTime() - 4 * DAY) } } } } },
    ]);
    expect(lastDay.tokens).toEqual({ none: { purpose: 'REMINDER_LAST_DAY' } });
  });

  it('leaves sent gifts out of the open sweep but not out of the last-day sweep', async () => {
    await runClaimPassReminders(at);
    const [open, lastDay] = prisma.claimPass.findMany.mock.calls.map(([args]) => args.where);
    expect(open.project.qrEvent.is.eventType).toEqual({ not: 'DIRECT' });
    expect(lastDay.project.qrEvent.is).not.toHaveProperty('eventType');
  });

  it('words the last-day reminder of a sent gift as a gift, once', async () => {
    const gift = pass('g', 2 * HOUR, { eventType: 'DIRECT', endAt: new Date(at.getTime() - 3 * DAY), graceMinutes: 0 });
    prisma.claimPass.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([gift]);
    await expect(runClaimPassReminders(at)).resolves.toEqual({ open: 0, lastDay: 1 });
    const job = tx.outbox.create.mock.calls[0][0].data;
    expect(job.dedupeKey).toBe('claimpass_reminder:last_day:g');
    expect(job.payload.data.subject).toBe('Last day to collect your gift: Volunteer Night');
    for (const part of [job.payload.data.text, job.payload.data.html]) {
      expect(part.includes('If you do not collect it by Saturday, June 1, 2030 at 10:00 AM EDT, this link stops working and the sender can take the gift back. This link is personal: anyone who has it can collect your gift, so please do not forward it.')).toBe(true);
    }
    expect(job.payload.data.text).not.toContain('save your spot');

    prisma.claimPass.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([gift]);
    tx.outbox.create.mockRejectedValueOnce(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));
    await expect(runClaimPassReminders(at)).resolves.toEqual({ open: 0, lastDay: 0 });
  });

  it('counts a reminder another run already enqueued as nothing new (unique dedupeKey)', async () => {
    prisma.claimPass.findMany.mockResolvedValueOnce([pass('a', 5 * DAY)]).mockResolvedValueOnce([]);
    tx.outbox.create.mockRejectedValueOnce(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));
    await expect(runClaimPassReminders(at)).resolves.toEqual({ open: 0, lastDay: 0 });
  });

  it('lets any other database error fail the run', async () => {
    prisma.claimPass.findMany.mockResolvedValueOnce([pass('a', 5 * DAY)]);
    tx.outbox.create.mockRejectedValueOnce(new Error('connection lost'));
    await expect(runClaimPassReminders(at)).rejects.toThrow('connection lost');
  });

  it('pages through more than one chunk by id', async () => {
    const notYet = Array.from({ length: 200 }, (_, i) => pass('p' + String(i).padStart(3, '0'), 5 * DAY, { graceMinutes: 600 }));
    prisma.claimPass.findMany.mockResolvedValueOnce(notYet).mockResolvedValueOnce([]);
    await runClaimPassReminders(at);
    expect(prisma.claimPass.findMany.mock.calls[1][0].where.id).toEqual({ gt: 'p199' });
    expect(tx.outbox.create).not.toHaveBeenCalled();
  });
});

it('R2 the scheduled sweep does not queue a reminder if waiting for the event crossed expiry', async () => {
  const { now } = await import('../lib/clock.js');
  const row = pass('late', HOUR);
  const real = now();
  row.expiresAt = new Date(real.getTime() + 10_000);
  row.project.qrEvent.endAt = new Date(real.getTime() - DAY);
  row.project.qrEvent.startAt = new Date(real.getTime() - 2 * DAY);
  row.project.qrEvent.redemptionEndsAt = row.expiresAt;
  prisma.claimPass.findMany.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([row]);
  tx.claimPass.findFirst.mockResolvedValueOnce(row);
  tx.outbox.create.mockClear();
  vi.useFakeTimers({ toFake: ['Date'] });
  const move = () => vi.setSystemTime(row.expiresAt.getTime() + 1);
  tx.$queryRaw.mockImplementationOnce(async () => { move(); return [{ id: 'event-1' }]; });
  try {
    expect((await runClaimPassReminders()).lastDay).toBe(0);
    expect(tx.outbox.create).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
