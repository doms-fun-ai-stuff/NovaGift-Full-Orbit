// Loaded before scripts/rehearsal/run.mjs (node --import) by run.test.mjs: the runner then starts no process and writes or
// removes no file. Each command it would have started is appended as one line to the file that REHEARSAL_RECORD names
// ("npm run --silent rig:reset -- --yes"; the node binary is written as "node"), and so is each file it would have written
// or removed ("write <path>", "remove <path>"). A command whose line contains REHEARSAL_RECORD_FAIL ends with exit code 1,
// every other one with 0; none prints anything, but the failing one prints REHEARSAL_RECORD_SAYS, if that is set, as an
// error. A command that would get a feature switch on (RIG_BOUND_GIFTS=1,
// RIG_VERIFIED_NAMES=1) has it written in front of its line.
// A command whose line contains REHEARSAL_RECORD_HANG runs until a signal reaches it ("signal SIGINT" is noted).
// For the live command (--mode testnet): no request leaves this process (fetch is refused, and noted), and no folder is
// made under docs/evidence. The folder's own .rig is never read or written: REHEARSAL_RECORD_HOME names a folder that
// holds the live session instead. REHEARSAL_RECORD_WALLETS=1 (another digit: other keys) gives the run made-up wallet
// files, REHEARSAL_RECORD_SNAPSHOT=1 a snapshot that holds them, and REHEARSAL_RECORD_EXTRA_FILE one more file name in
// this folder; without it no .env file and no mail relay of this folder is seen.
// The one question that is answered is the route for the USDC gift: REHEARSAL_RECORD_ROUTE is "none" (no route), "silent"
// (no answer) or a status such as "429"; without it there is a route. REHEARSAL_RECORD_REFUSED=1: the failing command has
// written into the live session that the ledger refused it, as a browser test does. REHEARSAL_RECORD_WARNED=1: the judged
// journeys leave a report of their own money check with a warning, and every later money check leaves a clean one.
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';

const record = process.env.REHEARSAL_RECORD;
if (!record) throw new Error('REHEARSAL_RECORD must name the file that receives the commands');
const failing = process.env.REHEARSAL_RECORD_FAIL ?? '';
const hanging = process.env.REHEARSAL_RECORD_HANG ?? '';
const home = process.env.REHEARSAL_RECORD_HOME ?? dirname(record);
const write = fs.writeFileSync;
const note = (line) => write(record, line + '\n', { flag: 'a' });

const says = process.env.REHEARSAL_RECORD_SAYS ?? '';
const route = process.env.REHEARSAL_RECORD_ROUTE ?? '';
/** The report of a money check, once a command has left one. */
let report = null;
const leaveReport = (line) => {
  if (process.env.REHEARSAL_RECORD_WARNED !== '1' || !/demo:verify:testnet|ledger-check\.mjs/.test(line)) return;
  const check = line.includes('demo:verify') ? { id: 'unrecorded', status: 'WARN', detail: '' } : { id: 'balance', status: 'PASS', detail: '' };
  report = { at: Date.now() + 1000, text: JSON.stringify({ result: 'PASS', failure: null, account: {}, checks: [check] }) };
};
const refuseInSession = () => {
  const path = join(home, 'live-session.json');
  const reason = "Horizon answered a test's read with HTTP 429 (accounts)";
  write(path, JSON.stringify({ ...JSON.parse(real.readFileSync(path, 'utf8')), stopped: { at: new Date().toISOString(), reason }, ledgerSilent: reason }));
};

const SWITCHES = ['RIG_BOUND_GIFTS', 'RIG_VERIFIED_NAMES'];

childProcess.spawn = (command, args = [], { env = process.env } = {}) => {
  const on = SWITCHES.filter((name) => env[name] && env[name] !== '0').map((name) => `${name}=${env[name]}`);
  const line = [...on, command === process.execPath ? 'node' : command, ...args].join(' ');
  note(line);
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const end = (code) => {
    child.emit('exit', code);
    child.emit('close', code);
  };
  if (hanging && line.includes(hanging)) {
    const alive = setInterval(() => {}, 1000);
    child.kill = (signal) => {
      note('signal ' + signal);
      clearInterval(alive);
      setImmediate(() => end(null));
    };
    return child;
  }
  const fails = Boolean(failing) && line.includes(failing);
  leaveReport(line);
  if (fails && process.env.REHEARSAL_RECORD_REFUSED === '1') refuseInSession();
  setImmediate(() => {
    if (fails && says) child.stderr.emit('data', says + '\n');
    end(fails ? 1 : 0);
  });
  return child;
};

// Made-up wallets: their seeds are a counter, so that every run of a test sees the same people and nobody owns them.
const kit = Number(process.env.REHEARSAL_RECORD_WALLETS || 0);
const RIG_ROLES = ['host', 'distribution', 'guestA', 'guestB', 'webAuth'];
const EXTRA_ROLES = ['guestC', 'roundTripA', 'roundTripB'];
const madeUp = Object.fromEntries([...RIG_ROLES, ...EXTRA_ROLES].map((role, i) => {
  const pair = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 10 * (kit + 1) + i));
  return [role, { publicKey: pair.publicKey(), secret: pair.secret() }];
}));
const walletsFile = (path) => JSON.stringify({ networkPassphrase: 'Test SDF Network ; September 2015', wallets: Object.fromEntries((basename(dirname(path)) === 'rehearsal' ? EXTRA_ROLES : RIG_ROLES).map((role) => [role, madeUp[role]])) });
const snapshotFile = () => JSON.stringify({ accounts: Object.fromEntries(Object.entries(madeUp).map(([role, { publicKey }]) => [role, { publicKey }])) });

const real = { ...fs };
/** The live session, its lock and its next version, and the lock of the whole command live in the recorder's own folder. */
const isSession = (path) => /^live-(session\.json|command\.lock)/.test(basename(String(path)));
const isReport = (path) => report !== null && basename(String(path)) === 'ledger-check.json';
const at = (path) => (isSession(path) ? join(home, basename(String(path))) : path);
const isSnapshot = (path) => process.env.REHEARSAL_RECORD_SNAPSHOT === '1' && basename(String(path)) === 'snapshot.json';
const extraFile = process.env.REHEARSAL_RECORD_EXTRA_FILE ?? '';
fs.writeFileSync = (path) => note('write ' + relative(process.cwd(), String(path)));
fs.rmSync = (path, options) => (isSession(path) ? real.rmSync(at(path), options) : note('remove ' + relative(process.cwd(), String(path))));
fs.openSync = (path, ...rest) => real.openSync(at(path), ...rest);
fs.renameSync = (from, to) => real.renameSync(at(from), at(to));
fs.mkdirSync = (path, options) => (relative(process.cwd(), String(path)).startsWith('docs/evidence') ? undefined : real.mkdirSync(path, options));
fs.existsSync = (path) => {
  const name = basename(String(path));
  if (name === 'mail-relay.json') return extraFile === name;
  if (name === 'wallets.testnet.json' && kit) return true;
  return isSnapshot(path) || isReport(path) || real.existsSync(at(path));
};
fs.statSync = (path, ...rest) => (isReport(path) ? { mtimeMs: report.at } : real.statSync(at(path), ...rest));
fs.readFileSync = (path, ...rest) => {
  if (basename(String(path)) === 'wallets.testnet.json' && kit) return walletsFile(String(path));
  if (isReport(path)) return report.text;
  return isSnapshot(path) ? snapshotFile() : real.readFileSync(at(path), ...rest);
};
fs.readdirSync = (path, ...rest) => {
  const names = real.readdirSync(path, ...rest);
  return relative(process.cwd(), String(path)) === '' ? [...names.filter((name) => !String(name).startsWith('.env')), ...(extraFile ? [extraFile] : [])] : names;
};
globalThis.fetch = async (url) => {
  const { host, pathname, searchParams } = new URL(String(url?.url ?? url));
  note('fetch ' + host + pathname);
  if (pathname !== '/paths/strict-send' || route === 'silent') throw new Error('no request leaves a recorded run');
  const [code, issuer] = searchParams.get('destination_assets').split(':');
  const records = route === 'none' ? [] : [{ destination_asset_code: code, destination_asset_issuer: issuer, destination_amount: '0.7500000', path: [] }];
  return new Response(JSON.stringify({ _embedded: { records } }), { status: Number(route) || 200 });
};
syncBuiltinESMExports();
