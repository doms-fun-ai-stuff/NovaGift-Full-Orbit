#!/usr/bin/env node
// The one part of a keepsake NFT run that is NOT in the sandbox, and the only one that speaks to Docker (README).
//   node scripts/pass-nft/outside.mjs run journey [--only <part of a name>]   or   run browser [--only <part> | --clip]
//   node scripts/pass-nft/outside.mjs run paint   the public picture and its record, once before the first proof; it
//                                                 stops where the checkout holds the recorded picture already (README)
//   node scripts/pass-nft/outside.mjs run fresh   an empty stand-in ledger and no proof (README, "Start over")
//   node scripts/pass-nft/outside.mjs stop      stops this checkout's database container (after a run that was killed)
//   node scripts/pass-nft/outside.mjs remove    removes the container and the volume that this checkout made
//   node scripts/pass-nft/outside.mjs run testnet --approval "<reference of the approval>" --revision <40 digits>
//        --roots-sha256 <64 digits> --relay-log <a new file, whole path> --send-record <file, whole path>
//        --sends <the most different transactions that record allows, 1 to 10>
//        --mints <1 for a journey: the one transaction it may send; 0 for the run that only reads>
//        --again <how often the very bytes of one counted transaction may pass again, 0 to 20>
//        --state-home <the folder of a finished setup's state, whole path> --max-fee-stroops <the most one mint may cost>
//        --state-sha256 <the SHA-256 of the setup's state file, as its witness took it>
//        --record-sha256 <the SHA-256 of the send record as its witness took it after the run before, or the word new>
//        --account <the mints' account file, beside the send record> --account-sha256 <its SHA-256, or the word new>
//        --budget-stroops <the approved budget for the fees of the setup and all mints together>
//        --setup-charged-stroops <what the setup was charged in all>
//        --attempt <the number of this journey, one more than the account holds; 0 for the run that only reads>
//        --settle <none, or what earlier attempts were charged: 1=41234567,2=0>
//        --expect-hash <none; or, for the run that only reads, the transaction whose end it has to find>
//        one guest's journey with the app's NFT ledger on Stellar Testnet (testnet-journey.mjs). It needs its approval.
//        With --mints 0 it is the run that only reads: no journey, no key file in the sandbox, and the server looks up
//        and records what became of earlier requests (testnet-reconcile.mjs).
// run: makes or starts this checkout's own database container, binds this checkout to it (record.mjs), opens the
// database to the sandbox through a socket file, starts sandbox.sh, and stops the container at the end. It adopts
// nothing: a container or a published port of this offset that this checkout's record does not name is somebody else's,
// and the volume has a name that Docker made up for this checkout, never the rig's fixed one.
// THE DATABASE CONTAINER HAS NO NETWORK AT ALL and publishes no port: PostgreSQL's own socket file, in a folder of this
// pilot's beside the checkout, is the one way to it ("the database container" below).
// run testnet: the same, and beside the database's socket file the relay to the ledger in its send mode
// (reads-relay.mjs), which is the only way out of the sandbox. runTestnet below says what it checks before and after.
// Loading this file starts nothing and changes nothing: the command line at its end is read only when this file is the
// program that was started, and each command prepares its own environment first (ownEnvironment).
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { POSTGRES_IMAGE, RIG_DIR, RIG_LABEL_KEY, RIG_LABEL_VALUE, ROOT, rigFiles, rigNames, rigPorts } from '../rig/lib/config.mjs';
import { databasePairId, ensureRoleAndDatabase, waitForPostgres } from '../rig/lib/docker.mjs';
import { loadRigEnv, syncEnvFile } from '../rig/lib/envfile.mjs';
import { PAIR_COMMENT, ledgerFileFor } from '../rig/lib/sim-ledger.mjs';
import { PICTURE, RECORD as PICTURE_RECORD, recordedArtwork } from './artwork-record.mjs';
import { MARKER_SCHEMA, OFFSET, RECORD_FILE, SOCKET_FILE, markerOf, readRecord, rootDigest } from './record.mjs';

const names = rigNames('sim', OFFSET); // container novagift-orbit-db-7850; its volume name is the rig's, not used here
const PORT = rigPorts(OFFSET).db; // 33282: nothing is published there any more; a container that has it is another rig's
const OWNER = 'com.novagift.pass-nft.owner';
const OUTPUT = ['.rig', 'test-results/pass-nft', 'public/pass-nft']; // what sandbox.sh makes writable inside
const say = (text) => console.log(`outside · ${text}`);
const stop = (why) => { throw new Error(`${why}. Nothing of it is touched`); };
let leaveSocket = false; // the socket file's name holds something this run did not make

/**
 * What every command here works with, set before it does anything else: Docker on this machine by its own socket,
 * whatever the shell or Docker's settings select otherwise, the pilot's switches, and files for this user alone.
 * `run testnet` looks at the environment it was started with first (checkStart), and so before this.
 */
function ownEnvironment() {
  for (const name of ['DOCKER_CONTEXT', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'DOCKER_CONFIG']) delete process.env[name];
  Object.assign(process.env, { DOCKER_HOST: 'unix:///var/run/docker.sock', PASS_NFT: '1', RIG_LOOPBACK_ONLY: '1', TICKET_EVENTS: '1' });
  process.umask(0o077);
}

// Docker's own sentence for "there is no such thing", as Docker 29 on this machine words it for each kind. Only that
// whole sentence, about the very name that was asked for and with nothing before or after it, counts as absence.
// Anything else Docker says in refusal, another wording included, ends the command.
const ABSENT = {
  container: (name) => `Error response from daemon: No such container: ${name}`,
  volume: (name) => `Error response from daemon: get ${name}: no such volume`,
  image: (name) => `Error response from daemon: No such image: ${name}`,
};

/** Docker's answer. With `absent`, the name that is asked about: null when Docker says that it does not exist. */
function docker(args, { input, env = process.env, absent } = {}) {
  const done = spawnSync('docker', args, { input, env, encoding: 'utf8', timeout: 120_000 });
  if (done.status === 0) return done.stdout.trim();
  const said = String(done.stderr || done.error?.message || 'no answer').trim();
  if (absent && done.status === 1 && !String(done.stdout).trim() && said === ABSENT[args[0]](absent)) return null;
  throw new Error(`docker ${args.slice(0, 2).join(' ')} failed: ${said.split('\n')[0]}`);
}

function writeRecord(record) {
  const temp = `${RECORD_FILE}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'wx' }); // a new file of its own, then
  renameSync(temp, RECORD_FILE); // put in place of the name itself: a link there is replaced, never followed
  return record;
}

// ------------------------------------------------------------------------ the database container: no network at all
// The form is the one of the USDC session's no-network harness (db_start in its slot19-no-network-harness.sh): the image
// by its pinned id, no network, no published port, no capability, no new privileges, the image's own postgres user from
// the start, and PostgreSQL's socket file in a folder of mode 777 inside a parent of mode 700 that is this user's. What
// differs is what this pilot needs: the container stays between runs and keeps a volume (a request has to be found
// again by a later run), and the rules of who may connect are this file's own (RULES below).
const IMAGE_PINNED = 'sha256:38fc304aa5b136f221507ef048367b45c83eb46f171b72bb944de128966a79d6'; // postgres:16-alpine on this machine
const DATA_DIR = '/var/lib/postgresql/data';
const SOCKET_DIR = '/var/run/postgresql';
/** Docker's own words for how a container is closed off: these, in this order, and what they have to be. */
const SHAPE = '{{.HostConfig.NetworkMode}}|{{json .HostConfig.PortBindings}}|{{json .NetworkSettings.Ports}}|{{.Config.User}}|{{.HostConfig.Privileged}}|{{json .HostConfig.SecurityOpt}}|{{json .HostConfig.CapDrop}}';
const SHAPE_IS = /^none\|(?:\{\}|null)\|(?:\{\}|null)\|postgres\|false\|\["no-new-privileges"\]\|\["ALL"\]$/;
const SHAPE_NAMES = 'network mode | port bindings | published ports | user | privileged | security options | capabilities dropped';
/**
 * Who may connect, as PostgreSQL's own file says it. Through the socket file the image would trust everybody as any
 * user, the administrator included; the sandbox reaches that socket through this file's relay, and the ownership marker
 * rests on the rig's role not being the administrator. So: the administrator only as the container's own postgres
 * user (which `docker exec` is, and nobody who comes through the socket from outside); everybody else by password.
 * The third rule is for the readiness question, which is asked inside the container on its own loopback.
 */
const RULES = ['local all postgres peer', 'local all all scram-sha-256', 'host all all 127.0.0.1/32 scram-sha-256'];
const RULES_ARE = 'local all postgres peer;local all all scram-sha-256;host all all 127.0.0.1 255.255.255.255 scram-sha-256|0';
const RULES_READ = `SELECT coalesce(string_agg(concat_ws(' ', type, array_to_string(database, ','), array_to_string(user_name, ','), address, netmask, auth_method), ';' ORDER BY rule_number), '')
  || '|' || (SELECT count(*) FROM pg_hba_file_rules WHERE error IS NOT NULL) FROM pg_hba_file_rules WHERE error IS NULL;`;

/**
 * Where PostgreSQL puts its socket file: a folder beside this checkout, named by the owner value of its record, that
 * no sandbox is shown. The parent is this user's alone (700). The folder in it is open (777), because the server in
 * the container is another user; nobody but this user gets as far as that folder.
 */
function dbFolders(owner) {
  const parent = join(dirname(ROOT), `.pass-nft-db-${owner.slice(0, 16)}`);
  const folder = join(parent, 's');
  return { parent, folder, socket: join(folder, '.s.PGSQL.5432') };
}

/** Both folders are real folders of this user's own with exactly their modes, or the command ends. */
function checkFolders({ parent, folder, socket }) {
  if (/\s/.test(socket) || Buffer.byteLength(socket) > 107) stop('The path of the database\'s socket file has a space in it, or is longer than a socket\'s name may be (107 bytes)');
  for (const [dir, mode] of [[parent, 0o700], [folder, 0o777]]) {
    const found = lstatSync(dir, { throwIfNoEntry: false });
    if (!found?.isDirectory() || found.uid !== process.getuid() || (found.mode & 0o7777) !== mode) {
      stop(`The folder for the database's socket file (${dir}) is no real folder of this user's own with mode ${mode.toString(8)}`);
    }
  }
}

/** Makes the two folders for a container that is about to be made. One that is there already has to be a folder of this user's. */
function makeFolders(folders) {
  for (const [dir, mode] of [[folders.parent, 0o700], [folders.folder, 0o777]]) {
    const found = lstatSync(dir, { throwIfNoEntry: false });
    if (!found) mkdirSync(dir, { mode: 0o700 });
    else if (!found.isDirectory() || found.uid !== process.getuid()) stop(`The name for the database's socket folder (${dir}) is taken by something that is no folder of this user's`);
    chmodSync(dir, mode); // a real folder of this user's, as just asked or just made
  }
  checkFolders(folders);
}

/**
 * Looked at before anything is removed: each of the two folders is absent, or a real folder of this user's own with
 * its mode, and what lies under the socket's two names is a socket and a plain file. Answers the folders that are
 * there, the outer one first. (A container of this file's earlier version had no such folders.)
 */
function clearable({ parent, folder, socket }) {
  const there = [];
  for (const [dir, mode] of [[parent, 0o700], [folder, 0o777]]) {
    const found = lstatSync(dir, { throwIfNoEntry: false });
    if (!found) break; // and nothing inside it either
    if (!found.isDirectory() || found.uid !== process.getuid() || (found.mode & 0o7777) !== mode) {
      throw new Error(`The folder for the database's socket file (${dir}) is no real folder of this user's own with mode ${mode.toString(8)}. It is left as it is`);
    }
    there.push(dir);
  }
  if (there.length === 2) {
    const [file, lock] = [socket, `${socket}.lock`].map((name) => lstatSync(name, { throwIfNoEntry: false }));
    if ((file && !file.isSocket()) || (lock && !lock.isFile())) throw new Error('What lies under the name of the database\'s socket file, or of its lock file, is no socket and no plain file. It is left as it is');
  }
  return there;
}

/**
 * For `remove`: the socket file, its lock file and the two folders go, and nothing else. Anything else in them, or a
 * folder that is still there afterwards, ends the command: the ownership record is not given a new value over leftovers.
 */
function clearFolders(folders) {
  const there = clearable(folders);
  try {
    if (there.length === 2) {
      for (const file of [folders.socket, `${folders.socket}.lock`]) rmSync(file, { force: true });
      rmdirSync(folders.folder);
    }
    if (there.length >= 1) rmdirSync(folders.parent);
  } catch (error) {
    throw new Error(`The folder of the database's socket file could not be cleared (${error.code ?? 'no code'}): it holds something else, which is left as it is: ${folders.parent}. The ownership record is not changed; "remove" can be asked again`);
  }
  if (lstatSync(folders.parent, { throwIfNoEntry: false })) throw new Error(`The folder of the database's socket file is still there after it was cleared: ${folders.parent}. The ownership record is not changed`);
}

/**
 * A container's mounts as Docker lists them itself (the JSON of .Mounts), each as { type, from, to }: a volume by its
 * name, anything else by its source. Nothing is cut, trimmed or joined on the way, so a name or a destination with a
 * space in it or at its end stays what it is. Throws on an answer of any other form.
 */
function mountsOf(json) {
  const list = JSON.parse(json) ?? [];
  if (!Array.isArray(list)) throw new Error('the mounts are no list');
  return list.map((one) => {
    const from = one?.Type === 'volume' ? one.Name : one?.Source;
    if (![one?.Type, from, one?.Destination].every((text) => typeof text === 'string')) throw new Error('a mount has no type, no source or no destination');
    return { type: one.Type, from, to: one.Destination };
  });
}

/**
 * Whether a container mounts exactly these, no more and no fewer: the number first, then each by its type, its source
 * and its destination as they are, in whatever order Docker lists them.
 */
function mountsAre(found, wanted) {
  if (found.length !== wanted.length) return false;
  const left = [...found];
  for (const want of wanted) {
    const at = left.findIndex((one) => one.type === want.type && one.from === want.from && one.to === want.to);
    if (at < 0) return false;
    left.splice(at, 1);
  }
  return true;
}

/** The two mounts of a container of this file's making: the folder of the socket file, and the volume. */
const mountsMade = (volume, folders) => [{ type: 'bind', from: folders.folder, to: SOCKET_DIR }, { type: 'volume', from: volume, to: DATA_DIR }];

/** Whether Docker describes this container as this file makes one: closed off, of the pinned image, with exactly its two mounts. */
function closedOff(found, record, folders) {
  return SHAPE_IS.test(found.shape) && found.image === IMAGE_PINNED && mountsAre(found.mounts, mountsMade(record.volume, folders));
}

/** The ids of all containers, running or not, that carry this owner value. */
const containersOf = (owner) => docker(['ps', '-a', '-q', '--no-trunc', '--filter', `label=${OWNER}=${owner}`]).split('\n').filter(Boolean);
/** The names of all volumes that carry this owner value. */
const volumesOf = (owner) => docker(['volume', 'ls', '-q', '--filter', `label=${OWNER}=${owner}`]).split('\n').filter(Boolean);

/** The owner value that a volume carries (empty when it carries none), or null when there is no volume of that name. */
const volumeOwner = (name) => docker(['volume', 'inspect', '--format', `{{index .Labels "${OWNER}"}}`, name], { absent: name });

/**
 * What Docker holds under this offset's container name, or null: its full id, the owner value it carries, its image,
 * how it is closed off (SHAPE), what it mounts where (Docker's own JSON of it, read by mountsOf), and whether it runs.
 * An answer of any other form ends the command.
 */
function containerNow() {
  // One thing a line (JSON has no line break in it); the last one is never empty, so no line is lost at the end.
  const format = ['{{.Id}}', `{{index .Config.Labels "${OWNER}"}}`, '{{.Image}}', SHAPE, '{{json .Mounts}}', '{{.State.Running}}'].join('{{"\\n"}}');
  const answer = docker(['container', 'inspect', '--format', format, names.container], { absent: names.container });
  if (answer === null) return null;
  const lines = answer.split('\n');
  const [id, owner, image, shape, mounted, running] = lines;
  if (lines.length !== 6 || !/^[0-9a-f]{64}$/.test(id) || !['true', 'false'].includes(running)) stop(`Docker's answer about the container ${names.container} cannot be read`);
  let mounts;
  try {
    mounts = mountsOf(mounted);
  } catch (error) {
    stop(`Docker's answer about the mounts of the container ${names.container} cannot be read (${error.message})`);
  }
  return { id, owner, image, shape, mounts, running: running === 'true' };
}

/**
 * Every container, running or not, that has this host port. Docker's "publish" filter finds the running ones only
 * (seen on this machine), so the settings of every container are read as well.
 */
function containersOnPort() {
  const holdsPort = (text) => {
    const [from, to = from] = text.split('-').map(Number);
    return from <= PORT && PORT <= to;
  };
  for (let attempt = 1; ; attempt += 1) {
    try {
      const running = docker(['ps', '-q', '--no-trunc', '--filter', `publish=${PORT}`]).split('\n');
      const all = docker(['ps', '-a', '-q', '--no-trunc']).split('\n').filter(Boolean);
      const format = '{{.Id}}{{range .HostConfig.PortBindings}}{{range .}} {{.HostPort}}{{end}}{{end}}';
      const settings = all.length ? docker(['container', 'inspect', '--format', format, ...all]).split('\n') : [];
      const named = settings.map((line) => line.trim().split(' ')).filter(([, ...ports]) => ports.some(holdsPort)).map(([one]) => one);
      return [...new Set([...running, ...named])].filter(Boolean);
    } catch (error) {
      if (attempt === 3 || !/No such container/.test(error.message)) throw error; // one was removed between the two readings
    }
  }
}

/** Why the picture in public/pass-nft is not the tracked, recorded one, in the words of the first run's stop. */
const NOT_THE_PICTURE = {
  no_record: `holds a picture, and the tracked record of it (${PICTURE_RECORD}) is missing or not in its form`,
  no_picture: 'holds a picture that cannot be read',
  other_picture: `holds another picture than the recorded one (${PICTURE_RECORD})`,
};

/**
 * What is wrong with what public/pass-nft holds (`held`, its names), or null when it is exactly the tracked, recorded
 * picture: that one name and no other, a plain file and no link, with the byte count and the SHA-256 of the tracked
 * record. That is all it says of the picture: not where it comes from, nor what can be seen in it.
 */
function pictureProblem(held, root) {
  const others = held.filter((one) => one !== basename(PICTURE));
  if (others.length) {
    const shown = others.slice(0, 3).map((one) => JSON.stringify(one)).join(', ');
    return `holds something else than the tracked picture (${shown}${others.length > 3 ? ` and ${others.length - 3} more` : ''})`;
  }
  // The link itself is looked at: recordedArtwork would read what is behind it.
  if (!lstatSync(join(root, PICTURE), { throwIfNoEntry: false })?.isFile()) return 'holds a link or no plain file under the picture\'s name';
  const { sha256, reason } = recordedArtwork(root);
  return sha256 ? null : NOT_THE_PICTURE[reason];
}

/**
 * The first-run rule: what keeps the three folders that a run may write into from becoming this pilot's own, in words,
 * or null. Each is absent or an empty folder. The one exception is a checkout that holds the tracked picture:
 * public/pass-nft may hold exactly that file (pictureProblem). The folder is the pilot's own from then on, and the
 * picture in it stays the checkout's: nothing removes it, `run paint` does not paint over it (paintProblem), and the
 * one proof that puts another in its place puts it back (withAnotherPicture in journey.mjs says what a kill leaves).
 * This only looks. `root` is another folder than this checkout only in the test.
 */
function firstRunProblem(root = ROOT) {
  for (const name of OUTPUT) {
    const found = lstatSync(join(root, name), { throwIfNoEntry: false });
    if (!found) continue;
    const held = found.isDirectory() ? readdirSync(join(root, name)) : null;
    if (held?.length === 0) continue;
    const problem = held && name === dirname(PICTURE) ? pictureProblem(held, root) : 'is no empty folder';
    if (problem !== null) return `${name} ${problem}, and this checkout has no ownership record yet`;
  }
  return null;
}

/**
 * Why `run paint` paints nothing here, or null. The rule is the tracked record alone: the picture in this checkout is
 * the one that it names. Whether git tracks the file itself is not asked. The painter has the same rule
 * (render-artwork.mjs), and in the sandbox it cannot count on git. `root` as above.
 */
function paintProblem(root = ROOT) {
  if (!recordedArtwork(root).sha256) return null;
  return `The public picture here is already the one that is recorded under version control (${PICTURE_RECORD}). Nothing was painted: a new artwork is a new picture and a new record, in commits of their own`;
}

/**
 * This checkout's record and what Docker holds for it. Throws unless the container of this offset's name and the
 * volume that the record names are the ones this checkout made: by the owner value they were created with and, for
 * the container, by its id once that is known.
 */
function ownThings() {
  const git = (...words) => spawnSync('git', words, { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
  if (git('branch', '--show-current') !== 'experiment/novapass-after-hours-nft' || git('remote')) stop('This is not the isolated keepsake NFT checkout');
  const folder = lstatSync(RIG_DIR, { throwIfNoEntry: false });
  if (folder && !folder.isDirectory()) stop('.rig is a link or no folder');
  const settings = lstatSync(rigFiles('sim', OFFSET).env, { throwIfNoEntry: false });
  if (settings && !settings.isFile()) stop('The settings file in .rig is a link or no plain file');
  let record = readRecord();
  if (!record) {
    // The first run. From here on the three folders that a run may write into are this pilot's own, and what a run
    // clears in them is its own: so none of them may hold anything yet, but for the one tracked picture.
    const problem = firstRunProblem();
    if (problem !== null) stop(problem);
    mkdirSync(RIG_DIR, { recursive: true, mode: 0o700 });
    // The owner value is on disk before anything is created with it.
    record = writeRecord({ container: '', owner: randomBytes(16).toString('hex'), root: rootDigest(), volume: '' });
  }

  const found = containerNow();
  const id = found?.id ?? '';
  if (found && (found.owner !== record.owner || (record.container && record.container !== id))) stop(`A container named ${names.container} exists that this checkout did not make`);
  if (found && record.volume) {
    // Exactly what this file mounts, the socket folder and the volume; or the volume alone, as its earlier version did.
    const made = mountsMade(record.volume, dbFolders(record.owner));
    if (!mountsAre(found.mounts, made) && !mountsAre(found.mounts, [made[1]])) stop('This checkout\'s container does not mount exactly what this file mounts: the volume that its record names, with or without the folder of the socket file');
  }
  const volume = record.volume ? volumeOwner(record.volume) : null;
  if (volume !== null && volume !== record.owner) stop('The volume that this checkout\'s record names does not carry its owner value');
  // The rig's own volume name for this offset: never created or mounted here, so one that exists is another rig's.
  if (volumeOwner(names.volume) !== null) stop(`A volume named ${names.volume} exists: another rig uses offset ${OFFSET}`);
  if (containersOnPort().some((one) => one !== id)) stop(`Another container has port ${PORT}`);
  return { record, id, found, running: found?.running ?? false, volume: volume !== null };
}

/**
 * This checkout's container, running: started when it exists, created on a volume of its own when it does not. Either
 * way Docker's own description of it is asked BEFORE it runs: one that is there is asked and then started; a new one is
 * made without being started (`docker create`), asked, recorded, and started last. One that is not closed off as this
 * file makes it is never started.
 * `known(id)` is told the container's id before anything here starts it, so that whoever tidies up can stop it
 * whatever goes wrong afterwards (the end of `run`). One that is there and is refused is not told: it is not touched
 * at all, so one that runs stays running, and that is said.
 */
function ownContainer({ record, id, found, running, volume }, folders, known) {
  if ((record.container && !id) || (record.volume && !volume)) stop('This checkout\'s database container or its volume is gone, and its record still names it (README, "Start over")');
  if (id && !volume) stop('This checkout\'s database container exists, and its record names no volume (README, "Start over")');
  if (id) {
    // An earlier version of this file made containers with a network of their own and a published port.
    if (!closedOff(found, record, folders)) {
      stop(`This checkout's database container is not closed off as this file makes one (${SHAPE_NAMES}: ${found.shape}; the pinned image; its volume and the socket folder as its two mounts). An earlier version made it, or it was changed. It is not started${running ? '; it runs, and it is left running ("outside.mjs stop" stops it)' : ''} (README, "Start over")`);
    }
    checkFolders(folders);
    known(id); // accepted: from here on the end of the run stops it
    say(`isolation of this checkout's database container (${id.slice(0, 12)}), asked before its start: ${SHAPE_NAMES}: ${found.shape}`);
    if (!running) docker(['start', id]);
    const started = containerNow();
    if (started?.id !== id || !started.running || !closedOff(started, record, folders)) {
      throw new Error('This checkout\'s database container is not as it was before its start. It is stopped at the end of this run (README, "Start over")');
    }
    say(`isolation of it, running: ${SHAPE_NAMES}: ${started.shape}`);
    say(`this checkout's database container ${running ? 'ran already' : 'started'}; it has no network and publishes nothing`);
    return record.container ? record : writeRecord({ ...record, container: id });
  }
  const image = docker(['image', 'inspect', '--format', '{{.Id}}', POSTGRES_IMAGE], { absent: POSTGRES_IMAGE });
  if (image === null) stop(`The image ${POSTGRES_IMAGE} is not on this machine, and nothing here downloads it`);
  if (image !== IMAGE_PINNED) stop(`The image ${POSTGRES_IMAGE} on this machine is not the pinned one`);
  makeFolders(folders);
  const labels = ['--label', `${RIG_LABEL_KEY}=${RIG_LABEL_VALUE}`, '--label', `${OWNER}=${record.owner}`];
  let own = record;
  if (!volume) {
    // No name is given, so Docker makes one up and this can only make a new volume: a name that is given could be
    // answered with a volume that exists already, its labels untouched. What was made is read back before it is used.
    const made = docker(['volume', 'create', ...labels]);
    if (!/^[0-9a-f]{64}$/.test(made) || volumeOwner(made) !== record.owner) stop('Docker did not answer "volume create" with a new volume of this checkout');
    own = writeRecord({ ...record, volume: made }); // in the record before any container mounts it
    say(`this checkout's database volume created (${made.slice(0, 12)})`);
  }
  // Only initdb needs the administrator's password; everything here uses the socket inside the container.
  // No network at all, no capability, no new privileges, the engine's own seccomp profile (nothing here switches it
  // off), the image's postgres user from the start, and the folder where PostgreSQL puts its socket file. No port.
  // MADE, NOT STARTED: Docker's description of it is asked before it runs for the first time.
  const made = docker(['create', '--pull', 'never', '--name', names.container, ...labels, '--network', 'none', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--user', 'postgres', '-v', `${own.volume}:${DATA_DIR}`, '-v', `${folders.folder}:${SOCKET_DIR}`,
    '-e', 'POSTGRES_PASSWORD', IMAGE_PINNED],
  { env: { ...process.env, POSTGRES_PASSWORD: randomBytes(24).toString('hex') } });
  // Read back before it is started or recorded: the container of this name is the one just made, it carries the owner
  // value, it does not run, it is closed off as asked, it mounts the recorded volume and the socket folder and nothing
  // else, and that volume still carries the owner value. (Docker cannot be told to mount a volume only if it is a
  // certain one: a volume that somebody with Docker's rights put in its place is found here, before anything ran on it.)
  const isId = /^[0-9a-f]{64}$/.test(made);
  let why = 'Docker did not answer "create" with a container\'s id';
  let now = null;
  if (isId) {
    try {
      now = containerNow();
      why = now?.id !== made ? 'the container of this name is not the one just made'
        : now.owner !== record.owner ? 'it does not carry this checkout\'s owner value'
          : now.running ? 'it runs, and nothing here started it'
            : !closedOff(now, own, folders) ? `it is not closed off as asked (${SHAPE_NAMES}: ${now.shape}; it mounts ${JSON.stringify(now.mounts)})`
              : volumeOwner(own.volume) !== record.owner ? 'its volume does not carry this checkout\'s owner value'
                : null;
    } catch (error) {
      why = `Docker could not be asked about it (${error.message})`;
    }
  }
  if (why !== null) {
    // It never ran. It goes again, by the id that Docker gave for it; without force, so one that runs after all stays.
    let left = 'It was never started here';
    if (isId) {
      try {
        docker(['rm', made]);
        left += ' and is removed again';
      } catch {
        left += ', and it could not be removed again (README, "Start over")';
      }
    }
    throw new Error(`The container that was just made is not what was asked for: ${why}. ${left}`);
  }
  const kept = writeRecord({ ...own, container: made });
  known(made); // from here on the end of the run stops it
  docker(['start', made]);
  const started = containerNow();
  if (started?.id !== made || !started.running || !closedOff(started, own, folders)) {
    throw new Error('The container that was just started is not as it was when it was made. It is stopped at the end of this run (README, "Start over")');
  }
  say(`isolation of this checkout's database container (${made.slice(0, 12)}), created and asked before its first start: ${SHAPE_NAMES}: ${now.shape}`);
  say(`isolation of it, running: ${SHAPE_NAMES}: ${started.shape}`);
  say('this checkout\'s database container created, asked, and then started; it has no network and publishes nothing');
  return kept;
}

/**
 * What the database server answers to somebody who comes through its socket file from out here, as everything in the
 * sandbox does through this file's relay, and gives `user` as the name: the first message of PostgreSQL's own
 * protocol is sent, the first answer is read, and the connection is closed. Nothing is sent after the name, so
 * nobody is let in by this who was not let in already. The answer says how the server decides, by the rules that are
 * IN FORCE (pg_hba_file_rules only says what is in the file):
 *   'in'                   it lets that name in as it is,
 *   'proof:<n>'            it asks for a proof first; 10 is the SCRAM exchange,
 *   'refused:<SQLSTATE>'   it refuses; 28000 is what a failed check of the caller's own user ends with.
 */
function askedAs(socket, user) {
  return new Promise((tell) => {
    const words = Buffer.from(`user\0${user}\0database\0postgres\0\0`);
    const hello = Buffer.alloc(8 + words.length);
    hello.writeInt32BE(hello.length, 0);
    hello.writeInt32BE(196608, 4); // protocol 3.0
    words.copy(hello, 8);
    let heard = Buffer.alloc(0);
    let clock = null;
    const call = net.connect(socket);
    const answer = (what) => { clearTimeout(clock); call.destroy(); tell(what); };
    clock = setTimeout(() => answer('no answer in 5 seconds'), 5_000);
    call.once('connect', () => call.write(hello));
    call.on('error', (error) => answer(`no connection (${error.code ?? 'no code'})`));
    call.on('close', () => answer('closed without an answer'));
    call.on('data', (part) => {
      heard = Buffer.concat([heard, part]);
      if (heard.length < 5) return undefined;
      const length = heard.readInt32BE(1);
      if (length < 4 || length > 65_536) return answer('an answer of no known form');
      if (heard.length < 1 + length) return undefined;
      const kind = String.fromCharCode(heard[0]);
      const body = heard.subarray(5, 1 + length);
      if (kind === 'R' && body.length >= 4) return answer(body.readInt32BE(0) === 0 ? 'in' : `proof:${body.readInt32BE(0)}`);
      if (kind === 'E') {
        // Fields of one letter and a text each; C is the SQLSTATE.
        const state = body.toString('latin1').split('\0').find((field) => field.startsWith('C'))?.slice(1) ?? '';
        return answer(`refused:${/^[0-9A-Z]{5}$/.test(state) ? state : 'no code'}`);
      }
      return answer('an answer of no known form');
    });
  });
}

/**
 * Asked of the running container before anything of the rig is written into it, and before any sandbox is started:
 *  - PostgreSQL's socket file is in this pilot's folder;
 *  - process 1 is the database server by its name, has no capability, cannot gain any, and runs under a seccomp filter
 *    (the engine's profile; a network mode says nothing about other kinds of socket);
 *  - the server's user in the container has another number than this launcher's user: the rule for the administrator
 *    lets in whoever the kernel says is that user, and through the socket file the caller is this launcher's relay;
 *  - the rules of who may connect are RULES, written here when they are not, loaded, and read back from the file;
 *  - and they are IN FORCE, each tried once and each ending as it says: through the socket file from out here the
 *    administrator's name is refused and the rig's role is asked for a SCRAM proof; on the container's own loopback
 *    the administrator without a password is not let in; and as the container's own user over the socket inside, the
 *    administrator is let in (which every `sql` here needs).
 * Any of them that does not hold ends the run before the sandbox exists; the container is stopped by the run's end.
 */
async function closedInside(id, { socket }, role) {
  if (!lstatSync(socket, { throwIfNoEntry: false })?.isSocket()) throw new Error('PostgreSQL\'s socket file is not in this pilot\'s folder for it');
  const first = docker(['exec', id, 'cat', '/proc/1/comm']);
  if (first !== 'postgres') throw new Error(`Process 1 of the database container is not the database server (${first.slice(0, 20)})`);
  const confined = docker(['exec', id, 'grep', '-E', '^(Seccomp|NoNewPrivs|CapEff|CapBnd):', '/proc/1/status']).split('\n').map((line) => line.trim().replace(/\s+/g, ' ')).join(' ');
  if (!/CapEff: 0{16} CapBnd: 0{16} NoNewPrivs: 1 Seccomp: 2/.test(confined)) throw new Error(`The database server is not confined as asked (no capability, no new privileges, a seccomp filter): ${confined}`);
  const serverUser = docker(['exec', id, 'id', '-u']);
  if (!/^\d+$/.test(serverUser) || Number(serverUser) === process.getuid()) {
    throw new Error(`The database server's user in the container has the number of this launcher's user, or none that can be read (${serverUser.slice(0, 20)}): the rule for the administrator would let this launcher's relay in`);
  }
  if (sql(id, RULES_READ) !== RULES_ARE) {
    const loaded = sql(id, 'SELECT pg_conf_load_time();');
    docker(['exec', '-i', id, 'sh', '-c', 'umask 077 && cat > "$PGDATA/pg_hba.conf.next" && mv "$PGDATA/pg_hba.conf.next" "$PGDATA/pg_hba.conf"'], { input: `${RULES.join('\n')}\n` });
    sql(id, 'SELECT pg_reload_conf();');
    // The server reads its files again when it gets to the signal: the time of its last reading says when it has.
    for (let turn = 0; turn < 40 && sql(id, 'SELECT pg_conf_load_time();') === loaded; turn += 1) await sleep(250);
    if (sql(id, 'SELECT pg_conf_load_time();') === loaded || sql(id, RULES_READ) !== RULES_ARE) throw new Error('The rules of who may connect to the database could not be set and read back');
    say('the rules of who may connect to the database were written and loaded');
  }
  // IN FORCE. Under the image's own rules every one of the first three would be let in as it is.
  const [asAdministrator, asRole] = [await askedAs(socket, 'postgres'), await askedAs(socket, role)];
  const loopback = spawnSync('docker', ['exec', id, 'psql', '-X', '-q', '-A', '-t', '-w', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'postgres', '-c', 'SELECT 1'], { encoding: 'utf8', timeout: 30_000 });
  const onLoopback = loopback.status === 0 ? 'in' : /no password supplied/.test(loopback.stderr ?? '') ? 'asked for a password' : 'another failure';
  let within = 'refused';
  try { within = sql(id, 'SELECT current_user;'); } catch { /* said below */ }
  const tried = `through the socket file from out here, the administrator's name: ${asAdministrator}; the rig's role: ${asRole}; on the container's loopback, the administrator without a password: ${onLoopback}; as the container's own user over the socket inside: ${within === 'postgres' ? 'in as the administrator' : within.slice(0, 20)}`;
  if (asAdministrator !== 'refused:28000' || asRole !== 'proof:10' || onLoopback !== 'asked for a password' || within !== 'postgres') {
    throw new Error(`The rules of who may connect to the database are not in force as they are written (it has to be: refused:28000; proof:10; asked for a password; in as the administrator). Tried: ${tried}`);
  }
  say(`process 1 of the database container is ${first}`);
  say(`user numbers: the server's in the container ${serverUser}, this launcher's ${process.getuid()}: distinct`);
  say(`confinement of process 1: ${confined}`);
  say(`who may connect, as the file says: ${RULES.join('; ')}`);
  say(`rules in force, through the socket file from out here, the administrator's name: ${asAdministrator}`);
  say(`rules in force, through the socket file from out here, the rig's role: ${asRole}`);
  say(`rules in force, on the container's loopback, the administrator without a password: ${onLoopback}`);
  say('rules in force, as the container\'s own user over the socket inside: in as the administrator');
}

/** SQL as the database's administrator over the socket inside the container, which is named by its id. */
const sql = (id, text, database = 'postgres') =>
  docker(['exec', '-i', id, 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', database], { input: text });

/**
 * The socket file through which the sandbox reaches the database: each connection that comes in is passed on to `to`,
 * PostgreSQL's own socket file. While a run of this checkout is going on its
 * socket answers: then this stops before anything is touched. Only a socket that refuses the connection, because
 * nobody listens on it, is a killed run's and is removed; one that cannot be asked for any other reason stays.
 */
async function openRelay({ listen = true, to = null } = {}) {
  const found = lstatSync(SOCKET_FILE, { throwIfNoEntry: false });
  if (found) {
    if (!found.isSocket()) stop('The socket file\'s name in .rig is taken by something that is no socket');
    const answer = await new Promise((tell) => {
      const call = net.connect(SOCKET_FILE);
      call.once('connect', () => { call.destroy(); tell('answered'); }).once('error', (error) => tell(error.code));
    });
    if (answer === 'answered') stop('A run of this checkout is going on');
    if (answer !== 'ECONNREFUSED') stop(`The socket file in .rig cannot be asked (${answer})`);
    const now = lstatSync(SOCKET_FILE, { throwIfNoEntry: false });
    if (!now || now.dev !== found.dev || now.ino !== found.ino) stop('The socket file in .rig changed while it was asked');
    rmSync(SOCKET_FILE);
  }
  if (!listen) return null;
  const server = net.createServer((inside) => {
    const database = net.connect(to); // PostgreSQL's own socket file, in this pilot's folder: no port is asked
    inside.pipe(database).pipe(inside);
    for (const end of [inside, database]) end.on('error', () => { inside.destroy(); database.destroy(); });
  });
  await new Promise((ready, failed) => server.once('error', failed).listen(SOCKET_FILE, ready)); // fails when the name exists
  const { dev, ino } = lstatSync(SOCKET_FILE);
  return { server, dev, ino };
}

/**
 * Ends the relay. Closing a listener removes its socket file by name (Node does that), so it is closed only while
 * that name is free or still holds the file this run made. Otherwise the name is left alone, and the command ends
 * without closing (the last lines of this file).
 */
function closeRelay({ server, dev, ino }) {
  const now = lstatSync(SOCKET_FILE, { throwIfNoEntry: false });
  if (now && (!now.isSocket() || now.dev !== dev || now.ino !== ino)) {
    leaveSocket = true;
    server.unref(); // it no longer keeps a program going that only loaded this file (the rehearsal of `run testnet`)
    return say('NOTE: the socket file\'s name in .rig no longer holds what this run made; it is left as it is');
  }
  return server.close();
}

/**
 * The end of a child process, told only when Node says that it is closed: the status it ended with, 1 for one that a
 * signal ended. An "error" on the way is noted and is not taken for the end: Node tells one of a start that failed, and
 * also of a signal that could not be delivered, and after the second the process still lives. What it was stays in the
 * answer: after an error the answer is never 0.
 */
function endOf(child, note) {
  return new Promise((ended) => {
    let failed = false;
    child.on('error', (error) => {
      failed = true;
      note(error);
    });
    child.on('close', (code) => ended(failed ? (code > 0 ? code : 1) : code ?? 1));
  });
}

/**
 * Whether Docker's answer about the container that this run accepted ("<its full id> <whether it runs>", asked by that
 * id and not by a name) says that this very container is there and does not run: null then, and otherwise what is
 * wrong. No answer (Docker has none of that id) and an answer about anything else are not a stop.
 */
function notStopped(id, answer) {
  if (answer === `${id} false`) return null;
  if (answer === null) return 'Docker has no container of that id any more, so nothing says that it was stopped';
  if (answer === `${id} true`) return 'Docker still says that it runs';
  return 'Docker did not answer about that container, or not in the form asked for';
}

/**
 * One run in the sandbox: `words` are for inside.mjs. Answers { code, asked, tidied }: what the sandbox ended with,
 * whether it was asked to end, and whether every step of the tidying was done.
 *
 * `ledger` is what `run testnet` adds, and null for every other run:
 *   open(end)   before anything of Docker's is touched: opens the way to the ledger. `end` ends the sandbox, or keeps
 *               it from starting;
 *   env         what sandbox.sh gets beside the three settings of every run;
 *   ticket      what the program inside gets on its standard input;
 *   seconds     the sandbox is ended after this;
 *   tidying     the first steps of the tidying, each [what failed, the work].
 * `ran` is the answer, filled as the run goes on, for a caller that wants to know it of a run that stopped with an error.
 */
async function run(words, ledger = null, ran = {}) {
  Object.assign(ran, { code: null, asked: false, tidied: false });
  const found = ownThings();
  const folders = dbFolders(found.record.owner);
  const relay = await openRelay({ to: folders.socket }); // first: a second run of this checkout stops here, before it touches the first one's
  let id;
  let scratch;
  let child;
  let clock;
  // A signal ends the sandbox, or keeps it from starting; what follows below still tidies up.
  const end = () => { ran.asked = true; child?.kill('SIGKILL'); };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, end);
  try {
    if (ledger) await ledger.open(end);
    const record = ownContainer(found, folders, (one) => { id = one; });
    await waitForPostgres(id);
    await closedInside(id, folders, names.dbUser);
    syncEnvFile('sim', OFFSET, { origin: null, realWallet: false });
    ensureRoleAndDatabase(id, names, loadRigEnv('sim', OFFSET).RIG_DB_PASSWORD);
    const ledgerFile = ledgerFileFor(names, databasePairId(id, names, PAIR_COMMENT));
    syncEnvFile('sim', OFFSET, { origin: null, realWallet: false, ledgerFile });
    // The marker: a schema of the administrator's own, so the rig's role can neither change nor drop it.
    sql(id, `CREATE SCHEMA IF NOT EXISTS ${MARKER_SCHEMA}; ALTER SCHEMA ${MARKER_SCHEMA} OWNER TO postgres;
      COMMENT ON SCHEMA ${MARKER_SCHEMA} IS '${markerOf(record)}';`, names.database);
    // One empty database for the migration proof, remembered by its object id as well as its random name.
    const name = `nft_migration_${randomBytes(16).toString('hex')}`;
    sql(id, `CREATE DATABASE "${name}" OWNER ${names.dbUser};`);
    scratch = { name, oid: Number(sql(id, `SELECT oid FROM pg_database WHERE datname = '${name}';`)) };
    if (ran.asked) throw new Error('Asked to end before the sandbox started');
    say(`database ready behind .rig/${SOCKET_FILE.split('/').at(-1)}; starting the sandbox`);
    child = spawn('bash', ['scripts/pass-nft/sandbox.sh', 'node', 'scripts/pass-nft/inside.mjs', ...words], {
      cwd: ROOT, stdio: ledger ? ['pipe', 'inherit', 'inherit'] : 'inherit',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, PASS_NFT_SCRATCH_DB: name, ...ledger?.env },
    });
    // Ending the sandbox's first process (the handler above) ends every process in it: the kernel sees to that.
    // Its end is waited for in every kind of run: nothing below tidies up while Node has not said that it is closed.
    const over = endOf(child, (error) => say(`NOTE: the sandbox's process told an error (${error.code ?? 'no code'}${error.syscall ? `, ${error.syscall}` : ''}): it was not started, or a signal did not reach it. Its end is waited for, and the run has failed`));
    if (ledger) {
      // The ticket, and the end of the input. A sandbox that ended before it read it is known by its exit.
      child.stdin?.on('error', () => {}).end(ledger.ticket);
      clock = setTimeout(() => { say(`NOTE: the sandbox was ended after ${ledger.seconds} seconds`); end(); }, ledger.seconds * 1000);
    }
    ran.code = await over;
    clearTimeout(clock);
    say(`the sandbox ended with ${ran.code}`);
  } finally {
    clearTimeout(clock);
    // What went wrong above stays the answer. A step of the tidying that fails is named, makes the command fail, and
    // keeps neither the next step from happening nor the first error from being told.
    ran.tidied = true;
    const tidy = async (failure, work) => {
      try {
        await work();
      } catch (error) {
        say(`NOTE: ${failure}: ${error.message}`);
        ran.tidied = false;
      }
    };
    for (const [failure, work] of ledger?.tidying ?? []) await tidy(failure, work);
    await tidy('the relay was not closed', () => closeRelay(relay));
    // Dropped only while the object id it was created with still carries its name.
    if (id && scratch && Number.isInteger(scratch.oid)) {
      await tidy(`the scratch database ${scratch.name} was not dropped`, () => sql(id, `SELECT format('DROP DATABASE %I WITH (FORCE)', datname) FROM pg_database WHERE oid = ${scratch.oid} AND datname = '${scratch.name}'\\gexec`));
    }
    if (id) {
      await tidy('the database container was not stopped', () => {
        docker(['stop', id]);
        // Asked of the very container that this run accepted, by its full id: a name could be nobody's by now, or another's.
        const wrong = notStopped(id, docker(['container', 'inspect', '--format', '{{.Id}} {{.State.Running}}', id], { absent: id }));
        if (wrong) throw new Error(wrong);
        say(`database container stopped; asked again by its id (${id.slice(0, 12)}): it is there and does not run`);
      });
    }
    if (ledger) for (const signal of signals) process.off(signal, end); // a caller that loaded this file goes on after it
  }
  return ran;
}

// ---------------------------------------------------------------- one journey with the NFT ledger on Stellar Testnet

/** The owner's limit for the whole pilot: ten mint attempts. The send record can begin with fewer, never with more. */
const MOST_SENDS = 10;
/**
 * The sandbox is ended after this, whatever it is doing. The relay's own clock (RUN_LIMITS, 30 minutes) is longer, by
 * more than the database needs to start, so it is not the relay's clock that ends a run.
 */
const TESTNET_SECONDS = 20 * 60;
/** The run's options on the command line, and the form of each. All of them have to be there. */
const TESTNET_FORMS = Object.freeze({
  approval: [/^[A-Za-z0-9][A-Za-z0-9 .,:;#()/-]{2,119}$/, 'the reference of the approval for this run: 3 to 120 letters, digits, spaces and . , : ; # ( ) / -'],
  revision: [/^[0-9a-f]{40}$/, 'the reviewed commit, all 40 digits'],
  'roots-sha256': [/^[0-9a-f]{64}$/, 'the SHA-256 of this system\'s root file, all 64 digits'],
  'relay-log': [/^\//, 'the whole path of a new file'],
  'send-record': [/^\//, 'the whole path of a file'],
  sends: [/^(?:[1-9]|10)$/, `the most different transactions that the record allows over its whole life, 1 to ${MOST_SENDS}`],
  mints: [/^[01]$/, '1 for a journey, which may send one transaction, or 0 for the run that only reads and records what became of earlier requests'],
  again: [/^(?:\d|1\d|20)$/, 'how often the very bytes of one counted transaction may pass again, 0 to 20'],
  'state-sha256': [/^[0-9a-f]{64}$/, 'the SHA-256 of the finished setup\'s state file as its witness took it, all 64 digits'],
  'record-sha256': [/^(?:new|[0-9a-f]{64})$/, 'the SHA-256 of the send record as its witness took it after the run before, or the word new'],
  'state-home': [/^\//, 'the whole path of a folder'],
  'max-fee-stroops': [/^(?:[1-9]\d{0,8}|1000000000)$/, 'the most that one mint may cost, 1 to 1000000000 stroops'],
  account: [/^\//, 'the whole path of the mints\' account file, in the folder of --send-record'],
  'account-sha256': [/^(?:new|[0-9a-f]{64})$/, 'the SHA-256 of the mints\' account as its witness took it after the run before, or the word new'],
  'budget-stroops': [/^[1-9]\d{0,10}$/, 'the approved budget for the fees of the setup and of all mints together, in stroops'],
  'setup-charged-stroops': [/^(?:0|[1-9]\d{0,10})$/, 'what the setup was charged in all, in stroops, as it was read from the ledger'],
  attempt: [/^(?:\d|10)$/, 'the number of this journey, exactly one more than the account holds, 1 to 10; 0 for the run that only reads'],
  settle: [/^(?:none|[0-9=,]{3,200})$/, 'the word none, or what earlier attempts were charged, as <attempt>=<stroops> joined by commas'],
  'expect-hash': [/^(?:none|[0-9a-f]{64})$/, 'the word none; or, for the run that only reads, the hash of the transaction whose end it has to find'],
});

/**
 * One guest's journey with the app's NFT ledger on Stellar Testnet. Answers what the command ends with: 0 only when the
 * sandbox ended by itself with 0, nobody asked it to end, the tidying was complete, and the relay refused nothing, left
 * nothing unanswered or out, and wrote its whole log (verdictOfStep in setup-contact.mjs). Before the sandbox starts it
 *   1 checks the options, and this process's own start: no node option, and an environment of PATH and HOME alone
 *     (checkStart in first-contact.mjs). Only then ownEnvironment adds this file's settings;
 *   2 checks this checkout against the reviewed commit (checkCheckout), the state folder and the send record's place
 *     (setup-contact.mjs);
 *   3 takes the run's name, makes the relay's own log and opens the relay in its send mode, before Docker is touched;
 *   4 does what every run does about the database.
 * `options` has the names of the command line, each a text. `seam` has values only in the rehearsal
 * (testnet-rehearsal.mjs), which puts a stand-in on this machine in the place of the network: `target`, `trust` and
 * `phase`, as in first-contact.mjs. No option and no setting of the environment reaches it. `heard` is filled for a
 * caller that wants more than the code. The modules of the other launchers are loaded here and not at the top, so that
 * the other commands of this file do not depend on them.
 */
export async function runTestnet(options, seam = {}, heard = {}) {
  const refuse = (why) => { throw new Error(`${why}. Nothing is started`); };
  for (const [name, [form, what]] of Object.entries(TESTNET_FORMS)) {
    if (typeof options[name] !== 'string' || !form.test(options[name])) refuse(`--${name} is ${what}`);
  }
  const { approval, revision, sends, mints } = options;
  const { 'relay-log': relayLog, 'send-record': sendRecord, 'state-home': stateHome } = options;
  if (!isAbsolute(relayLog) || normalize(relayLog) !== relayLog) refuse('--relay-log is the whole path of a new file');
  const reading = mints === '0'; // the run that only reads and records
  const { account: accountFile, attempt, 'expect-hash': expectHash } = options;
  if ((attempt === '0') !== reading) refuse('--attempt is 0 exactly for the run that only reads (--mints 0), and a journey has its number');
  if (!reading && expectHash !== 'none') refuse('--expect-hash is a transaction\'s hash only for the run that only reads, and the word none for a journey');
  if (!isAbsolute(accountFile) || normalize(accountFile) !== accountFile || dirname(accountFile) !== dirname(sendRecord)) {
    refuse('--account is the whole path of a file in the folder of --send-record');
  }
  if ([sendRecord, `${sendRecord}.lock`, relayLog].includes(accountFile) || basename(accountFile).startsWith('.')) refuse('--account is a file of its own');

  const { checkCheckout, checkStart, openRelayLog } = await import('./first-contact.mjs');
  const { checkSendRecord, checkStateHome, checkWitness, stateFileIn, takeLock, verdictOfStep, witnessOf } = await import('./setup-contact.mjs');
  const { PROTOCOL, STATE_DIR_NAME, STATE_FILE_NAME } = await import('./setup-steps.mjs');
  const { addToAccount, planFor, readAccount, sayOf, settlesOf, stroopsOf } = await import('./mint-account.mjs');
  const settles = settlesOf(options.settle);
  if (settles === undefined) refuse(`--settle is ${TESTNET_FORMS.settle[1]}, each attempt once`);
  const [budget, setupCharged, maxFee] = ['budget-stroops', 'setup-charged-stroops', 'max-fee-stroops'].map((name) => stroopsOf(options[name]));
  if (budget === undefined || setupCharged === undefined || maxFee === undefined) refuse('An amount is above what an amount of stroops can be here');
  const { RPC_SOCKET_FILE, RUN_LIMITS, openReadsRelay } = await import('./reads-relay.mjs');
  if (!RUN_LIMITS) refuse('This checkout\'s relay has no limits for a long run (RUN_LIMITS in reads-relay.mjs)');
  checkStart();
  ownEnvironment();
  checkCheckout(revision);
  checkStateHome(stateHome);
  checkSendRecord(sendRecord, stateHome);
  if (`${dirname(relayLog)}/`.startsWith(`${stateHome}/`)) refuse('--relay-log lies in the state folder, which the sandbox can see');

  // What the relay knows this run's own program by. It is on no command line, in no environment and in no file, and
  // nothing prints it: the relay gets it here, and the program inside through its standard input.
  const ticket = randomBytes(32).toString('hex');
  const phase = seam.phase ?? 'testnet-journey';
  let kept; // the relay's own log
  let relay;
  let unlock; // removes the lock of the mints' record, when this run made it
  let publicHome; // for the run that only reads: the folder that holds a copy of the state file alone
  let stoppedBy = null; // the relay's word, when it stopped the run
  const ran = {};
  const lock = `${sendRecord}.lock`;
  /**
   * For the run that only reads: a new private folder beside the state folder, with a copy of state.json in it and
   * nothing else. It is what that run's sandbox is shown, so no key file exists anywhere in it. The copy is the bytes
   * that the witness took: their SHA-256 is asked again here.
   */
  const copyStateAlone = () => {
    const home = join(dirname(stateHome), `public-state-${randomBytes(8).toString('hex')}`);
    mkdirSync(home, { mode: 0o700 }); // only when nothing is under the name
    publicHome = home;
    if (realpathSync(home) !== home) throw new Error('The folder for the copy of the state file is not named by its whole real path');
    mkdirSync(join(home, STATE_DIR_NAME), { mode: 0o700 });
    const bytes = readFileSync(stateFileIn(stateHome));
    if (createHash('sha256').update(bytes).digest('hex') !== options['state-sha256']) throw new Error('The state file is not the bytes that its witness took');
    writeFileSync(join(home, STATE_DIR_NAME, STATE_FILE_NAME), bytes, { mode: 0o600, flag: 'wx' });
    const holds = [readdirSync(home), readdirSync(join(home, STATE_DIR_NAME))].flat();
    if (holds.join() !== [STATE_DIR_NAME, STATE_FILE_NAME].join()) throw new Error('The folder for the copy of the state file holds something else');
    return home;
  };
  const ledger = {
    ticket,
    seconds: TESTNET_SECONDS,
    env: { PASS_NFT_STATE_HOME: stateHome, PASS_NFT_STATE_READONLY: '1' },
    async open(end) {
      // One run at a time on this record, from this checkout or another. Under the lock the two histories are what
      // their witness took: the setup's state as it was left, and the mints' record as the run before left it.
      unlock = takeLock(lock, 'The lock of the mints\' record', 'a run of the app\'s mints');
      checkWitness({ name: 'mint', stateHome, sendRecord, lock, stateSha256: options['state-sha256'], recordSha256: options['record-sha256'] });
      let accountSum;
      try {
        accountSum = witnessOf(accountFile);
      } catch (error) {
        refuse(`The mints' account cannot be witnessed: ${error.message}`);
      }
      if (accountSum !== options['account-sha256']) {
        refuse(`The mints' account is ${accountSum === 'new' ? 'not there' : options['account-sha256'] === 'new' ? 'there, and its witness says that it is not there yet' : 'not the bytes that its witness took: its SHA-256 is another'}`);
      }
      // The setup's own record of its budget and its fees, from the state file that was just witnessed. No key is read.
      const { readSetup } = await import('./testnet-settings.mjs');
      const setup = readSetup(join(stateHome, STATE_DIR_NAME));
      if (setup.budgetStroops !== budget) refuse(`--budget-stroops is ${budget}, and the setup was made with a budget of ${setup.budgetStroops}: the issuer's account was funded for that one`);
      if (setup.countedStroops !== setupCharged) refuse(`--setup-charged-stroops is ${setupCharged}, and the setup's own state counts ${setup.countedStroops} for its three transactions. A person finds out which is right`);
      const before = readAccount(accountFile);
      const plan = planFor(before, { budget, setup: setupCharged, settles, attempt: Number(attempt), maxFee: reading ? undefined : maxFee });
      if (reading) {
        ledger.env.PASS_NFT_STATE_HOME = copyStateAlone();
        heard.keyless = true;
        say('this run only reads: its sandbox is shown a copy of the state file alone, and no key file');
      }
      kept = openRelayLog(relayLog, { revision, phase });
      relay = await openReadsRelay({
        roots: { sha256: options['roots-sha256'] },
        limits: RUN_LIMITS,
        ...seam,
        phase,
        ticket,
        // This record is the mints' own: Friendbot is never in it. What counts is a different transaction: `most` of
        // them over all runs, `run` in this one. The very bytes of a counted one may pass again `again` times, each
        // with its own line. Every answer on the network has to report the protocol that was reviewed.
        sends: {
          file: sendRecord, most: Number(sends), run: Number(mints), again: Number(options.again), protocol: PROTOCOL,
          friendbotEver: false, friendbot: false,
        },
        log: (line) => console.log(`relay · ${line}`),
        record: kept.write,
        onStop: (word) => {
          stoppedBy = word;
          say(`NOTE: the relay stopped the run (${word})`);
          end();
        },
      });
      say(reading
        ? 'the relay to the ledger is open: this run only reads, and no send passes'
        : `the relay to the ledger is open: this run may send one transaction, all runs together ${sends}, and its very bytes may pass again ${options.again} times`);
      // Last, when nothing is left that could still refuse before Docker and the sandbox: the attempt is in the account
      // and on the disk. From here on it counts, whatever becomes of this run.
      addToAccount(accountFile, plan.lines, before === null);
      heard.account = plan.account;
      say(`the mints' account${reading ? '' : `, with attempt ${attempt} in it now`}: ${sayOf(plan.account)}`);
    },
    tidying: [
      ['the relay to the ledger was not closed', async () => {
        if (!relay) return;
        const how = await relay.close();
        if (how?.listenerClosed !== true || how.why !== 'closed') throw new Error('it did not close in the normal way: its listener was left, or it had closed by its clock before');
        if (lstatSync(RPC_SOCKET_FILE, { throwIfNoEntry: false })) throw new Error('something is under its socket name after it closed, and is left as it is');
      }],
      ['the relay\'s own log was not closed', () => kept?.close()],
      // What the next run's witness has to find, by this program's reading; the lead session takes its own.
      ['the copy of the state file for the run that only reads was not removed', () => {
        if (publicHome !== undefined) rmSync(publicHome, { recursive: true });
      }],
      ['the three sums at the end of the run were not taken', () => {
        heard.witness = { state: witnessOf(stateFileIn(stateHome)), record: witnessOf(sendRecord), account: witnessOf(accountFile) };
        say(`at the end of this run: the state file ${heard.witness.state}, the send record ${heard.witness.record}, the mints' account ${heard.witness.account}`);
      }],
      ['the lock of the mints\' record was not removed', () => unlock?.()],
    ],
  };
  try {
    await run(['testnet', approval, options['max-fee-stroops'], reading ? 'reconcile' : 'journey', expectHash], ledger, ran);
  } finally {
    // A name in .rig that no longer holds this run's socket is only a note in the other runs. Here it is no clean run.
    Object.assign(heard, { sandbox: ran.code, endedFromOutside: ran.asked, tidied: ran.tidied && !leaveSocket, stoppedBy });
    if (relay) {
      const { passed, refused, unanswered, cancelled } = relay.counts;
      heard.relay = { passed, refused, unanswered, cancelled };
      heard.unrecorded = relay.evidence.failed;
      say(`the relay: ${passed} passed and answered, ${unanswered} passed and not answered, ${cancelled} cancelled when it closed, ${refused} refused`);
      if (heard.unrecorded !== 0) say(`the relay: ${heard.unrecorded} lines or digests are missing in its own log`);
    }
  }
  const verdict = verdictOfStep({
    code: ran.code, asked: ran.asked, withRelay: true, stoppedBy, counts: heard.relay, unrecorded: heard.unrecorded, tidied: heard.tidied,
  });
  for (const why of verdict.why) say(`NOTE: ${why}`);
  // The sandbox was ended in the middle of something: a transaction may be on its way that nobody has looked up since.
  if (ran.asked) say('NOTE: a run that was ended can leave a request in the database whose transaction is not looked up yet. Do not remove the database');
  return verdict.code;
}

/** The options of `run testnet` as the command line gives them. An unknown one, or a word too many, is an error. */
const testnetOptions = (args) =>
  parseArgs({ args, options: Object.fromEntries(Object.keys(TESTNET_FORMS).map((name) => [name, { type: 'string' }])) }).values;

/**
 * The container, its volume and the folder of the socket file go; the record stays, with a new owner value, because
 * the output folders stay this pilot's. The folders are looked at before anything goes, Docker is asked again after
 * each removal, and the owner value changes last: only when nothing of the old one is left. A removal that stops
 * half-way leaves the record as it was, and can be asked again.
 */
async function remove() {
  const { record, id, found, volume } = ownThings(); // throws unless both are the ones this checkout made
  await openRelay({ listen: false }); // throws while a run is going on
  const folders = dbFolders(record.owner);
  clearable(folders); // throws before anything is touched
  // BEFORE anything is removed, asked by the owner value and not only by the name: exactly one container carries it,
  // the one of this offset's name, of the pinned image, with a volume that the record names and that is there. (Its
  // mounts are exactly this file's, or its earlier version's: ownThings has asked that.) And the volumes that carry
  // the value are exactly the recorded one.
  const carrying = containersOf(record.owner);
  if (id) {
    if (carrying.length !== 1 || carrying[0] !== id) stop('Not exactly one container carries this checkout\'s owner value, or the one that does is not the container of this offset\'s name');
    if (found.image !== IMAGE_PINNED) stop('This checkout\'s database container is not of the pinned image');
    if (!record.volume || !volume) stop('This checkout\'s database container exists, and its record names no volume that is there');
  } else if (carrying.length !== 0) {
    stop('A container carries this checkout\'s owner value under another name than this offset\'s');
  }
  if (volumesOf(record.owner).join() !== (volume ? record.volume : '')) stop('The volumes that carry this checkout\'s owner value are not exactly the one that its record names');
  // AFTER each removal Docker is asked again, by the name and by the owner value: nothing of either is left.
  if (id) {
    docker(['rm', '-f', id]);
    if (containerNow() !== null || containersOf(record.owner).length !== 0) throw new Error(`After the removal a container still has the name ${names.container} or carries this checkout's owner value. The ownership record is not changed`);
    say(`removed: container ${id.slice(0, 12)}; asked again: no container has this offset's name, and none carries the owner value`);
  } else {
    say('no container to remove: none has this offset\'s name, and none carries the owner value');
  }
  if (volume) {
    docker(['volume', 'rm', record.volume]);
    if (volumeOwner(record.volume) !== null || volumesOf(record.owner).length !== 0) throw new Error('After the removal the volume is still there, or a volume carries this checkout\'s owner value. The ownership record is not changed');
    say(`removed: its volume ${record.volume.slice(0, 12)}; asked again: it is gone, and no volume carries the owner value`);
  } else {
    say('no volume to remove: none carries the owner value');
  }
  const there = clearable(folders).length > 0;
  clearFolders(folders); // throws when anything is left
  say(there ? 'removed: the folder of the socket file, with nothing else in it; asked again: it is gone' : 'no folder of a socket file was there');
  writeRecord({ container: '', owner: randomBytes(16).toString('hex'), root: record.root, volume: '' });
  say('removed and asked again, all of it; the record has a new owner value');
}

/** Every command but `run testnet`, on the environment that ownEnvironment has made. */
async function command([action, ...words]) {
  // What inside.mjs runs, and the only words it may be given.
  const proof = ['journey', 'browser', 'paint', 'fresh'].includes(words[0]);
  const rest = words.slice(1);
  const known = !rest.length || (['journey', 'browser'].includes(words[0]) && rest.length === 2 && rest[0] === '--only' && /^[\w ,.'-]{1,80}$/.test(rest[1])) || (words[0] === 'browser' && rest.join() === '--clip');
  if (action === 'run' && proof && known) {
    // Asked before the ownership record is made, Docker is touched or a sandbox is started.
    const problem = words[0] === 'paint' ? paintProblem() : null;
    if (problem !== null) throw new Error(problem);
    const { code, tidied } = await run(words);
    process.exitCode = tidied ? code : 1;
  } else if (action === 'stop' && !words.length) {
    const { id } = ownThings();
    await openRelay({ listen: false }); // a run that is going on stops its container itself: end the run
    if (id) docker(['stop', id]);
    say(id ? 'database container stopped' : 'no container');
  } else if (action === 'remove' && !words.length) await remove();
  else stop('Usage: outside.mjs run journey [--only <part>] | run browser [--only <part> | --clip] | run paint | run fresh | run testnet <its options> | stop | remove');
}

// For outside.test.mjs: the parts that can be tried with no Docker, on a socket and on folders of the test's own.
export { askedAs, clearFolders, clearable, dbFolders, endOf, firstRunProblem, mountsAre, mountsOf, notStopped, paintProblem };

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === 'run' && args[1] === 'testnet') process.exitCode = await runTestnet(testnetOptions(args.slice(2)));
    else {
      ownEnvironment();
      await command(args);
    }
  } catch (error) {
    console.error(`outside · STOPPED: ${error.message}`);
    process.exitCode = 1;
  }
  // Ending by itself would close the listener, and with it remove the name that is no longer this run's. process.exit
  // ends the program without closing listeners first. That is how Node's documentation reads (a socket file stays unless
  // server.close() removes it); it has not been tried on this machine.
  if (leaveSocket) process.exit(process.exitCode || 1);
}
