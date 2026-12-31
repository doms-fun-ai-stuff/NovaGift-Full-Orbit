// Shared rig settings: modes, ports, Docker names and file locations.
// Every other rig script reads these values from here so a port or a name
// changes in one place.
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * This checkout's own mark: the SHA-256 (hex) of its real path. Every checkout on a machine shares one
 * Docker and one tmux, and the rig's container, volume and session are named after the port offset
 * alone; what a checkout creates carries this mark (docker.mjs, tmux.mjs), so another checkout can
 * tell it is not its own.
 */
export const checkoutId = () => createHash('sha256').update(realpathSync(ROOT)).digest('hex');

/**
 * The one line every rig command stops with when what it would use, wipe or stop at its offset carries
 * another checkout's mark. It names the thing and the offset, never the other checkout.
 */
export const anotherCheckoutLine = (what, name, offset, mark = 'label') =>
  `The ${what} ${name} at RIG_PORT_OFFSET=${offset} belongs to another checkout (its checkout ${mark} differs from this one's). Nothing was touched; choose another RIG_PORT_OFFSET.`;
export const RIG_DIR = join(ROOT, '.rig');
export const MODES = Object.freeze(['sim', 'testnet']);

export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
export const TESTNET_HORIZON = 'https://horizon-testnet.stellar.org';
export const TESTNET_FRIENDBOT = 'https://friendbot.stellar.org';
// Testnet mode only. Studio never calls Soroban; the API only pings this URL in its health report.
export const TESTNET_SOROBAN_RPC = 'https://soroban-testnet.stellar.org';

export const POSTGRES_IMAGE = 'postgres:16-alpine';
export const RIG_LABEL_KEY = 'com.novagift.rig';
export const RIG_LABEL_VALUE = 'orbit';

const BASE_PORTS = Object.freeze({
  api: 24000,
  worker: 24002,
  scheduler: 24003,
  mail: 24025,
  sim: 24080,
  web: 25173,
  db: 25432,
});
const MAX_OFFSET = 20000;
// Above every port that any copy can bind (the highest base plus the largest offset, and db-suites.mjs's
// database port + 8), so one copy's closed port is never another copy's open one.
const CLOSED_PORT_BASE = Math.max(...Object.values(BASE_PORTS)) + MAX_OFFSET + 100;

export function parseMode(value = 'sim') {
  if (!MODES.includes(value)) throw new Error(`Unknown mode "${value}". Use sim or testnet.`);
  return value;
}

/** RIG_PORT_OFFSET shifts every rig port so a second copy (a fresh clone) can run beside the first. */
export function portOffset(env = process.env) {
  const raw = env.RIG_PORT_OFFSET ?? '';
  if (raw === '') return 0;
  if (!/^\d{1,5}$/.test(raw) || Number(raw) > MAX_OFFSET) {
    throw new Error(`RIG_PORT_OFFSET must be a whole number from 0 to ${MAX_OFFSET}`);
  }
  return Number(raw);
}

/**
 * RIG_PUBLIC_ORIGIN is the address other devices (a phone) use to reach the web
 * app, for example http://192.168.1.20:25173 or a tunnel's https URL. Returns
 * that origin, or null when unset; anything but a bare http(s) origin is refused.
 */
export function publicOrigin(env = process.env) {
  const raw = (env.RIG_PUBLIC_ORIGIN ?? '').trim();
  if (raw === '') return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    url = null;
  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== raw.replace(/\/$/, '')) {
    throw new Error('RIG_PUBLIC_ORIGIN must be an origin such as http://192.168.1.20:25173 (scheme, host and port; no path)');
  }
  return url.origin;
}

/**
 * RIG_SIM_IDLE_CLOSES=0 stops the simulated ledger from closing an empty ledger every 5 seconds on its
 * own (the default, as a real network does), so that a change in a run can be traced to idle closes or
 * cleared of them. True when they are on; anything but 0, 1 or nothing is refused.
 */
export function simIdleCloses(env = process.env) {
  const setting = env.RIG_SIM_IDLE_CLOSES ?? '';
  if (!['', '0', '1'].includes(setting)) throw new Error('RIG_SIM_IDLE_CLOSES must be 1 (the default: the simulated ledger closes an empty ledger every 5 seconds) or 0');
  return setting !== '0';
}

/**
 * RIG_BOUND_GIFTS=1 switches gifts to a wallet (the server's BOUND_GIFTS setting) on for the rig being started.
 * Unset, empty or 0 leaves it off, as every rig was before the setting existed; anything else is refused, so a
 * typo never leaves the person guessing which it is.
 */
export function boundGiftsRequested(env = process.env) {
  const raw = env.RIG_BOUND_GIFTS ?? '';
  if (raw === '' || raw === '0') return false;
  if (raw === '1') return true;
  throw new Error('RIG_BOUND_GIFTS must be 1 (gifts to a wallet on) or unset (off)');
}

/**
 * Studio's USDC funding (a host pays an event from USDC) is switched on for one copy from the shell that launches it:
 *   RIG_STUDIO_USDC_FUNDING=1   the copy's STUDIO_USDC_FUNDING is true. Its guests are still offered USDC. On
 *                               Stellar Testnet the page's and the server's own Testnet switches go with it, and it
 *                               is only for this computer's own browser with the throwaway wallet (envfile.mjs).
 * The next three are for a simulated copy only:
 *   RIG_STUDIO_USDC_DEMO=1      with it: the walkthrough (a 90-second quote, 250 simulated USDC with each
 *                               account the simulated Friendbot creates, and the wallet prompt)
 *   RIG_DEV_WALLET_PROMPT=1     the throwaway browser wallet shows what it is asked to sign, and asks
 *   RIG_USDC_PAYOUTS=0          the copy's guests are paid in XLM only (unset or 1: a guest whose wallet holds a
 *                               USDC line may take the gift as USDC, as on every copy). It needs no other switch.
 * And two numbers, for either:
 *   STUDIO_USDC_QUOTE_SECONDS   how long a quote holds, 10 to 300 (30; 90 in the walkthrough and on Testnet). Under
 *                               10 seconds a quote is over before a person can approve it, so less is refused.
 *   STUDIO_USDC_TOLERANCE_BPS   how far the price may move, 0 to 10000 hundredths of a percent (50)
 * Each switch is 1, 0 or unset, and anything else is refused, like a number out of its range. The
 * launcher writes what they mean into the copy's settings file on every run (envfile.mjs), so a switch
 * lasts for the launch it was given to. The app's own names (envfile.mjs FILE_ONLY_SETTINGS, and USDC_PAYOUTS)
 * are not read here: a shell that carries them switches nothing.
 *
 * offered is a person's start (npm run demo, npm run demo:testnet: up.mjs --offer-usdc). It changes what unset means
 * and nothing else, so a 0 still switches off: funding is on, a quote holds 90 seconds, and the simulated Friendbot
 * gives the walkthrough's USDC without its prompt (grant; RIG_STUDIO_USDC_DEMO=0 leaves it out).
 */
/** The shortest and the longest a quote may hold, in seconds. */
export const QUOTE_SECONDS = Object.freeze({ least: 10, most: 300 });

export function studioUsdcSwitches(env = process.env, { offered = false } = {}) {
  const on = (name, unset = '0') => {
    const setting = env[name] ?? '';
    if (!['', '0', '1'].includes(setting)) throw new Error(name + ' must be 1 or 0');
    return (setting || unset) === '1';
  };
  const whole = (name, least, most) => {
    const setting = env[name] ?? '';
    if (setting === '') return null;
    if (!/^(0|[1-9]\d{0,5})$/.test(setting) || Number(setting) < least || Number(setting) > most) {
      throw new Error(name + ' must be a whole number from ' + least + ' to ' + most);
    }
    return setting;
  };
  return {
    funding: on('RIG_STUDIO_USDC_FUNDING', offered ? '1' : '0'),
    demo: on('RIG_STUDIO_USDC_DEMO'),
    walletPrompt: on('RIG_DEV_WALLET_PROMPT'),
    usdcPayouts: on('RIG_USDC_PAYOUTS', '1'),
    quoteSeconds: whole('STUDIO_USDC_QUOTE_SECONDS', QUOTE_SECONDS.least, QUOTE_SECONDS.most) ?? (offered ? '90' : null),
    toleranceBps: whole('STUDIO_USDC_TOLERANCE_BPS', 0, 10000),
    ...(offered ? { grant: on('RIG_STUDIO_USDC_DEMO', '1') } : {}),
  };
}

export function verifiedNamesRequested(env = process.env) {
  const raw = env.RIG_VERIFIED_NAMES ?? '';
  if (raw === '' || raw === '0') return false;
  if (raw === '1') return true;
  throw new Error('RIG_VERIFIED_NAMES must be 1 (verified names on) or unset (off)');
}

export function rigPorts(offset = portOffset()) {
  return Object.fromEntries(Object.entries(BASE_PORTS).map(([name, port]) => [name, port + offset]));
}

/**
 * The port of the keepsake's stand-in ledger (scripts/pass-nft/sim-ledger.mjs), and in Testnet mode of the relay to the
 * real one (keepsake-testnet.mjs). It is not in BASE_PORTS: only a copy that runs the keepsake has it, and every other
 * copy has the ports it always had.
 */
export const NFT_SIM_BASE_PORT = 24090;

/**
 * Whether a copy runs the keepsake (Save as NFT). settings: the copy's settings, or for a simulated copy the environment
 * of the shell that starts it, which asks with the same name (envfile.mjs). A shell's name asks nothing in Testnet mode.
 */
export const keepsakeOn = (mode, settings) => MODES.includes(mode) && settings?.PASS_NFT === '1';

/** rigPorts, and with the keepsake on the port above as `nftSim`, which makes the program there one of the copy's processes (processes.mjs). */
export function keepsakePorts(offset, on) {
  const ports = rigPorts(offset);
  return on ? { ...ports, nftSim: NFT_SIM_BASE_PORT + offset } : ports;
}

/** Where that ledger keeps its state between starts, relative to the repo root: the setting PASS_NFT_SIM_FILE (envfile.mjs). */
export const keepsakeLedgerFile = (offset = 0) => `.rig/pass-nft-sim${offset ? `-${offset}` : ''}.json`;

/**
 * What the stand-in writes into its saved file as `kind`, beside `simulated: true` (scripts/pass-nft/sim-ledger.mjs holds
 * the same words, and its test holds the two together). A reset removes a file at that place only when it says this.
 */
export const KEEPSAKE_LEDGER_KIND = 'novapass-keepsake-stand-in-ledger';

/**
 * A loopback port this copy leaves closed: no process of any copy listens there. The simulation gives it as the
 * contract network address, so old code that calls one is refused on this machine instead of reaching Testnet.
 * It is not in rigPorts, so nothing starts, stops or waits for it.
 */
export function closedPort(offset = portOffset()) {
  return CLOSED_PORT_BASE + offset;
}

/** Docker and tmux names are global on the machine, so an offset copy gets its own. */
export function rigNames(mode, offset = portOffset()) {
  const suffix = offset ? `-${offset}` : '';
  return {
    container: `novagift-orbit-db${suffix}`,
    volume: `novagift-orbit-pgdata${suffix}`,
    tmuxSession: `ng-orbit-${mode}${suffix}`,
    database: `novagift_${mode}`,
    dbUser: `novagift_${mode}`,
  };
}

/**
 * Files the rig owns under .rig/. Everything that belongs to one running copy
 * carries the port offset (`sim-1000.env`, `run.sim-1000.json`, ...), so a
 * second copy on shifted ports never rewrites the first copy's settings, run
 * state, logs, mail, clock or Vite cache; the main copy (offset 0) keeps the
 * plain names. mailDir, clock and viteCache stay relative to the repo root
 * (every rig process runs there). The Testnet wallets file is shared on purpose.
 */
export function rigFiles(mode, offset = 0) {
  const copy = offset ? `-${offset}` : '';
  return {
    env: join(RIG_DIR, `${mode}${copy}.env`),
    run: join(RIG_DIR, `run.${mode}${copy}.json`),
    logs: join(RIG_DIR, 'logs', `${mode}${copy}`),
    mailDir: `.rig/mail/${mode}${copy}`,
    clock: `.rig/clock.${mode}${copy}`,
    viteCache: `.rig/vite/${mode}${copy}`,
    wallets: join(RIG_DIR, 'wallets.testnet.json'),
  };
}

export const loopbackUrl = (port, path = '') => `http://127.0.0.1:${port}${path}`;
/** https, because the Stellar SDK's contract client refuses plain http before it even tries to connect. */
export const closedUrl = (offset) => `https://127.0.0.1:${closedPort(offset)}`;
