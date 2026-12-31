// Prove ownership before contacting a port. A matching /health response can
// come from a different checkout of exactly the same build.
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { ROOT, rigNames, rigPorts } from '../rig/lib/config.mjs';
import { inspectContainer, volumeMineOrAbsent } from '../rig/lib/docker.mjs';
import { portFree } from '../rig/lib/probe.mjs';
import { commandOf, processTable } from '../rig/lib/processes.mjs';
import { readRunState } from '../rig/lib/runstate.mjs';
import { panePid, sessionExists, sessionMatches } from '../rig/lib/tmux.mjs';
import { check } from './common.mjs';

function ownsListener(row, parent) {
  if (!Number.isSafeInteger(parent) || parent <= 1) return false;
  const result = spawnSync('ss', ['-H', '-ltnp', 'sport = :' + row.port], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout.trim()) return false;
  return result.stdout
    .trim()
    .split('\n')
    .every((line) => {
      const ids = [...line.matchAll(/pid=(\d+)/g)];
      return ids.length === 1 && belongsTo(Number(ids[0][1]), parent, row.marker);
    });
}

function belongsTo(pid, parent, marker) {
  try {
    if (realpathSync('/proc/' + pid + '/cwd') !== ROOT || !commandOf(pid)?.includes(marker))
      return false;
    // A tmux pane runs run-in-env, and the three server processes also have
    // a simulator-issuer wrapper. Follow only this listener's parent chain.
    for (let depth = 0; depth < 8 && pid > 1; depth++) {
      if (pid === parent) return true;
      const status = readFileSync('/proc/' + pid + '/status', 'utf8');
      pid = Number(/^PPid:\s+(\d+)/m.exec(status)?.[1]);
    }
  } catch {
    return false;
  }
  return false;
}

const probes = {
  readRunState,
  portFree,
  inspectContainer,
  volumeMineOrAbsent,
  sessionMatches,
  sessionExists,
  panePid,
  ownsListener,
};

export async function verifyOffset(offset, running, probe = probes) {
  check(
    Number.isInteger(offset) && offset > 0 && offset <= 20000,
    'specify a nonzero simulation offset'
  );
  check(
    !process.env.DOCKER_HOST || process.env.DOCKER_HOST.startsWith('unix://'),
    'local Docker required'
  );
  const ports = rigPorts(offset);
  const { container, volume, tmuxSession } = rigNames('sim', offset);
  const rows = processTable('sim', ports);
  const run = probe.readRunState('sim', offset);
  if (running) {
    check(
      run?.mode === 'sim' && run.offset === offset && run.root === ROOT,
      'no matching simulation launcher'
    );
    const tmux = run.manager === 'tmux';
    check(
      tmux
        ? run.session === tmuxSession && probe.sessionMatches(tmuxSession, run.instance)
        : run.manager === 'children',
      'unverified simulation manager'
    );
    for (const row of rows) {
      const parent = tmux
        ? probe.panePid(tmuxSession, row.name)
        : run.processes.find(
            (p) => p.name === row.name && p.port === row.port && p.marker === row.marker
          )?.pid;
      check(probe.ownsListener(row, parent), 'cannot verify simulation listener for ' + row.name);
    }
  } else {
    check(!run && !probe.sessionExists(tmuxSession), 'simulation offset already in use');
    for (const row of rows)
      check(await probe.portFree(row.port), 'simulation port already in use for ' + row.name);
  }
  const db = probe.inspectContainer(container);
  // Proof is this checkout's own mark (mine). A container or volume without the mark proves nothing,
  // whoever made it: every copy on the machine names them after the offset alone.
  check(probe.volumeMineOrAbsent(volume), 'unverified simulation database volume');
  if (db)
    check(
      db.ours && db.mine === true && db.binding === '127.0.0.1:' + ports.db,
      'unverified simulation database'
    );
  if (running) check(db?.running, 'simulation database is not running');
  else if (!db?.running) check(await probe.portFree(ports.db), 'database port already in use');
  return run;
}