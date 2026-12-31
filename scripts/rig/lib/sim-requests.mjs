// Simulator diagnostics only. No paths, addresses, headers or ledger data are retained.
const HOUR = 3600;
export const senders = ['api', 'worker', 'scheduler', 'browser', 'other'];
export const kinds = ['account', 'transaction', 'operations', 'payments', 'fee', 'submit', 'path', 'root', 'other'];

function sender(headers) {
  const marked = headers['x-novagift-sender'];
  if (marked !== undefined) return senders.includes(marked) ? marked : 'other';
  if (headers.origin !== undefined || /Mozilla\/|Chrome\/|Safari\/|Firefox\/|Opera\//i.test(headers['user-agent'])) return 'browser';
  return 'other';
}

function kind(method, parts) {
  const [resource, , page] = parts;
  if (method === 'POST' && resource === 'transactions' && parts.length === 1) return 'submit';
  if (method !== 'GET') return 'other';
  if (!resource) return 'root';
  if (resource === 'accounts' && parts.length === 2) return 'account';
  if (page === 'operations' || resource === 'operations') return 'operations';
  if (page === 'payments' || resource === 'payments') return 'payments';
  if (resource === 'transactions' || page === 'transactions') return 'transaction';
  if (resource === 'fee_stats') return 'fee';
  if (resource === 'paths') return 'path';
  return 'other';
}

export class RequestWindow {
  buckets = new Float64Array(HOUR);
  second = 0;
  rolling = 0;
  peakHour = 0;
  peakSecond = 0;
  requests = 0;
  byKind = Object.fromEntries(kinds.map(name => [name, 0]));

  add(second, kind) {
    if (second - this.second >= HOUR) {
      this.buckets.fill(0);
      this.rolling = 0;
      this.second = second;
    }
    // Only advance through elapsed seconds, never through individual requests.
    while (this.second < second) {
      const index = ++this.second % HOUR;
      this.rolling -= this.buckets[index];
      this.buckets[index] = 0;
    }
    this.requests++;
    this.byKind[kind]++;
    this.peakHour = Math.max(this.peakHour, ++this.rolling);
    this.peakSecond = Math.max(this.peakSecond, ++this.buckets[second % HOUR]);
  }

  snapshot() {
    return { requests: this.requests, byKind: { ...this.byKind }, peakSecond: this.peakSecond, peakHour: this.peakHour };
  }
}

export function requestCounter(now = () => performance.now()) {
  let total, bySender;
  function reset() {
    total = new RequestWindow();
    bySender = Object.fromEntries(senders.map(name => [name, new RequestWindow()]));
  }
  reset();
  return {
    reset,
    record(method, parts, headers) {
      try {
        if (parts[0] === '__sim' || parts[0] === 'friendbot') return;
        const source = sender(headers);
        const type = kind(method, parts);
        const second = Math.floor(now() / 1000);
        bySender[source].add(second, type);
        total.add(second, type);
      } catch {
        // Observations must never interfere with the simulated ledger.
      }
    },
    snapshot() {
      return {
        bySender: Object.fromEntries(senders.map(name => [name, bySender[name].snapshot()])),
        total: total.snapshot(),
      };
    },
  };
}
