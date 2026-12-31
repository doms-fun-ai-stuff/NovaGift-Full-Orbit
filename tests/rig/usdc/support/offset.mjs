// Whose rig is on a port offset? The runner stops only the simulation of its own offset, and refuses an offset it
// cannot prove is its own or free (the USDC contract, section 8).
//
// The rig's own identity checks (scripts/rig/lib/probe.mjs) tell a NovaGift rig from another program, not this
// copy's rig from another copy's: tmux session names, the database container and its volume are named after the
// offset alone, for every copy on the machine. A runner that wipes and restarts "the rig at offset N" on the
// strength of the number would stop and wipe another copy's rig. So before it touches anything, the runner
// collects facts about the offset (inspectOffset) and judges them (judgeOffset):
//
//   free   nothing listens on any of the offset's ports, no tmux session has its name, and no database
//          container or volume of that name exists (or this copy has made settings for the offset before).
//   own    the same proof the walkthrough's tools ask for (scripts/optc/ownership.mjs): this copy's run file names this folder and this run; the tmux session carries that
//          run's tag and its panes run here; every listener runs in this folder, has the rig's own command
//          line for its port and descends from that run's pane (or recorded process) for it; the database
//          container and its volume carry this copy's own mark (docker.mjs "mine"), and this copy holds the
//          offset's settings. A container or volume without the mark proves nothing, whoever made it.
//   refuse anything else, with the reasons. Nothing is stopped, wiped or started.
//
// The rig's general label is not that proof: every rig container on the machine has it, and one from before
// the checkout mark (or another copy's) would pass for this copy's whenever this copy had settings for the
// offset; a reset would then drop a database that is not this copy's.
//
// Unlike the walkthrough's check this one has to judge a rig that is partly up (a run that was interrupted),
// so it proves each thing that exists instead of requiring all of them to exist.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve, sep } from 'node:path';

/** True when nothing holds the port on 127.0.0.1. */
function portFree(port) {
  return new Promise((done) => {
    const server = createServer();
    server.once('error', () => done(false));
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => server.close(() => done(true)));
  });
}

const cwdOf = (pid) => {
  try {
    return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return null; // not ours to read, or gone
  }
};

/**
 * The listeners in `ss -H -ltnp` output: each process once by its pid, and null for a line that shows no
 * process (another user's listener): that one is a listener too, and nobody can vouch for it.
 */
export function listenersIn(text) {
  const seen = new Set();
  for (const line of text.split('\n').filter((l) => l.trim())) {
    const pids = [...line.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1]));
    for (const pid of pids.length ? pids : [null]) seen.add(pid);
  }
  return [...seen];
}

/** The listeners on a TCP port (see listenersIn). */
function listenersOn(port) {
  const out = spawnSync('ss', ['-H', '-ltnp', `sport = :${port}`], { encoding: 'utf8' });
  return out.status === 0 ? listenersIn(out.stdout) : [];
}

/**
 * True when the process runs in this folder, its command line is the rig's own for that port, and it is the
 * recorded process or one of its descendants (a pane runs a wrapper, which runs the server): the walkthrough's
 * belongsTo, scripts/optc/ownership.mjs.
 */
function descendsFrom(pid, parent, marker, root, commandOf) {
  if (!Number.isSafeInteger(parent) || parent <= 1 || !marker) return false;
  try {
    if (cwdOf(pid) !== root || !commandOf(pid)?.includes(marker)) return false;
    for (let depth = 0; depth < 8 && pid > 1; depth++) {
      if (pid === parent) return true;
      pid = Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]);
    }
  } catch {
    return false;
  }
  return false;
}

function tmuxSession(name, tagged) {
  const has = spawnSync('tmux', ['has-session', '-t', `=${name}`], { encoding: 'utf8' });
  if (has.status !== 0) return { name, exists: false, tagged: false, panes: [] };
  const list = spawnSync('tmux', ['list-panes', '-s', '-t', `=${name}`, '-F', '#{pane_pid} #{pane_dead}'], { encoding: 'utf8' });
  const panes = (list.status === 0 ? list.stdout.trim().split('\n').filter(Boolean) : []).map((line) => {
    const [pid, dead] = line.split(' ');
    return { dead: dead === '1', cwd: dead === '1' ? null : cwdOf(Number(pid)) };
  });
  return { name, exists: true, tagged: tagged(), panes };
}

/**
 * Everything judgeOffset needs, gathered without changing anything. `rig` is scripts/rig/lib's own naming:
 * { ROOT, rigPorts, rigNames, rigFiles, readRunState, inspectContainer, inspectVolume, processTable, commandOf,
 *   sessionMatches, panePid }. A probe that is missing proves nothing.
 */
export async function inspectOffset(offset, rig, mode = 'sim') {
  const names = rig.rigNames(mode, offset);
  const files = rig.rigFiles(mode, offset);
  let runState = null;
  try {
    runState = rig.readRunState(mode, offset);
  } catch {
    runState = { unreadable: true };
  }
  // The run this copy recorded for this offset, if its file names this folder: only that run can vouch for a process.
  const run = runState && runState.mode === mode && runState.offset === offset && runState.root === rig.ROOT ? runState : null;
  const rigPorts = rig.rigPorts(offset);
  const rows = rig.processTable ? rig.processTable(mode, rigPorts) : [];
  /** The process this run started for a port: the pane's own process under tmux, the recorded one otherwise. */
  const startedFor = (row) => {
    if (!run || !row) return null;
    if (run.manager === 'tmux') return run.session === names.tmuxSession && rig.panePid ? rig.panePid(names.tmuxSession, row.name) : null;
    return run.manager === 'children' ? (run.processes ?? []).find((p) => p.name === row.name && p.port === row.port && p.marker === row.marker)?.pid ?? null : null;
  };
  const ports = [];
  for (const [name, port] of Object.entries(rigPorts)) {
    if (mode !== 'sim' && name === 'sim') continue;
    const free = await portFree(port);
    const row = rows.find((r) => r.port === port);
    const parent = free || name === 'db' ? null : startedFor(row);
    const listeners = free ? [] : listenersOn(port).map((pid) => (pid === null ? { cwd: null, fromRun: false } : { cwd: cwdOf(pid), fromRun: !!rig.commandOf && descendsFrom(pid, parent, row?.marker, rig.ROOT, rig.commandOf) }));
    ports.push({ name, port, free, listeners });
  }
  // null when there is no such volume; otherwise whose it is ({ ours, mine, foreign }).
  const volume = rig.inspectVolume(names.volume);
  return {
    offset,
    mode,
    root: rig.ROOT,
    ports,
    session: tmuxSession(names.tmuxSession, () => !!run && !!rig.sessionMatches && rig.sessionMatches(names.tmuxSession, run.instance)),
    runState,
    settingsFile: existsSync(files.env),
    container: rig.inspectContainer(names.container),
    containerName: names.container,
    volume: volume !== null,
    volumeMine: volume?.mine === true,
  };
}

const inside = (root, path) => typeof path === 'string' && (path === root || path.startsWith(resolve(root) + sep));

/** { verdict: 'free' | 'own' | 'refuse', reasons }. Pure: the facts decide, nothing is read here. */
export function judgeOffset(facts) {
  const reasons = [];
  let anything = false;
  for (const port of facts.ports) {
    if (port.free) continue;
    anything = true;
    if (port.name === 'db') {
      const c = facts.container;
      const expected = `127.0.0.1:${port.port}`;
      if (!c || !c.running || !c.ours || c.binding !== expected) reasons.push(`port ${port.port} (database) is in use, and not by the rig's own database container for this offset`);
      else if (!facts.settingsFile) reasons.push(`a rig database container for offset ${facts.offset} is running, but this copy has no settings for that offset: another copy started it`);
      continue;
    }
    if (port.listeners.length === 0) reasons.push(`port ${port.port} (${port.name}) is in use by a process this user cannot see`);
    else if (!port.listeners.every((l) => inside(facts.root, l.cwd))) reasons.push(`port ${port.port} (${port.name}) is in use by a process that was not started from this copy`);
    // In this folder is not enough: it must be the rig's own process for that port, started by the run this copy recorded.
    else if (!port.listeners.every((l) => l.fromRun === true)) reasons.push(`port ${port.port} (${port.name}) is in use by a process that is not part of the run this copy recorded`);
  }
  if (facts.session.exists) {
    anything = true;
    const recorded = facts.runState && facts.runState.manager === 'tmux' && facts.runState.session === facts.session.name && facts.runState.offset === facts.offset;
    const live = facts.session.panes.filter((p) => !p.dead);
    if (!recorded) reasons.push(`a tmux session named ${facts.session.name} exists, and this copy has no record of starting it`);
    else if (facts.runState.root !== facts.root) reasons.push(`a tmux session named ${facts.session.name} exists, and this copy's run file for it does not name this folder`);
    else if (facts.session.tagged !== true) reasons.push(`the tmux session ${facts.session.name} is not the session this copy's run file records (its run tag is missing or another run's)`);
    else if (!live.every((p) => inside(facts.root, p.cwd))) reasons.push(`the tmux session ${facts.session.name} runs something outside this copy`);
  }
  if ((facts.container || facts.volume) && !facts.settingsFile) {
    // Stopped or running: a reset would drop its database, and this copy never made settings for it.
    const what = facts.container ? `a database container named ${facts.containerName}` : 'a database volume for this offset';
    const already = reasons.some((r) => r.includes('another copy started it'));
    if (!already) reasons.push(`${what} exists, but this copy has no settings for offset ${facts.offset}: it belongs to another copy`);
  }
  if (facts.container && !facts.container.ours) reasons.push(`the container named ${facts.containerName} was not created by a rig`);
  // The rig's general label is not enough: a container from before the checkout mark, or another copy's, has it too.
  else if (facts.container && facts.container.mine !== true) reasons.push(`the container named ${facts.containerName} does not carry this copy's own label: a reset would drop a database that is not provably this copy's`);
  // Its own mark is not enough either: a container of this copy that publishes another port is not the database
  // of this offset, running or stopped (the launcher would refuse it; a wipe must not reach it first).
  const dbPort = facts.ports.find((port) => port.name === 'db')?.port;
  if (facts.container && dbPort !== undefined && facts.container.binding !== `127.0.0.1:${dbPort}`) {
    reasons.push(`the container named ${facts.containerName} publishes ${facts.container.binding || 'no port'}, not the database port of offset ${facts.offset} (127.0.0.1:${dbPort})`);
  }
  if (facts.volume && facts.volumeMine !== true) reasons.push(`the database volume for offset ${facts.offset} does not carry this copy's own label: a reset would drop a database that is not provably this copy's`);
  if (reasons.length) return { verdict: 'refuse', reasons: [...new Set(reasons)] };
  return { verdict: anything ? 'own' : 'free', reasons: [] };
}

/** The runner's gate: the verdict for this offset, with everything it needs from scripts/rig/lib loaded here. */
export async function claimOffset(offset, mode = 'sim') {
  // Offset 0 is the demo copy, which a runner that wipes its rig never uses; no number is no offset at all.
  if (!Number.isInteger(offset) || offset <= 0 || offset > 20000) {
    return { verdict: 'refuse', reasons: ['RIG_PORT_OFFSET must be set, and not 0: a whole number from 1 to 20000 that names this run\'s own rig'], facts: null };
  }
  const [config, runstate, docker, processes, tmux] = await Promise.all([
    import('../../../../scripts/rig/lib/config.mjs'),
    import('../../../../scripts/rig/lib/runstate.mjs'),
    import('../../../../scripts/rig/lib/docker.mjs'),
    import('../../../../scripts/rig/lib/processes.mjs'),
    import('../../../../scripts/rig/lib/tmux.mjs'),
  ]);
  const facts = await inspectOffset(offset, { ROOT: config.ROOT, rigPorts: config.rigPorts, rigNames: config.rigNames, rigFiles: config.rigFiles, readRunState: runstate.readRunState, inspectContainer: docker.inspectContainer, inspectVolume: docker.inspectVolume, processTable: processes.processTable, commandOf: processes.commandOf, sessionMatches: tmux.sessionMatches, panePid: tmux.panePid }, mode);
  return { ...judgeOffset(facts), facts };
}