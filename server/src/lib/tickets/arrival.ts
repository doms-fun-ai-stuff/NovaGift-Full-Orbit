// Allow one existing foreground guest-view request to wait for entry. No
// transaction or connection is held while idle. One indexed lookup covers
// every waiting guest, including admissions committed on other API processes.
import type { Response } from 'express';
import { prisma } from '../../db/client.js';

const waiting = new Map<string, Set<() => void>>();
const MAX_WAITERS = 256;
const BATCH_MS = 750;
const WAIT_MS = 29_000;
let count = 0;
let timer: NodeJS.Timeout | undefined;
let reading = false;

function schedule() {
  if (!count || timer || reading) return;
  timer = setTimeout(async () => {
    timer = undefined;
    reading = true;
    const ids = [...waiting.keys()];
    try {
      const entries = await prisma.ticketAdmission.findMany({
        where: { guestId: { in: ids } },
        select: { guestId: true },
      });
      for (const { guestId } of entries) {
        for (const done of waiting.get(guestId) ?? []) done();
      }
    } catch {
      // A missed wake-up never determines attendance. The route must still
      // authorize the session again and load its canonical guest view.
      for (const id of ids) for (const done of waiting.get(id) ?? []) done();
    } finally {
      reading = false;
      schedule();
    }
  }, BATCH_MS);
  timer.unref();
}

export function waitForAdmission(guestId: string | string[], res: Response): Promise<void> {
  // One connection can follow the live tickets of one authorized collection.
  // Bound the total indexed work as well as the number of idle connections.
  const ids = (typeof guestId === 'string' ? [guestId] : guestId).slice(0, MAX_WAITERS - count);
  if (!ids.length || res.destroyed) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      for (const id of ids) {
        const group = waiting.get(id);
        if (group?.delete(finish) && !group.size) waiting.delete(id);
      }
      count -= ids.length;
      clearTimeout(deadline);
      res.off('close', finish);
      if (!count && timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      resolve();
    };
    const deadline = setTimeout(finish, WAIT_MS);
    deadline.unref();
    count += ids.length;
    for (const id of ids) {
      const group = waiting.get(id) ?? new Set<() => void>();
      group.add(finish);
      waiting.set(id, group);
    }
    res.once('close', finish);
    schedule();
  });
}
