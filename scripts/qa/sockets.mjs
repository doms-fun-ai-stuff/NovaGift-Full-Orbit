// An outer look at the page run (scripts/qa/page.mjs): which network sockets the run's own programs hold, asked of
// the system itself (ss, ps) again and again while the page's part runs. The interception sees what the PAGE asks;
// this sees what the PROGRAMS do: this harness, the development server it starts, the browser it starts. It is a
// sample taken every quarter of a second, not a trace. WHAT IT CAN SAY: at each sample that could be read, which of
// the run's programs listened where and which was connected to an address that is not this machine. WHAT IT CANNOT:
//   - a connection that opened and closed between two samples is not seen;
//   - a tick that came while the sample before it was still being read is skipped (counted: ticksSkipped);
//   - a socket for which the system names no program (the program has gone, or is not this user's to see) cannot be
//     given to any program and is in no finding (counted: socketsWithNoProgramNamed);
//   - it knows addresses, not names: it can say "off this machine", never "this is Horizon".
import { execFile } from 'node:child_process';

const run = (file, args) =>
  new Promise((done) => {
    execFile(file, args, { timeout: 4000, maxBuffer: 8 * 1024 * 1024, env: { PATH: '/usr/bin:/bin' } }, (error, stdout) => done(error ? null : String(stdout)));
  });

/** The host of "address:port" as ss prints it: 127.0.0.1:80, [::1]:80, *:80, 0.0.0.0:*, 10.0.0.2%eth0:80. */
export function hostOf(addressAndPort) {
  const text = String(addressAndPort ?? '');
  const cut = text.lastIndexOf(':');
  const host = (cut < 0 ? text : text.slice(0, cut)).replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const port = cut < 0 ? '' : text.slice(cut + 1);
  return { host, port };
}
/** An address of this machine itself: 127.0.0.0/8, ::1, or the v4 loopback written as a v6 address. */
export const onThisMachine = (host) => /^127\.\d+\.\d+\.\d+$/.test(host) || host === '::1' || /^::ffff:127\.\d+\.\d+\.\d+$/i.test(host);
/** "Every address": what a socket that is open to more than this machine is bound to. */
const everyAddress = (host) => host === '*' || host === '0.0.0.0' || host === '::';

/** The lines of "ss -H -t -u -a -n -p": [{ protocol, state, local, peer, pids }]. A line it cannot read is kept as { unread }. */
export function readSs(text) {
  const sockets = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    const [protocol, state, , , local, peer] = line.trim().split(/\s+/);
    const pids = [...line.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1]));
    if (!['tcp', 'udp'].includes(protocol) || !local || !peer) sockets.push({ unread: line.trim().slice(0, 120), pids });
    else sockets.push({ protocol, state, local, peer, pids });
  }
  return sockets;
}
/** The lines of "ps -e -o pid=,ppid=,comm=": a Map of pid to { parent, name }. */
export function readPs(text) {
  const programs = new Map();
  for (const line of String(text ?? '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) programs.set(Number(m[1]), { parent: Number(m[2]), name: m[3].trim() });
  }
  return programs;
}
/** Which of the run's programs a process is, or null: this harness, the development server (and its children), the browser, or another child of this harness. */
export function programOf(pid, programs, { harness, developmentServer }) {
  // (pids may also carry pagePort: the page's own port, the one address the browser may be connected to: see findings)
  let at = pid;
  const path = [];
  for (let i = 0; i < 64 && programs.has(at); i++) {
    path.push(at);
    if (at === developmentServer) return 'the development server';
    if (at === harness) {
      if (pid === harness) return 'this harness';
      const name = programs.get(pid).name;
      return /chrom|headless/i.test(name) || path.some((p) => /chrom|headless/i.test(programs.get(p).name)) ? 'the browser' : 'another child of this harness (' + name.slice(0, 30) + ')';
    }
    at = programs.get(at).parent;
  }
  return null;
}
/**
 * One sample read: for each of the run's programs, where it listens beyond this machine and what it is connected to
 * off this machine. Returns [{ program, kind: 'listens beyond this machine' | 'connected off this machine' | 'unread', what }].
 */
export function findings(ssText, psText, pids) {
  const programs = readPs(psText);
  const found = [];
  let own = 0;
  let unattributed = 0;
  for (const socket of readSs(ssText)) {
    if (socket.pids.length === 0) unattributed += 1;
    for (const pid of socket.pids) {
      const program = programOf(pid, programs, pids);
      if (!program) continue;
      own += 1;
      if (socket.unread) {
        found.push({ program, kind: 'unread', what: socket.unread });
        continue;
      }
      const local = hostOf(socket.local);
      const peer = hostOf(socket.peer);
      const connected = peer.port !== '*' && peer.port !== '' && !everyAddress(peer.host);
      if (connected && !onThisMachine(peer.host)) found.push({ program, kind: 'connected off this machine', what: socket.protocol + ' ' + peer.host + ':' + peer.port });
      // THE BROWSER, when the caller says which port it may be connected to on this machine (pids.pagePort: its own
      // page's port, or null for NONE AT ALL): a connection of the browser to any other port of this machine is a
      // finding too. (Without pagePort among the pids nothing on this machine is judged.)
      if (connected && onThisMachine(peer.host) && program === 'the browser' && 'pagePort' in pids && peer.port !== String(pids.pagePort)) {
        found.push({ program, kind: 'connected on this machine where it may not be', what: socket.protocol + ' ' + peer.host + ':' + peer.port });
      }
      if (!connected && !onThisMachine(local.host)) found.push({ program, kind: 'listens beyond this machine', what: socket.protocol + ' ' + socket.local });
    }
  }
  return { found, own, unattributed };
}

/**
 * Starts the look. pids: { harness, developmentServer }. Returns { stop(): summary }. The summary: how many samples
 * were read and how many could not be; how many sockets of the run's programs were seen in all; and every finding,
 * once: [program, kind, what]. A sample that could not be read is counted and said, never passed over.
 */
export function watchSockets(pids, everyMs = 250) {
  let samples = 0;
  let unreadable = 0;
  let seen = 0;
  let unattributed = 0;
  let skipped = 0;
  let busy = false;
  const all = new Map();
  const once = async () => {
    if (busy) {
      skipped += 1;
      return;
    }
    busy = true;
    try {
      const [ss, ps] = await Promise.all([run('/usr/bin/ss', ['-H', '-t', '-u', '-a', '-n', '-p']), run('/usr/bin/ps', ['-e', '-o', 'pid=,ppid=,comm='])]);
      if (ss === null || ps === null) unreadable += 1;
      else {
        samples += 1;
        const { found, own, unattributed: unnamed } = findings(ss, ps, pids);
        seen += own;
        unattributed += unnamed;
        for (const one of found) all.set(one.program + '|' + one.kind + '|' + one.what, one);
      }
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(once, everyMs);
  timer.unref?.();
  once();
  return {
    stop: async () => {
      clearInterval(timer);
      for (let i = 0; i < 40 && busy; i++) await new Promise((r) => setTimeout(r, 50));
      await once();
      return { everyMs, samples, unreadable, ticksSkipped: skipped, socketsOfTheRunsProgramsSeen: seen, socketsWithNoProgramNamed: unattributed, findings: [...all.values()].map((one) => [one.program, one.kind, one.what]) };
    },
  };
}
