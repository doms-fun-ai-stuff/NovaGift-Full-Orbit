import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { get, type Server } from 'node:http';

vi.mock('../config/env.js', () => ({ env: { REMINDER_INTERVAL_MS: 60000, SCHEDULER_PORT: 0 } }));
vi.mock('../db/client.js', () => ({ prisma: { $disconnect: vi.fn() } }));
vi.mock('../jobs/claimpass-reminders.js', () => ({ runClaimPassReminders: vi.fn() }));
vi.mock('../jobs/gift-receipts.js', () => ({ RECEIPT_INTERVAL_MS: 5000, runGiftReceipts: vi.fn() }));
vi.mock('../lib/pass-expiry.js', () => ({ expireStalePasses: vi.fn() }));

import { serveHealth, startJobs, startScheduler, type Scheduler, type SchedulerStatus } from '../jobs/scheduler.js';
import { runClaimPassReminders } from '../jobs/claimpass-reminders.js';
import { runGiftReceipts } from '../jobs/gift-receipts.js';
import { expireStalePasses } from '../lib/pass-expiry.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** node:http rather than fetch: another suite in the same worker replaces the global fetch. */
function request(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    }).on('error', reject);
  });
}
const quiet = { open: 0, lastDay: 0 };

describe('reminder scheduler', () => {
  let scheduler: Scheduler | null = null;
  let server: Server | null = null;

  afterEach(async () => {
    await scheduler?.stop();
    scheduler = null;
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = null;
  });

  it('runs straight away, then on the interval, and never overlaps a slow run', async () => {
    let running = 0;
    let maxRunning = 0;
    const job = vi.fn(async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await sleep(25);
      running -= 1;
      return quiet;
    });
    scheduler = startScheduler(job, 5);
    await sleep(140);
    await scheduler.stop();
    expect(job.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(maxRunning).toBe(1);
    expect(scheduler.status().runs).toBe(job.mock.calls.length);
  });

  it('stop waits for the run in progress and schedules nothing after it', async () => {
    let finish!: () => void;
    const job = vi.fn(() => new Promise<typeof quiet>((resolve) => (finish = () => resolve(quiet))));
    scheduler = startScheduler(job, 1);
    await sleep(10);
    let stopped = false;
    const stopping = scheduler.stop().then(() => (stopped = true));
    await sleep(10);
    expect(stopped).toBe(false);
    finish();
    await stopping;
    await sleep(10);
    expect(job).toHaveBeenCalledTimes(1);
    expect(scheduler.status().runs).toBe(1);
  });

  it('reports a failed run as not ok, keeps going, and recovers', async () => {
    const job = vi
      .fn()
      .mockRejectedValueOnce(new Error('database unreachable'))
      .mockResolvedValue({ open: 1, lastDay: 0 });
    const onRun = vi.fn();
    scheduler = startScheduler(job, 5, onRun);
    await sleep(3);
    expect(scheduler.status()).toMatchObject({ ok: false, failures: 1, lastRun: { error: 'database unreachable' } });
    await sleep(30);
    const status = scheduler.status();
    expect(status.ok).toBe(true);
    expect(status.lastRun?.result).toEqual({ open: 1, lastDay: 0 });
    expect(onRun.mock.calls[1][1].error).toBe('database unreachable');
  });

  it('serves the health contract on loopback: 200 when ok, 503 after a failed run, 404 elsewhere', async () => {
    let status: SchedulerStatus = {
      ok: true,
      role: 'scheduler',
      startedAt: new Date().toISOString(),
      lastTickAt: null,
      intervalMs: 5000,
      runs: 0,
      failures: 0,
      lastRun: null,
    };
    server = await serveHealth(0, () => status);
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    expect(address.address).toBe('127.0.0.1');
    const url = 'http://127.0.0.1:' + address.port;

    const ok = await request(url + '/health');
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toMatchObject({ ok: true, role: 'scheduler', lastTickAt: null });

    status = { ...status, ok: false };
    expect((await request(url + '/health')).status).toBe(503);
    expect((await request(url + '/other')).status).toBe(404);
  });
});

describe('the receipts beside the reminders', () => {
  const none = { queued: 0, again: 0, failed: 0 };
  let jobs: ReturnType<typeof startJobs> | null = null;
  beforeEach(() => {
    vi.mocked(expireStalePasses).mockReset().mockResolvedValue(0);
    vi.mocked(runClaimPassReminders).mockReset().mockResolvedValue(quiet);
    vi.mocked(runGiftReceipts).mockReset().mockResolvedValue(none);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(async () => {
    await jobs?.stop();
    jobs = null;
    vi.restoreAllMocks();
  });

  it('look on their own interval, and the health names their last look', async () => {
    vi.mocked(runGiftReceipts).mockResolvedValue({ queued: 2, again: 0, failed: 0 });
    jobs = startJobs({ remindersMs: 10_000, receiptsMs: 5 });
    await vi.waitFor(() => expect(vi.mocked(runGiftReceipts).mock.calls.length).toBeGreaterThan(3));
    expect(runClaimPassReminders).toHaveBeenCalledTimes(1);
    expect(jobs.status()).toMatchObject({
      ok: true, role: 'scheduler', intervalMs: 10_000, runs: 1, lastRun: { result: quiet },
      receipts: { ok: true, intervalMs: 5, lastRun: { result: { queued: 2 } } },
    });
    expect(vi.mocked(console.log).mock.calls.flat()).toContain('[scheduler] queued 2 receipts');
  });

  it('that fail, or never come back, stop neither the reminders nor the expiry sweep, and do not make the health bad', async () => {
    for (const trouble of [() => Promise.reject(new Error('no such column')), () => new Promise<typeof none>(() => {})]) {
      vi.mocked(runClaimPassReminders).mockClear();
      vi.mocked(expireStalePasses).mockClear();
      vi.mocked(runGiftReceipts).mockImplementation(trouble);
      const running = startJobs({ remindersMs: 5, receiptsMs: 5 });
      await vi.waitFor(() => expect(vi.mocked(runClaimPassReminders).mock.calls.length).toBeGreaterThan(3));
      expect(vi.mocked(expireStalePasses).mock.calls.length).toBeGreaterThan(3);
      expect(running.status()).toMatchObject({ ok: true, failures: 0 });
      void running.stop();
    }
    expect(vi.mocked(console.error).mock.calls.flat().filter((line) => line === '[scheduler] receipt run failed: no such column')).toHaveLength(1);
  });

  it('and reminders that fail without a message are written down by a code or a name, and both loops go on', async () => {
    const refused = Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }); // as Node reports a refused connection
    vi.mocked(runGiftReceipts).mockRejectedValue(refused);
    vi.mocked(expireStalePasses).mockRejectedValue(new TypeError());
    jobs = startJobs({ remindersMs: 5, receiptsMs: 5 });
    await vi.waitFor(() => expect(vi.mocked(runGiftReceipts).mock.calls.length).toBeGreaterThan(3));
    await vi.waitFor(() => expect(vi.mocked(expireStalePasses).mock.calls.length).toBeGreaterThan(3));
    expect(jobs.status()).toMatchObject({ ok: false, lastRun: { error: 'TypeError' }, receipts: { ok: false, lastRun: { error: 'ECONNREFUSED' } } });
    expect(vi.mocked(console.error).mock.calls.flat()).toEqual(['[scheduler] reminder run failed: TypeError', '[scheduler] receipt run failed: ECONNREFUSED']);
  });

  it('go on while the reminders fail', async () => {
    vi.mocked(expireStalePasses).mockRejectedValue(new Error('locked'));
    jobs = startJobs({ remindersMs: 5, receiptsMs: 5 });
    await vi.waitFor(() => expect(vi.mocked(runGiftReceipts).mock.calls.length).toBeGreaterThan(3));
    expect(jobs.status()).toMatchObject({ ok: false, lastRun: { error: 'locked' }, receipts: { ok: true, failures: 0 } });
  });

  it('are waited for when the process is told to stop', async () => {
    let finish!: () => void;
    vi.mocked(runGiftReceipts).mockReturnValue(new Promise((resolve) => (finish = () => resolve(none))));
    const running = startJobs({ remindersMs: 10_000, receiptsMs: 10_000 });
    await vi.waitFor(() => expect(runGiftReceipts).toHaveBeenCalled());
    let stopped = false;
    const stopping = running.stop().then(() => (stopped = true));
    await sleep(10);
    expect(stopped).toBe(false);
    finish();
    await stopping;
  });
});
