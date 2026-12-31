// Several checkouts share one user and one Docker on a machine, and the rig's container, volume and tmux
// session are named after the port offset alone. A container, a volume or a session that carries another
// checkout's mark is that checkout's: this checkout's rig:up, rig:reset and rig:down leave it exactly as
// it is and say so in one line. Proven here with Docker, tmux and the commands themselves, on objects this
// test creates at offsets nobody uses and removes again.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { POSTGRES_IMAGE, ROOT, rigFiles, rigNames, rigPorts } from './config.mjs';
import { checkContext, runOfflineChecks } from './checks.mjs';
import { ensureContainer, inspectContainer, inspectVolume, stopContainer } from './docker.mjs';
import { startRig } from './launcher.mjs';
import { TEST_OFFSETS } from './test-offsets.mjs';
import { killSession, sessionExists, startSession, tmuxAvailable } from './tmux.mjs';

const [OFFSET, LAST_OFFSET] = TEST_OFFSETS['lib/foreign-checkout.test.mjs'];
const FOREIGN = 'f'.repeat(64); // the mark of a checkout that is not this one
const docker = (args, env = {}) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe', timeout: 120_000, env: { ...process.env, ...env } }).trim();
const tmux = (...args) => spawnSync('tmux', args, { encoding: 'utf8' });
const line = (what, name, offset, mark = 'label') =>
  'The ' + what + ' ' + name + ' at RIG_PORT_OFFSET=' + offset + ' belongs to another checkout (its checkout ' + mark + ' differs from this one\'s). Nothing was touched; choose another RIG_PORT_OFFSET.';

/** It starts containers, a tmux session and the rig's own commands, so only when both are asked for by name (as in tmux.test.mjs and docker.test.mjs). */
function skipReason() {
  if (process.env.RIG_TEST_REAL_TMUX !== '1' || process.env.RIG_TEST_REAL_DOCKER !== '1') return 'it uses the real tmux and the real Docker: RIG_TEST_REAL_TMUX=1 RIG_TEST_REAL_DOCKER=1 runs it';
  try {
    docker(['image', 'inspect', POSTGRES_IMAGE]);
  } catch {
    return 'Docker or the ' + POSTGRES_IMAGE + ' image is not available (this test never pulls)';
  }
  return tmuxAvailable() ? null : 'tmux is not installed';
}

const portFree = (port) =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });

/** Offsets of this package's own range where nothing of any rig exists: no container, volume, session, settings or listener. */
async function freeOffsets(count) {
  const free = [];
  for (let offset = OFFSET; offset <= LAST_OFFSET && free.length < count; offset += 1) {
    const names = rigNames('sim', offset);
    const taken =
      inspectContainer(names.container) !== null || inspectVolume(names.volume) !== null ||
      sessionExists(names.tmuxSession) || sessionExists(rigNames('testnet', offset).tmuxSession) ||
      ['sim', 'testnet'].some((mode) => existsSync(rigFiles(mode, offset).env) || existsSync(rigFiles(mode, offset).run)) ||
      !(await portFree(rigPorts(offset).db));
    if (!taken) free.push(offset);
  }
  return free;
}

/** One of the rig's commands, as npm runs it, for one offset: its exit code and the lines it printed. */
function command(script, args, offset) {
  const result = spawnSync(process.execPath, ['scripts/rig/' + script, ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 120_000, env: { ...process.env, RIG_PORT_OFFSET: String(offset) },
  });
  return { code: result.status, lines: (result.stdout + result.stderr).split('\n').filter(Boolean) };
}

test('another checkout\'s database container, volume and tmux session at this checkout\'s offset are refused by rig:up, rig:reset and rig:down, and stay as they are', { skip: skipReason() ?? false, timeout: 300_000 }, async (t) => {
  const offsets = await freeOffsets(2);
  if (offsets.length < 2) return t.skip(`no two unused offsets from ${OFFSET} to ${LAST_OFFSET} on this machine`);
  const [offset, volumeOffset] = offsets;
  const names = rigNames('sim', offset);
  const port = rigPorts(offset).db;
  const session = names.tmuxSession;
  const lonely = rigNames('sim', volumeOffset);
  const made = { container: false, volume: false, session: null };
  const markOf = (kind, name) => {
    try {
      return docker([kind, 'inspect', '--format', '{{index ' + (kind === 'volume' ? '.Labels' : '.Config.Labels') + ' "com.novagift.rig.checkout"}}', name]);
    } catch {
      return null;
    }
  };
  t.after(() => {
    // Only what this test created, and only while it still carries the mark this test gave it.
    if (made.container && markOf('container', names.container) === FOREIGN) docker(['rm', '-f', '-v', names.container]);
    if (made.volume && markOf('volume', lonely.volume) === FOREIGN) docker(['volume', 'rm', '-f', lonely.volume]);
    if (made.session) tmux('kill-session', '-t', made.session);
  });

  // The other checkout's copy at this offset, as its rig would have made it: both labels, the offset's own
  // port, a migrated-looking database with something in it.
  const password = randomBytes(16).toString('hex');
  docker(['run', '-d', '--pull', 'never', '--name', names.container, '--label', 'com.novagift.rig=orbit', '--label', 'com.novagift.rig.checkout=' + FOREIGN,
    '-p', '127.0.0.1:' + port + ':5432', '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=' + names.database, POSTGRES_IMAGE], { POSTGRES_PASSWORD: password });
  made.container = true;
  const sql = (statement) => docker(['exec', names.container, 'psql', '-X', '-q', '-A', '-t', '-h', '127.0.0.1', '-U', 'postgres', '-d', names.database, '-c', statement]);
  for (let i = 0; ; i += 1) {
    try {
      sql('SELECT 1');
      break;
    } catch (error) {
      if (i > 60) throw error;
      await pause(500);
    }
  }
  sql('CREATE TABLE "TheirMoney" (id int); INSERT INTO "TheirMoney" VALUES (1)');
  const untouched = () => {
    assert.deepEqual([inspectContainer(names.container).running, inspectContainer(names.container).foreign], [true, true]);
    assert.equal(sql('SELECT count(*) FROM "TheirMoney"'), '1', 'its database is as it was');
  };
  const theirs = line('database container', names.container, offset);

  // rig:up: the launcher refuses before its preflight, and the function it would reuse the container with refuses too.
  // (realWallet in sim mode is refused in any case, so this call can never start a rig, whatever else changes.)
  await assert.rejects(startRig({ mode: 'sim', offset, realWallet: true }), (error) => error.message === theirs);
  assert.throws(() => ensureContainer(names, port), (error) => error.message === theirs);
  untouched();

  // rig:reset -- --yes: one line, nothing dropped.
  const reset = command('reset.mjs', ['--yes'], offset);
  assert.deepEqual([reset.code, reset.lines], [1, ['[rig] ' + theirs]]);
  untouched();

  // rig:down -- --db: one line, nothing stopped.
  const down = command('down.mjs', ['--db'], offset);
  assert.deepEqual([down.code, down.lines], [1, ['[rig] ' + theirs]]);
  assert.throws(() => stopContainer(names.container, offset), (error) => error.message === theirs);
  untouched();
  // Without --db, rig:down does not touch the database container at all, and has nothing of its own to stop.
  const plainDown = command('down.mjs', ['--mode', 'sim'], offset);
  assert.equal(plainDown.lines[0], '[rig] sim: nothing recorded as running');

  // The doctor says the same, as a failure.
  const ctx = checkContext('sim', offset);
  const rows = (await runOfflineChecks(ctx)).filter((row) => row.id === 'checkout');
  assert.deepEqual(rows.map((row) => [row.status, row.detail]), [['FAIL', theirs]]);
  untouched();

  // Another checkout's tmux session under this offset's name.
  const created = tmux('new-session', '-d', '-P', '-F', '#{session_id}', '-s', session, 'sleep 120', ';', 'set-option', '-t', '=' + session + ':', '@novagift_checkout', FOREIGN);
  assert.equal(created.status, 0, created.stderr);
  made.session = created.stdout.trim();
  const theirSession = line('tmux session', session, offset, 'tag');
  const downWithSession = command('down.mjs', ['--mode', 'sim'], offset);
  assert.deepEqual([downWithSession.code, downWithSession.lines], [1, ['[rig] ' + theirSession]]);
  assert.throws(() => killSession(session, offset), (error) => error.message === theirSession);
  assert.throws(() => startSession(session, { container: names.container, mode: 'sim', offset, rows: [] }), (error) => error.message === theirSession);
  assert.equal(sessionExists(session), true, 'their session is still there');
  untouched();

  // Another checkout's volume alone (its container is gone): no container of ours is created on it.
  docker(['volume', 'create', '--label', 'com.novagift.rig=orbit', '--label', 'com.novagift.rig.checkout=' + FOREIGN, lonely.volume]);
  made.volume = true;
  const theirVolume = line('database volume', lonely.volume, volumeOffset);
  await assert.rejects(startRig({ mode: 'sim', offset: volumeOffset, realWallet: true }), (error) => error.message === theirVolume);
  assert.throws(() => ensureContainer(lonely, rigPorts(volumeOffset).db), (error) => error.message === theirVolume);
  const resetVolume = command('reset.mjs', ['--yes'], volumeOffset);
  assert.deepEqual([resetVolume.code, resetVolume.lines], [1, ['[rig] ' + theirVolume]]);
  assert.equal(inspectContainer(lonely.container), null);
  assert.deepEqual(inspectVolume(lonely.volume), { ours: true, mine: false, foreign: true });
  // Nothing of this checkout's own was written for either offset.
  for (const at of offsets) for (const mode of ['sim', 'testnet']) assert.equal(existsSync(rigFiles(mode, at).env) || existsSync(rigFiles(mode, at).run), false);
});
