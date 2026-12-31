// Which database container and volume are this checkout's own. The rig's Docker objects are named after
// the port offset, and many checkouts share one Docker: a name proves nothing. What this checkout creates
// carries its own label; "mine" is that label and nothing less. rig:up keeps working on what the base made
// without it; rig:down --db and rig:reset, which stop and wipe, ask for it. Docker's answers are given by the
// test, in place of the command: no test here reaches a Docker but the last one, which has to be asked for.
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { POSTGRES_IMAGE, ROOT, rigNames, rigPorts } from './config.mjs';
import * as rigDocker from './docker.mjs';
import { ensureContainer, inspectContainer, stopContainer } from './docker.mjs';

const names = rigNames('sim', 713);
const port = rigPorts(713).db;
const binding = '127.0.0.1:' + port;
const checkout = createHash('sha256').update(realpathSync(ROOT)).digest('hex');

/** The inspect readers and the start and stop decisions as they are, with Docker's answers given by the test. */
function stubDocker(t, container, volume) {
  const changes = [];
  const spawn = t.mock.method(childProcess, 'spawnSync', (cmd, [kind, action, flag, format]) => {
    assert.equal(cmd, 'docker');
    if (action === 'inspect' && kind !== 'image') {
      assert.equal(flag, '--format');
      const reply = kind === 'container' ? container : volume;
      if (reply === null) return { status: 1, stderr: 'Error: No such ' + kind + ': ' + names[kind] + '\n' };
      if (reply instanceof Error) return { status: 1, stderr: reply.message };
      assert.match(format, /"com\.novagift\.rig"/);
      assert.match(format, /"com\.novagift\.rig\.checkout"/);
      return { status: 0, stdout: reply + '\n' };
    }
    if (kind !== 'image') changes.push(kind === 'volume' ? action : kind);
    return { status: 0 };
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  return changes;
}

const OFFSET = 713;
const anothers = (what, name) => 'The ' + what + ' ' + name + ' at RIG_PORT_OFFSET=' + OFFSET + ' belongs to another checkout (its checkout label differs from this one\'s). Nothing was touched; choose another RIG_PORT_OFFSET.';

// Docker prints "<no value>" for a label that is not there: that text is no owner, and neither is nothing at all.
// No mark at all is what every copy made before the mark has: rig:up works on it as it did, and nothing stops or wipes it.
for (const [name, owner, mine] of [
  ['no checkout label (as the base made it)', '<no value>', false],
  ['an empty checkout label', '', false],
  ['this checkout\'s label', checkout, true],
]) {
  test('a container with ' + name + ': ' + (mine ? 'mine' : 'not mine, and it is neither stopped nor wiped') + '; rig:up starts it as before', (t) => {
    const changes = stubDocker(t, 'exited|orbit|' + binding + '|' + owner, null);
    assert.deepEqual(inspectContainer(names.container), { status: 'exited', running: false, ours: true, mine, foreign: false, binding });
    assert.equal(rigDocker.foreignDatabaseProblem(names, OFFSET), null);
    if (mine) {
      assert.equal(stopContainer(names.container, OFFSET), 'stopped');
      assert.deepEqual(rigDocker.ownDatabase(names, OFFSET), { there: true });
    } else {
      assert.throws(() => stopContainer(names.container, OFFSET), /carries no checkout label.*Nothing was touched\. If it is this copy's, stop it with docker stop /);
      assert.match(rigDocker.ownDatabase(names, OFFSET).problem, /^The database container \S+ at RIG_PORT_OFFSET=713 carries no checkout label/);
    }
    assert.equal(ensureContainer(names, port), 'started');
    assert.deepEqual(changes, ['start']);
  });

  test('a volume with ' + name + ': ' + (mine ? 'mine' : 'not mine') + ', and still used as before', (t) => {
    const changes = stubDocker(t, null, 'orbit|' + owner);
    assert.deepEqual(rigDocker.inspectVolume(names.volume), { ours: true, mine, foreign: false });
    assert.equal(rigDocker.volumeMineOrAbsent(names.volume), mine);
    assert.equal(rigDocker.foreignDatabaseProblem(names, OFFSET), null);
    // A volume without its container still holds the database.
    if (mine) assert.deepEqual(rigDocker.ownDatabase(names, OFFSET), { there: true });
    else assert.match(rigDocker.ownDatabase(names, OFFSET).problem, /^The database volume \S+ at RIG_PORT_OFFSET=713 carries no checkout label/);
    assert.equal(ensureContainer(names, port), 'created');
    assert.deepEqual(changes, ['run'], 'the volume is there: only the container is created');
  });
}

// Another checkout's mark: its database. Not started, not stopped, not reused, and the other checkout's path is not shown.
for (const [name, owner] of [
  ['another checkout\'s label', '0'.repeat(64)],
  ['a checkout label that is not this checkout\'s hash (its path, say)', realpathSync(ROOT)],
]) {
  test('a container with ' + name + ' is another checkout\'s: refused by every command, running or not', (t) => {
    for (const status of ['exited', 'running']) {
      const changes = stubDocker(t, status + '|orbit|' + binding + '|' + owner, null);
      assert.deepEqual(inspectContainer(names.container), { status, running: status === 'running', ours: true, mine: false, foreign: true, binding });
      const line = anothers('database container', names.container);
      assert.equal(rigDocker.foreignDatabaseProblem(names, OFFSET), line);
      assert.throws(() => stopContainer(names.container, OFFSET), (error) => error.message === line);
      assert.throws(() => ensureContainer(names, port), (error) => error.message === line);
      assert.ok(!line.includes(owner), 'the line does not say whose it is');
      assert.deepEqual(changes, []);
      t.mock.restoreAll();
    }
  });

  test('a volume with ' + name + ' is another checkout\'s: no container is created on it', (t) => {
    const changes = stubDocker(t, null, 'orbit|' + owner);
    assert.deepEqual(rigDocker.inspectVolume(names.volume), { ours: true, mine: false, foreign: true });
    assert.equal(rigDocker.volumeMineOrAbsent(names.volume), false);
    const line = anothers('database volume', names.volume);
    assert.equal(rigDocker.foreignDatabaseProblem(names, OFFSET), line);
    assert.throws(() => ensureContainer(names, port), (error) => error.message === line);
    assert.deepEqual(changes, []);
  });
}

test('a running database is reused, and stopped only when this checkout made it', (t) => {
  const changes = stubDocker(t, 'running|orbit|' + binding + '|<no value>', 'orbit|<no value>');
  assert.equal(inspectContainer(names.container).mine, false);
  assert.equal(ensureContainer(names, port), 'running');
  assert.throws(() => stopContainer(names.container), /carries no checkout label/);
  assert.deepEqual(changes, []);
  t.mock.restoreAll();
  const ofMine = stubDocker(t, 'running|orbit|' + binding + '|' + checkout, 'orbit|' + checkout);
  assert.equal(ensureContainer(names, port), 'running');
  assert.equal(stopContainer(names.container), 'stopped now');
  assert.deepEqual(ofMine, ['stop']);
});

test('without the rig\'s own label nothing is ours, whatever the checkout label says', (t) => {
  const changes = stubDocker(t, 'running|<no value>|' + binding + '|' + checkout, '<no value>|' + checkout);
  assert.deepEqual([inspectContainer(names.container).ours, inspectContainer(names.container).mine], [false, false]);
  assert.deepEqual(rigDocker.inspectVolume(names.volume), { ours: false, mine: false, foreign: false });
  assert.throws(() => stopContainer(names.container), /leaving it alone/);
  assert.match(rigDocker.ownDatabase(names, OFFSET).problem, /exists without the rig label: the rig did not create it\. Nothing was touched\.$/);
  assert.throws(() => ensureContainer(names, port), /refusing to touch/);
  assert.deepEqual(changes, []);
});

test('a volume that cannot be inspected is nobody\'s, and is not used', (t) => {
  const changes = stubDocker(t, null, new Error('permission denied'));
  assert.deepEqual(rigDocker.inspectVolume(names.volume), { ours: false, mine: false, foreign: false, unknown: true, why: 'permission denied' });
  assert.equal(rigDocker.volumeMineOrAbsent(names.volume), false);
  assert.throws(() => ensureContainer(names, port), /refusing to use/);
  assert.match(rigDocker.ownDatabase(names, OFFSET).problem, /^Docker could not be asked about the database volume \S+ \(permission denied\)\. Nothing was touched/);
  assert.deepEqual(changes, []);
});

test('a Docker that gives no answer about a container is not one that has none: nothing is stopped or wiped on it', (t) => {
  for (const [words, why] of [
    ['Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\nmore', 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'],
    ['', 'docker ended with 1 and said nothing'],
  ]) {
    const changes = stubDocker(t, new Error(words), null);
    assert.deepEqual(inspectContainer(names.container), { status: 'unknown', running: false, ours: false, mine: false, foreign: false, unknown: true, why, binding: '' });
    const line = `Docker could not be asked about the database container ${names.container} (${why}). Nothing was touched; start Docker and try again.`;
    assert.throws(() => stopContainer(names.container, OFFSET), { message: line });
    assert.deepEqual(rigDocker.ownDatabase(names, OFFSET), { problem: line });
    assert.deepEqual(changes, []);
    t.mock.restoreAll();
  }
});

test('a database is there, or confirmed not to be, only by the answers about both its container and its volume', (t) => {
  const answers = (container, volume) => {
    stubDocker(t, container, volume);
    const answer = rigDocker.ownDatabase(names, OFFSET);
    t.mock.restoreAll();
    return answer;
  };
  const container = (owner) => 'running|orbit|' + binding + '|' + owner;
  assert.deepEqual(answers(null, null), { there: false });
  assert.deepEqual(answers(container(checkout), 'orbit|' + checkout), { there: true });
  assert.deepEqual(answers(container('f'.repeat(64)), 'orbit|' + checkout), { problem: anothers('database container', names.container) });
  assert.deepEqual(answers(container(checkout), 'orbit|' + 'f'.repeat(64)), { problem: anothers('database volume', names.volume) });
  assert.match(answers(container(checkout), 'orbit|<no value>').problem, /^The database volume .* carries no checkout label/);
});

test('nothing there: both are created, with both labels', (t) => {
  const calls = [];
  const spawn = t.mock.method(childProcess, 'spawnSync', (cmd, args) => {
    calls.push(args);
    if (args[1] === 'inspect' && args[0] !== 'image') return { status: 1, stderr: 'Error: No such ' + args[0] + '\n' };
    return { status: 0, stdout: '' };
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  assert.equal(inspectContainer(names.container), null);
  assert.equal(rigDocker.inspectVolume(names.volume), null);
  assert.equal(rigDocker.volumeMineOrAbsent(names.volume), true);
  assert.equal(stopContainer(names.container), 'absent');
  assert.equal(ensureContainer(names, port), 'created');
  const labelsOf = (args) => args.flatMap((arg, i) => (arg === '--label' ? [args[i + 1]] : []));
  const expected = ['com.novagift.rig=orbit', 'com.novagift.rig.checkout=' + checkout];
  assert.deepEqual(labelsOf(calls.find((args) => args[0] === 'volume' && args[1] === 'create')), expected);
  assert.deepEqual(labelsOf(calls.find((args) => args[0] === 'run')), expected);
  assert.equal(rigDocker.checkoutId(), checkout);
  assert.match(checkout, /^[0-9a-f]{64}$/);
});

// ---------------------------------------------------------------- with Docker itself, only when it is asked for by name

const docker = (args, env = {}) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe', timeout: 120_000, env: { ...process.env, ...env } }).trim();

function dockerSkipReason() {
  if (process.env.RIG_TEST_REAL_DOCKER !== '1') return 'it starts real containers: RIG_TEST_REAL_DOCKER=1 runs it';
  try {
    docker(['image', 'inspect', POSTGRES_IMAGE]);
    return null;
  } catch {
    return 'Docker or the ' + POSTGRES_IMAGE + ' image is not available (this test never pulls)';
  }
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });

test('with Docker: a container made as the base made it is not mine, and rig:down --db leaves it alone; what this checkout creates is mine', { skip: dockerSkipReason() ?? false, timeout: 240_000 }, async (t) => {
  const id = randomBytes(4).toString('hex');
  const old = 'ng-rig-own-old-' + id;
  const fresh = { container: 'ng-rig-own-new-' + id, volume: 'ng-rig-own-new-' + id };
  t.after(() => {
    for (const args of [['rm', '-f', '-v', old], ['rm', '-f', '-v', fresh.container], ['volume', 'rm', '-f', fresh.volume]]) {
      try {
        docker(args);
      } catch {
        // already gone
      }
    }
  });
  const password = randomBytes(16).toString('hex');
  const seen = (found) => ({ running: found.running, ours: found.ours, mine: found.mine });
  assert.equal(inspectContainer(old)?.foreign ?? false, false);

  // As every rig before this change created its database container: the rig's label and no other.
  docker(['run', '-d', '--pull', 'never', '--name', old, '--label', 'com.novagift.rig=orbit', '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_PASSWORD', POSTGRES_IMAGE], { POSTGRES_PASSWORD: password });
  assert.deepEqual(seen(inspectContainer(old)), { running: true, ours: true, mine: false });
  assert.throws(() => stopContainer(old), /carries no checkout label/, 'what npm run rig:down -- --db does');
  assert.deepEqual(seen(inspectContainer(old)), { running: true, ours: true, mine: false });

  // What this checkout creates says whose it is, on the container and on its volume.
  assert.equal(ensureContainer(fresh, await freePort()), 'created');
  assert.deepEqual(seen(inspectContainer(fresh.container)), { running: true, ours: true, mine: true });
  assert.deepEqual(rigDocker.inspectVolume(fresh.volume), { ours: true, mine: true, foreign: false });
  assert.equal(docker(['container', 'inspect', '--format', '{{index .Config.Labels "com.novagift.rig.checkout"}}', fresh.container]), checkout);
  assert.equal(stopContainer(fresh.container), 'stopped now');
});
