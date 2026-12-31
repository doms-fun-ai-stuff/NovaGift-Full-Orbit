import type { BrowserContext } from '@playwright/test';

/**
 * The API answers 100 Studio reads a minute for one address (dashboardReads in server/src/middlewares/venue.ts), and on
 * a rig every browser and the test itself are one address. Four cases that fit in one minute can meet it, and then a
 * page says "Too many requests" where the case expects something else. Its answers name only what the
 * wallet has left, not the address, so the reads are counted here, and a case waits until there is room for all of its own.
 */
const LIMIT = 100;
/** A second longer than the server's window. */
const WINDOW_MS = 61_000;
const STUDIO_READ = /^\/api\/(qr\/projects(\/[\w-]+(\/(funding|claim-passes))?)?|outbox\/projects\/[\w-]+\/payouts)\/?$/;

let reads: number[] = [];

export const isStudioRead = (method: string, path: string): boolean => method === 'GET' && STUDIO_READ.test(path);

/** One request of the test itself or of a page: counted when it is a Studio read. */
export function noteStudioRead(method: string, path: string): void {
  if (isStudioRead(method, path)) reads.push(Date.now());
}

/**
 * A read of the test itself. The spec that ran just before is another process, whose reads are not in this count but in
 * the server's: a refused read waits as long as the server asks, as the Studio page does, and says so. It gives up after
 * a whole minute, and the caller then sees the refusal. What a page is refused is never hidden by this.
 */
export async function readInTurn<A extends { status: number; retryAfterMs?: number }>(read: () => Promise<A>): Promise<A> {
  const until = Date.now() + WINDOW_MS;
  for (;;) {
    const answer = await read();
    if (answer.status !== 429) return answer;
    const waitMs = Math.max(1_000, answer.retryAfterMs ?? 5_000);
    if (Date.now() + waitMs > until + 1_000) return answer;
    console.log(`[studio reads] the test's own read was refused; waiting ${Math.ceil(waitMs / 1000)} s as the server asks`);
    await new Promise((done) => setTimeout(done, waitMs));
  }
}

/** Counts what this browser reads from now on. */
export function countStudioReads(context: BrowserContext): void {
  context.on('request', (request) => noteStudioRead(request.method(), new URL(request.url()).pathname));
}

/** Waits until `need` more reads fit in the minute that ends with them, whatever minute the server counts. */
export async function roomForStudioReads(need: number): Promise<void> {
  for (;;) {
    reads = reads.filter((at) => Date.now() < at + WINDOW_MS);
    const over = reads.length + need - LIMIT;
    if (over <= 0) return;
    const waitMs = reads[over - 1] + WINDOW_MS - Date.now();
    console.log(`[studio reads] ${reads.length} in the last minute; waiting ${Math.ceil(waitMs / 1000)} s for room for ${need} more`);
    await new Promise((done) => setTimeout(done, waitMs));
  }
}
