// Small read-only Horizon and Friendbot helpers shared by the wallets tool,
// the doctor and the launcher. fetch and sleep are injectable for unit tests.
import { setTimeout as pause } from 'node:timers/promises';

const STROOPS_PER_XLM = 10_000_000n;
export const xlm = (whole) => BigInt(whole) * STROOPS_PER_XLM;

/** Parses a Horizon amount such as "10000.0000000" into exact stroops. */
export function toStroops(amount) {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(amount));
  if (!match) throw new Error(`Not a Stellar amount: ${amount}`);
  return BigInt(match[1]) * STROOPS_PER_XLM + BigInt((match[2] ?? '').padEnd(7, '0'));
}

export function formatXlm(stroops) {
  const whole = stroops / STROOPS_PER_XLM;
  const fraction = (stroops % STROOPS_PER_XLM).toString().padStart(7, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction} XLM` : `${whole} XLM`;
}

async function getJson(url, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

export async function horizonRoot(horizonUrl, opts) {
  const { status, body } = await getJson(horizonUrl, opts);
  if (status !== 200 || !body) throw new Error(`Horizon root answered HTTP ${status}`);
  return body;
}

export async function latestLedger(horizonUrl, opts) {
  const { status, body } = await getJson(`${horizonUrl}/ledgers?order=desc&limit=1`, opts);
  const record = body?._embedded?.records?.[0];
  if (status !== 200 || !record) throw new Error(`Horizon ledgers answered HTTP ${status}`);
  return {
    sequence: Number(record.sequence),
    closedAt: record.closed_at,
    baseReserveStroops: BigInt(record.base_reserve_in_stroops ?? 5_000_000),
  };
}

/** Returns the account record, or null when the account does not exist (HTTP 404). */
export async function loadAccount(horizonUrl, accountId, opts) {
  const { status, body } = await getJson(`${horizonUrl}/accounts/${encodeURIComponent(accountId)}`, opts);
  if (status === 404) return null;
  if (status !== 200 || !body) throw new Error(`Horizon account lookup answered HTTP ${status}`);
  return body;
}

export function nativeBalance(account) {
  const native = account.balances?.find((b) => b.asset_type === 'native');
  return native ? toStroops(native.balance) : 0n;
}

/** Spendable XLM: balance minus the minimum balance and any selling liabilities. */
export function spendable(account, baseReserveStroops) {
  const native = account.balances?.find((b) => b.asset_type === 'native');
  const selling = native?.selling_liabilities ? toStroops(native.selling_liabilities) : 0n;
  const entries = 2n + BigInt(account.subentry_count ?? 0) + BigInt(account.num_sponsoring ?? 0) - BigInt(account.num_sponsored ?? 0);
  return nativeBalance(account) - entries * baseReserveStroops - selling;
}

class FriendbotRefused extends Error {}

/**
 * Asks Friendbot to create and fund an account. Retries network errors, HTTP 429
 * and 5xx with exponential backoff; an "already funded" answer counts as done.
 */
export async function friendbotFund(friendbotUrl, accountId, {
  fetchImpl = fetch,
  sleep = pause,
  attempts = 5,
  baseDelayMs = 2000,
  onRetry = () => {},
} = {}) {
  for (let attempt = 1; ; attempt += 1) {
    let reason;
    try {
      const { status, body } = await getJson(`${friendbotUrl}?addr=${encodeURIComponent(accountId)}`, { fetchImpl, timeoutMs: 30_000 });
      if (status >= 200 && status < 300) return { created: true, hash: body?.hash ?? null };
      if (status === 400 && /already/i.test(JSON.stringify(body ?? {}))) return { created: false, hash: null };
      if (status !== 429 && status < 500) throw new FriendbotRefused(`Friendbot refused the request (HTTP ${status})`);
      reason = `HTTP ${status}`;
    } catch (error) {
      if (error instanceof FriendbotRefused) throw error;
      reason = error.message;
    }
    if (attempt >= attempts) throw new Error(`Friendbot failed after ${attempts} attempts (last: ${reason})`);
    const delayMs = baseDelayMs * 2 ** (attempt - 1);
    onRetry({ attempt, reason, delayMs });
    await sleep(delayMs);
  }
}
