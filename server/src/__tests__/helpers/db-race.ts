import type { Prisma } from '@prisma/client';
import type request from 'supertest';
import { setTimeout as delay } from 'node:timers/promises';

// The runner gives the serial suites a private database. Count blocked sessions, including
// a project update waiting on a transaction ID (those locks have no database OID themselves).
export async function waitForBlocked(tx: Prisma.TransactionClient, expected: number) {
  const deadline = Date.now() + 3_000;
  for (;;) {
    const [{ waiting }] = await tx.$queryRaw<{ waiting: number }[]>`
      SELECT count(DISTINCT pid)::int AS waiting FROM pg_locks
      WHERE NOT granted AND pid IN (
        SELECT pid FROM pg_locks WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
      )`;
    if (waiting === expected) return;
    if (Date.now() >= deadline) throw new Error(`Expected ${expected} blocked requests, observed ${waiting}`);
    await delay(10);
  }
}

/** Hold writes and locking reads, allow ordinary reads, then release only after the requests overlap. */
export async function raceBehindLock(
  table: 'Notification' | 'QrEvent' | 'VerifiedName',
  start: () => [request.Test, request.Test],
  endProject?: () => request.Test,
) {
  // Keep all of the application's pool available to the concurrent requests.
  const { PrismaClient } = await import('@prisma/client');
  const blocker = new PrismaClient();
  const pending: Promise<PromiseSettledResult<request.Response>[]>[] = [];
  const launch = (requests: request.Test[]) => {
    pending.push(Promise.allSettled(requests.map((req) => req.timeout({ deadline: 10_000 }))));
  };
  let completed: PromiseSettledResult<request.Response>[];
  try {
    await blocker.$transaction(async (tx) => {
      if (table === 'Notification') await tx.$executeRaw`LOCK TABLE "Notification" IN EXCLUSIVE MODE`;
      else if (table === 'VerifiedName') await tx.$executeRaw`LOCK TABLE "VerifiedName" IN EXCLUSIVE MODE`;
      else await tx.$executeRaw`LOCK TABLE "QrEvent" IN EXCLUSIVE MODE`;
      launch(start());
      await waitForBlocked(tx, 2);
      if (endProject) {
        // Claim and issue now hold their project share locks. End must wait for them.
        launch([endProject()]);
        await waitForBlocked(tx, 3);
      }
    }, { timeout: 10_000 });
  } finally {
    // Drain even on a failed overlap check, after the transaction has released its lock.
    await blocker.$disconnect();
    completed = (await Promise.all(pending)).flat();
  }
  return completed.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}
