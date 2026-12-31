// The one session a folder may have on Testnet: .rig/live-session.json (0600, public data only). It is written when the
// first part that pays is started, and it is the memory that the live command and the payment check of the browser tests
// (lib/payment-guard.mjs) share: what was started, what each part may still pay, which accounts the faucet was asked for,
// and why the session was stopped.
//
// A part is written down BEFORE it can send anything, and once it is there it is never started again, whatever became of
// it. There is no option to override that, on purpose: a session that failed is examined by reading only, and a new
// session needs a new folder (a new clone with new wallets).
//
// Every change is made under a lock, written to a second file, flushed to the disk and then renamed, so neither a crash
// nor two processes can lose a mark or an amount.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RIG_DIR } from '../../rig/lib/config.mjs';
import { formatXlm, xlm } from '../../rig/lib/horizon.mjs';

export const SESSION_PATH = join(RIG_DIR, 'live-session.json');
/** Accounts the faucet may be asked for in one session, the wallet scripts' own included. */
export const FAUCET_CAP = 12;
export const NEW_FOLDER = 'A failed or unfinished session is examined by reading only (--only audit, --only archive). A new session needs a new folder: a new clone with new wallets. Nothing was sent';

/** Held by one live command from before its snapshot to its end. */
export const COMMAND_LOCK = join(RIG_DIR, 'live-command.lock');

const LOCK_WAIT_MS = 5000;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

/**
 * Takes this folder for one live command, or throws when another one has it: then nothing here may be touched, neither a
 * key nor a mark nor a rig. Returns the function that gives the folder back, which only removes a lock this process made.
 * A lock whose process is gone stays too: what that command had started may still run.
 */
export function holdFolder(path = COMMAND_LOCK) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const own = JSON.stringify({ pid: process.pid, at: new Date().toISOString() });
  let handle = null;
  try {
    handle = openSync(path, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let pid = null;
    try {
      ({ pid } = JSON.parse(readFileSync(path, 'utf8')));
    } catch {
      pid = null;
    }
    throw new Error(Number.isInteger(pid) && alive(pid)
      ? `Refused: another live command (process ${pid}) runs in this folder. Nothing was sent, and nothing of it was touched`
      : `Refused: an earlier live command${Number.isInteger(pid) ? ` (process ${pid})` : ''} ended without giving this folder back. Look first that nothing of it still runs, then remove ${path} by hand. Nothing was sent, and nothing was touched`);
  }
  try {
    writeSync(handle, own);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  return () => {
    try {
      if (readFileSync(path, 'utf8') === own) rmSync(path, { force: true });
    } catch {
      // it is gone already
    }
  };
}

/** Holds <path>.lock while `work` runs. A lock that stays is a process that died with it in hand: nothing goes on then. */
function locked(path, work) {
  const lock = path + '.lock';
  const deadline = Date.now() + LOCK_WAIT_MS;
  let handle = null;
  while (handle === null) {
    try {
      handle = openSync(lock, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() > deadline) throw new Error('the live session file is locked by a process that did not finish: ' + NEW_FOLDER);
      pause(20);
    }
  }
  try {
    return work();
  } finally {
    closeSync(handle);
    rmSync(lock, { force: true });
  }
}

function flushed(path, text) {
  const next = path + '.next';
  const handle = openSync(next, 'w', 0o600);
  try {
    writeSync(handle, text);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(next, path);
  const folder = openSync(dirname(path), 'r');
  try {
    fsyncSync(folder);
  } finally {
    closeSync(folder);
  }
}

/** The session of this folder, or null. A file that cannot be read is no reason to begin a new one. */
export function readSession(path = SESSION_PATH) {
  if (!existsSync(path)) return null;
  let session = null;
  try {
    session = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    session = null;
  }
  if (session?.version !== 1 || typeof session.parts !== 'object') throw new Error('the live session file cannot be read. ' + NEW_FOLDER);
  return session;
}

/** Reads the session, lets `change` work on it and writes it back. When `change` throws, the file stays as it was. */
export function changeSession(path, change) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  return locked(path, () => {
    const session = readSession(path);
    const box = { session };
    const result = change(box);
    if (box.session) flushed(path, JSON.stringify(box.session, null, 2) + '\n');
    return result;
  });
}

const sameAccounts = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/**
 * Why these parts may not be started, or null. No session yet: they may. With one, the date, the port offset and every
 * public key have to be the session's own, nothing may have gone wrong before, and no part may have a mark already.
 */
export function startProblem(session, { date, offset, accounts, parts }) {
  if (!session) return null;
  const refuse = (why) => `Refused: ${why}. ${NEW_FOLDER}`;
  if (session.date !== date) return refuse(`this folder holds the session of ${session.date}, not of ${date}`);
  if (session.portOffset !== offset) return refuse(`the session of this folder runs on RIG_PORT_OFFSET=${session.portOffset}, not on ${offset}`);
  if (!sameAccounts(session.accounts, accounts)) return refuse('the wallets of this folder are not the ones its session began with');
  if (session.stopped) return refuse(`the session was stopped: ${session.stopped.reason}`);
  const marked = parts.filter((name) => session.parts[name]);
  if (marked.length) return refuse(`${marked.map((name) => `${name} was started already (${session.parts[name].result})`).join(', ')}, and a part that pays is started once`);
  const bad = Object.entries(session.parts).filter(([, { result }]) => result !== 'passed');
  if (bad.length) return refuse(`${bad.map(([name, { result }]) => `${name} is ${result}`).join(', ')} in the session of this folder`);
  return null;
}

/** Begins the session (or checks that it is this one) without a mark for any part. faucet: the accounts the wallet scripts had funded. */
export function openSession(path, { date, commit, offset, accounts, faucet = [], parts = [] }) {
  return changeSession(path, (box) => {
    const problem = startProblem(box.session, { date, offset, accounts, parts });
    if (problem) throw new Error(problem);
    const at = new Date().toISOString();
    box.session ??= {
      version: 1, date, commit, portOffset: offset, startedAt: at, accounts, guestBRotated: null, stopped: null, parts: {},
      faucet: faucet.map((account) => ({ account, by: 'the wallet scripts' })),
    };
    return box.session;
  });
}

/** Writes down that these parts are started: [{ part, xlm }]. From here on they are never started again. */
export function startParts(path, parts) {
  changeSession(path, ({ session }) => {
    if (!session) throw new Error('there is no live session to start a part in');
    const names = parts.map(({ part }) => part);
    const problem = startProblem(session, { date: session.date, offset: session.portOffset, accounts: session.accounts, parts: names });
    if (problem) throw new Error(problem);
    const startedAt = new Date().toISOString();
    for (const { part, xlm: planned } of parts) {
      session.parts[part] = { plannedStroops: String(xlm(planned)), startedAt, finishedAt: null, result: 'running', takenStroops: '0', payments: [], otherOperations: [] };
    }
  });
}

/** Ends parts that are still running. What was written first stays: an interrupted part never becomes a passed one. */
export function finishParts(path, names, result) {
  changeSession(path, ({ session }) => {
    for (const name of names) {
      const part = session?.parts[name];
      if (part?.result !== 'running') continue;
      Object.assign(part, { result, finishedAt: new Date().toISOString() });
    }
  });
}

/**
 * Stops the session for good. The first reason stays. ledger: the reason is that the ledger refused or did not answer.
 * That is written down on its own too, also when something else had stopped the session before: it tells the live command
 * to ask the ledger nothing more, reading included.
 */
export function stopSession(path, reason, { ledger = false } = {}) {
  changeSession(path, ({ session }) => {
    if (!session) return;
    session.stopped ??= { at: new Date().toISOString(), reason };
    if (ledger) session.ledgerSilent ??= reason;
  });
}

/** Whether nothing that pays can be started in this folder any more: the session was stopped, or a part did not pass. */
export const usedUp = (session) => Boolean(session) && (Boolean(session.stopped) || Object.values(session.parts).some(({ result }) => result !== 'passed'));

/** Guest B gets a fresh key once in a session (the judged journeys need one without an account). */
export function recordRotation(path, accounts) {
  changeSession(path, ({ session }) => {
    if (!session) throw new Error('there is no live session');
    if (sameAccounts(session.accounts, accounts)) return;
    const { guestB: from, ...others } = session.accounts;
    const { guestB: to, ...still } = accounts;
    if (session.guestBRotated || !sameAccounts(others, still)) throw new Error('Refused: another key than guest B\'s changed, or guest B\'s for a second time. ' + NEW_FOLDER);
    session.guestBRotated = { from, to, at: new Date().toISOString() };
    session.accounts = accounts;
  });
}

/** The amount a running part may still pay. */
export const leftStroops = (part) => BigInt(part.plannedStroops) - BigInt(part.takenStroops);

/** The part, if it may pay right now; throws otherwise. */
export function runningPart(session, name) {
  const part = session?.parts[name];
  if (session?.stopped) throw new Error(`the session was stopped: ${session.stopped.reason}`);
  if (part?.result !== 'running') throw new Error(`${name} is ${part ? part.result : 'not started'} in the live session, so it may not pay`);
  return part;
}

/**
 * Takes a payment off what the part may still pay, before it is sent and whatever becomes of it. The same transaction
 * again (its bytes, so its hash) is let through without being taken twice: the network applies it once at most. Another
 * transaction for the same purpose (source, memo and amount) is refused for the whole session, also while money is left:
 * every planned payment differs from the others in one of the three.
 * feeStroops, the most the network may charge, is written beside the payment and not taken off: the allowance is the
 * exact sum of the planned payments.
 */
export function takeAllowance(path, name, { hash, stroops, feeStroops, source, memo }) {
  return changeSession(path, ({ session }) => {
    const part = runningPart(session, name);
    if (part.payments.some((payment) => payment.hash === hash)) return { again: true, left: leftStroops(part) };
    const twin = Object.values(session.parts).some(({ payments }) => payments.some((one) => one.source === source && one.memo === memo && one.stroops === String(stroops)));
    if (twin) throw new Error(`${formatXlm(stroops)} from this wallet with this memo was let through before as another transaction, so this would be a second payment for the same purpose`);
    const left = leftStroops(part);
    if (stroops > left) throw new Error(`${stroops} stroops is more than the ${left} stroops (${formatXlm(left)}) that are left of the ${formatXlm(BigInt(part.plannedStroops))} planned for ${name}`);
    part.takenStroops = String(BigInt(part.takenStroops) + stroops);
    part.payments.push({ hash, stroops: String(stroops), feeStroops: String(feeStroops), source, memo, at: new Date().toISOString() });
    return { again: false, left: left - stroops };
  });
}

/** Writes down an operation that is no payment and was let through by name (the USDC guest's own trustline). */
export function noteOperation(path, name, { hash, type, feeStroops, source }) {
  changeSession(path, ({ session }) => {
    const part = runningPart(session, name);
    if (!part.otherOperations.some((one) => one.hash === hash)) part.otherOperations.push({ hash, type, feeStroops: String(feeStroops), source, at: new Date().toISOString() });
  });
}

/** Counts an account the faucet is about to be asked for; the thirteenth is refused. Asking again for the same one is no new account. */
export function takeFaucet(path, account, by) {
  return changeSession(path, ({ session }) => {
    if (!session) throw new Error('there is no live session to count a faucet account in');
    if (session.stopped) throw new Error(`the session was stopped: ${session.stopped.reason}`);
    if (session.faucet.some((one) => one.account === account)) return session.faucet.length;
    if (session.faucet.length >= FAUCET_CAP) throw new Error(`that would be account ${session.faucet.length + 1} of the ${FAUCET_CAP} the faucet may make in one session`);
    session.faucet.push({ account, by, at: new Date().toISOString() });
    return session.faucet.length;
  });
}
