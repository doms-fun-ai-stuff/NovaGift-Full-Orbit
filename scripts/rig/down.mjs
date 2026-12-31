#!/usr/bin/env node
// npm run rig:down [-- --mode sim|testnet|all] [--db]
// Stops exactly what the rig started: the recorded launcher and processes (each
// proven to be the recorded one right before its signal: stop-recorded.mjs) or
// the recorded tmux session. The Postgres container keeps running unless --db is
// given; its data volume is kept.
// A tmux session, or with --db a database container, that carries another
// checkout's mark is that checkout's: nothing is stopped, and one line says so.
// Whatever else cannot be proven to be this copy's keeps running. It is named, the
// run file stays while it may still be the recorded run, and the command ends with 1.
// A recorded pid that no process has any more is gone, and needs no proof.
// By a run file from an older version, which says no start, no process is stopped:
// only the tmux session and the container, which carry this checkout's mark
// and the offset in their names.
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { MODES, keepsakePorts, parseMode, portOffset, rigFiles, rigNames } from './lib/config.mjs';
import { foreignContainerProblem, stopContainer } from './lib/docker.mjs';
import { say } from './lib/output.mjs';
import { portFree } from './lib/probe.mjs';
import { processTable } from './lib/processes.mjs';
import { clearRunState, readRunState, runFilePlace } from './lib/runstate.mjs';
import { stopRecorded } from './lib/stop-recorded.mjs';
import { foreignSessionProblem, killSession } from './lib/tmux.mjs';

const { values } = parseArgs({
  options: { mode: { type: 'string', default: 'all' }, db: { type: 'boolean', default: false } },
});
const modes = values.mode === 'all' ? MODES : [parseMode(values.mode)];

{
  const offset = portOffset();
  const theirs = modes.map((mode) => foreignSessionProblem(rigNames(mode, offset).tmuxSession, offset)).find(Boolean)
    ?? (values.db ? foreignContainerProblem(rigNames('sim', offset).container, offset) : null);
  if (theirs) {
    say(theirs);
    process.exit(1);
  }
}

/** What was left alone because nothing proves that it is this copy's: one line for each. */
const unproven = [];
/** The run files that stay for that reason. rig:reset refuses for as long as one is there. */
const filesLeft = [];

/**
 * Whether this copy's last start ran the keepsake (up.mjs --events): then the port of its ledger, or in Testnet mode of
 * the relay to it, is one of those reported below. The settings file of that start says so. Its line is read as text, so
 * stopping a rig needs no installed package.
 */
function keepsakeWasOn(mode, offset) {
  const { env } = rigFiles(mode, offset);
  return existsSync(env) && /^PASS_NFT=1$/m.test(readFileSync(env, 'utf8'));
}

/** Stops this copy's processes only (RIG_PORT_OFFSET picks the copy; each has its own run file). */
async function stopMode(mode) {
  const offset = portOffset();
  const state = readRunState(mode, offset);
  const session = rigNames(mode, offset).tmuxSession;
  const stopped = [];
  const left = [];
  try {
    if (killSession(session, offset, { instance: state?.instance })) stopped.push(`tmux session ${session}`);
  } catch (error) {
    left.push(error.message);
  }
  const children = state ? await stopRecorded(state, mode, offset) : { stopped: [], unproven: [], over: true };
  stopped.push(...children.stopped);
  if (children.over && !left.length) {
    const kept = clearRunState(mode, offset, state?.runId);
    if (kept) left.push(kept);
  }
  if (state && existsSync(rigFiles(mode, offset).run)) filesLeft.push(runFilePlace(mode, offset));
  left.push(...children.unproven);
  if (stopped.length) say(`${mode}: stopped ${stopped.join(', ')}`);
  else if (!left.length) say(`${mode}: ${state ? 'nothing of the recorded run was still running' : 'nothing recorded as running'}`);
  for (const line of left) say(`${mode}: ${line}`);
  unproven.push(...left);
  return processTable(mode, keepsakePorts(offset, keepsakeWasOn(mode, offset)));
}

/** Reports any rig port still listening a few seconds after the stop. */
async function busyPorts(rows) {
  const deadline = Date.now() + 10_000;
  let busy = rows;
  while (busy.length && Date.now() < deadline) {
    busy = (await Promise.all(rows.map(async (row) => ((await portFree(row.port)) ? null : row)))).filter(Boolean);
    if (busy.length) await pause(250);
  }
  return busy;
}

const rows = [];
for (const mode of modes) rows.push(...(await stopMode(mode)));
if (unproven.length) {
  say('What is named above was left alone, because nothing proves that it is this copy\'s. If this copy still runs, stop it in its own terminal with Ctrl-C, then run this command again. If it has no terminal any more, look at the process with ps -fp <pid>, and stop it yourself if it is this copy\'s.');
  if (filesLeft.length) say(`Once nothing of this copy runs any more, you may move ${filesLeft.join(' and ')} away by hand: until then rig:reset takes the copy for running.`);
  process.exitCode = 1;
}
const unique = [...new Map(rows.map((r) => [r.port, r])).values()];
const busy = await busyPorts(unique);
if (busy.length) {
  say(`Still listening: ${busy.map((r) => `${r.name} on ${r.port}`).join(', ')} (not started by this rig run, or still exiting)`);
  process.exitCode = 1;
} else {
  say(`All rig ports are free (${unique.map((r) => r.port).join(', ')})`);
}
if (values.db) {
  try {
    say(`Database container: ${stopContainer(rigNames('sim', portOffset()).container, portOffset())}`);
  } catch (error) {
    say(error.message);
    process.exitCode = 1;
  }
}
