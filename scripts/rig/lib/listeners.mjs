// What the running rig listens on. A rehearsal copy is private: every listener must be on 127.0.0.1 or ::1. The one
// exception is the web app with RIG_PUBLIC_ORIGIN, which the owner sets to let a phone in; the phone reaches the API
// through the web app's proxy, so nothing else ever needs another address. Read from the kernel's own table, not from
// settings, so a server that ignores its setting is still found.
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';

const PRIVATE = new Set(['127.0.0.1', '::1']);
const LISTEN = '0A';

/** The kernel prints an address as 32-bit words, each with its bytes reversed (on the little-endian machines Node runs on). */
function addressOf(hex) {
  const bytes = hex.match(/.{8}/g).flatMap((word) => word.match(/../g).reverse()).map((byte) => parseInt(byte, 16));
  if (bytes.length === 4) return bytes.join('.');
  const groups = Array.from({ length: 8 }, (_, i) => ((bytes[2 * i] << 8) | bytes[2 * i + 1]).toString(16));
  // URL parsing shortens an IPv6 address the usual way ([::], [::1]).
  return new URL(`http://[${groups.join(':')}]`).hostname.slice(1, -1);
}

/** The listening rows of /proc/net/tcp or tcp6: { address, port, inode }. */
export function parseListeners(table) {
  return table.split('\n').slice(1).map((line) => line.trim().split(/\s+/)).filter((cells) => cells[3] === LISTEN).map((cells) => {
    const [address, port] = cells[1].split(':');
    return { address: addressOf(address), port: parseInt(port, 16), inode: cells[9] };
  });
}

const attempt = (read, otherwise) => {
  try {
    return read();
  } catch {
    return otherwise; // The process ended meanwhile, or belongs to someone else.
  }
};

/** Socket inode to process group, for the processes this user may look at. */
function socketGroups() {
  const groups = new Map();
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    const sockets = attempt(() => readdirSync(`/proc/${pid}/fd`), []).map((fd) => attempt(() => readlinkSync(`/proc/${pid}/fd/${fd}`), ''));
    const inodes = sockets.map((link) => /^socket:\[(\d+)\]$/.exec(link)?.[1]).filter(Boolean);
    if (!inodes.length) continue;
    // "pid (name) state parent group ...": the name may hold spaces and brackets, so count from its end.
    const group = attempt(() => Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop().split(' ')[2]), null);
    for (const inode of inodes) groups.set(inode, group);
  }
  return groups;
}

/** Every TCP listener on this machine as { address, port, group }, or null where there is no /proc to read (macOS). */
export function readListeners() {
  const tables = ['/proc/net/tcp', '/proc/net/tcp6'].map((path) => attempt(() => readFileSync(path, 'utf8'), null));
  if (tables[0] === null) return null;
  const groups = socketGroups();
  return tables.filter(Boolean).flatMap(parseListeners).map(({ address, port, inode }) => ({ address, port, group: groups.get(inode) ?? null }));
}

/**
 * The rig's own listeners: those on its ports ({ name: port }), and any other port opened by the same processes (each
 * rig process runs in its own process group).
 */
export function rigListeners(listeners, ports) {
  const names = new Map(Object.entries(ports).map(([name, port]) => [port, name]));
  const groups = new Map(listeners.filter((l) => names.has(l.port) && l.group).map((l) => [l.group, names.get(l.port)]));
  return listeners.filter((l) => names.has(l.port) || groups.has(l.group))
    .map((l) => ({ name: names.get(l.port) ?? groups.get(l.group), address: l.address, port: l.port, own: names.has(l.port) }));
}

/** One line for each listener another machine could reach. publicWeb: RIG_PUBLIC_ORIGIN is set, so the web app may be. */
export function exposureProblems(found, { publicWeb = false } = {}) {
  return found.filter((l) => !PRIVATE.has(l.address) && !(publicWeb && l.own && l.name === 'web'))
    .map((l) => `${l.name} listens on ${l.address} port ${l.port}, so other machines can reach it; it must listen on 127.0.0.1`);
}
