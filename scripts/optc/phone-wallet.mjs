#!/usr/bin/env node
// RIG_PORT_OFFSET=<n> node scripts/optc/phone-wallet.mjs
//
// One wallet for a person who tests "receive as USDC" by hand on the local simulation, for example on a phone.
// A guest is offered USDC only for an address that already holds an authorized USDC line of the simulator's
// issuer, and a phone cannot make one: the simulator's Friendbot, which also gives new accounts their USDC
// where a copy grants it, listens on this machine's loopback only.
//
// This creates a fresh account on the simulated ledger of ONE rig copy, adds the USDC line with one
// change-trust, checks the ledger shows it, prints the public address with the balances the ledger shows and
// forgets the key. The wallet can receive; nobody can ever sign for it again. Nothing is written to disk.
//
// It talks to http://127.0.0.1:<that copy's simulator port> and to nothing else: every request goes through
// localFetch, which refuses any other address, sets a time limit and fails on a redirect instead of following
// it. Before a key is made it refuses an unset or zero RIG_PORT_OFFSET, a mode other than sim, a proxy in the
// shell, and a ledger that does not answer as this checkout's simulator does: "simulated", the role
// sim-horizon, the simulator's own fixed USDC issuer and the simulator's network passphrase.
//
// Once Friendbot has created the account, a run that ends without a wallet (the change-trust refused or not
// answered, the ledger not readable, the line not shown) does not say that nothing was made. It says that an
// account was created, names it by its first and last four characters only, and says that it must not be used:
// it has no confirmed USDC line and no key was kept. Running the tool again makes a fresh one.
import { pathToFileURL } from 'node:url';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { loopbackUrl, parseMode, portOffset, rigPorts } from '../rig/lib/config.mjs';
import { formatXlm, friendbotFund, horizonRoot, loadAccount, nativeBalance, toStroops } from '../rig/lib/horizon.mjs';
import { SIM_USDC_ISSUER } from '../rig/sim-horizon.mjs';

/** The simulator's passphrase. Real Testnet has the same words, so it is required and proves nothing alone. */
const SIM_PASSPHRASE = Networks.TESTNET;
const PROXY_SETTINGS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NODE_USE_ENV_PROXY'];
const TIMEOUT_MS = 30_000;

/** The one rig copy, named explicitly. The main copy (offset 0, or none given) is never touched. */
export function offsetOf(env) {
  if (!env.RIG_PORT_OFFSET) throw new Error('Set RIG_PORT_OFFSET to the offset of the simulated rig copy (for example RIG_PORT_OFFSET=7110). Nothing was done.');
  const offset = portOffset(env);
  if (offset === 0) throw new Error('RIG_PORT_OFFSET=0 is the main copy; this tool works on an offset copy only. Nothing was done.');
  return offset;
}

/** Only the simulation: "--mode sim" may be said, anything else is refused, and so is a shell that says RIG_MODE=testnet. */
export function modeOf(argv, env) {
  const at = argv.indexOf('--mode');
  const asked = at >= 0 ? argv[at + 1] : undefined;
  const extra = at >= 0 ? argv.filter((_arg, i) => i !== at && i !== at + 1) : argv;
  if (extra.length) throw new Error(`Unknown argument "${extra[0]}". Usage: RIG_PORT_OFFSET=<n> node scripts/optc/phone-wallet.mjs`);
  for (const value of [asked, env.RIG_MODE]) {
    if (value !== undefined && parseMode(value) !== 'sim') throw new Error(`This tool works on the local simulation only, not "${value}". Nothing was done.`);
  }
  return 'sim';
}

/** No proxy: a request that a proxy carries is no longer a request to this machine alone. */
export function noProxy(env) {
  const set = PROXY_SETTINGS.find((name) => env[name]);
  if (set) throw new Error(`This shell configures a proxy (${set}), and this tool talks to 127.0.0.1 directly or not at all. Run it in a shell without that setting. Nothing was done.`);
}

/** The simulated Horizon of that copy: plain http on 127.0.0.1, never a name and never another host. */
export function ledgerOrigin(offset) {
  const url = new URL(loopbackUrl(rigPorts(offset).sim));
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('The ledger address is not loopback. Nothing was done.');
  return url.origin;
}

/**
 * The only way this tool sends anything: to that one origin, with its own time limit (whatever the caller
 * asked for), and never past a redirect, which fails the request. Any other address is refused unasked.
 */
export function localFetch(origin, fetchImpl) {
  return async (url, init = {}) => {
    if (typeof url !== 'string' || !URL.canParse(url) || new URL(url).origin !== origin) throw new Error('refused a request that is not for the simulated ledger of this copy');
    return fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  };
}

async function readJson(ask, url) {
  const res = await ask(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${new URL(url).pathname} answered HTTP ${res.status}`);
  return res.json();
}

/**
 * What the ledger must say about itself before a key is made: GET /__sim/assets, the root and GET /health as
 * this checkout's simulator answers them. Returns the issuer and the passphrase, which are the simulator's own.
 */
export function checkSimulated(assets, root, health) {
  if (assets?.simulated !== true || assets?.usdc?.code !== 'USDC' || health?.role !== 'sim-horizon') {
    throw new Error('The ledger at this offset does not say it is the local simulation with its own USDC. Nothing was done.');
  }
  if (assets.usdc.issuer !== SIM_USDC_ISSUER || health.usdcIssuer !== SIM_USDC_ISSUER) {
    throw new Error("The simulated ledger at this offset has another USDC issuer than this checkout's simulator, as a ledger from before the fixed issuer has. Reset that simulated copy (stop it, then npm run rig:reset -- --yes at its offset, which wipes it) and start it again. Nothing was done.");
  }
  if (root?.network_passphrase !== SIM_PASSPHRASE || health.networkPassphrase !== SIM_PASSPHRASE) {
    throw new Error("The ledger at this offset does not name the simulator's network passphrase. Nothing was done.");
  }
  return { issuer: SIM_USDC_ISSUER, passphrase: SIM_PASSPHRASE };
}

/** The account's USDC line of that issuer, when the ledger shows it and says in so many words that it is authorized. */
export function usdcLine(account, issuer) {
  const line = account?.balances?.find((b) => b.asset_code === 'USDC' && b.asset_issuer === issuer);
  return line?.is_authorized === true ? line : null;
}

/**
 * One POST of the signed envelope, form-encoded as Horizon takes it. Returns null when the ledger took it, else
 * the sentence that says how it did not, which never holds the envelope. No answer is not a refusal: the ledger
 * may have applied the transaction, and the sentence does not say it did not.
 */
async function submit(ask, origin, tx) {
  const res = await ask(origin + '/transactions', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ tx: tx.toXDR() }).toString(),
  }).catch(() => null);
  if (!res) return 'The simulated ledger did not answer the change-trust (a redirect is never followed), so the USDC line may or may not have been added.';
  // The simulator's own time-out answer: it can still apply the transaction afterwards, so this is no refusal either.
  if (res.status === 504) return 'The simulated ledger did not answer the change-trust in time (HTTP 504), so the USDC line may or may not have been added.';
  return res.ok ? null : `The simulated ledger did not take the change-trust (HTTP ${res.status}).`;
}

/** "250.0000000" is "250 USDC": the ledger's own figure, exactly. */
const usdcAmount = (balance) => formatXlm(toStroops(balance)).replace(/XLM$/, 'USDC');

const realDeps = { fetch, newKey: () => Keypair.random() };

/** Makes the wallet and returns the lines to print. The key lives in this call only. */
export async function makeWallet({ env = process.env, argv = [], deps = realDeps } = {}) {
  modeOf(argv, env);
  noProxy(env);
  const offset = offsetOf(env);
  const origin = ledgerOrigin(offset);
  const ask = localFetch(origin, deps.fetch);
  const horizon = { fetchImpl: ask };
  let said;
  try {
    said = [await readJson(ask, origin + '/__sim/assets'), await horizonRoot(origin, horizon), await readJson(ask, origin + '/health')];
  } catch (error) {
    throw new Error(`No simulated ledger answers at RIG_PORT_OFFSET=${offset} (${error.message}). Is that rig copy running? A redirect is never followed. Nothing was done.`);
  }
  const { issuer, passphrase } = checkSimulated(...said);

  const key = deps.newKey();
  const address = key.publicKey();
  await friendbotFund(origin + '/friendbot', address, { ...horizon, sleep: deps.sleep, attempts: 3, baseDelayMs: 500 });
  // Friendbot has answered that the account exists. A run that ends without a wallet from here on says what is
  // true, and never the key, the envelope or an address that somebody could paste.
  const abandoned = (what) => new Error(`${what} An account was created on the simulated ledger (${address.slice(0, 4)}…${address.slice(-4)}), but it has no confirmed USDC line and no key was kept, so it must not be used. Run the tool again for a fresh one.`);
  const read = (when) => loadAccount(origin, address, horizon).catch((error) => {
    throw abandoned(`The simulated ledger could not be read ${when} (${error.message}).`);
  });
  const created = await read('after Friendbot');
  if (!created) throw new Error('The simulated Friendbot did not create the account. No wallet was made.');
  const tx = new TransactionBuilder(new Account(address, String(created.sequence)), { fee: '100', networkPassphrase: passphrase })
    .addOperation(Operation.changeTrust({ asset: new Asset('USDC', issuer) }))
    .setTimeout(60)
    .build();
  tx.sign(key);
  const notTaken = await submit(ask, origin, tx);
  if (notTaken) throw abandoned(notTaken);

  const account = await read('after the change-trust');
  const line = usdcLine(account, issuer);
  if (!line) throw abandoned('The ledger does not show an authorized USDC line on the new account.');
  return [
    `A wallet that can receive USDC, on the simulated ledger at RIG_PORT_OFFSET=${offset}:`,
    address,
    `It holds ${formatXlm(nativeBalance(account))} and an authorized USDC line holding ${usdcAmount(line.balance)}, as the ledger shows it (the simulator's issuer, ${issuer.slice(0, 4)}…${issuer.slice(-4)}).`,
    'Its key was not kept anywhere: it can receive, nobody can send from it. It exists only until this simulated ledger is reset.',
    'Paste the address on the claim page of a ticket, a saved spot or an emailed gift; the page then offers XLM or USDC.',
  ];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  makeWallet({ argv: process.argv.slice(2) }).then(
    (lines) => console.log(lines.join('\n')),
    (error) => {
      console.error(error.message);
      process.exitCode = 2;
    },
  );
}
