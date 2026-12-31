// The run that only reads, with the app's NFT ledger on Stellar Testnet: after a run that was stopped between a send and
// its lookup, a request can hold a transaction whose end nobody has recorded. Such a request keeps the issuer's turn,
// and the next journey would only wait behind it.
//   node scripts/pass-nft/outside.mjs run testnet <its options, with --mints 0>      inside.mjs starts this file (README)
//   its one word: the hash of the transaction whose end this run has to find, or `none`
// Nothing here asks the ledger, and nothing here or beside it can sign or send:
//   - the sandbox is shown a folder that holds the setup's state file alone, so no key file exists in it (the launcher
//     outside makes that folder; it is asked again here);
//   - the server runs with the feature off and PASS_NFT_RECONCILE=1 (inside.mjs), so its own pass looks up each such
//     request's transaction, records what became of it, and prepares, signs and sends nothing (workConfig in
//     server/src/lib/tickets/nft/config.ts, sweep.ts);
//   - the relay outside is open with `run` 0: a send would be refused there, and would stop the run.
//
// WHAT COUNTS AS DONE. It is not enough that no transaction is open any more: a request can be back at REQUESTED after
// its transaction was closed, and a token can have landed while the request is not saved yet. So this file waits until
// every request of the setup's issuer has come to an end that nobody has to look at again, and says PASS only then.
// Which ends those are, and what is written down of them, is in reconcile-report.mjs, a file that reads nothing and can
// be tried without a database (reconcile-report.test.mjs). With a hash as its word, that transaction has to be among
// the attempts, closed, and its request at such an end.
// What it prints is public on the ledger or says nothing of a person: numbers, hashes, status and outcome words. The
// same goes into one file, reconcile.json in a new folder under test-results/pass-nft/testnet-reads, for whoever reads
// the run afterwards (the rehearsal does). The database gives a token's number as a BigInt, which JSON cannot hold:
// the file holds it as a plain number (numberOf there).
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { env } from '../event-mode/fixture.mjs';
import { db } from '../event-mode/guards.mjs';
import { refuseLinkedFolders, requireOwnDatabase } from './ownership.mjs';
import { insideSandbox } from './record.mjs';
import { namedIn, openIn, reportOf, wrongIn } from './reconcile-report.mjs';
import { holdsAKey, readSetup } from './testnet-settings.mjs';

/** The server's pass comes when it starts and every 10 seconds, takes five requests, and gives a slow ledger 20 seconds. */
const WITHIN_MS = 150_000;
const EVERY_MS = 2_000;
/** Where this run writes what it found, in a folder of its own. */
const OUT = 'test-results/pass-nft/testnet-reads';
const say = (text) => console.log(`reconcile · ${text}`);

async function main() {
  const [expected, ...more] = process.argv.slice(2);
  if (more.length > 0 || !/^(?:none|[0-9a-f]{64})$/.test(expected ?? '')) throw new Error('usage: one word, the hash of a transaction or none');
  if (!insideSandbox()) throw new Error('This runs only in the sandbox: node scripts/pass-nft/outside.mjs run testnet with --mints 0 (README)');
  if (holdsAKey()) throw new Error('A key file is in the state folder of the run that only reads');
  await requireOwnDatabase(env.DATABASE_URL); // before anything is read
  const setup = readSetup();
  const { network: ledger, passphrase: networkPassphrase, issuer } = setup.settings;
  const rowsNow = () => db.ticketNftMint.findMany({
    where: { deployment: { ledger, networkPassphrase, issuer } },
    include: { tries: { orderBy: { number: 'asc' } } },
    orderBy: { tokenNumber: 'asc' },
  });
  const leftIn = (rows) => rows.map((row) => [row, openIn(row)]).filter(([, why]) => why !== null);

  const began = Date.now();
  let rows = await rowsNow();
  say(`no key file is in this sandbox. ${rows.length} request${rows.length === 1 ? '' : 's'} of this issuer on Stellar Testnet ${rows.length === 1 ? 'is' : 'are'} in this database, ${leftIn(rows).length} not at an end; the server looks each one up`);
  while (leftIn(rows).length > 0 && Date.now() - began < WITHIN_MS) {
    await sleep(EVERY_MS);
    rows = await rowsNow();
  }

  for (const { tokenNumber, status, failure, issuedTxHash, issuedLedger, txHash, tries } of rows) {
    const attempts = tries.map(({ number, outcome, txHash: hash }) => `attempt ${number}, ${outcome}, ${hash}`).join('; ') || 'no transaction';
    const issued = issuedTxHash ? `, issued by ${issuedTxHash} in ledger ${issuedLedger}` : '';
    say(`number ${tokenNumber}: ${status}${failure ? ` (${failure})` : ''}${issued}${txHash ? `; it still holds ${txHash}` : ''}; ${attempts}`);
  }
  if (rows.length === 0) say('this database has no request of this issuer');

  if (expected !== 'none') {
    const named = namedIn(rows, expected);
    if (named !== undefined) say(`the transaction that this run was to find, ${expected}: attempt ${named.attempt.number} of number ${named.row.tokenNumber}, recorded as ${named.attempt.outcome}; its request is ${named.row.status}`);
  }
  const seconds = Math.round((Date.now() - began) / 1000);
  const wrong = wrongIn(rows, expected);
  // What was found, for whoever reads the run afterwards: numbers, hashes, status and outcome words, nothing else. It
  // is made before the folder is: a row that cannot be written down ends the run with no file, and that is said.
  const report = reportOf({ rows, expected, seconds });
  refuseLinkedFolders([OUT]);
  const folder = `${OUT}/${report.at.replace(/[:.]/g, '-')}`;
  mkdirSync(folder, { recursive: true });
  writeFileSync(`${folder}/reconcile.json`, `${JSON.stringify(report, null, 2)}\n`);
  const nothingSent = 'Nothing was signed or sent: no key file was in this sandbox, and the relay passes no send in this run';
  say(wrong.length === 0
    ? `PASS · every request of this issuer is at an end that nobody has to look at again: saved with its own succeeded transaction, failed with every transaction closed, or never begun${expected === 'none' ? '' : '; the transaction that was to be found is among them, with its end recorded'} (after ${seconds} seconds). ${nothingSent}`
    : `FAIL · after ${seconds} seconds: ${wrong.join('; ')}. ${nothingSent}. Do not start a journey before this run passes, and do not remove the database`);
  return wrong.length === 0 ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  // The error's own words can hold a database address: only its kind is said, and this file's own fixed sentences.
  const own = /^(?:usage: |This runs only in the sandbox|A key file is in the state folder|The rig's Testnet settings: |A token number is not a whole number|The rig's folder )/.test(error?.message ?? '');
  console.log(`reconcile · STOPPED: ${own ? error.message : `${error?.constructor?.name ?? 'an error'} (${typeof error?.code === 'string' ? error.code : 'no code'})`}`);
  process.exitCode = 1;
} finally {
  await db.$disconnect().catch(() => {});
}
