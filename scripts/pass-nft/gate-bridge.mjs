// A network of its own for the browser of demo-clicks.mjs, with one way out. The loopback gate (loopback-gate.mjs) is that
// browser's proxy, and a proxy is something that a browser obeys. This file is there for one that does not. Bubblewrap starts
// Chromium in a new network namespace, and the kernel then holds its whole process tree there: no network device but a
// loopback of its own, on which nothing of this computer listens. The one way out is a socket file, and behind that is the
// gate, in the journey's process. Chromium cannot take a file for its proxy, so a small program stands between the two:
//
//   Chromium  ->  the bridge, 127.0.0.1:18080 in the namespace  ->  <private folder>/gate.sock  ->  the gate  ->  the demo
//
// The first part below is for the journey, outside. The second part is the bridge, which runs inside:
//   node gate-bridge.mjs <socket file> <port> -- <Chromium> <Chromium's arguments>
// Playwright starts a wrapper of two lines (wrapperText) in Chromium's place, and that starts bubblewrap with this command.
//
// What bubblewrap is asked for, and why:
//   --unshare-net            the namespace itself.
//   --unshare-pid, --proc    a process tree of its own. The kernel ends all of it when its first process ends, and no other
//                            program of this computer can be seen or signalled from inside.
//   --dev-bind / /           the files as they are, for Chromium's libraries, its fonts and its profile in the temporary folder.
//   --tmpfs /run             but for an empty /run: there are the socket files of Docker, of the system's message bus and of
//                            WSL's door to Windows, and each of these would be a way out that is no network.
//   --die-with-parent        nothing stays behind when the journey's process ends.
// Not --new-session: Playwright ends a browser that hangs by ending its process group, and has made it a session already.
// Not the namespaces for the computer's name and for System V memory: neither is a way out.
//
// What this does not do. It is a wall for the network and none for files: the browser can still open what the user who
// started it can, and that is also true of socket files outside /run. The kernel's sockets between a virtual machine and its
// host (vsock, which WSL has) belong to no network namespace.
import { spawn } from 'node:child_process';
import { accessSync, closeSync, constants, lstatSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { constants as system, networkInterfaces, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BWRAP = '/usr/bin/bwrap';
/** Where the bridge listens in the namespace. Nothing else is there, so it can always be the same port. */
const PORT = 18_080;
/** Chromium's proxy, for Playwright's `proxy` option. */
export const BRIDGE_SERVER = `http://127.0.0.1:${PORT}`;

/** What is in the private folder: the gate's socket file, the wrapper, and what the bridge saw before it started Chromium. */
const SOCKET = 'gate.sock';
const WRAPPER = 'chromium';
const REPORT = 'network.json';
/** The bridge's own exit code when it did not start Chromium. After that it ends with Chromium's. */
const NOT_STARTED = 90;

// ---------------------------------------------------------------- rules, without a process

/**
 * Whether each of these network devices is a loopback one. The list is Node's (os.networkInterfaces()): the devices that are
 * up, with their addresses. The kernel's own mark decides and not the name, which could be any. No device at all is a no.
 */
export function onlyLoopback(devices) {
  const lists = Object.values(devices);
  return lists.length > 0 && lists.every((addresses) => addresses?.length > 0 && addresses.every(({ internal }) => internal === true));
}

/** Whether the wrapper can name this path: a whole one, without a quote or a line break, and not in a place that is covered inside. */
const canBeNamed = (path) => isAbsolute(path) && !/['"\n\r\0]/.test(path) && !/^\/(?:run|proc)(?:\/|$)/.test(path);

/** The wrapper that is started in Chromium's place. A path that it cannot name is refused, not written in some cleverer way. */
export function wrapperText({ node, bridge, socketFile, chromium }) {
  if (![node, bridge, socketFile, chromium].every(canBeNamed)) throw new TypeError('The wrapper cannot name one of the paths.');
  const namespace = `${BWRAP} --unshare-net --unshare-pid --dev-bind / / --proc /proc --tmpfs /run --die-with-parent`;
  return `#!/bin/sh\nexec ${namespace} -- '${node}' '${bridge}' '${socketFile}' ${PORT} -- '${chromium}' "$@"\n`;
}

/**
 * The names of the devices that the bridge saw. Null unless its report says that they were loopback ones only, and that it
 * was in another network namespace than `outside`, the reader's own: a loopback device that this computer shares is no wall.
 */
export function devicesReported(report, outside) {
  try {
    const { namespace, devices, loopbackOnly } = JSON.parse(report);
    const apart = /^net:\[\d+\]$/.test(namespace) && namespace !== outside;
    const named = Array.isArray(devices) && devices.length > 0 && devices.every((name) => /^[\w.@-]{1,15}$/.test(name));
    return apart && named && loopbackOnly === true ? devices : null;
  } catch {
    return null; // no report, or none that can be read
  }
}

// ---------------------------------------------------------------- for the journey, outside the namespace

/** Whether this computer has what is needed. Whether the kernel lets this user make a namespace shows only when it is asked. */
export function namespacePossible() {
  try {
    accessSync(BWRAP, constants.X_OK);
    return process.platform === 'linux';
  } catch {
    return false;
  }
}

/** The network namespace that this process is in. */
export const networkNamespace = () => readlinkSync('/proc/self/ns/net');

/**
 * A new folder for one run, in the system's temporary folder. mkdtemp makes it so that this user alone can open it (mode
 * 700), and with it the gate's socket file. `remove` deletes it with what is in it, but only while the folder at that place
 * is the one that was made here. It answers whether the folder is gone.
 */
export function makePrivateFolder() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'keepsake-gate-')));
  const made = lstatSync(path);
  return {
    path,
    socketFile: join(path, SOCKET),
    remove() {
      try {
        const there = lstatSync(path, { throwIfNoEntry: false });
        if (!there) return true;
        if (!there.isDirectory() || there.ino !== made.ino || there.dev !== made.dev) return false;
        rmSync(path, { recursive: true, force: true });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** Writes the wrapper for this Chromium into the private folder and answers its path, for Playwright's `executablePath`. */
export function writeWrapper(folder, chromium) {
  const path = join(folder, WRAPPER);
  const text = wrapperText({ node: process.execPath, bridge: fileURLToPath(import.meta.url), socketFile: join(folder, SOCKET), chromium });
  writeFileSync(path, text, { mode: 0o700, flag: 'wx' });
  return path;
}

/** What the bridge wrote into the private folder before it started Chromium, or null when there is nothing. */
export function readReport(folder) {
  try {
    return readFileSync(join(folder, REPORT), 'utf8');
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the bridge, inside the namespace

/** Joins two connections, both ways, until they are closed. An error of one ends both and is told to nobody. */
function joinUp(one, other) {
  for (const [from, to] of [[one, other], [other, one]]) {
    from.on('error', () => {});
    from.pipe(to);
    from.once('close', () => to.destroySoon()); // what was already read of `from` still arrives
  }
}

/** Listens on 127.0.0.1 at this port and passes each connection on to the socket file, as it is. Answers the server. */
export async function startBridge(socketFile, port) {
  // Half open: one side may have said all it has to say and still wait for the answer.
  const server = net.createServer({ allowHalfOpen: true, noDelay: true }, (caller) => {
    joinUp(caller, net.connect({ path: socketFile, allowHalfOpen: true }));
  });
  await new Promise((ready, failed) => {
    server.once('error', failed);
    server.listen(port, '127.0.0.1', ready);
  });
  return server;
}

/** Looks where it is, says so in the private folder, opens the bridge and starts Chromium. It ends with Chromium and with its code. */
async function main([socketFile, port, dashes, chromium, ...args]) {
  if (dashes !== '--' || !chromium) throw new TypeError('usage: node gate-bridge.mjs <socket file> <port> -- <Chromium> <its arguments>');
  const devices = networkInterfaces();
  const loopbackOnly = onlyLoopback(devices);
  const report = { namespace: networkNamespace(), devices: Object.keys(devices), loopbackOnly };
  writeFileSync(join(dirname(socketFile), REPORT), JSON.stringify(report), { mode: 0o600, flag: 'wx' });
  if (!loopbackOnly) throw new Error('there is another network device than loopback here');
  await startBridge(socketFile, Number(port));

  // Playwright speaks to Chromium over the descriptors 3 and 4, which came here through the wrapper and bubblewrap. They are
  // handed on by number, because "inherit" is for the first three only. Chromium stays in this process group, which is what
  // Playwright ends when a browser hangs.
  const browser = spawn(chromium, args, { stdio: ['inherit', 'inherit', 'inherit', 3, 4] });
  browser.once('error', () => process.exit(NOT_STARTED));
  browser.once('exit', (code, signal) => process.exit(code ?? 128 + system.signals[signal]));
  // From here on they are Chromium's alone. Were they open here as well, neither side would notice that the other is gone.
  for (const descriptor of [3, 4]) closeSync(descriptor);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    // Playwright takes this line into its own error, which the journey neither prints nor keeps. The probe prints it.
    console.error(`gate-bridge: the browser was not started: ${error.message}`);
    process.exit(NOT_STARTED);
  }
}
