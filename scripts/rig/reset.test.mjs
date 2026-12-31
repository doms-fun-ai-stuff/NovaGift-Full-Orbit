// rig:reset as a person runs it, in a temporary copy of scripts/rig whose .rig is its own. docker and tmux are stand-ins, and
// the folder they lie in is the whole path of the command: no real one can be reached, and none is asked for by this file.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { KEEPSAKE_LEDGER_KIND, ROOT, keepsakeLedgerFile, rigNames, rigPorts } from './lib/config.mjs';
import { TEST_OFFSETS } from './lib/test-offsets.mjs';

const [OFFSET] = TEST_OFFSETS['reset.test.mjs'];
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rig-reset-')));
after(() => rmSync(dir, { recursive: true, force: true }));
const [root, bin, calls, elsewhere] = ['root', 'bin', 'calls', 'elsewhere'].map((name) => join(dir, name));
cpSync(join(ROOT, 'scripts/rig'), join(root, 'scripts/rig'), { recursive: true });
cpSync(join(ROOT, 'docker'), join(root, 'docker'), { recursive: true }); // the log's words come from there
mkdirSync(bin);

const { container, volume, database } = rigNames('sim', OFFSET);
const checkout = createHash('sha256').update(root).digest('hex');
const theirs = 'f'.repeat(64);
const binding = `127.0.0.1:${rigPorts(OFFSET).db}`;

/**
 * Docker in its own words. CONTAINER and VOLUME are what an inspection reports; empty means there is none, "?" that the
 * daemon gives no answer. PSQL_FAILS is what psql says instead of doing its work. MEANWHILE runs just before it does.
 * LATER is what is reported of the container once the database has been waited for.
 */
writeFileSync(join(bin, 'docker'), `#!/bin/sh
echo "$*" >> "${calls}"
about() {
  [ "$2" != "?" ] || { echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2; exit 1; }
  [ -n "$2" ] || { echo "Error response from daemon: No such $1: x" >&2; exit 1; }
  echo "$2"
}
case "$1 $2" in
  "exec ${container}") : > "${join(dir, 'waited')}" ;;
  "container inspect") [ -z "$LATER" ] || [ ! -f "${join(dir, 'waited')}" ] || CONTAINER="$LATER"; about container "$CONTAINER" ;;
  "volume inspect") about volume "$VOLUME" ;;
  "exec -i")
    [ -z "$MEANWHILE" ] || "$NODE" -e "$MEANWHILE"
    [ -z "$PSQL_FAILS" ] || { echo "$PSQL_FAILS" >&2; exit 1; }
    read -r sql; echo "SQL $sql" >> "${calls}" ;;
esac
`);
writeFileSync(join(bin, 'tmux'), '#!/bin/sh\nexit 1\n');
for (const name of ['docker', 'tmux']) chmodSync(join(bin, name), 0o700);

const MINE = { CONTAINER: `running|orbit|${binding}|${checkout}`, VOLUME: `orbit|${checkout}` };
const DROP = `SQL DROP DATABASE IF EXISTS ${database} WITH (FORCE);`;
function reset(env = {}, ...args) {
  for (const note of [calls, join(dir, 'waited')]) rmSync(note, { force: true });
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(root, 'scripts/rig/reset.mjs'), ...args], {
    cwd: root, encoding: 'utf8', timeout: 90_000, env: { PATH: bin, HOME: dir, NODE: process.execPath, RIG_PORT_OFFSET: String(OFFSET), CONTAINER: '', VOLUME: '', ...env },
  });
  const lines = (stdout + stderr).split('\n').filter(Boolean).map((line) => line.replace(/^\[rig\] /, ''));
  const orders = (existsSync(calls) ? readFileSync(calls, 'utf8') : '').split('\n').filter((line) => /^(run|start|stop|rm|create|volume create|SQL)\b/.test(line));
  return { status, lines, orders };
}

const mail = `.rig/mail/sim-${OFFSET}`;
const clock = `.rig/clock.sim-${OFFSET}`;
const keepsake = keepsakeLedgerFile(OFFSET);
const ledger = `.rig/sim-ledger/${container}-${database}-aaaaaaaaaaaaaaaa.json`;
const OWN = [`${mail}/one.json`, clock, ledger, ledger.replace('.json', '.idle.json'), `${ledger}.4242.tmp`, keepsake];
/** Beside them: another copy's, another mode's, one whose name only begins like ours, and the old ledger that says no offset. */
const OTHERS = [`.rig/sim-${OFFSET}.env`, `.rig/mail/sim/one.json`, `.rig/sim-ledger/${container}1-${database}-aaaaaaaaaaaaaaaa.json`, `.rig/sim-ledger/${container}-${database}-kept.json`, '.rig/sim-ledger.json', `.rig/sim-ledger/novagift-orbit-db-${database}-aaaaaaaaaaaaaaaa.json`];
const put = (place, text = '{}') => {
  mkdirSync(join(root, place, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, place), text, { mode: 0o600 });
};
const there = (places) => places.filter((place) => existsSync(join(root, place)));

beforeEach(() => {
  for (const place of [join(root, '.rig'), elsewhere]) rmSync(place, { recursive: true, force: true });
  for (const place of [...OWN, ...OTHERS]) put(place);
  put(keepsake, JSON.stringify({ simulated: true, kind: KEEPSAKE_LEDGER_KIND }));
});
/** The reset says these lines and no more, ends with 1, and nothing is gone: no order to Docker, and every file in its place. */
function refused(env, lines, ...args) {
  assert.deepEqual(reset(env, ...args), { status: 1, lines, orders: [] });
  assert.deepEqual(there([...OWN, ...OTHERS]), [...OWN, ...OTHERS]);
}

test('a reset wipes the database, the mail, the clock and the ledgers of this copy, says it in the words it always had, and leaves every neighbour', { timeout: 120_000 }, () => {
  const dropped = `Dropped database ${database}; the next npm run demo recreates and migrates it`;
  const wiped = "Reset sim: database, captured mail, test clock offset, simulated ledger, keepsake's stand-in ledger wiped";
  assert.deepEqual(reset(MINE, '--yes'), { status: 0, lines: [dropped, wiped], orders: [DROP] });
  assert.deepEqual(there(OWN), []);
  assert.deepEqual(there(OTHERS), OTHERS);
  // With nothing there any more, neither in Docker nor on the disk, it is no failure.
  assert.deepEqual(reset({}, '--yes'), { status: 0, lines: ['No rig database container yet; nothing to drop', "Reset sim: database, captured mail, test clock offset, simulated ledger wiped"], orders: [] });
});

test('when Docker gives no answer about the container or the volume, nothing is wiped, with --yes or without', { timeout: 120_000 }, () => {
  const line = (what, name) => `Docker could not be asked about the database ${what} ${name} (Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?). Nothing was touched; start Docker and try again.`;
  for (const args of [['--yes'], []]) {
    refused({ CONTAINER: '?' }, [line('container', container)], ...args);
    refused({ ...MINE, VOLUME: '?' }, [line('volume', volume)], ...args);
    refused({ VOLUME: '?' }, [line('volume', volume)], ...args);
  }
});

test('a database that does not carry this checkout\'s mark, on its container and on its volume, is not wiped, and neither is what lies beside it', { timeout: 120_000 }, () => {
  const foreign = (what, name) => `The database ${what} ${name} at RIG_PORT_OFFSET=${OFFSET} belongs to another checkout (its checkout label differs from this one's). Nothing was touched; choose another RIG_PORT_OFFSET.`;
  refused({ ...MINE, CONTAINER: `running|orbit|${binding}|${theirs}` }, [foreign('container', container)], '--yes');
  refused({ VOLUME: `orbit|${theirs}` }, [foreign('volume', volume)], '--yes');
  const unmarked = (what, name) => `The database ${what} ${name} at RIG_PORT_OFFSET=${OFFSET} carries no checkout label (a version from before the label made it), so nothing shows whose it is. Nothing was touched. If it is this copy's, remove the container and the volume with Docker yourself; they hold the databases of both modes.`;
  refused({ ...MINE, CONTAINER: `running|orbit|${binding}|<no value>` }, [unmarked('container', container)], '--yes');
  refused({ ...MINE, VOLUME: 'orbit|<no value>' }, [unmarked('volume', volume)], '--yes');
  refused({ ...MINE, VOLUME: `<no value>|${checkout}` }, [`The database volume ${volume} exists without the rig label: the rig did not create it. Nothing was touched.`], '--yes');
});

test('a volume whose container is gone still holds the database: it is dropped there, and not reported as absent', { timeout: 120_000 }, () => {
  const { status, lines, orders } = reset({ VOLUME: MINE.VOLUME }, '--yes');
  assert.deepEqual([status, lines[0], there(OWN)], [0, `Dropped database ${database}; the next npm run demo recreates and migrates it`, []]);
  assert.match(orders[0], new RegExp(`^run -d .*--name ${container} .*-v ${volume}:/var/lib/postgresql/data`));
  assert.equal(orders[1], DROP);
});

test('when the database cannot be dropped, or stops being this copy\'s meanwhile, the ledgers and the mail stay with it', { timeout: 120_000 }, () => {
  const stays = 'What belongs to it stays with it: no file was removed. Put that right, and run the reset again.';
  refused({ ...MINE, PSQL_FAILS: 'server closed the connection unexpectedly' }, [`The database ${database} could not be wiped: psql failed: server closed the connection unexpectedly`, stays], '--yes');
  refused({ ...MINE, CONTAINER: `running|orbit|127.0.0.1:1|${checkout}` }, [`The database ${database} could not be wiped: ${container} publishes 127.0.0.1:1, not ${binding}. Run npm run rig:down -- --db and retry.`, stays], '--yes');
  refused({ ...MINE, LATER: `running|orbit|${binding}|${theirs}` }, [`The database ${database} could not be wiped: The database container ${container} at RIG_PORT_OFFSET=${OFFSET} belongs to another checkout (its checkout label differs from this one's). Nothing was touched; choose another RIG_PORT_OFFSET.`, stays], '--yes');
});

test('a link in the place of a file or a folder stops the reset before anything is wiped, and nothing behind it is touched', { timeout: 120_000 }, () => {
  const last = 'Nothing was wiped. Look at it, and move it elsewhere; then run the reset again.';
  mkdirSync(elsewhere);
  for (const [place, inside, why] of [
    [mail, 'one.json', 'is not a plain folder'],
    ['.rig/sim-ledger', ledger.split('/').at(-1), 'is not a plain folder'],
    [clock, null, 'is not a plain file'],
    [ledger, null, 'is not a plain file'],
  ]) {
    const target = join(elsewhere, place.split('/').at(-1));
    if (inside) mkdirSync(target);
    writeFileSync(inside ? join(target, inside) : target, 'a stranger\'s');
    rmSync(join(root, place), { recursive: true });
    symlinkSync(target, join(root, place));
    for (const args of [['--yes'], []]) assert.deepEqual(reset(MINE, ...args), { status: 1, lines: [`${place} ${why}, so nothing shows that it is this copy's.`, last], orders: [] }, place);
    assert.equal(readFileSync(inside ? join(target, inside) : target, 'utf8'), 'a stranger\'s');
    rmSync(join(root, place));
    for (const own of [...OWN, ...OTHERS].filter((one) => one !== keepsake)) put(own);
  }
  // The folder above the mail is the link: the mail itself looks like a plain folder.
  rmSync(join(root, '.rig/mail'), { recursive: true });
  mkdirSync(join(elsewhere, `mail/sim-${OFFSET}`), { recursive: true });
  symlinkSync(join(elsewhere, 'mail'), join(root, '.rig/mail'));
  assert.deepEqual(reset(MINE, '--yes'), { status: 1, lines: [`${mail} does not lie in this checkout, so nothing shows that it is this copy's.`, last], orders: [] });
  assert.deepEqual(readdirSync(join(elsewhere, 'mail')), [`sim-${OFFSET}`]);
});

test('what changes places while the database is dropped is not removed: it is named, and the command ends with 1', { timeout: 120_000 }, () => {
  const moved = [ledger, keepsake];
  // Each is moved away and another file, of the very same words, is put there; the mail folder becomes a link.
  const swap = moved.map((place) => `fs.renameSync('${place}', '${place}.before'); fs.writeFileSync('${place}', fs.readFileSync('${place}.before'));`);
  const link = `fs.renameSync('${mail}', '${elsewhere}'); fs.symlinkSync('${elsewhere}', '${mail}');`;
  const { status, lines, orders } = reset({ ...MINE, MEANWHILE: `const fs = require('node:fs'); ${swap.join(' ')} ${link}` }, '--yes');
  assert.deepEqual([status, orders], [1, [DROP]]);
  assert.deepEqual(lines, [
    `Dropped database ${database}; the next npm run demo recreates and migrates it`,
    `Not removed: ${mail} is not a plain folder.`,
    ...moved.map((place) => `Not removed: ${place} is not what lay there when the reset looked at it.`),
    'The rest of the sim rig is wiped. Look at what is named above, and move it elsewhere before the next start.',
  ]);
  assert.deepEqual(there([...moved, clock]), moved);
  assert.deepEqual(readdirSync(elsewhere), ['one.json']);
});

test('the keepsake\'s ledger is read again before it goes: one that no longer says what it is stays', { timeout: 120_000 }, () => {
  const { status, lines } = reset({ ...MINE, MEANWHILE: `require('node:fs').writeFileSync('${keepsake}', '{}')` }, '--yes');
  assert.deepEqual([status, lines[1]], [1, `Not removed: ${keepsake} does not say that it is the saved ledger of the keepsake's stand-in.`]);
  assert.deepEqual(there(OWN), [keepsake]);
});
