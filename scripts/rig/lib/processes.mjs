// The rig's process table (what runs, on which port, and how each proves it is
// healthy) and the default process manager: child processes in one terminal
// with labelled output.
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { join } from 'node:path';
import { debuglog } from 'node:util';
import { KEEPSAKE_LEDGER_KIND, ROOT } from './config.mjs';
import { relayRow } from './keepsake-testnet.mjs';
import { IDENTITY } from './probe.mjs';
import { readProcess } from './proc.mjs';
import { redactLine } from './redact-log.mjs';

const tsx = (entry) => [process.execPath, '--import', 'tsx', entry];

// The keepsake's stand-in ledger names no role in its health answer. It says that it is well and which kind of program it
// is, the same words as in its saved file, and, as in every answer, that it is simulated (scripts/pass-nft/sim-ledger.mjs).
// All three are asked for: another program that is well and simulated on its port is not the rig's.
const NFT_SIM = { path: '/health', matches: ({ json }) => json?.ok === true && json?.simulated === true && json?.kind === KEEPSAKE_LEDGER_KIND };

const isPort = (value) => Number.isInteger(value) && value >= 1 && value <= 65535;

/**
 * One row per process. `marker` is a fragment of the command line that
 * rig:down asks for, beside the recorded start, group and folder, before it
 * takes a recorded pid for the rig's (stop-recorded.mjs). With a
 * public origin, Vite listens on every interface so other devices can reach it;
 * otherwise it listens on loopback only.
 * The keepsake's stand-in ledger (`nft-sim`) is a row in sim mode only, and only
 * when `ports.nftSim` is a port. rigPorts gives none, so a rig that was not asked
 * for the keepsake runs what it always ran. The row is above the API's so that it
 * is started first; the API does not wait for it. In Testnet mode the relay to the
 * real ledger (`nft-relay`, keepsake-testnet.mjs) has that port and that place.
 */
export function processTable(mode, ports, origin = null) {
  const webHost = origin ? '0.0.0.0' : '127.0.0.1';
  // Sim: the server processes start once the sim has published its USDC issuer (with-sim-usdc.mjs).
  const server = (sender, entry) => mode === 'sim'
    ? [process.execPath, 'scripts/rig/with-sim-usdc.mjs', process.execPath,
        '--import', './scripts/rig/sim-sender.mjs?sender=' + sender, '--import', 'tsx', entry]
    : tsx(entry);
  const rows = [
    mode === 'sim' && { name: 'sim', marker: 'scripts/rig/sim-horizon.mjs', command: [process.execPath, 'scripts/rig/sim-horizon.mjs'], port: ports.sim, identity: IDENTITY.role('sim-horizon') },
    { name: 'mail', marker: 'scripts/rig/mail-sink.mjs', command: [process.execPath, 'scripts/rig/mail-sink.mjs'], port: ports.mail, identity: IDENTITY.role('mail-sink') },
    mode === 'sim' && isPort(ports.nftSim) && { name: 'nft-sim', marker: 'scripts/pass-nft/sim-ledger.mjs', command: [process.execPath, 'scripts/pass-nft/sim-ledger.mjs'], port: ports.nftSim, identity: NFT_SIM },
    mode === 'testnet' && isPort(ports.nftSim) && relayRow(ports.nftSim),
    { name: 'api', marker: 'server/src/server.ts', command: server('api', 'server/src/server.ts'), port: ports.api, identity: IDENTITY.api },
    { name: 'worker', marker: 'server/src/jobs/outbox.ts', command: server('worker', 'server/src/jobs/outbox.ts'), port: ports.worker, identity: IDENTITY.role('outbox-worker') },
    { name: 'sched', marker: 'server/src/jobs/scheduler.ts', command: server('scheduler', 'server/src/jobs/scheduler.ts'), port: ports.scheduler, identity: IDENTITY.role('scheduler') },
    // Vite's own bin instead of npx, so the recorded pid is the server itself.
    { name: 'web', marker: `vite.js --host ${webHost} --port ${ports.web} `, command: [process.execPath, 'node_modules/vite/bin/vite.js', '--host', webHost, '--port', String(ports.web), '--strictPort'], port: ports.web, identity: IDENTITY.web },
  ];
  return rows.filter(Boolean);
}

/** When each process that was started here did so: this program stops no other that has been given the same pid since. */
const startedHere = new Map();

const COLORS = [36, 35, 33, 32, 34, 91, 96];
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;

function labeller(name, index, width) {
  const tag = `[${name.padEnd(width)}]`;
  return useColor ? `\x1b[${COLORS[index % COLORS.length]}m${tag}\x1b[0m ` : `${tag} `;
}

/**
 * The whole environment of one row's process: what every process of the copy gets, and what is this row's alone
 * (extraEnv). A row with a list (`takes`) gets only the names on it, so that a program which needs none of the copy's
 * keys and passwords has none: the relay to the keepsake's real ledger (keepsake-testnet.mjs).
 */
export function envOf({ takes = null, extraEnv = {} }, env) {
  const all = { ...env, ...extraEnv };
  return takes ? Object.fromEntries(Object.entries(all).filter(([name]) => takes.includes(name))) : all;
}

const KEYS_DEBUG_OUTPUT = "Node's own debugging output about started programs is on (NODE_DEBUG). " +
  'It prints everything that a started program is given, keys included, so no key is handed on while it is on. ' +
  'Nothing was started. Unset NODE_DEBUG and start again (for a start inside tmux also there: tmux set-environment -gu NODE_DEBUG).';

/**
 * Why no key may be given to a program that is started now, as { code, sentence }, or null when it may. With NODE_DEBUG
 * naming child_process, Node prints the whole environment of each program that it starts to this process's own error
 * output. That is before the program says a word, so nothing that is made of a program's output can take it out again.
 * `on` is what Node decided for this process when it began. `env` is asked too, by Node's own rule (a list with commas, in
 * large or small letters, with * for any letters), because it is what a program started from here goes by.
 */
export function childDebugProblem(env = process.env, on = debuglog('child_process').enabled) {
  const named = (env.NODE_DEBUG ?? '').split(',').some((entry) => {
    const pattern = entry.replace(/[|\\{}()[\]^$+?.]/g, '\\$&').replaceAll('*', '.*');
    return new RegExp(`^${pattern}$`, 'i').test('child_process');
  });
  return on || named ? { code: 'keys_debug_output', sentence: KEYS_DEBUG_OUTPUT } : null;
}

/**
 * Starts each row as its own process group (so its stop signal also reaches any
 * grandchildren) and copies its output to .rig/logs/<mode>/<name>.log and,
 * unless quiet, to this terminal with a coloured label. Request paths in that output
 * are redacted like the Docker gateway's log (lib/redact-log.mjs): Vite names the
 * request it was proxying when the API cannot be reached, ticket code included. A row's extraEnv (the
 * mail relay key, for the mail sink only; the keepsake's two keys, for the API only) is added to that one process,
 * and a row with a list is started with that and nothing else (envOf).
 * An entry's start and group are what the run file records of it (null when it ended at once).
 */
export function spawnChildren(rows, env, { logDir, quiet = false, onExit = () => {} }) {
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const width = Math.max(...rows.map((r) => r.name.length));
  return rows.map(({ extraEnv, takes, ...row }, index) => {
    const log = createWriteStream(join(logDir, `${row.name}.log`), { flags: 'a', mode: 0o600 });
    const child = spawn(row.command[0], row.command.slice(1), {
      cwd: ROOT,
      env: envOf({ takes, extraEnv }, env),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const label = labeller(row.name, index, width);
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on('line', (raw) => {
        const line = redactLine(raw);
        log.write(line + '\n');
        if (!quiet) process.stdout.write(label + line + '\n');
      });
    }
    // Read before this function returns: until then the pid cannot have been given to another process.
    const { start = null, group = null } = readProcess(child.pid) ?? {};
    startedHere.set(child.pid, start);
    const entry = { ...row, child, pid: child.pid, start, group, exited: false, exitCode: null };
    child.on('exit', (code, signal) => {
      entry.exited = true;
      entry.exitCode = code ?? signal;
      onExit(entry);
    });
    child.on('close', () => log.end()); // not at its exit: a child of its own can still write to the same output
    child.on('error', (error) => {
      entry.exited = true;
      entry.exitCode = error.code;
      onExit(entry);
    });
    return entry;
  });
}

/**
 * Sends SIGTERM to a process group, then SIGKILL if it is still there after graceMs. For a group that this program itself
 * started; what a run file records is stopped by stop-recorded.mjs. When another process has the pid by now, it gets
 * nothing. The group is told to stop even when Node has reported the child's exit: a helper of it can still be there. But
 * after that report its pid is no longer looked at, and no SIGKILL follows. read and kill are for tests.
 */
export async function stopGroup(pid, graceMs = 8000, { read = readProcess, kill = process.kill.bind(process), exited = () => false } = {}) {
  const start = startedHere.get(pid) ?? read(pid)?.start;
  const another = () => Boolean(start) && (read(pid)?.start ?? start) !== start;
  const send = (target, signal) => {
    try {
      kill(target, signal);
      return true;
    } catch {
      return false; // Already gone.
    }
  };
  const alive = () => !exited() && !another() && send(pid, 0);
  if (another()) return;
  send(-pid, 'SIGTERM');
  const deadline = Date.now() + graceMs;
  while (alive() && Date.now() < deadline) await pause(100);
  if (alive()) send(-pid, 'SIGKILL');
}

/** The command line of a live pid, or null. It says what runs, not whose it is. */
export function commandOf(pid) {
  const result = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}
