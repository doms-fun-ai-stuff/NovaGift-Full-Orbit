/**
 * Reminder scheduler process.
 *
 * Runs the Claim Pass reminder job every REMINDER_INTERVAL_MS. Runs never
 * overlap: the next one is scheduled only after the previous one settles, so
 * a slow database cannot pile up concurrent sweeps. GET /health on
 * SCHEDULER_PORT reports the last run for the rig's launcher and doctor.
 * SIGINT and SIGTERM let the run in progress finish, then exit.
 *
 * Beside it, in a loop of its own, the receipt job looks for confirmed payments
 * every RECEIPT_INTERVAL_MS. Neither loop waits for the other or can stop it.
 *
 * Start: node --import tsx server/src/jobs/scheduler.ts
 */

// Load .env before anything reads it, then install the Stellar endpoint guard
// before any module could construct a Stellar server.
import 'dotenv/config';
import '../lib/stellar-net.js';
import { createServer, type Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { env } from '../config/env.js';
import { prisma } from '../db/client.js';
import { runClaimPassReminders, type ReminderRunResult } from './claimpass-reminders.js';
import { RECEIPT_INTERVAL_MS, runGiftReceipts, type ReceiptRunResult } from './gift-receipts.js';
import { now } from '../lib/clock.js';
import { expireStalePasses } from '../lib/pass-expiry.js';

export interface SchedulerRun<Result = ReminderRunResult> {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  result: Result | null;
  error: string | null;
}

export interface SchedulerStatus<Result = ReminderRunResult> {
  /** False while the most recent run failed (for example, the database is unreachable). */
  ok: boolean;
  role: 'scheduler';
  startedAt: string;
  /** When the most recent run started. */
  lastTickAt: string | null;
  intervalMs: number;
  runs: number;
  failures: number;
  lastRun: SchedulerRun<Result> | null;
}

export interface Scheduler<Result = ReminderRunResult> {
  status(): SchedulerStatus<Result>;
  /** Cancels the next run and resolves once the run in progress (if any) has finished. */
  stop(): Promise<void>;
}

type RunListener<Result> = (run: SchedulerRun<Result>, previous: SchedulerRun<Result> | null) => void;

/** Starts the single-flight loop; the first run starts immediately. */
export function startScheduler<Result = ReminderRunResult>(
  job: () => Promise<Result>,
  intervalMs: number,
  onRun: RunListener<Result> = () => {}
): Scheduler<Result> {
  const startedAt = new Date().toISOString();
  let lastTickAt: string | null = null;
  let lastRun: SchedulerRun<Result> | null = null;
  let runs = 0;
  let failures = 0;
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<void> | null = null;

  async function tick(): Promise<void> {
    const started = new Date();
    lastTickAt = started.toISOString();
    let result: Result | null = null;
    let error: string | null = null;
    try {
      result = await job();
    } catch (cause) {
      // Never empty: a refused connection is an AggregateError without a message.
      error = (cause instanceof Error ? cause.message || (cause as { code?: string }).code || cause.name : String(cause)) || 'unknown error';
      failures += 1;
    }
    runs += 1;
    const run = {
      startedAt: lastTickAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - started.getTime(),
      result,
      error,
    };
    onRun(run, lastRun);
    lastRun = run;
  }

  function scheduleNext(delayMs: number): void {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      inFlight = tick().finally(() => {
        inFlight = null;
        scheduleNext(intervalMs);
      });
    }, delayMs);
  }

  scheduleNext(0);

  return {
    status: () => ({
      ok: lastRun?.error == null,
      role: 'scheduler',
      startedAt,
      lastTickAt,
      intervalMs,
      runs,
      failures,
      lastRun,
    }),
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await inFlight;
    },
  };
}

/** GET /health -> status JSON (503 while the last run failed). Listens on loopback only. */
export function serveHealth(port: number, status: () => SchedulerStatus): Promise<Server> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (req.method === 'GET' && path === '/health') {
      const body = status();
      res.writeHead(body.ok ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

/** Logs what changed: reminders enqueued, a new failure, or recovery. Silent on quiet runs. */
function logRun(run: SchedulerRun, previous: SchedulerRun | null): void {
  if (run.error !== null) {
    if (run.error !== previous?.error) console.error(`[scheduler] reminder run failed: ${run.error}`);
    return;
  }
  if (previous?.error) console.log('[scheduler] reminder runs recovered');
  if (run.result && run.result.open + run.result.lastDay > 0) {
    console.log(`[scheduler] enqueued ${run.result.open} open and ${run.result.lastDay} last-day reminders`);
  }
}

/** The same for the receipts. */
function logReceipts(run: SchedulerRun<ReceiptRunResult>, previous: SchedulerRun<ReceiptRunResult> | null): void {
  if (run.error !== null) {
    if (run.error !== previous?.error) console.error(`[scheduler] receipt run failed: ${run.error}`);
    return;
  }
  if (previous?.error) console.log('[scheduler] receipt runs recovered');
  const { queued, again } = run.result!;
  if (queued) console.log(`[scheduler] queued ${queued} receipt${queued === 1 ? '' : 's'}`);
  if (again) console.log(`[scheduler] handed ${again} undelivered receipt${again === 1 ? '' : 's'} to the worker again`);
}

/**
 * Both jobs, each in its own loop. The health is that of the reminders, as before (the rig's launcher, its doctor and
 * the containers read it); the receipts are reported beside it and cannot make it bad.
 */
export function startJobs({ remindersMs, receiptsMs }: { remindersMs: number; receiptsMs: number }) {
  // Expire passes first, so their money is free and no reminder goes to a dead link.
  const tick = async () => {
    await expireStalePasses(now());
    return runClaimPassReminders();
  };
  const reminders = startScheduler(tick, remindersMs, logRun);
  const receipts = startScheduler(runGiftReceipts, receiptsMs, logReceipts);
  return {
    status: () => ({ ...reminders.status(), receipts: receipts.status() }),
    async stop(): Promise<void> {
      await Promise.all([reminders.stop(), receipts.stop()]);
    },
  };
}

async function main(): Promise<void> {
  let scheduler: ReturnType<typeof startJobs> | null = null;
  const health = await serveHealth(env.SCHEDULER_PORT, () => scheduler!.status());
  scheduler = startJobs({ remindersMs: env.REMINDER_INTERVAL_MS, receiptsMs: RECEIPT_INTERVAL_MS });
  console.log(
    `[scheduler] reminders every ${env.REMINDER_INTERVAL_MS} ms; health on http://127.0.0.1:${env.SCHEDULER_PORT}/health`
  );

  const shutdown = async (signal: NodeJS.Signals) => {
    console.log(`[scheduler] ${signal} received, finishing the current run`);
    await scheduler!.stop();
    await new Promise<void>((resolve) => health.close(() => resolve()));
    await prisma.$disconnect();
    process.exit(0);
  };
  // once: a second Ctrl+C falls back to the default and ends the process at once.
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

function isDirectRun(): boolean {
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isDirectRun()) {
  main().catch((error: unknown) => {
    console.error('[scheduler] failed to start:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
