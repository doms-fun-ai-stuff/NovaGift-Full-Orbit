// Runs one rig process inside a tmux window: loads the mode's env file here
// (never on a command line), tees output to .rig/logs/<mode>/<name>.log, and
// passes stop signals on to the process group.
import { parseArgs } from 'node:util';
import { childDebugProblem, processTable, spawnChildren, stopGroup } from './processes.mjs';
import { keepsakeOn, keepsakePorts, parseMode, rigFiles } from './config.mjs';
import { loadRigEnv, rigChildEnv } from './envfile.mjs';
import { onlyListed, readIssuerKey, withIssuerKey } from './keepsake-testnet.mjs';
import { readRelay, withRelay } from './mail-relay.mjs';

const { values } = parseArgs({
  options: { mode: { type: 'string' }, offset: { type: 'string' }, proc: { type: 'string' }, 'real-mail': { type: 'boolean', default: false }, 'no-reload': { type: 'boolean', default: false } },
});
const mode = parseMode(values.mode);
// In Testnet mode every window asks this of its own process before it reads anything, whatever it runs. The tmux server can
// be older than the launching shell and hold a NODE_DEBUG that the shell has not; Node would then print the wallets' keys as
// it starts this window's program. A known limit: a start without tmux asks only when it has the keepsake (readIssuerKey).
const debugging = mode === 'testnet' ? childDebugProblem() : null;
if (debugging) throw new Error(debugging.sentence);
// A row with a list of its own (the relay to the keepsake's real ledger) is found by the mode, the offset and its name,
// so before any setting is read. Its window then holds what is on that list and never opens the wallets file.
const listed = processTable(mode, keepsakePorts(Number(values.offset), true)).find((r) => r.takes && r.name === values.proc);
const rigEnv = listed ? onlyListed(listed, rigFiles(mode, Number(values.offset)).env) : loadRigEnv(mode, Number(values.offset));
const withKeepsake = listed ? 'KEEPSAKE_RELAY_PORT' in rigEnv : keepsakeOn(mode, rigEnv);
const rows = processTable(mode, keepsakePorts(Number(values.offset), withKeepsake), rigEnv.RIG_PUBLIC_ORIGIN || null);
// The keepsake issuer's key on Stellar Testnet is read here, in the API's own window, and in no other.
const issuerKey = values.proc === 'api' ? await readIssuerKey(rigEnv) : null;
const row = withIssuerKey(withRelay(rows, values['real-mail'] && !listed ? readRelay() : null), issuerKey).find((r) => r.name === values.proc);
if (!row) throw new Error(`Unknown rig process: ${values.proc}`);

// The tmux server's environment may be older than this launch: nothing in it switches a file-only setting on.
const env = { ...rigChildEnv(process.env, rigEnv), RIG_PORT_OFFSET: values.offset, ...(values['no-reload'] ? { RIG_NO_RELOAD: '1' } : {}) };
const [entry] = spawnChildren([row], env, {
  logDir: rigFiles(mode, Number(values.offset)).logs,
  onExit: ({ exitCode }) => {
    console.log(`[rig] ${row.name} exited (${exitCode})`);
    process.exit(typeof exitCode === 'number' ? exitCode : 1);
  },
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stopGroup(entry.pid));
