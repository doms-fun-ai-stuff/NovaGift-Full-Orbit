// The Docker stack's identity and guards, shared by scripts/rig/docker.mjs and
// the doctor. Every compose command names its project explicitly, and nothing
// here touches a project, image tag or port that another checkout is using.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, RIG_DIR } from './config.mjs';
import { ensurePrivateDir, writePrivateFile } from './private-file.mjs';

/** The original stack's values; the owner's URLs stay the same when nothing is set. */
export const DEFAULT_STACK = Object.freeze({ project: 'novagift', image: 'novagift-dev:local', web: 5182, api: 4100, mail: 5183, sim: 5184, envFile: '.env.docker' });
/** The separate identity npm run docker:verify tests with. */
export const TEST_STACK = Object.freeze({ project: 'novagift-orbit', image: 'novagift-dev:orbit', web: 5282, api: 4200, mail: 5283, sim: 5284, envFile: null });

/** The stack described by the environment, falling back to `base`. */
export function stackIdentity(base = DEFAULT_STACK, env = process.env) {
  const project = env.COMPOSE_PROJECT_NAME || base.project;
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(project)) throw new Error('COMPOSE_PROJECT_NAME may use lower-case letters, digits, - and _ only');
  const port = (name, fallback) => {
    const value = Number(env[name] || fallback);
    if (!Number.isInteger(value) || value < 1024 || value > 65535) throw new Error(`${name} must be a port from 1024 to 65535`);
    return value;
  };
  const dir = join(RIG_DIR, 'docker', project);
  // The test identity's settings live beside its clock, whichever way it was selected (npm run
  // docker:verify, --test, or the test project named in COMPOSE_PROJECT_NAME), never in .env.docker.
  const baseEnvFile = project === TEST_STACK.project ? null : base.envFile;
  return {
    project,
    image: env.NOVAGIFT_IMAGE || base.image,
    web: port('NOVAGIFT_WEB_PORT', base.web),
    api: port('NOVAGIFT_API_PORT', base.api),
    mail: port('NOVAGIFT_MAIL_PORT', base.mail),
    sim: port('NOVAGIFT_SIM_PORT', base.sim),
    envFile: env.NOVAGIFT_ENV_FILE || baseEnvFile || join(dir, 'stack.env'),
    clockDir: join(dir, 'clock'),
  };
}

export const stackUrls = (id) => ({
  web: `http://localhost:${id.web}`,
  api: `http://localhost:${id.api}`,
  mail: `http://localhost:${id.mail}`,
  sim: `http://localhost:${id.sim}`,
});

/**
 * Variables docker-compose.yml reads. With sim, the server side talks to the
 * simulated Horizon on loopback (shared network namespace) and the browser to
 * its published port, and the test clock file is a host directory the browser
 * test can write.
 */
export function composeVariables(id, { sim = false, test = false } = {}) {
  const urls = stackUrls(id);
  return {
    COMPOSE_PROJECT_NAME: id.project,
    NOVAGIFT_IMAGE: id.image,
    NOVAGIFT_WEB_PORT: String(id.web),
    NOVAGIFT_API_PORT: String(id.api),
    NOVAGIFT_MAIL_PORT: String(id.mail),
    NOVAGIFT_SIM_PORT: String(id.sim),
    NOVAGIFT_ENV_FILE: id.envFile,
    NOVAGIFT_CLOCK: id.clockDir,
    // The demo shortcut and short gift expiries, in both profiles like every rig mode: the Standard
    // journey's short expiry field needs it on Testnet too.
    NOVAGIFT_DEMO_SHORTCUT: 'true',
    // A test stack must not reload mid-journey when someone edits the tree.
    ...(test ? { NOVAGIFT_API_WATCH: '', NOVAGIFT_NO_RELOAD: '1' } : {}),
    ...(sim
      ? {
          COMPOSE_PROFILES: 'sim',
          NOVAGIFT_HORIZON_URL: 'http://127.0.0.1:24080',
          NOVAGIFT_FRIENDBOT_URL: 'http://127.0.0.1:24080/friendbot',
          NOVAGIFT_BROWSER_HORIZON_URL: urls.sim,
          NOVAGIFT_BROWSER_FRIENDBOT_URL: `${urls.sim}/friendbot`,
          NOVAGIFT_TEST_CLOCK: '1',
          NOVAGIFT_SIM_ASSETS_URL: 'http://127.0.0.1:24080/__sim/assets',
          NOVAGIFT_SOROSWAP_SWAP: 'false',
        }
      : { COMPOSE_PROFILES: '' }),
  };
}

const run = (cmd, args) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' });

/**
 * The files baked into the image that the running containers do not bind-mount
 * (src, server, prisma, scripts, docker and public are mounted; see x-app in
 * docker-compose.yml). When none of them changed, the image is still current.
 */
export const IMAGE_INPUTS = Object.freeze([
  'docker/Dockerfile',
  '.dockerignore',
  '.npmrc',
  'package.json',
  'package-lock.json',
  'prisma/schema.prisma',
  'vite.config.ts',
  'tsconfig.json',
  'tsconfig.node.json',
  'tailwind.config.js',
]);

/** A hash of IMAGE_INPUTS: equal means nothing the image is built from has changed. */
export function imageFingerprint(root = ROOT, inputs = IMAGE_INPUTS) {
  const hash = createHash('sha256');
  for (const name of inputs) {
    const path = join(root, name);
    hash.update(`${name}\0`);
    hash.update(existsSync(path) ? readFileSync(path) : '(missing)');
    hash.update('\0');
  }
  return hash.digest('hex');
}

/**
 * Why the image must be built, or null to reuse it. `unrecorded` decides an
 * image this checkout has no build record for: 'rebuild' (docker:verify wants
 * certainty) or 'reuse' (a person starting a stack wants it up quickly).
 */
export function rebuildReason({ imageId, record, fingerprint, force = false, unrecorded = 'rebuild' }) {
  if (force) return 'a rebuild was asked for (--rebuild)';
  if (!imageId) return 'the image does not exist yet';
  if (!record || record.imageId !== imageId) return unrecorded === 'reuse' ? null : 'this checkout has no record of building that image';
  if (record.fingerprint !== fingerprint) return 'the Dockerfile, the package files, the Prisma schema or a root config file changed';
  return null;
}

export const imageRecordPath = (id) => join(RIG_DIR, 'docker', id.project, 'image.json');

export function readImageRecord(id) {
  try {
    return JSON.parse(readFileSync(imageRecordPath(id), 'utf8'));
  } catch {
    return null;
  }
}

export function writeImageRecord(id, record) {
  ensurePrivateDir(join(RIG_DIR, 'docker', id.project));
  writePrivateFile(imageRecordPath(id), JSON.stringify(record, null, 2) + '\n');
}

/** The local image id behind a tag, or null. */
export function imageIdOf(tag) {
  const result = run('docker', ['image', 'inspect', '--format', '{{.Id}}', tag]);
  return result.status === 0 ? result.stdout.trim() : null;
}

/**
 * Removes the image a test-identity build replaced, by id and never by force.
 * An image that is already gone is nothing to remove. `runner` is injectable for tests.
 * Returns 'removed', 'gone' or { kept: reason }.
 */
export function removeImageIfPresent(imageId, runner = run) {
  if (runner('docker', ['image', 'inspect', '--format', '{{.Id}}', imageId]).status !== 0) return 'gone';
  const result = runner('docker', ['image', 'rm', imageId]);
  if (result.status === 0) return 'removed';
  const reason = (result.stderr || '').trim().split('\n')[0];
  return /no such image/i.test(reason) ? 'gone' : { kept: reason };
}

/** The money-balance check inside the api container (settings from the container's own environment). */
export const LEDGER_CHECK_EXEC = Object.freeze(['exec', '-T', 'api', 'node', 'scripts/rig/ledger-check.mjs', '--db-host', 'db']);

/** The clock settings for a stack's test clock file (the host directory mounted at /clock). */
export const dockerClockEnv = (id) => ({ NOVAGIFT_CLOCK_FILE: join(id.clockDir, 'offset'), NOVAGIFT_TEST_CLOCK: '1' });

/** Runs docker compose for exactly this project, with its variables, output shown. */
export function compose(id, args, variables) {
  const result = spawnSync('docker', ['compose', '-p', id.project, '-f', 'docker-compose.yml', ...args], {
    cwd: ROOT,
    env: { ...process.env, ...variables },
    stdio: 'inherit',
  });
  return result.status ?? 1;
}

/**
 * What to tell a person when `docker compose up --wait` failed: each service that is not up, and
 * why, as far as Docker knows. A health check's reason (for the web service: "web not ready: N of
 * M modules failed (…)") is kept by Docker beside the container, not in its log, so it is read
 * here. `runner` is injectable for tests.
 */
export function upFailureMessage(id, runner = run) {
  const listed = runner('docker', ['ps', '-a', '--filter', `label=com.docker.compose.project=${id.project}`, '--format', '{{.Names}}|{{.Label "com.docker.compose.service"}}|{{.State}}|{{.Status}}']);
  const rows = (listed.stdout || '').split('\n').filter(Boolean).map((line) => {
    const [name, service, state, status] = line.split('|');
    return { name, service, state, status: status ?? '' };
  });
  const lastHealthOutput = (name) => {
    const inspected = runner('docker', ['inspect', '--format', '{{json .State.Health}}', name]);
    try {
      const health = JSON.parse(inspected.stdout);
      const output = (health?.Log ?? []).filter((entry) => entry.ExitCode !== 0).at(-1)?.Output ?? '';
      return output.trim().split('\n')[0] || 'no reason given';
    } catch {
      return 'no reason given';
    }
  };
  const problems = [];
  const withLogs = [];
  for (const row of rows) {
    if (/\((unhealthy|health: starting)\)/.test(row.status)) {
      problems.push(`${row.service} is not healthy yet: ${lastHealthOutput(row.name)}`);
      withLogs.push(row.service);
    } else if (row.state === 'exited' || row.state === 'dead') {
      problems.push(`${row.service} stopped: ${row.status}`);
      withLogs.push(row.service);
    } else if (row.state === 'created') {
      problems.push(`${row.service} was never started (it waits for the services above)`);
    }
  }
  const logs = `docker compose -p ${id.project} logs${withLogs.length ? ' ' + withLogs.join(' ') : ''}`;
  return problems.length
    ? `docker compose up failed: ${problems.join('; ')}. More in: ${logs}`
    : `docker compose up failed; see ${logs}`;
}

/** Containers labelled with this compose project: service, state and status text. */
export function projectContainers(project) {
  const format = '{{.Label "com.docker.compose.service"}}|{{.State}}|{{.Status}}|{{.Label "com.docker.compose.project.working_dir"}}';
  const result = run('docker', ['ps', '-a', '--filter', `label=com.docker.compose.project=${project}`, '--format', format]);
  return result.stdout.split('\n').filter(Boolean).map((line) => {
    const [service, state, status, workingDir] = line.split('|');
    return { service, state, status, workingDir };
  });
}

/**
 * Refuses a project started from another checkout, or an image tag another
 * project's containers run, so the owner's running stack is never recreated,
 * rebuilt or retagged from here.
 */
export function guardStack(id) {
  const foreign = projectContainers(id.project).find((c) => c.workingDir && c.workingDir !== ROOT);
  if (foreign) {
    throw new Error(`Compose project "${id.project}" runs from ${foreign.workingDir}; this checkout will not touch it. Set COMPOSE_PROJECT_NAME, NOVAGIFT_IMAGE and the NOVAGIFT_*_PORT variables to run a second copy.`);
  }
  const users = run('docker', ['ps', '-a', '--filter', `ancestor=${id.image}`, '--format', '{{.Label "com.docker.compose.project"}}']);
  const others = [...new Set(users.stdout.split('\n').filter((p) => p && p !== id.project))];
  if (others.length) {
    throw new Error(`Image tag ${id.image} is used by project(s) ${others.join(', ')}; set NOVAGIFT_IMAGE to another tag so they are not retagged.`);
  }
}
