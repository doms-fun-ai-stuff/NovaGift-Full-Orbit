// Builds, writes and reads .rig/<mode>.env, the one place each rig process
// gets its settings from. Secrets are generated on first run and kept across
// restarts; derived settings (ports, URLs) are recomputed every run so a
// changed RIG_PORT_OFFSET can never leave stale URLs behind.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import dotenv from 'dotenv';
import { Keypair } from '@stellar/stellar-sdk';
import {
  NFT_SIM_BASE_PORT,
  QUOTE_SECONDS,
  RIG_DIR,
  ROOT,
  portOffset,
  TESTNET_FRIENDBOT,
  TESTNET_HORIZON,
  TESTNET_PASSPHRASE,
  TESTNET_SOROBAN_RPC,
  closedUrl,
  loopbackUrl,
  rigFiles,
  rigNames,
  rigPorts,
} from './config.mjs';
import { writePrivateFile } from './private-file.mjs';
import { readWalletsFile } from './wallets-file.mjs';
import { SIM_USDC_ISSUER } from '../sim-horizon.mjs';
import { PICTURE, recordedArtwork } from './keepsake-artwork.mjs';
import { hasUserPart } from './safety.mjs';

/** No switch given: Studio's USDC funding off and guests offered USDC, as every copy was before the switches existed. */
const NO_STUDIO_USDC = Object.freeze({ funding: false, demo: false, walletPrompt: false, usdcPayouts: true, quoteSeconds: null, toleranceBps: null });

const hex = (bytes = 32) => randomBytes(bytes).toString('hex');

/** Generated once per checkout and mode; never derived, never printed. */
const SECRET_GENERATORS = {
  JWT_SECRET: () => hex(),
  LINK_SIGNING_KEY: () => hex(),
  POSTER_SIGNING_KEY: () => hex(),
  ESCROW_WEBHOOK_SECRET: () => hex(),
  RESEND_API_KEY: () => `re_rig_${hex(16)}`,
  RIG_DB_PASSWORD: () => hex(24),
};

// Made only while the keepsake NFT pilot is switched on (composeEnv), so a copy without the pilot has no such line.
// The first signs the pilot's proof-of-control challenge and nothing else. The second is what the stand-in ledger asks
// of whoever sends it a transaction (scripts/pass-nft/sim-ledger.mjs): it and the server both have it from this copy's
// settings file, and a program that is not one of this copy's processes is not given it. A Testnet copy's file has
// neither: there is no stand-in, and the first is made at each start for the API's process alone (readIssuerKey in
// keepsake-testnet.mjs), because the API there also holds the key that signs on a real ledger.
const PILOT_SECRETS = {
  PASS_NFT_CHALLENGE_SECRET: () => Keypair.random().secret(),
  PASS_NFT_SIM_TOKEN: () => hex(),
};

// In sim mode the rig owns these keys. In testnet mode they come from the
// disposable wallets file at launch, so the env file never holds a funded key.
const SIM_ONLY_SECRETS = {
  DISTRIBUTION_SECRET: () => Keypair.random().secret(),
  WEB_AUTH_SERVER_SECRET: () => Keypair.random().secret(),
};
export const WALLET_SECRETS = Object.freeze({ DISTRIBUTION_SECRET: 'distribution', WEB_AUTH_SERVER_SECRET: 'webAuth' });

/** Names every rig process needs; the doctor reports any that are missing. */
export function requiredEnvNames(mode) {
  const common = [
    'NODE_ENV', 'DATABASE_URL', 'DIRECT_URL', 'PORT', 'APP_BASE_URL', 'APP_URL', 'QR_BASE_URL',
    'API_PROXY_TARGET', 'VITE_API_BASE', 'VITE_API_URL', 'HORIZON_URL', 'NETWORK_PASSPHRASE',
    'SOROBAN_RPC_URL', 'VITE_HORIZON_URL', 'VITE_FRIENDBOT_URL', 'DISTRIBUTION_SECRET',
    'WEB_AUTH_SERVER_SECRET', 'JWT_SECRET', 'LINK_SIGNING_KEY', 'POSTER_SIGNING_KEY',
    'ESCROW_CONTRACT_ID', 'FUNDING_SECRET_KEY', 'WEB_AUTH_HOME_DOMAIN', 'WEB_AUTH_DOMAIN',
    'RESEND_API_KEY', 'RESEND_BASE_URL', 'EMAIL_FROM', 'OUTBOX_WORKER_PORT', 'SCHEDULER_PORT',
    'REMINDER_INTERVAL_MS', 'MAIL_SINK_PORT', 'MAIL_SINK_DIR', 'SIM_HORIZON_PORT',
    'VITE_DEV_WALLET', 'VITE_NETWORK', 'VITE_NETWORK_PASSPHRASE',
  ];
  return mode === 'sim' ? [...common, 'NOVAGIFT_TEST_CLOCK', 'NOVAGIFT_CLOCK_FILE'] : common;
}

/**
 * The recorded hash of the public picture, or nothing: the tracked record when this checkout has that very picture
 * (keepsake-artwork.mjs), else the one that scripts/pass-nft/render-artwork.mjs wrote into .rig when it
 * painted here, when the picture is the one that record names. Without the picture, with another one, or with a record
 * that cannot be read there is no hash, whatever .rig still holds from before: with one, the server would tell a guest
 * that Save as NFT is not available right now, where nothing should be offered at all. None of these stops a start.
 * Which file the picture is, is not a setting: the server always verifies the one it serves.
 */
export function passNftArtwork() {
  const tracked = recordedArtwork();
  if (tracked.sha256) return { PASS_NFT_ARTWORK_SHA256: tracked.sha256 };
  try {
    const record = JSON.parse(readFileSync(join(RIG_DIR, 'pass-nft-artwork.json'), 'utf8'));
    const picture = readFileSync(join(ROOT, PICTURE));
    // The record of a painted picture holds no size today. One that does is held to it.
    const { sha256, bytes = picture.length } = record;
    const same = picture.length === bytes && createHash('sha256').update(picture).digest('hex') === sha256;
    return same ? { PASS_NFT_ARTWORK_SHA256: sha256 } : {};
  } catch {
    return {};
  }
}

/** Settings of the keepsake NFT pilot against its local stand-in ledger. Sim mode with PASS_NFT=1 only. */
function passNftSettings(offset) {
  // A test value: the public key of a seed anyone can derive, so anyone can sign for it. Never use it on a real network.
  const standInBytes = createHash('sha256').update('NovaPass pilot stand-in issuer. Not a real account.').digest();
  const artwork = passNftArtwork();
  return {
    // A closed loopback port: this rig must never contact public Testnet, not even for the health report.
    SOROBAN_RPC_URL: 'https://127.0.0.1:1',
    VITE_SOROBAN_RPC_URL: 'https://127.0.0.1:1',
    // Vite must not reload a page in the middle of a proof (vite.config.ts). Here, because a rig started with
    // --tmux takes its settings from this file only.
    RIG_NO_RELOAD: '1',
    PASS_NFT: '1',
    // The pages show Save as NFT only where the server can give it. Without the picture's hash the server has it off
    // (server/src/lib/tickets/nft/config.ts), and a host would be shown an offer that leads to nothing.
    VITE_PASS_NFT: artwork.PASS_NFT_ARTWORK_SHA256 ? 'true' : 'false',
    // The rig's own API has no background sweep: a sweep ends the open requests of every deployment its settings do
    // not name, and the proofs run several deployments on this one database. A proof about the sweep starts its own API.
    PASS_NFT_SWEEP: '0',
    PASS_NFT_LEDGER: 'simulated',
    // The same for the pages: a host's guest list says before any offer that this copy's keepsake is a simulation. A run
    // on a real ledger drops this name (onTestnet in scripts/pass-nft/testnet-settings.mjs).
    VITE_PASS_NFT_SIMULATED: 'true',
    PASS_NFT_SIM_URL: loopbackUrl(NFT_SIM_BASE_PORT + offset),
    PASS_NFT_SIM_PORT: String(NFT_SIM_BASE_PORT + offset),
    PASS_NFT_SIM_FILE: `.rig/pass-nft-sim${offset ? `-${offset}` : ''}.json`,
    PASS_NFT_COLLECTION: 'after-hours-pilot',
    PASS_NFT_ISSUER: Keypair.fromRawEd25519Seed(standInBytes).publicKey(),
    PASS_NFT_BASE_URI: 'https://novapass.invalid/after-hours/',
    ...artwork,
  };
}

/**
 * The pilot's stand-in runs in sim mode only, and the shell that starts a copy asks for it with PASS_NFT=1. This is that
 * question, for the settings a start writes (composeEnv, syncEnvFile). What a process then reads is decided by the
 * file of that start alone (loadRigEnv): its own environment is not asked, inside tmux it can be an older start's.
 */
const isPilot = (mode) => mode === 'sim' && process.env.PASS_NFT === '1';

/** Everything the file says about the pilot is replaced by the generated settings. Only its generated secrets are kept. */
function withPilotSettings(offset, values) {
  const kept = Object.entries(values).filter(
    ([name]) => Object.hasOwn(PILOT_SECRETS, name) || !/^(VITE_)?PASS_NFT/.test(name),
  );
  return { ...Object.fromEntries(kept), ...passNftSettings(offset) };
}

/** Every address in the settings: its name, where it leads (never a credential or a path) and whether that is this machine. */
export function addressesOf(values) {
  return Object.entries(values)
    .flatMap(([name, value]) => String(value).split(',').map((part) => ({ name, part: part.trim() })))
    .filter(({ part }) => /^[a-z][a-z0-9+.-]*:\/\//i.test(part))
    .map(({ name, part }) => {
      if (!URL.canParse(part)) return { name, address: 'unreadable', local: false };
      const { protocol, host, hostname } = new URL(part);
      // Names under .invalid can never resolve, so nothing can be contacted there.
      const local = hostname === '127.0.0.1' || /^(localhost|.+\.invalid)$/i.test(hostname);
      return { name, address: `${protocol}//${host}`, local };
    });
}

/**
 * The pilot must never reach a public server: one address outside this machine, and nothing is started. A web address
 * with a user part counts as one, wherever it leads (safety.mjs USER_PART): addressesOf reads up to a comma, and a
 * program reads on. For such a setting only its name is given, because what stands before the "@" can be a password.
 */
export function refuseOutsideAddresses(values) {
  const withUserPart = Object.entries(values).filter(([name, value]) => hasUserPart(name, value)).map(([name]) => name);
  const outside = addressesOf(values).filter(({ name, local }) => !local && !withUserPart.includes(name));
  if (!outside.length && !withUserPart.length) return;
  const list = [
    ...outside.map(({ name, address }) => `${name} ${address}`),
    ...withUserPart.map((name) => `${name} (a user part before an "@" in a web address)`),
  ].join(', ');
  throw new Error(`The rig's settings name an address outside this machine, so nothing is started: ${list}`);
}

/**
 * Non-secret settings, recomputed on every run from the mode, the port offset
 * and the browser options. Every URL a browser sees (links in emails, QR
 * tickets, the API base) uses the public origin when one is given, so a phone
 * and the host's browser share one origin; server-to-server URLs stay on loopback.
 * realWallet turns the throwaway dev wallet off (the host signs in with Freighter
 * or xBull) and shows the Volunteer Night shortcut. 127.0.0.1 stays the origin:
 * on Windows with WSL2 the Windows browser reaches a loopback-bound Vite there.
 * idleCloses false (RIG_SIM_IDLE_CLOSES=0 in the launching shell) stops the
 * simulated ledger from closing empty ledgers on its own.
 * boundGifts (RIG_BOUND_GIFTS=1 at launch) lets new gifts to a wallet be made; without it the line is absent.
 * studioUsdc: the switches of this launch for Studio's USDC funding
 * (config.mjs studioUsdcSwitches). On Testnet only the funding itself and its
 * two numbers apply, and only without a real wallet and a public origin.
 * testnetEvents: the settings that a Testnet start with --events adds (keepsake-testnet.mjs); without it none is written.
 */
export function derivedSettings(mode, offset, secrets, { origin = null, realWallet = false, ledgerFile = null, idleCloses = true, boundGifts = false, verifiedNames = false, studioUsdc = NO_STUDIO_USDC, testnetEvents = null } = {}) {
  const ports = rigPorts(offset);
  const names = rigNames(mode, offset);
  const files = rigFiles(mode, offset);
  const sim = mode === 'sim';
  // On Stellar Testnet it is for this computer's own browser with the throwaway wallet, and for nobody else: the page
  // lets no other wallet approve it there (src/config/studioUsdcTestnet.ts), and a public origin lets other people in.
  const usdcFunding = studioUsdc.funding && (sim || (!origin && !realWallet));
  // The walkthrough runs on this machine with the throwaway wallet, or not at all.
  const usdcDemo = sim && usdcFunding && studioUsdc.demo && !origin && !realWallet;
  // Its USDC can be had without its prompt (npm run demo), also with a public origin: the coins are simulated.
  const usdcGrant = usdcDemo || (sim && usdcFunding && Boolean(studioUsdc.grant));
  const walletPrompt = sim && !realWallet && (studioUsdc.walletPrompt || usdcDemo);
  // How long a quote holds: the launch's own value, else 30 seconds, and 90 in the walkthrough and on Testnet, where a
  // person reads it while the network's fees and prices are read inside that time. Whatever sets it, a file is never
  // written with less than 10 seconds (config.mjs QUOTE_SECONDS).
  const quoteSeconds = studioUsdc.quoteSeconds ?? (usdcDemo || !sim ? '90' : '30');
  const toleranceBps = studioUsdc.toleranceBps ?? '50';
  if (usdcFunding && (!/^[1-9]\d{1,2}$/.test(quoteSeconds) || Number(quoteSeconds) < QUOTE_SECONDS.least || Number(quoteSeconds) > QUOTE_SECONDS.most)) {
    throw new Error('STUDIO_USDC_QUOTE_SECONDS must be a whole number from ' + QUOTE_SECONDS.least + ' to ' + QUOTE_SECONDS.most);
  }
  const web = origin ?? loopbackUrl(ports.web);
  const horizon = sim ? loopbackUrl(ports.sim) : TESTNET_HORIZON;
  // The simulator has no contract network. Sim names a closed loopback port, so the older routes and screens that
  // would call one fail on this machine; Testnet itself is never named in a sim settings file.
  const contracts = sim ? closedUrl(offset) : TESTNET_SOROBAN_RPC;
  const database = `postgresql://${names.dbUser}:${secrets.RIG_DB_PASSWORD}@127.0.0.1:${ports.db}/${names.database}?schema=public`;
  return {
    NODE_ENV: 'development',
    RIG_MODE: mode,
    ...(sim && process.env.TICKET_EVENTS === '1' ? { TICKET_EVENTS: '1', VITE_TICKET_EVENTS: 'true' } : {}),
    ...(mode === 'sim' && process.env.RIG_LOOPBACK_ONLY === '1' ? { RIG_LOOPBACK_ONLY: '1' } : {}),
    DATABASE_URL: database,
    DIRECT_URL: database,
    POOLING: 'false',
    PORT: String(ports.api),
    // The API and the payout worker listen on loopback only (every interface when unset). A phone let in with
    // RIG_PUBLIC_ORIGIN reaches the API through Vite's proxy on this machine, so that needs no other address.
    LISTEN_HOST: '127.0.0.1',
    APP_BASE_URL: web,
    APP_URL: web,
    API_URL: web,
    QR_BASE_URL: web,
    CLAIM_SHORT_DOMAIN: web,
    API_PROXY_TARGET: loopbackUrl(ports.api),
    // The browser talks only to the Vite origin, which proxies /api, /auth and /hooks: no CORS.
    VITE_API_BASE: web,
    VITE_API_URL: web,
    STELLAR_NETWORK: 'testnet',
    HORIZON_URL: horizon,
    NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
    SOROBAN_RPC_URL: contracts,
    VITE_HORIZON_URL: horizon,
    VITE_FRIENDBOT_URL: sim ? loopbackUrl(ports.sim, '/friendbot') : TESTNET_FRIENDBOT,
    VITE_NETWORK: 'testnet',
    VITE_NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
    VITE_SOROBAN_RPC_URL: contracts,
    // The keepsake NFT pilot; last word on the two Soroban URLs above.
    ...(sim && process.env.PASS_NFT === '1' ? passNftSettings(offset) : {}),
    // On Stellar Testnet: the event pages, and the keepsake with a finished setup. The shell's two names ask nothing there.
    ...(sim ? {} : testnetEvents ?? {}),
    VITE_DEV_WALLET: realWallet ? 'false' : 'true',
    // The demo shortcut and short gift expiries. Every rig mode sets it: the sim and Testnet journeys both
    // need a gift that expires within minutes, and so does the real-wallet run. A deployment leaves it off.
    VITE_DEMO_SHORTCUT: 'true',
    VITE_DEMO_MODE: 'false',
    VITE_ENABLE_PASSKEYS: 'false',
    ESCROW_CONTRACT_ID: 'unused',
    FUNDING_SECRET_KEY: 'unused',
    WEB_AUTH_HOME_DOMAIN: 'localhost',
    WEB_AUTH_DOMAIN: 'localhost',
    RESEND_BASE_URL: loopbackUrl(ports.mail),
    EMAIL_FROM: 'NovaGift Studio <studio@novagift.test>',
    OUTBOX_WORKER_PORT: String(ports.worker),
    SCHEDULER_PORT: String(ports.scheduler),
    REMINDER_INTERVAL_MS: '5000',
    MAIL_SINK_PORT: String(ports.mail),
    MAIL_SINK_DIR: files.mailDir,
    SIM_HORIZON_PORT: String(ports.sim),
    // Each copy's own Vite dependency cache (vite.config.ts), so two copies never share one.
    RIG_VITE_CACHE_DIR: files.viteCache,
    ...(sim ? { NOVAGIFT_TEST_CLOCK: '1', NOVAGIFT_CLOCK_FILE: files.clock } : {}),
    // Guests whose wallet holds a USDC trustline may take a gift as USDC (a path payment; XLM stays the
    // default and the fallback). Exactly "true" or "false", or the server refuses to boot. Whether a host may
    // fund from USDC changes nothing here; a simulated copy launched with RIG_USDC_PAYOUTS=0 pays in XLM only.
    USDC_PAYOUTS: sim && !studioUsdc.usdcPayouts ? 'false' : 'true',
    // Studio's USDC funding: a host may fund a project from USDC. Off unless this launch asked for it or offered it
    // (config.mjs studioUsdcSwitches). First a simulated copy, where it is converted on the simulated ledger:
    ...(sim
      ? {
          // Exactly "true" or "false".
          STUDIO_USDC_FUNDING: usdcFunding ? 'true' : 'false',
          // How long a quote holds (10 to 300 seconds; 90 in the walkthrough) and how far its price may move (0 to 10000 bps).
          ...(usdcFunding ? { STUDIO_USDC_QUOTE_SECONDS: quoteSeconds, STUDIO_USDC_TOLERANCE_BPS: toleranceBps } : {}),
          // Whether each account the simulated Friendbot creates also holds 250 simulated USDC (npm run demo and the
          // walkthrough; sim-horizon.mjs demoUsdcFromEnv).
          SIM_DEMO_USDC: usdcGrant ? '1' : '0',
          // The simulator's fixed USDC issuer, which the page pins.
          VITE_STUDIO_USDC_ISSUER: SIM_USDC_ISSUER,
          // The throwaway wallet's prompt: on only when the copy was launched with RIG_DEV_WALLET_PROMPT=1 or as
          // the walkthrough.
          VITE_DEV_WALLET_PROMPT: walletPrompt ? 'true' : 'false',
        }
      : {}),
    // Then Stellar Testnet: the same funding with its second switch, the server's and the page's. Without it a Testnet
    // file names none of these, and it never names what is the simulation's. USDC there is Circle's, pinned in the app.
    ...(!sim && usdcFunding
      ? {
          STUDIO_USDC_FUNDING: 'true',
          STUDIO_USDC_FUNDING_TESTNET: 'true',
          STUDIO_USDC_QUOTE_SECONDS: quoteSeconds,
          STUDIO_USDC_TOLERANCE_BPS: toleranceBps,
          VITE_STUDIO_USDC_TESTNET_ROUTE: 'true',
        }
      : {}),
    // Soroswap swaps run against the real Testnet Soroban RPC only; the simulator has no Soroban.
    ...(sim ? {} : { VITE_SOROSWAP_SWAP: 'true' }),
    // Sim: the API, worker and scheduler read the sim's own USDC issuer here at each start
    // (scripts/rig/with-sim-usdc.mjs). Testnet leaves USDC_ISSUER unset (Circle's Testnet issuer).
    ...(sim ? { SIM_ASSETS_URL: loopbackUrl(ports.sim, '/__sim/assets') } : {}),
    // The simulated ledger paired with this database (known once the database exists; see sim-ledger.mjs).
    ...(sim && ledgerFile ? { SIM_LEDGER_FILE: ledgerFile } : {}),
    // The simulator closes an empty ledger every 5 seconds, as a real network does; 0 turns that off
    // (scripts/rig/sim-horizon.mjs reads it). Written on every run from the launching shell's
    // RIG_SIM_IDLE_CLOSES, so the tmux windows get it too and an old 0 never outlives its run.
    ...(sim ? { RIG_SIM_IDLE_CLOSES: idleCloses ? '1' : '0' } : {}),
    // Only with a public origin do browsers on other devices arrive through Vite's proxy, which then
    // forwards their address (xfwd in vite.config.ts); trusting one hop gives each device its own
    // rate-limit bucket. Without it every local browser shares 127.0.0.1 and forged headers are ignored.
    ...(origin ? { RIG_PUBLIC_ORIGIN: origin, TRUST_PROXY: '1' } : {}),
    ...(origin || realWallet ? { VITE_PUBLIC_ORIGIN: web } : {}),
    ...(realWallet ? { RIG_REAL_WALLET: '1' } : {}),
    // Gifts to a wallet (feature 04) can be made only when the person starting the rig asked. Otherwise no line is
    // written, the server's own default (false) applies, and the file is what it was before the setting existed.
    ...(verifiedNames ? { VERIFIED_NAMES: 'true' } : {}),
    ...(boundGifts ? { BOUND_GIFTS: 'true' } : {}),
    MIN_XLM_ACTIVATION: '3',
    ENABLE_TEST_HARNESS: 'false',
    ENABLE_PASSKEYS: 'false',
    ENABLE_FAKE_MODE: 'false',
    DISABLE_TRANSACT: 'false',
    ADMIN_WALLETS: '',
    DOTENV_CONFIG_QUIET: 'true',
  };
}

/**
 * Settings that reach a rig process from its copy's settings file and from nowhere else. The launching
 * shell switches them with the RIG_ names (config.mjs studioUsdcSwitches); the same names in that
 * shell, or in the environment an old tmux server kept, decide nothing. That goes for which USDC it is, too: the
 * server processes of a simulated copy ask the simulator itself, at SIM_ASSETS_URL (with-sim-usdc.mjs), and on Testnet
 * USDC_ISSUER stays unset, which is Circle's.
 */
export const FILE_ONLY_SETTINGS = Object.freeze([
  'STUDIO_USDC_FUNDING', 'STUDIO_USDC_FUNDING_TESTNET', 'STUDIO_USDC_QUOTE_SECONDS', 'STUDIO_USDC_TOLERANCE_BPS', 'SIM_DEMO_USDC',
  'VITE_STUDIO_USDC_ISSUER', 'VITE_STUDIO_USDC_TESTNET_ROUTE', 'VITE_DEV_WALLET_PROMPT', 'USDC_ISSUER', 'SIM_ASSETS_URL',
]);

/**
 * Every setting of the event line and of the keepsake NFT pilot that the server, the page or the rig reads from the
 * environment: the two switches of the event line, its guest ceiling (ticketTraffic.ts) and its entry key
 * (credentials.ts), the loopback switch of a private simulation (server.ts, outbox.ts), and every name of the pilot,
 * its sweep and reconcile switches included. Like the file-only settings they reach a rig process from its copy's
 * settings (loadRigEnv) or not at all: the launching shell asks with TICKET_EVENTS=1, PASS_NFT=1 and
 * RIG_LOOPBACK_ONLY=1 when it writes the file of a simulated copy (derivedSettings), a Testnet copy is asked with the
 * option --events alone (keepsake-testnet.mjs), and beyond that neither the shell's
 * environment nor the one an old tmux server kept switches anything on, raises a limit, or stands in for a setting
 * the pilot left out. The rig writes no guest ceiling and no entry key, so its processes have none, and no reconcile
 * switch, which its processes are told is off (OFF_UNLESS_NAMED).
 */
export const EVENT_LINE_NAMES = /^((VITE_)?TICKET_EVENTS|TICKET_GUEST_VIEW_LIMIT|TICKET_ENTRY_KEY|RIG_LOOPBACK_ONLY|(VITE_)?PASS_NFT.*)$/;

/**
 * Funding from USDC, the event line and the keepsake, said to be off. The server and Vite also read a root .env and
 * leave alone only a name that is already set, also to nothing: one that is merely absent would let that file switch
 * the thing on in a copy whose launcher says it is off, in Testnet mode too. The empty issuer is Circle's on Testnet
 * (server/src/config/env.ts), and in a simulated copy with-sim-usdc.mjs puts the simulator's in its place. The event
 * line's and the keepsake's switches are on at exactly '1' for the server and 'true' for the pages, and off at every
 * other value as when they are absent. A copy that has them on names them in its settings file, which is laid over this.
 */
const OFF_UNLESS_NAMED = Object.freeze({
  STUDIO_USDC_FUNDING: 'false', STUDIO_USDC_FUNDING_TESTNET: 'false', VITE_STUDIO_USDC_TESTNET_ROUTE: 'false', USDC_ISSUER: '',
  TICKET_EVENTS: '0', VITE_TICKET_EVENTS: 'false', PASS_NFT: '0', VITE_PASS_NFT: 'false', PASS_NFT_RECONCILE: '0',
});

/**
 * The environment of one rig process: the launcher's own, without the file-only settings and without the
 * event line's and the pilot's names, with the copy's settings laid over it. What the file does not name,
 * its processes do not get, except that they are told when funding from USDC, the event line, the keepsake
 * or its reconcile switch is off (OFF_UNLESS_NAMED).
 */
export function rigChildEnv(parent, rig) {
  const env = { ...parent };
  for (const name of FILE_ONLY_SETTINGS) delete env[name];
  for (const name of Object.keys(env)) if (EVENT_LINE_NAMES.test(name)) delete env[name];
  return { ...env, ...OFF_UNLESS_NAMED, ...rig };
}

/**
 * Keeps every secret already in the file and generates only the missing ones. The pilot's own two are among them only
 * while the pilot is on, and only in a simulated copy. A name that is not generated here is not kept either.
 */
export function composeEnv(mode, offset, existing = {}, browser = {}) {
  const generators = mode === 'sim'
    ? { ...SECRET_GENERATORS, ...(isPilot(mode) ? PILOT_SECRETS : {}), ...SIM_ONLY_SECRETS }
    : SECRET_GENERATORS;
  const secrets = Object.fromEntries(
    Object.entries(generators).map(([name, generate]) => [name, existing[name] || generate()]),
  );
  return { ...derivedSettings(mode, offset, secrets, browser), ...secrets };
}

const quote = (value) => (/^[\w@%+=:,./-]*$/.test(value) ? value : `"${value}"`);

export function serializeEnv(mode, values) {
  const header = [
    `# NovaGift rig settings for ${mode} mode. Written by scripts/rig/up.mjs.`,
    '# Local development only. Never commit this file or paste its values anywhere.',
  ];
  return [...header, ...Object.entries(values).map(([k, v]) => `${k}=${quote(v)}`), ''].join('\n');
}

/**
 * Reads a settings file. A sim file written before sim lost its route to Testnet still names the old contract
 * network address; it is read as the closed port, so no process, check or refresh ever uses the old one.
 */
export function parseEnvFile(path) {
  const values = dotenv.parse(readFileSync(path));
  if (values.RIG_MODE !== 'sim') return values;
  const offset = Number(values.PORT) - rigPorts(0).api;
  for (const name of ['SOROBAN_RPC_URL', 'VITE_SOROBAN_RPC_URL']) {
    if (values[name] === TESTNET_SOROBAN_RPC) values[name] = closedUrl(offset);
  }
  return values;
}

/**
 * Creates the env file on first run or refreshes its derived settings.
 * Returns { values, created, changed } and never logs a value.
 * `path` is another file than this copy's own only in the tests.
 */
export function syncEnvFile(mode, offset, browser = {}, path = rigFiles(mode, offset).env) {
  const created = !existsSync(path);
  const existing = created ? {} : parseEnvFile(path);
  const values = composeEnv(mode, offset, existing, browser);
  if (isPilot(mode)) refuseOutsideAddresses(values);
  const content = serializeEnv(mode, values);
  const changed = created || readFileSync(path, 'utf8') !== content;
  if (changed) writePrivateFile(path, content);
  return { path, values, created, changed };
}

/**
 * The full environment a rig process receives (this copy's: RIG_PORT_OFFSET by
 * default). In testnet mode the distribution and web-auth keys come from the
 * disposable wallets file. For the keepsake NFT pilot the file is not trusted:
 * the pilot's settings are the generated ones whatever it says, and any other
 * address outside this machine is refused.
 * Whether the pilot is on is what the file says, which the launcher wrote for
 * this start. The environment of the process that reads it decides nothing:
 * inside tmux (run-in-env.mjs) that can be what an earlier start left in the
 * tmux server. Only a program of the pilot itself, started for it with
 * PASS_NFT=1 of its own, passes pilotAsked, and then has the pilot's settings
 * and its refusal whatever the file says.
 * `path` is another file than this copy's own only in the tests.
 */
export function loadRigEnv(mode, offset = portOffset(), path = rigFiles(mode, offset).env, { pilotAsked = false } = {}) {
  const files = rigFiles(mode, offset);
  if (!existsSync(path)) throw new Error(`${relative(ROOT, path)} does not exist yet. Run npm run demo first.`);
  const values = parseEnvFile(path);
  if (mode === 'sim' && (pilotAsked || values.PASS_NFT === '1')) {
    const settings = withPilotSettings(offset, values);
    refuseOutsideAddresses(settings);
    return settings;
  }
  if (mode !== 'testnet') return values;
  const wallets = readWalletsFile(files.wallets);
  for (const [name, role] of Object.entries(WALLET_SECRETS)) values[name] = wallets.wallets[role].secret;
  return values;
}
