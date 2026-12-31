// Six people in one room are one address to the server, and it counts some requests for each address. This keeps the
// requests of the six-person run inside those limits the way six people have to, by waiting, and says where it waited.
// New projects and events take their turn in creation-turns.mjs, with everything else that runs on the rig.

/** The server allows 100 a minute for one address (dashboardReads in server/src/middlewares/venue.ts); a few are left for a person who looks at Studio meanwhile. */
export const STUDIO_READS_A_MINUTE = 90;
/**
 * With verified usernames on, the server looks an account up on the ledger at a sign-in, when a username is taken and when
 * a gift goes to one: two looks a second at most, one of them for sign-ins (server/src/lib/identity-ledger.ts). Past that
 * it does not queue: the session is "not checked" and cannot use usernames, or the request is answered 503. People are
 * slower than that; requests are not.
 */
const LOOK_MS = 1200;
/** A second longer than the server's window, which opens with the first request that arrives. */
const WINDOW_MS = 61_000;

const STUDIO = [/^\/api\/qr\/projects(?:\/[\w-]+(?:\/(?:funding|claim-passes))?)?\/?$/, /^\/api\/outbox\/projects\/[\w-]+\/payouts\/?$/];
/** Whether the server counts this request as a Studio read. */
export const isStudioRead = (method, path, signedIn) => method === 'GET' && signedIn && STUDIO.some((pattern) => pattern.test(path));

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** `waited(why, ms)` is told of every wait. */
export function createPace({ now = Date.now, sleep = pause, waited = () => {} } = {}) {
  let recent = [];
  let busiest = 0;
  let lastLook = -Infinity;
  /** One Studio read that is on its way. A page's own reads cannot be held back, only counted. */
  function noteStudioRead() {
    recent = recent.filter((at) => now() - at < WINDOW_MS);
    recent.push(now());
    busiest = Math.max(busiest, recent.length);
  }
  /** Ends when `need` more Studio reads fit into the last minute. */
  async function roomForStudio(need) {
    if (need > STUDIO_READS_A_MINUTE) throw new Error(need + ' Studio reads can never fit into one minute');
    recent = recent.filter((at) => now() - at < WINDOW_MS);
    const over = recent.length + need - STUDIO_READS_A_MINUTE;
    if (over <= 0) return;
    const ms = recent[over - 1] + WINDOW_MS - now();
    waited('Studio reads: ' + recent.length + ' in the last minute from one address', ms);
    await sleep(ms);
  }
  return {
    noteStudioRead,
    roomForStudio,
    /** Sends a request that needs a look at an account, once the last such request was ANSWERED more than a second ago. */
    async accountLook(send) {
      const ms = lastLook + LOOK_MS - now();
      if (ms > 0) await sleep(ms);
      try {
        return await send();
      } finally {
        lastLook = now();
      }
    },
    /** Ends when one more Studio read fits into the last minute. */
    async studioRead() {
      await roomForStudio(1);
      noteStudioRead();
    },
    /** The most Studio reads in any minute so far. */
    busiest: () => busiest,
  };
}
