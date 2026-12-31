// The rig's one Postgres container. It is started with plain docker commands
// (never docker compose, whose project name belongs to another stack), carries
// the com.novagift.rig=orbit label, and is never touched without that label.
//
// Whose it is: the container and the volume are named after the port offset, and
// every checkout on a machine shares one Docker, so a name and the rig's label say
// "a NovaGift rig made this", not which one. What this checkout creates also
// carries com.novagift.rig.checkout, the SHA-256 of the checkout's real path, and
// inspection reports it as mine. What stops or wipes a database asks for mine
// (stopContainer, ownDatabase). rig:up goes by ours, as it always did, so it still
// starts on a container made before the label existed. One thing every command
// refuses: a container or volume that carries ANOTHER checkout's mark (foreign).
// That is somebody else's database under this offset's name; it is not started,
// reused, wiped or stopped, and the command says so in one line.
//
// Docker has three answers: it is there, it is confirmed not to be there (null), or
// it could not be asked (unknown: no daemon, no right, no time). The third is never
// taken for an absence by anything that stops or wipes: that refuses, and says why.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { POSTGRES_IMAGE, RIG_LABEL_KEY, RIG_LABEL_VALUE, anotherCheckoutLine, checkoutId, portOffset, rigPorts } from './config.mjs';
import { DEPOSIT_COUNT, HAS_CONVERSION_KIND, HISTORY_COUNTS } from './sim-ledger.mjs';

const LABEL = `${RIG_LABEL_KEY}=${RIG_LABEL_VALUE}`;
export const CHECKOUT_LABEL_KEY = 'com.novagift.rig.checkout';
export { checkoutId };
const checkoutLabel = () => `${CHECKOUT_LABEL_KEY}=${checkoutId()}`;

/**
 * ours: the rig's label, as before. mine: this checkout's own mark, exactly. foreign: a checkout mark
 * that is not this checkout's. Docker prints "<no value>" for a label that is not there; that text,
 * like an empty one, is nobody's mark: neither mine nor foreign, which is every copy made before the mark.
 */
function ownership(label, owner) {
  const marked = owner !== undefined && owner !== '' && owner !== '<no value>';
  const ours = label === RIG_LABEL_VALUE;
  return { ours, mine: ours && owner === checkoutId(), foreign: marked && owner !== checkoutId() };
}

/** Docker gave no answer about a thing. It is nobody's that can be named, so whoever asks for ours or mine leaves it alone. */
const noAnswer = ({ code, stderr }) => ({ ours: false, mine: false, foreign: false, unknown: true, why: stderr.split('\n')[0] || `docker ended with ${code} and said nothing` });

const notAsked = (what, name, { why }) => `Docker could not be asked about the ${what} ${name} (${why}). Nothing was touched; start Docker and try again.`;
const unmarked = (what, name, offset) => `The ${what} ${name} at RIG_PORT_OFFSET=${offset} carries no checkout label (a version from before the label made it), so nothing shows whose it is. Nothing was touched.`;

/** Runs docker; `redact` lists values that must never appear in a returned message. */
function docker(args, { env = process.env, input, timeoutMs = 120_000, redact = [] } = {}) {
  const result = spawnSync('docker', args, { env, input, encoding: 'utf8', timeout: timeoutMs });
  const clean = (text) => redact.reduce((out, secret) => out.split(secret).join('***'), (text ?? '').trim());
  return {
    code: result.status ?? 127,
    stdout: clean(result.stdout),
    stderr: clean(result.stderr) || (result.error ? result.error.message : ''),
  };
}

function mustDocker(what, args, opts) {
  const result = docker(args, opts);
  if (result.code !== 0) throw new Error(`${what} failed: ${result.stderr.split('\n')[0]}`);
  return result.stdout;
}

export function dockerStatus() {
  const result = docker(['info', '--format', '{{.ServerVersion}}'], { timeoutMs: 20_000 });
  return result.code === 0
    ? { ok: true, version: result.stdout }
    : { ok: false, error: result.stderr.split('\n')[0] || 'docker is not installed' };
}

export const imagePresent = (image = POSTGRES_IMAGE) => docker(['image', 'inspect', image]).code === 0;

/**
 * State, ownership (ours: made by a rig; mine: made by this checkout; foreign: marked by another
 * checkout) and published host port of a container, null if it is confirmed not to exist, or an
 * unknown (noAnswer) when Docker could not be asked.
 */
export function inspectContainer(name) {
  const format = `{{.State.Status}}|{{index .Config.Labels "${RIG_LABEL_KEY}"}}|{{with index .HostConfig.PortBindings "5432/tcp"}}{{(index . 0).HostIp}}:{{(index . 0).HostPort}}{{end}}|{{index .Config.Labels "${CHECKOUT_LABEL_KEY}"}}`;
  const result = docker(['container', 'inspect', '--format', format, name]);
  if (result.code !== 0) return /no such container/i.test(result.stderr) ? null : { status: 'unknown', running: false, ...noAnswer(result), binding: '' };
  const [status, label, binding, owner] = result.stdout.split('|');
  return { status, running: status === 'running', ...ownership(label, owner), binding };
}

/**
 * Ownership of a volume as { ours, mine, foreign }, null if it is confirmed not to exist, or an unknown
 * (noAnswer) when it cannot be inspected for any other reason: that one is nobody's.
 */
export function inspectVolume(volume) {
  const format = `{{index .Labels "${RIG_LABEL_KEY}"}}|{{index .Labels "${CHECKOUT_LABEL_KEY}"}}`;
  const result = docker(['volume', 'inspect', '--format', format, volume]);
  if (result.code !== 0) return /no such volume/i.test(result.stderr) ? null : noAnswer(result);
  const [label, owner] = result.stdout.split('|');
  return ownership(label, owner);
}

/** True when the volume is this checkout's own, or is not there at all: never when it is anyone else's. */
export function volumeMineOrAbsent(volume) {
  const existing = inspectVolume(volume);
  return existing === null || existing.mine;
}

/** The line to stop with when the container at this offset is another checkout's, else null. */
export function foreignContainerProblem(container, offset = portOffset()) {
  return inspectContainer(container)?.foreign ? anotherCheckoutLine('database container', container, offset) : null;
}

/**
 * The line to stop with when the database container, or else the database volume, at this offset is
 * another checkout's; null when neither is. rig:up, rig:reset and the doctor ask this before they do
 * anything.
 */
export function foreignDatabaseProblem({ container, volume }, offset = portOffset()) {
  return foreignContainerProblem(container, offset)
    ?? (inspectVolume(volume)?.foreign ? anotherCheckoutLine('database volume', volume, offset) : null);
}

/**
 * What a reset has to know before it wipes: { problem }, the line to stop with, unless the container and the volume at this
 * offset are each this checkout's own or confirmed not to be there; else { there }, whether there is a database at all. A
 * volume outlives its container, and the database is in the volume.
 */
export function ownDatabase({ container, volume }, offset = portOffset()) {
  const found = [['database container', container, inspectContainer(container)], ['database volume', volume, inspectVolume(volume)]].filter(([, , it]) => it !== null);
  for (const [what, name, it] of found) {
    if (it.unknown) return { problem: notAsked(what, name, it) };
    if (it.foreign) return { problem: anotherCheckoutLine(what, name, offset) };
    if (!it.ours) return { problem: `The ${what} ${name} exists without the rig label: the rig did not create it. Nothing was touched.` };
    if (!it.mine) return { problem: `${unmarked(what, name, offset)} If it is this copy's, remove the container and the volume with Docker yourself; they hold the databases of both modes.` };
  }
  return { there: found.length > 0 };
}

function ensureVolume(volume, offset) {
  const existing = inspectVolume(volume);
  if (existing) {
    if (existing.unknown) throw new Error(`${notAsked('database volume', volume, existing)} The rig is refusing to use it.`);
    if (!existing.ours) throw new Error(`Volume ${volume} exists without the rig label; refusing to use it`);
    if (existing.foreign) throw new Error(anotherCheckoutLine('database volume', volume, offset));
    return;
  }
  mustDocker('Creating the database volume', ['volume', 'create', '--label', LABEL, '--label', checkoutLabel(), volume]);
}

/**
 * Starts the rig container, reusing it when it exists. Returns 'created',
 * 'started' or 'running'. Refuses a same-named container without the rig label,
 * and one (or a volume) that carries another checkout's mark.
 */
export function ensureContainer({ container, volume }, port, log = () => {}) {
  const expected = `127.0.0.1:${port}`;
  // The database port is the offset's own: it names the offset in a refusal.
  const offset = port - rigPorts(0).db >= 0 ? port - rigPorts(0).db : portOffset();
  const existing = inspectContainer(container);
  // When Docker could not be asked, the order below asks again: it makes nothing under a name that is taken.
  if (existing && !existing.unknown) {
    if (!existing.ours) throw new Error(`A container named ${container} exists but the rig did not create it; refusing to touch it`);
    if (existing.foreign) throw new Error(anotherCheckoutLine('database container', container, offset));
    if (existing.binding !== expected) {
      throw new Error(`${container} publishes ${existing.binding || 'no port'}, not ${expected}. Run npm run rig:down -- --db and retry.`);
    }
    if (existing.running) return 'running';
    mustDocker('Starting the database container', ['start', container]);
    return 'started';
  }
  if (!imagePresent()) {
    log(`Pulling ${POSTGRES_IMAGE} (one time, about 100 MB)`);
    mustDocker('Pulling the Postgres image', ['pull', POSTGRES_IMAGE], { timeoutMs: 600_000 });
  }
  ensureVolume(volume, offset);
  // The superuser password is only needed by initdb; the rig manages roles over
  // the container's local socket, so it is passed through the environment and dropped.
  const superuserPassword = randomBytes(24).toString('hex');
  mustDocker('Starting the database container', [
    'run', '-d', '--pull', 'never', '--name', container, '--label', LABEL, '--label', checkoutLabel(),
    '-p', `${expected}:5432`, '-v', `${volume}:/var/lib/postgresql/data`,
    '-e', 'POSTGRES_PASSWORD', POSTGRES_IMAGE,
  ], { env: { ...process.env, POSTGRES_PASSWORD: superuserPassword }, redact: [superuserPassword] });
  return 'created';
}

/** Waits for the server proper (TCP inside the container), not initdb's socket-only phase. */
export async function waitForPostgres(container, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (docker(['exec', container, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', 'postgres']).code === 0) return;
    await pause(500);
  }
  throw new Error(`Postgres in ${container} was not ready after ${timeoutMs / 1000}s`);
}

const SAFE_NAME = /^[a-z][a-z0-9_]*$/;
const SAFE_PASSWORD = /^[0-9a-f]{16,}$/;

/** SQL goes in on stdin so the password never shows up in a process list. Returns unaligned output. */
function psql(container, sql, password, database = 'postgres') {
  const result = docker(
    ['exec', '-i', container, 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', database],
    { input: sql, redact: [password].filter(Boolean) },
  );
  if (result.code !== 0) throw new Error(`psql failed: ${result.stderr.split('\n')[0]}`);
  return result.stdout;
}

/** Creates the mode's login role and database if missing and sets the role password. */
export function ensureRoleAndDatabase(container, { database, dbUser }, password) {
  if (!SAFE_NAME.test(database) || !SAFE_NAME.test(dbUser) || !SAFE_PASSWORD.test(password)) {
    throw new Error('Unexpected database name or password format');
  }
  psql(container, [
    `SELECT 'CREATE ROLE ${dbUser} LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${dbUser}')\\gexec`,
    `ALTER ROLE ${dbUser} WITH LOGIN PASSWORD '${password}';`,
    `SELECT 'CREATE DATABASE ${database} OWNER ${dbUser}' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${database}')\\gexec`,
  ].join('\n'), password);
}

export function dropDatabase(container, { database }) {
  if (!SAFE_NAME.test(database)) throw new Error('Unexpected database name');
  psql(container, `DROP DATABASE IF EXISTS ${database} WITH (FORCE);`);
}

/**
 * The database's pairing id for its simulated ledger (its Postgres comment),
 * created the first time the rig sees the database. See sim-ledger.mjs.
 */
export function databasePairId(container, { database }, pattern) {
  if (!SAFE_NAME.test(database)) throw new Error('Unexpected database name');
  const comment = psql(container, `SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = '${database}';`).trim();
  const match = pattern.exec(comment);
  if (match) return match[1];
  const pairId = randomBytes(8).toString('hex');
  psql(container, `COMMENT ON DATABASE ${database} IS 'novagift-rig-ledger:${pairId}';`);
  return pairId;
}

/**
 * The database's money history (call after migrations): { deposits, conversions, conversionsCounted }.
 * A database from before the conversion's migration has no column to count conversions by: it holds
 * none, so conversions is 0 and conversionsCounted says false.
 */
export function countMoneyHistory(container, { database }) {
  if (!SAFE_NAME.test(database)) throw new Error('Unexpected database name');
  const conversionsCounted = psql(container, HAS_CONVERSION_KIND + ';', null, database).trim() === '1';
  const counts = psql(container, (conversionsCounted ? HISTORY_COUNTS : DEPOSIT_COUNT) + ';', null, database).trim();
  if (!(conversionsCounted ? /^\d+\|\d+$/ : /^\d+$/).test(counts)) throw new Error(`Could not count the money history of ${database}`);
  const [deposits, conversions = 0] = counts.split('|').map(Number);
  return { deposits, conversions, conversionsCounted };
}

/** Stops (does not remove) the container, and only if it carries the rig label and this checkout's own mark. */
export function stopContainer(container, offset = portOffset()) {
  const existing = inspectContainer(container);
  if (!existing) return 'absent';
  if (existing.unknown) throw new Error(notAsked('database container', container, existing));
  if (!existing.ours) throw new Error(`${container} was not created by the rig; leaving it alone`);
  if (existing.foreign) throw new Error(anotherCheckoutLine('database container', container, offset));
  if (!existing.mine) throw new Error(`${unmarked('database container', container, offset)} If it is this copy's, stop it with docker stop ${container}.`);
  if (!existing.running) return 'stopped';
  mustDocker('Stopping the database container', ['stop', container]);
  return 'stopped now';
}
