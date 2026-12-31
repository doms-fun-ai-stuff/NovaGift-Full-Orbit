#!/usr/bin/env node
// npm run rig:reset -- --yes [--mode sim|testnet]
// Wipes one mode's local state: its database, captured mail, test clock offset
// and (sim only) the simulated ledger paired with that database, always
// together so the two can never drift apart. For the same reason, and only when
// there is one, also the saved state of the keepsake's stand-in ledger at this
// offset (up.mjs --events): only a file that says itself that it is that, and
// that lies in this checkout. A file at that place that says anything else
// stops the reset before it wipes anything. Keeps env files and Testnet
// wallets. Refuses while that mode's rig is running. A Testnet copy that sent
// keepsakes is told what its database knows of them (lib/keepsake-testnet.mjs);
// nothing of that ledger is or can be wiped here, and the two folders of its
// collection under .rig are never removed.
//
// All or nothing: first it finds everything it would remove, and that each part
// is this copy's own (the database by the checkout mark on its container and its
// volume, each file by where it really lies). When one part is not, or cannot be
// told, nothing is wiped. The database goes first: when it cannot be reached or
// dropped, the ledgers stay with it. Each file is looked at again right before
// it is removed.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { KEEPSAKE_LEDGER_KIND, keepsakeLedgerFile, keepsakePorts, parseMode, portOffset, rigFiles, rigNames, rigPorts } from './lib/config.mjs';
import { dropDatabase, ensureContainer, ownDatabase, waitForPostgres } from './lib/docker.mjs';
import { relayWasOn, resetLines } from './lib/keepsake-testnet.mjs';
import { say } from './lib/output.mjs';
import { lookAt, removeOwn } from './lib/own-files.mjs';
import { identifyPort } from './lib/probe.mjs';
import { processTable } from './lib/processes.mjs';
import { readRunState } from './lib/runstate.mjs';
import { ledgersOf } from './lib/sim-ledger.mjs';

const { values } = parseArgs({ options: { mode: { type: 'string', default: 'sim' }, yes: { type: 'boolean', default: false } } });
const mode = parseMode(values.mode);
const offset = portOffset();
const names = rigNames(mode, offset);
const files = rigFiles(mode, offset);
// A database at this offset that does not carry this checkout's mark is not this checkout's to wipe, and one that Docker
// could not be asked about is not known to be absent.
const database = ownDatabase(names, offset);
if (database.problem) {
  say(database.problem);
  process.exit(1);
}
/** No saved ledger of the stand-in comes near this size. A larger file is not read. */
const LARGEST_LEDGER_BYTES = 64 * 1024 * 1024;

/**
 * The saved state of the keepsake's stand-in ledger at this offset, looked at (own-files.mjs lookAt): it is this copy's to
 * remove when it is a plain file (no link), lies in this checkout also after every link on the way is followed, is
 * small enough to be one, and says itself what it is: `simulated: true` and the stand-in's own `kind`
 * (scripts/pass-nft/sim-ledger.mjs writes both). The offset is in its name. Nothing here trusts the name alone.
 */
function keepsakeLedgerAt(place) {
  const seen = lookAt(place, 'file');
  if (seen.absent || seen.problem) return seen;
  if (seen.size > LARGEST_LEDGER_BYTES) return { ...seen, problem: 'is larger than a saved ledger of the stand-in' };
  let state;
  try {
    state = JSON.parse(readFileSync(seen.real, 'utf8'));
  } catch {
    return { ...seen, problem: 'cannot be read as a saved ledger of the stand-in' };
  }
  const says = state !== null && typeof state === 'object' && !Array.isArray(state) && state.simulated === true && state.kind === KEEPSAKE_LEDGER_KIND;
  return says ? seen : { ...seen, problem: 'does not say that it is the saved ledger of the keepsake\'s stand-in' };
}

// A new database counts its keepsakes from 1 again. A stand-in ledger that already gave out number 1 would then be out
// of step with it for good, and no keepsake could be saved (server/src/lib/tickets/nft/mint.ts). So the two go together
// or not at all: a file at the ledger's place that is not provably this copy's ledger stops the reset here, before the
// question and before anything is wiped.
const keepsake = mode === 'sim' ? keepsakeLedgerAt(keepsakeLedgerFile(offset)) : { absent: true };
if (keepsake.problem) {
  say(`${keepsake.place} lies where the keepsake's stand-in ledger keeps its state, but it ${keepsake.problem}. Nothing was wiped. Look at it, and move it elsewhere if it is not this copy's ledger. If it is this copy's own ledger from an earlier version, start the demo once with --events, which writes the mark into it, and run the reset again.`);
  process.exit(1);
}
const keepsakeLedger = keepsake.absent ? null : keepsake.place;
const beside = [lookAt(files.mailDir, 'folder'), ...(mode === 'sim' ? [lookAt(files.clock, 'file'), ...ledgersOf(names)] : [])];
const strange = beside.filter(({ problem }) => problem);
if (strange.length) {
  for (const { place, problem } of strange) say(`${place} ${problem}, so nothing shows that it is this copy's.`);
  say('Nothing was wiped. Look at it, and move it elsewhere; then run the reset again.');
  process.exit(1);
}
const targets = [
  ['database', names.database],
  ['captured mail', files.mailDir],
  ...(mode === 'sim' ? [['test clock offset', files.clock], ['simulated ledger', `.rig/sim-ledger/${names.container}-${names.database}-*.json`]] : []),
  ...(keepsakeLedger ? [["keepsake's stand-in ledger", keepsakeLedger]] : []),
];

const alsoLost = mode === 'testnet' ? resetLines(offset) : [];

if (!values.yes) {
  say(`This wipes the ${mode} rig's ${targets.map(([what, where]) => `${what} (${where})`).join(', ')}.`);
  for (const line of alsoLost) say(line);
  say('Run again with --yes to confirm: npm run rig:reset -- --yes');
  process.exit(1);
}

async function runningProcesses() {
  const keepsakeRan = mode === 'testnet' ? relayWasOn(offset) : Boolean(keepsakeLedger);
  const found = await Promise.all(processTable(mode, keepsakePorts(offset, keepsakeRan)).map(async (row) => ((await identifyPort(row.port, row.identity)).state === 'ours' ? row.name : null)));
  return found.filter(Boolean);
}

const running = await runningProcesses();
if (readRunState(mode, offset) || running.length) {
  say(`The ${mode} rig is running${running.length ? ` (${running.join(', ')})` : ''}; stop it first with npm run rig:down`);
  process.exit(1);
}

for (const line of alsoLost) say(line);
if (database.there) {
  try {
    ensureContainer(names, rigPorts(offset).db, say);
    await waitForPostgres(names.container);
    const { problem } = ownDatabase(names, offset); // asked again: a while has passed
    if (problem) throw new Error(problem);
    dropDatabase(names.container, names);
  } catch (error) {
    say(`The database ${names.database} could not be wiped: ${error.message}`);
    say('What belongs to it stays with it: no file was removed. Put that right, and run the reset again.');
    process.exit(1);
  }
  say(`Dropped database ${names.database}; the next npm run demo recreates and migrates it`);
} else {
  say('No rig database container yet; nothing to drop');
}
const left = [];
for (const seen of beside.filter(({ absent }) => !absent)) left.push([seen.place, removeOwn(seen)]);
if (keepsakeLedger) left.push([keepsakeLedger, removeOwn(keepsake, () => keepsakeLedgerAt(keepsakeLedger))]);
const kept = left.filter(([, why]) => why);
if (kept.length) {
  for (const [place, why] of kept) say(`Not removed: ${place} ${why}.`);
  say(`The rest of the ${mode} rig is wiped. Look at what is named above, and move it elsewhere before the next start.`);
  process.exit(1);
}
say(`Reset ${mode}: ${targets.map(([what]) => what).join(', ')} wiped`);
