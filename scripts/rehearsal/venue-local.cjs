// Preload in the isolated venue rehearsal only. Bind loopback even on unspecified hosts.
const net = require('node:net');

const assert = require('node:assert/strict');
const offset = Number(process.env.RIG_PORT_OFFSET);
assert(
  Number.isInteger(offset) && offset >= 1000 && offset <= 20000 && !process.env.RIG_PUBLIC_ORIGIN
);
process.env.NOVAGIFT_VENUE_LOCAL = '1';
const allowed = new Set([
  9,
  ...[24000, 24002, 24003, 24025, 24080, 25173, 25432].map((x) => x + offset),
]);
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...a) {
  if (typeof a[0] === 'object' && a[0] && 'port' in a[0]) a[0] = { ...a[0], host: '127.0.0.1' };
  if (typeof a[0] === 'number' || /^\d+$/.test(String(a[0]))) {
    if (typeof a[1] === 'string') a[1] = '127.0.0.1';
    else a.splice(1, 0, '127.0.0.1');
  }
  return listen.apply(this, a);
};
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...a) {
  const b = Array.isArray(a[0]) ? a[0] : a;
  const opts =
    typeof b[0] === 'object'
      ? b[0]
      : { port: b[0], host: typeof b[1] === 'string' ? b[1] : undefined };
  if (
    !opts?.path &&
    (!allowed.has(Number(opts?.port)) ||
      !['127.0.0.1', 'localhost', '::1'].includes(opts?.host ?? 'localhost'))
  ) {
    throw new Error('Venue simulation blocked nonlocal or unexpected port');
  }
  return connect.apply(this, a);
};
