// The simulated ledger belongs to exactly one database. A database and its
// ledger file must be created, kept and wiped together: if a journey writes its
// transactions to a ledger while its rows go to a database that is later
// dropped, the ledger keeps payments no database knows about and the money no
// longer balances (this happened once, when a port-offset copy shared the one
// ledger file with the main rig). So each database carries a pairing id (its
// Postgres comment, set when the rig first sees it) and its ledger file is
// named after that id: a new or re-created database always starts a new ledger.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { RIG_DIR, ROOT } from './config.mjs';
import { lookAt } from './own-files.mjs';

export const LEDGER_DIR = join(RIG_DIR, 'sim-ledger');
const LEDGER_PLACE = '.rig/sim-ledger';
export const PAIR_COMMENT = /^novagift-rig-ledger:([0-9a-f]{16})$/;

/**
 * The money history of a database: every deposit, and every conversion that is not EXPIRED (an expired
 * one never landed). Run it only after the migrations, and only when HAS_CONVERSION_KIND says 1: the
 * column "kind" comes with the conversion's migration, and a database from before it holds no conversion.
 */
export const HISTORY_COUNTS = 'SELECT (SELECT count(*)::int FROM "EventDeposit") AS deposits, (SELECT count(*)::int FROM "EventDepositAttempt" WHERE "kind" = \'CONVERSION\' AND "state" <> \'EXPIRED\') AS conversions';
/** 1 when the reservations have the column conversions are counted by, else 0. */
export const HAS_CONVERSION_KIND = 'SELECT count(*)::int AS present FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = \'EventDepositAttempt\' AND column_name = \'kind\'';
/** The deposits alone, for a database without that column. */
export const DEPOSIT_COUNT = 'SELECT count(*)::int AS deposits FROM "EventDeposit"';

/**
 * The ledger file of one database in one container, relative to the repo root
 * (rig processes run there). A port-offset copy has its own container, so its
 * database of the same name gets its own file.
 */
export const ledgerFileFor = ({ container, database }, pairId) => `.rig/sim-ledger/${container}-${database}-${pairId}.json`;

/**
 * A database that already holds deposits or conversions whose ledger file is missing can never
 * balance again: refuse to start rather than pair it with an empty ledger.
 */
export function assertPairedLedger({ database, ledgerExists, deposits, conversions = 0 }) {
  if (ledgerExists || (deposits === 0 && conversions === 0)) return;
  const holds = conversions > 0 ? `${deposits} deposit(s) and ${conversions} conversion(s)` : `${deposits} deposit(s)`;
  throw new Error(`The ${database} database holds ${holds} but its simulated ledger file is gone, so its money can no longer balance. Wipe both with npm run rig:reset -- --yes, then start again.`);
}

/**
 * With Studio's USDC funding on, the web app is built for the one fixed issuer of the simulated USDC. A
 * ledger file from before the issuer was fixed keeps the random one it was created with, so the page would
 * offer USDC funding and the server would refuse every quote (wrong_issuer): refuse to start, in one line.
 * With the switch off nothing uses the issuer the web app was built for, and such a ledger stays as it is:
 * npm run demo has it on unless told otherwise, so the line also says how to keep the copy.
 * A file that cannot be read is the simulator's to report.
 */
export function assertFixedIssuer({ ledgerPath, issuer, funding, offset }) {
  if (!funding || !existsSync(ledgerPath)) return;
  let own;
  try {
    own = JSON.parse(readFileSync(ledgerPath, 'utf8')).usdc?.issuer;
  } catch {
    return;
  }
  if (own === undefined || own === issuer) return;
  const at = offset === 0 ? '' : `RIG_PORT_OFFSET=${offset} `;
  throw new Error("The simulated ledger of this copy is from before the fixed USDC issuer and keeps its own, so Studio's USDC funding cannot use it. " +
    `Wipe it with its database: ${at}npm run rig:reset -- --yes, then start again. To keep it, start with RIG_STUDIO_USDC_FUNDING=0.`);
}

/**
 * Every ledger file of this container's `database`, each looked at (own-files.mjs lookAt): the ledger of each pairing, the
 * idle file beside it (the newest empty ledger; sim-horizon.mjs) and what a broken-off write of either left. The whole name
 * must match, because a longer container or database name may begin with this one. A folder that is not this checkout's own
 * is the one answer. The old ledger from before the pairing (.rig/sim-ledger.json) is not among them: its name says neither
 * mode nor offset, and a simulator that is started by hand keeps its state there.
 */
export function ledgersOf({ container, database }, root = ROOT) {
  const folder = lookAt(LEDGER_PLACE, 'folder', root);
  if (folder.absent) return [];
  if (folder.problem) return [folder];
  let names;
  try {
    names = readdirSync(folder.real);
  } catch {
    return [{ ...folder, problem: 'cannot be looked at' }];
  }
  const start = `${container}-${database}-`;
  return names
    .filter((name) => name.startsWith(start) && /^[0-9a-f]{16}(\.idle)?\.json(\.\d+\.tmp)?$/.test(name.slice(start.length)))
    .map((name) => lookAt(`${LEDGER_PLACE}/${name}`, 'file', root));
}
