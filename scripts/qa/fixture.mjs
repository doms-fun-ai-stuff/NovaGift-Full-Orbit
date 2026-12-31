import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { setTimeout as pause } from 'node:timers/promises';
import { join, resolve } from 'node:path';
import { existsSync, lstatSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Keypair, Networks } from '@stellar/stellar-sdk';

/**
 * The page's own address, as the server is told it (links, the sign-in's home). 5173 unless NOVAGIFT_QA_WEB_PORT
 * names another loopback port: the page run of host funding really serves the development page there, and on a
 * machine where 5173 is taken its run script names a free one.
 */
export function webPortOf(env = process.env) {
  const named = env.NOVAGIFT_QA_WEB_PORT;
  if (named === undefined || named === '') return 5173;
  if (!/^[1-9][0-9]{3,4}$/.test(named) || Number(named) > 65535) throw Error('NOVAGIFT_QA_WEB_PORT is not a port number from 1000 to 65535');
  return Number(named);
}
export const web = 'http://127.0.0.1:' + webPortOf();
export const horizon = 'https://horizon-testnet.stellar.org';
/** Circle's USDC on Testnet (its public issuer address): what the server pins by default, and the only USDC its Testnet path of host funding accepts. */
export const CIRCLE_TESTNET_USDC = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const random = () => randomBytes(32).toString('hex');
const require = createRequire(import.meta.url);

/** The arguments without "--only <scenario>". */
function withoutOnly(args) {
  const i = args.indexOf('--only');
  return i < 0 ? args : [...args.slice(0, i), ...args.slice(i + 2)];
}

/** The words with which a live run of host funding from USDC is refused, wherever it is refused. */
export const LIVE_HOST_FUNDING_REFUSED =
  'live host funding from USDC waits for its own review and approval: this scenario runs on the simulated ledger only';
/** --testnet together with the host funding scenario: refused before anything exists that could ask a network. */
export class LiveHostFundingRefused extends Error {
  constructor() {
    super(LIVE_HOST_FUNDING_REFUSED);
    this.name = 'LiveHostFundingRefused';
  }
}
/**
 * Refuses --testnet together with "hostusdc", in whatever order and wherever the two words stand among the
 * arguments. Both argument checks below call it first, so neither can be passed with that pair, whichever is
 * asked first: the mode is never answered "Testnet" and the scenario is never named for such a run.
 */
export function refuseLiveHostFunding(args, env = process.env) {
  if (args.includes('hostusdc') && args.includes('--testnet') && env[LIVE_HOST_FUNDING_KEY] !== LIVE_HOST_FUNDING_WORD) throw new LiveHostFundingRefused();
}
/**
 * The ONE way a live run of host funding from USDC starts: the environment names this key with exactly this word.
 * Only the run script of an approved procedure sets it (after its preflight and its read-only step 0 have said GO);
 * nothing in this harness, its tests or the application sets it. Without it every door stays refused as before.
 */
export const LIVE_HOST_FUNDING_KEY = 'NOVAGIFT_QA_LIVE_HOST_FUNDING';
export const LIVE_HOST_FUNDING_WORD = 'one-approved-testnet-run';
export const liveHostFundingAllowed = (env = process.env) => env[LIVE_HOST_FUNDING_KEY] === LIVE_HOST_FUNDING_WORD;

/**
 * THE PAGE RUN of the host funding scenario: the organizer's funding of the event (the quote and the two
 * approvals) is made in the real development page, in a browser this harness drives, with the page's test wallet;
 * everything before and after stays this harness's. Chosen by the environment, exactly '1', and only together with
 * "--only hostusdc" (studio.mjs refuses it with anything else). On the simulated ledger that is all it needs.
 */
export const HOST_FUNDING_PAGE_KEY = 'NOVAGIFT_QA_HOST_FUNDING_PAGE';
export const hostFundingPage = (env = process.env) => env[HOST_FUNDING_PAGE_KEY] === '1';
/**
 * The page run's REFUSAL REHEARSAL, simulated ledger only (studio.mjs refuses it with anything else): exactly
 * 'ceiling' sets the guard's own ceiling under the simulated quote's maximum, so that the conversion the page sends
 * is refused at the interception. Such a run is never a pass.
 */
export const HOST_FUNDING_PAGE_REFUSAL_KEY = 'NOVAGIFT_QA_HOST_FUNDING_PAGE_REFUSAL';
export const hostFundingPageRefusal = (env = process.env) => env[HOST_FUNDING_PAGE_REFUSAL_KEY] === 'ceiling';
/**
 * ON TESTNET the page run has an interlock of its own, beside the key of a live host funding run: this second key
 * with exactly this word. The key of the harness run of 28 December does not start a page run, and this one alone
 * starts nothing. Only the run script of the page run's own approved procedure sets both.
 */
export const LIVE_HOST_FUNDING_PAGE_KEY = 'NOVAGIFT_QA_LIVE_HOST_FUNDING_PAGE';
export const LIVE_HOST_FUNDING_PAGE_WORD = 'one-approved-testnet-page-run';
export const liveHostFundingPageAllowed = (env = process.env) => liveHostFundingAllowed(env) && env[LIVE_HOST_FUNDING_PAGE_KEY] === LIVE_HOST_FUNDING_PAGE_WORD;
export const LIVE_HOST_FUNDING_PAGE_REFUSED = 'the page run of host funding from USDC on Testnet waits for its own review and approval: it runs on the simulated ledger only';
export class LiveHostFundingPageRefused extends Error {
  constructor() {
    super(LIVE_HOST_FUNDING_PAGE_REFUSED);
    this.name = 'LiveHostFundingPageRefused';
  }
}
/** --testnet with the page run chosen and without its own key and word: refused before anything exists. */
export function refuseLiveHostFundingPage(args, env = process.env) {
  if (hostFundingPage(env) && args.includes('--testnet') && !liveHostFundingPageAllowed(env)) throw new LiveHostFundingPageRefused();
}

/**
 * The scenario named by --only, or null for the whole run: "usdc" (the USDC payouts, in either mode),
 * "reservation" (the deposit reservation against the ledger's clock; simulation only, since the harness
 * closes the ledgers and moves the network's clock) or "hostusdc" (an organizer funds an event from USDC in two
 * approvals, the event pays a gift and the unspent XLM is taken back; simulation only: see refuseLiveHostFunding).
 */
export function onlyScenario(args, env = process.env) {
  refuseLiveHostFunding(args, env);
  const i = args.indexOf('--only');
  if (i < 0) return null;
  if (!['usdc', 'reservation', 'hostusdc'].includes(args[i + 1])) throw Error('--only takes one scenario: usdc, reservation or hostusdc');
  if (args[i + 1] === 'reservation' && args.includes('--testnet')) throw Error('--only reservation runs on the simulated ledger only');
  return args[i + 1];
}

export function guard(args, env) {
  refuseLiveHostFunding(args, env);
  refuseLiveHostFundingPage(args, env);
  const rest = withoutOnly(args);
  if (rest.length && !(rest.length === 1 && rest[0] === '--testnet'))
    throw Error('Use only --testnet and --only usdc, reservation or hostusdc, or no flags');
  if (
    env.NODE_ENV === 'production' ||
    (env.NETWORK_PASSPHRASE && env.NETWORK_PASSPHRASE !== Networks.TESTNET) ||
    (env.HORIZON_URL && env.HORIZON_URL.replace(/\/$/, '') !== horizon)
  )
    throw Error('Refusing non-Testnet settings');
  // A database supplied as a socket folder belongs to simulated runs (a box with no network): never to a live one.
  if (rest.length === 1 && env[SOCKET_DB] !== undefined) throw Error('A database supplied as a socket folder is for simulated runs only');
  return rest.length === 1;
}

/**
 * A database supplied as a SOCKET FOLDER (this name, set to the folder): a PostgreSQL that has no network at all and
 * is reached through the socket file in that folder. Whoever runs this harness starts and removes that database; in
 * this mode the harness asks Docker for nothing and needs no way to reach it. The host funding scenario accepts no
 * other database.
 */
export const SOCKET_DB = 'NOVAGIFT_QA_DB_SOCKET_FOLDER';
const SOCKET_NAME = '.s.PGSQL.5432';
/**
 * The supplied socket folder, checked, with the socket file's path: an absolute, plain path; a real folder (not a
 * link) open to the database's own user (0777); in it a real socket file (not a link to one); and the whole path
 * short enough to be a socket's name (107 bytes). The folder's PARENT is not looked at from here: whoever supplies
 * the database keeps that parent private (0700) and, where this harness runs in a box, outside the box altogether,
 * so that only the socket folder itself can be seen from inside.
 */
export function socketFolder(folder) {
  if (typeof folder !== 'string' || !/^\/[A-Za-z0-9._\/-]+$/.test(folder) || folder.endsWith('/') || folder.includes('/../') || folder.includes('/./'))
    throw Error('The database socket folder is not a plain absolute path');
  const f = lstatSync(folder);
  if (!f.isDirectory() || f.isSymbolicLink() || (f.mode & 0o7777) !== 0o777) throw Error('The database socket folder is not as it must be');
  const socket = join(folder, SOCKET_NAME);
  if (Buffer.byteLength(socket) > 107) throw Error('The path of the database socket is longer than a socket file may have (107 bytes)');
  if (!lstatSync(socket).isSocket()) throw Error('The database socket is not a socket file');
  return socket;
}
/**
 * The address of a database supplied as a socket folder, checked: this run's database name, no port, and exactly one
 * parameter, "host", naming exactly that folder (the database client then opens the socket file in it and makes no
 * network connection; "localhost" in the address is then only a word).
 */
export function socketUrl(input, folder) {
  const u = new URL(input);
  const names = [...u.searchParams.keys()];
  if (
    typeof folder !== 'string' ||
    !folder.startsWith('/') ||
    !['postgres:', 'postgresql:'].includes(u.protocol) ||
    u.hostname !== 'localhost' ||
    u.port !== '' ||
    u.password !== '' ||
    u.pathname !== '/novagift_qa' ||
    u.hash ||
    names.length !== 1 ||
    names[0] !== 'host' ||
    u.searchParams.get('host') !== folder
  )
    throw Error("Dedicated novagift_qa database on the supplied socket folder required");
  return u;
}

export function localUrl(input) {
  const u = new URL(input);
  if (
    !['postgres:', 'postgresql:'].includes(u.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) ||
    u.pathname !== '/novagift_qa' ||
    u.search ||
    u.hash
  )
    throw Error('Dedicated loopback novagift_qa database required');
  return u;
}

const POSTGRES_IMAGE = 'postgres:16-alpine';
// What a docker client is given of this process's environment: where to find the program and the local engine,
// and nothing else. Never the whole environment: by the time the container is removed it holds the run's keys.
const DOCKER_ENV = ['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'XDG_RUNTIME_DIR'];
export function dockerEnv(extra = {}, from = process.env) {
  return { ...Object.fromEntries(DOCKER_ENV.filter((name) => from[name] !== undefined).map((name) => [name, from[name]])), ...extra };
}

// Use only a fresh Docker database or an explicitly supplied QA database.
// Where the system has setsid, every docker client is started in a session of its own. An interrupt at the terminal
// (Ctrl-C) goes to the programs of the run; the docker client acts on one by itself and gives up mid-way, which
// can leave a container half made or half removed. In its own session it is not reached and finishes what it was asked.
const SETSID = ['/usr/bin/setsid', '/bin/setsid'].find((path) => existsSync(path)) ?? null;
const dockerCommand = (args, env = dockerEnv()) =>
  execFileSync(SETSID ?? 'docker', SETSID ? ['--wait', 'docker', ...args] : args, { env, stdio: 'pipe', encoding: 'utf8', timeout: 120000 }).trim();

/** A container is not removed because its ownership is not certain. Nothing was removed. */
export class ContainerNotCertain extends Error {}

/**
 * Removes THE container of a run, with its volume, and returns its id in a list (an empty list when no container
 * carries the label). The label is random (64 bits) and made for one run, but a label alone is never taken for
 * ownership. Before anything is removed, all of this must hold, or nothing is removed and ContainerNotCertain is thrown:
 * exactly one container carries the label; when this run has recorded an id, it is that id; and Docker's own
 * answer for that container names this label and the image this run inspected. A listing that fails throws too.
 */
export function removeRunContainers(label, { id = null, image } = {}) {
  if (!/^novagift\.qa\.run=[a-f0-9]{16}$/.test(label)) throw Error('Not the label of a run');
  if (!/^sha256:[a-f0-9]{64}$/.test(image ?? '')) throw Error('The image of the run is not known');
  const carrying = () => dockerCommand(['ps', '-a', '-q', '--no-trunc', '--filter', 'label=' + label]).split('\n').filter(Boolean);
  const ids = carrying();
  if (ids.length === 0) return [];
  if (ids.length > 1) throw new ContainerNotCertain("more than one container carries this run's label: none is removed");
  const [found] = ids;
  if (id && found !== id) throw new ContainerNotCertain("the container that carries this run's label is not the one this run recorded: it is not removed");
  const said = dockerCommand(['inspect', '--format', '{{.Id}} {{index .Config.Labels "novagift.qa.run"}} {{.Image}}', found]);
  if (said !== [found, label.split('=')[1], image].join(' ')) throw new ContainerNotCertain('Docker does not confirm the label and the image of that container: it is not removed');
  // -v: the image declares a data volume, and an explicit removal keeps it unless asked.
  dockerCommand(['rm', '-f', '-v', found]);
  // Looked at again afterwards: none may be left.
  if (carrying().length > 0) throw Error('A container of this run is still there');
  return [found];
}

/**
 * onContainer: called three times with { id, label, image, confirmed }. First with no id, before the container
 * is asked for, so that its label is known whatever happens while Docker creates it. Then with the id Docker
 * returned, not yet confirmed: from then on only that id may ever be removed for this run. Then confirmed, the
 * moment Docker itself has said that id carries this run's label and is of the inspected image; before the
 * database is waited for.
 */
export async function database({ onContainer } = {}) {
  const schema = 'ngqa_' + random().slice(0, 20);
  let container, db, started, label, image;
  const docker = dockerCommand;
  async function close() {
    try {
      if (db) {
        try {
          if (!container && /^ngqa_[a-f0-9]{20}$/.test(schema))
            await db.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
        } finally {
          await db.$disconnect();
        }
      }
    } finally {
      // Never by an id alone: only the one container Docker confirms to be this run's (its label, the inspected
      // image, and the id this run validated once it had one) is removed; anything uncertain is left and said.
      // The id Docker returned for this run's own "docker run" binds every later removal, also when the first
      // inspection of it failed: then only that id may be removed, and only if Docker confirms it after all.
      if (label) removeRunContainers(label, { id: /^[a-f0-9]{64}$/.test(container ?? '') ? container : null, image });
    }
  }
  try {
    let url = process.env.NOVAGIFT_QA_DATABASE_URL;
    // A database supplied as a socket folder: nothing is asked of Docker, and no other supplied database may be named.
    const folder = process.env[SOCKET_DB];
    let socket = null;
    if (folder !== undefined) {
      if (url) throw Error('Two databases were supplied: a socket folder and an address');
      socket = socketFolder(folder);
      url = 'postgresql://postgres@localhost/novagift_qa?host=' + encodeURIComponent(folder);
    }
    if (!url) {
      const password = random();
      // The image that is on this machine now, by its id: never pulled, and started as exactly that image.
      image = docker(['image', 'inspect', POSTGRES_IMAGE, '--format', '{{.Id}}']);
      if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw Error('The local image ' + POSTGRES_IMAGE + ' could not be identified');
      // A label of this run's own, so that the container can be told from every other one on the machine.
      label = 'novagift.qa.run=' + random().slice(0, 16);
      onContainer?.({ id: null, label, image, confirmed: false });
      container = docker(
        [
          'run',
          '--pull=never',
          '--rm',
          '-d',
          '--label',
          label,
          '-p',
          '127.0.0.1::5432',
          '-e',
          'POSTGRES_PASSWORD',
          '-e',
          'POSTGRES_DB=novagift_qa',
          image,
        ],
        dockerEnv({ POSTGRES_PASSWORD: password }),
      );
      if (!/^[a-f0-9]{64}$/.test(container)) throw Error('Docker did not return a container id');
      onContainer?.({ id: container, label, image, confirmed: false });
      // Ownership, from Docker's own answer about that id: this run's label, and the inspected image.
      const owned = docker(['inspect', '--format', '{{.Id}} {{index .Config.Labels "novagift.qa.run"}} {{.Image}}', container]);
      if (owned !== [container, label.split('=')[1], image].join(' ')) throw Error('The container Docker started is not the one this run asked for');
      started = { id: container, label, image, confirmed: true };
      onContainer?.(started);
      const binding = docker(['port', container, '5432/tcp']);
      if (!/^127\.0\.0\.1:\d+$/.test(binding)) throw Error('Expected a loopback PostgreSQL port');
      url = 'postgresql://postgres:' + password + '@' + binding + '/novagift_qa';
      for (let n = 0; ; n++) {
        try {
          docker(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'novagift_qa']);
          break;
        } catch (e) {
          if (n >= 59) throw e;
          await pause(500);
        }
      }
    }
    // The one address this run may use: a loopback one, or exactly the supplied socket folder.
    const u = socket ? socketUrl(url, folder) : localUrl(url);
    u.searchParams.set('schema', schema);
    Object.assign(process.env, {
      DATABASE_URL: u.href,
      DIRECT_URL: u.href,
      NODE_ENV: 'test',
      DOTENV_CONFIG_PATH: resolve('.qa-absent-' + schema),
      DOTENV_CONFIG_QUIET: 'true',
      DEBUG: '',
      PRISMA_HIDE_UPDATE_MESSAGE: '1',
      CHECKPOINT_DISABLE: '1', // no usage report to checkpoint.prisma.io from the Prisma CLI
    });
    const cli = require.resolve('prisma/build/index.js');
    // A fresh schema of the dedicated QA database, built by the application's own committed migrations: only
    // they hold what the Prisma schema cannot say (the deposit reservation's one-at-a-time indexes and the
    // trigger that settles it with its deposit, the unique payout hash). Never reset, never accept-data-loss,
    // and never anything on the user's dev DB (localUrl above admits only novagift_qa on loopback).
    execFileSync(
      process.execPath,
      [cli, 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'],
      { stdio: 'pipe', timeout: 120000 },
    );
    const { prisma } = await import('../../server/src/db/client.ts');
    db = prisma;
    const [meta] = await db.$queryRawUnsafe('SELECT current_schema() AS name, current_database() AS db');
    if (meta.name !== schema || meta.db !== 'novagift_qa' || (await db.outbox.count()) !== 0)
      throw Error('Unsafe DB');
    if (socket) {
      // A connection through a socket file has no client address; one through any network has one.
      const [who] = await db.$queryRawUnsafe('SELECT inet_client_addr()::text AS address');
      if (who.address !== null) throw Error('The database is not reached through its socket file');
    }
    // container: the one this run started ({ id, label, image }), or null with a supplied QA database.
    // socket: the socket file of a database supplied as a socket folder (the one path a sealed simulation lets a
    // socket open), or null.
    return { db, close, container: started ?? null, socket };
  } catch (e) {
    await close();
    throw e;
  }
}

/** A fresh clock file holding offset 0, in a private temporary directory. */
function clockFile() {
  const file = join(mkdtempSync(join(tmpdir(), 'ngqa-clock-')), 'offset');
  writeFileSync(file, '0');
  return file;
}

/**
 * What the server is started with for the host funding scenario, beside configure's own settings: both switches of
 * funding from USDC on. Refused for a live run. The Horizon address is NOT set here: in simulation configure leaves
 * an address that resolves nowhere, and the sealed network object sets Horizon Testnet's real one itself, after it
 * has closed every way out of the process (network.mjs, "A sealed simulation").
 */
export function hostFundingSettings(live, env = process.env) {
  if (live && !liveHostFundingAllowed(env)) throw new LiveHostFundingRefused();
  return { STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_FUNDING_TESTNET: 'true' };
}

// extra: further settings of one scenario (hostFundingSettings), applied last.
export function configure(pool, auth, live, extra = {}) {
  Object.assign(process.env, {
    NETWORK_PASSPHRASE: Networks.TESTNET,
    HORIZON_URL: live ? horizon : 'https://offline.invalid',
    SOROBAN_RPC_URL: 'https://offline.invalid',
    APP_BASE_URL: web,
    QR_BASE_URL: web,
    CLAIM_SHORT_DOMAIN: web,
    ESCROW_CONTRACT_ID: 'unused',
    FUNDING_SECRET_KEY: 'unused',
    DISTRIBUTION_SECRET: pool.secret(),
    WEB_AUTH_SERVER_SECRET: auth.secret(),
    WEB_AUTH_HOME_DOMAIN: 'localhost',
    WEB_AUTH_DOMAIN: 'localhost',
    JWT_SECRET: random(),
    JWT_EXPIRES_IN: '900s',
    POSTER_SIGNING_KEY: random(),
    ADMIN_WALLETS: '',
    RESEND_API_KEY: 're_qa_capture_only',
    RESEND_BASE_URL: 'https://mail.invalid',
    EMAIL_FROM: 'qa@example.invalid',
    MIN_XLM_ACTIVATION: '3',
    NOVAGIFT_TEST_CLOCK: '1',
    // Circle's Testnet USDC; the simulated network replaces it with its own issuer.
    USDC_ISSUER: CIRCLE_TESTNET_USDC,
    NOVAGIFT_CLOCK_FILE: clockFile(),
    ENABLE_TEST_HARNESS: 'false',
    ENABLE_PASSKEYS: 'false',
    KALE_FAKE_BALANCE: 'false',
    ...extra,
  });
}

// operator: the NovaGift operator whose own XLM opens the shared distribution account (pool).
// giftee: a STANDARD project's recipient whose wallet does not exist until the gift creates it.
// usdcGuest: a guest with a USDC trustline; fickleGuest drops theirs after claiming (simulation only).
export function wallets() {
  return Object.fromEntries(
    ['owner', 'operator', 'pool', 'scanner', 'pass', 'giftee', 'usdcGuest', 'fickleGuest', 'auth'].map((k) => [
      k,
      Keypair.random(),
    ]),
  );
}

// The business clock (server/src/lib/clock.ts) reads its offset from a file; the harness moves it.
export async function setClockOffset(ms) {
  writeFileSync(process.env.NOVAGIFT_CLOCK_FILE, String(ms));
  await pause(300); // the clock re-reads the file at most every 250 ms
}
