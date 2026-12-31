// The halt that reaches NovaGift's own server. The guard in front of the browsers stops what a browser sends; the gift and the
// money that goes back are sent by the copy's worker, a process of its own. So when the journey on Stellar Testnet did not pass,
// or was told to stop, the runner (run.mjs) stops the whole copy, and then writes down which payments its database still holds:
// they are paid when the copy is started again, so nobody starts it before somebody has decided what becomes of them.
// Nothing is wiped, and nothing here asks the network.
//
// The note in .rig is written FIRST. While it is there the guard lets nothing more leave a browser (haltedWord), so a browser that
// is still being closed swaps nothing; and no journey starts from this folder (ready.mjs).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { RIG_DIR, ROOT, portOffset } from '../../../scripts/rig/lib/config.mjs';
import { withPrisma } from '../../../scripts/rig/lib/db.mjs';
import { loadRigEnv } from '../../../scripts/rig/lib/envfile.mjs';
import { ensurePrivateDir, writePrivateFile } from '../../../scripts/rig/lib/private-file.mjs';

/** What was left when the copy was stopped. */
export const HALTED = join(RIG_DIR, 'judge-testnet-halted.json');
/** For the guard: why nothing may leave a browser any more, or null. */
export const haltedWord = (path = HALTED) => (existsSync(path) ? 'the runner was told to stop' : null);

/** What a person types to stop this copy, and no other: the copy of an offset is named by it. */
export const stopCommand = (mode, offset) => `${offset ? `RIG_PORT_OFFSET=${offset} ` : ''}npm run rig:down -- --mode ${mode}`;

/**
 * Stops the copy of this folder, mode and offset: the processes, not the database. True when none of its ports answers any more.
 * It runs in a group of its own (detached): a signal to this command's whole group, a second Ctrl+C or a runner's, would
 * otherwise end the very program that is stopping the copy. script is another one only in the tests.
 */
export function stopCopy(mode, offset, { script = join(ROOT, 'scripts/rig/down.mjs') } = {}) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [script, '--mode', mode], { cwd: ROOT, stdio: 'inherit', detached: true, env: { ...process.env, RIG_PORT_OFFSET: String(offset) } });
    child.on('error', () => done(false));
    child.on('exit', (code) => done(code === 0));
  });
}

/** The payments that are neither done nor given up, read from the copy's database: what for, how much, to whom, and whether signed bytes exist. */
export async function unpaid(mode = 'testnet') {
  return withPrisma(loadRigEnv(mode).DATABASE_URL, async (prisma) => {
    const jobs = await prisma.outbox.findMany({ where: { type: 'QR_PAYOUT', processedAt: null, failedAt: null }, orderBy: { createdAt: 'asc' }, select: { payload: true, txHash: true, submittedAt: true, confirmedAt: true } });
    return jobs.map(({ payload, txHash, submittedAt, confirmedAt }) => ({
      what: payload?.sponsorType === 'REFUND' ? 'refund' : 'gift',
      amount: payload?.amount ?? null,
      asset: payload?.assetCode ?? null,
      to: payload?.recipient ?? null,
      hash: txHash,
      state: confirmedAt ? 'on the ledger, not yet closed here' : submittedAt ? 'sent, its outcome not known here' : txHash ? 'signed, perhaps sent' : 'not signed',
    }));
  });
}

/**
 * How many payment jobs the copy's database holds, in whatever state: done, given up or open. None means that its worker never paid
 * anybody. A copy without its settings or wallets file is an answer that did not come (a rejected promise), and no crash of the
 * command that asks. settings are others only in the tests.
 */
export async function payoutJobs(mode = 'testnet', { settings = loadRigEnv } = {}) {
  return withPrisma(settings(mode).DATABASE_URL, (prisma) => prisma.outbox.count({ where: { type: 'QR_PAYOUT' } }));
}

/**
 * Stops the copy, then says and writes down what it still owes. why: for the record. Answers whether the copy is known to be
 * stopped. A copy that cannot be stopped, and a database that does not answer, are said as loudly as they can be.
 */
export async function halt(why, { mode = 'testnet', offset = portOffset(), stop = stopCopy, read = unpaid, path = HALTED, now = () => new Date(), print = console.error } = {}) {
  const at = now().toISOString();
  /** A reason without its own words, which can name a folder of this machine or a database. */
  const reason = (error) => (typeof error?.code === 'string' ? error.code : 'no reason given');
  const write = (stopped, owed) => {
    ensurePrivateDir(join(path, '..'));
    writePrivateFile(path, `${JSON.stringify({ schema: 1, at, why, stopped, owed }, null, 2)}\n`);
  };
  try {
    write(false, null); // from here on nothing leaves a browser
  } catch (error) {
    print(`[judge] the note that stops the browsers could not be written (${reason(error)})`);
  }
  let stopped = false;
  try {
    stopped = (await stop(mode, offset)) === true;
  } catch {
    stopped = false;
  }
  print(stopped ? `[judge] the copy is stopped (${why}): its worker pays nothing more` : `[judge] THE COPY COULD NOT BE STOPPED, AND ITS WORKER MAY STILL PAY. Run now, in this folder: ${stopCommand(mode, offset)}`);
  let owed = null;
  try {
    owed = await read(mode);
  } catch {
    owed = null;
  }
  if (owed === null) print('[judge] its database did not answer: which payments it still holds is NOT known');
  else if (owed.length === 0) print('[judge] its database holds no payment that is still to be made');
  else {
    print(`[judge] its database still holds ${owed.length} payment(s). They are made when the copy is started again, so do not start it before that was decided:`);
    for (const { what, amount, asset, to, state } of owed) print(`[judge]   ${what} of ${amount} ${asset} to ${to}: ${state}`);
  }
  try {
    write(stopped, owed);
    print(`[judge] written down in ${relative(ROOT, path)}`);
  } catch (error) {
    print(`[judge] this could not be written down (${reason(error)})`);
  }
  return stopped;
}

/**
 * What the runner does when it is told to stop. Both at once: the copy, whose worker pays when nobody presses anything, and the
 * browsers, which can swap without the copy (the halt's first act is the note that lets nothing more leave them). begun: whether
 * the journey has written that it started; before that nothing was asked of anybody and the copy may stay. It is asked again
 * when the browsers are gone, because it can have been written in the very moment of the signal.
 */
export async function endRun({ why, begun, end, stop = halt }) {
  const early = begun();
  await Promise.allSettled([early ? stop(why) : undefined, end()]);
  if (!early && begun()) await stop(why);
}

/**
 * Ends the process that has the browsers: as by Ctrl+C, which closes them, and after waitMs for certain. Its own signal goes out
 * before this returns, so it can be asked for together with the halt.
 */
export async function endJourney(child, { waitMs = 10_000 } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once('exit', done));
  child.kill('SIGINT');
  const late = setTimeout(() => child.kill('SIGKILL'), waitMs);
  await gone;
  clearTimeout(late);
}
