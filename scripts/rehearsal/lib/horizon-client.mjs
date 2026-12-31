// The rehearsal's one Horizon client. Every Horizon (and Friendbot) request the
// rehearsal makes goes through one instance of it, so the whole process stays
// under a request rate and a request budget:
// - at most `ratePerSecond` request starts a second (2 by default),
// - at most `budget` requests in total; one more throws BudgetExhausted
//   before anything is sent,
// - HTTP 429 on a read means "unknown": wait (Retry-After, else a backoff) and
//   read again; after `max429` 429s in a row the client stops (RateLimited).
//   A 429 on a submission is handed back to the caller, which must reconcile
//   against the ledger: it is never a reason to resend.
// fetch, sleep and the clock are injectable for tests.
import { setTimeout as pause } from 'node:timers/promises';

export class BudgetExhausted extends Error {}
export class RateLimited extends Error {}
export class HorizonUnreachable extends Error {}

export function createHorizonClient({
  baseUrl,
  ratePerSecond = 2,
  budget = 1500,
  max429 = 5,
  backoffMs = 2000,
  maxBackoffMs = 60_000,
  readRetries = 3,
  timeoutMs = 20_000,
  fetchImpl = fetch,
  sleep = pause,
  now = () => Date.now(),
  onEvent = () => {},
} = {}) {
  if (!baseUrl) throw new Error('createHorizonClient needs a baseUrl');
  const base = baseUrl.replace(/\/$/, '');
  const interval = Math.ceil(1000 / ratePerSecond);
  let used = 0;
  let nextStart = 0;
  let queue = Promise.resolve();
  let consecutive429 = 0;

  /** Waits for this request's slot. Slots are handed out in call order. */
  function slot() {
    const turn = queue.then(async () => {
      if (used >= budget) throw new BudgetExhausted(`Horizon request budget of ${budget} is used up; stopping`);
      const wait = nextStart - now();
      if (wait > 0) await sleep(wait);
      nextStart = Math.max(now(), nextStart) + interval;
      used += 1;
    });
    queue = turn.catch(() => {});
    return turn;
  }

  const urlOf = (path) => (/^https?:\/\//.test(path) ? path : base + (path.startsWith('/') ? path : '/' + path));

  async function once(method, path, body) {
    await slot();
    const init = {
      method,
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      ...(body ? { body } : {}),
    };
    const res = await fetchImpl(urlOf(path), init);
    const text = await res.text().catch(() => '');
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const retryAfter = Number(res.headers?.get?.('retry-after'));
    return { status: res.status, body: json, retryAfterMs: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null };
  }

  /**
   * A read. Returns { status, body } for any answer but 429 (404 included).
   * 429 and network errors are retried after a wait; reads are always safe to repeat.
   */
  async function get(path) {
    let networkFailures = 0;
    for (;;) {
      let answer;
      try {
        answer = await once('GET', path);
      } catch (error) {
        if (error instanceof BudgetExhausted) throw error;
        networkFailures += 1;
        onEvent({ type: 'network-error', path, message: error.message });
        if (networkFailures > readRetries) throw new HorizonUnreachable(`Horizon unreachable after ${networkFailures} tries: ${error.cause?.code ?? error.message}`);
        await sleep(backoffMs * networkFailures);
        continue;
      }
      if (answer.status !== 429) {
        consecutive429 = 0;
        return answer;
      }
      consecutive429 += 1;
      onEvent({ type: '429', path, consecutive: consecutive429 });
      if (consecutive429 >= max429) throw new RateLimited(`Horizon answered HTTP 429 ${consecutive429} times in a row; stopping (unknown, not a failure)`);
      await sleep(answer.retryAfterMs ?? Math.min(maxBackoffMs, backoffMs * 2 ** (consecutive429 - 1)));
    }
  }

  /**
   * A transaction submission: exactly one POST, never repeated here. Returns
   * { status, body }, or { status: null, lost: true, error } when no answer came
   * back (timeout, dropped connection). The caller reconciles anything but a
   * definite answer.
   */
  async function submit(envelopeXdr) {
    try {
      const answer = await once('POST', '/transactions', 'tx=' + encodeURIComponent(envelopeXdr));
      if (answer.status === 429) consecutive429 += 1;
      return answer;
    } catch (error) {
      if (error instanceof BudgetExhausted) throw error;
      return { status: null, lost: true, error: error.cause?.code ?? error.name ?? error.message };
    }
  }

  return {
    baseUrl: base,
    get,
    submit,
    get used() {
      return used;
    },
    get remaining() {
      return budget - used;
    },
    budget,
  };
}
