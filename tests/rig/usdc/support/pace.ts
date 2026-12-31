import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EVIDENCE } from './fixture';

/**
 * The server lets one address read the organizer's pages (the project list, a project, its funding, its claim
 * passes, its payouts) 100 times a minute, and the rig does not raise that limit (server/src/middlewares/venue.ts,
 * dashboardReads). Every browser of a journey and its own API client are one address, so all of their reads are
 * counted here, in a file because a failed test gives the next one a new worker, and a test about to start waits
 * until the last minute holds few enough of them. Without this a test fails on HTTP 429 that a person never meets.
 */
const DASHBOARD_READ = /^\/api\/qr\/projects(?:\/[\w-]+(?:\/(?:funding|claim-passes))?)?\/?$|^\/api\/outbox\/projects\/[\w-]+\/payouts\/?$/;
const A_MINUTE = 100;
const file = () => resolve(EVIDENCE, 'dashboard-reads.json');

const lastMinute = (): number[] => {
  try {
    return (JSON.parse(readFileSync(file(), 'utf8')) as number[]).filter((t) => Date.now() - t < 62_000);
  } catch {
    return [];
  }
};

/** Counts one request when it is such a read. */
export function noteRead(method: string, pathname: string): void {
  if (method !== 'GET' || !DASHBOARD_READ.test(pathname)) return;
  try {
    mkdirSync(EVIDENCE, { recursive: true });
    writeFileSync(file(), JSON.stringify([...lastMinute(), Date.now()]));
  } catch {
    // Pacing only: a folder that cannot be written never fails a journey.
  }
}

/** Room the journey's own API client leaves for its pages, which cannot wait. */
const FOR_THE_PAGES = 12;
/** Counts one request of the API client when it is such a read, after waiting for room: the client can wait, a page cannot. */
export async function roomForRead(method: string, pathname: string): Promise<void> {
  if (method !== 'GET' || !DASHBOARD_READ.test(pathname)) return;
  await roomForReads(1 + FOR_THE_PAGES);
  noteRead(method, pathname);
}

/** Waits until `expected` more reads fit into the minute. Returns how long it waited, in milliseconds. */
export async function roomForReads(expected: number): Promise<number> {
  const began = Date.now();
  for (let reads = lastMinute(); reads.length + expected > A_MINUTE; reads = lastMinute()) {
    const oldest = reads[Math.min(reads.length - 1, reads.length + expected - A_MINUTE - 1)] ?? Date.now();
    await new Promise((done) => setTimeout(done, Math.max(250, oldest + 62_000 - Date.now())));
  }
  return Date.now() - began;
}
