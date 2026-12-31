// Save as NFT on Stellar Testnet for one start: npm run demo:testnet -- --events. The event pages come on, and with a
// finished keepsake setup of this checkout (scripts/pass-nft/judge-setup.mjs, one command, once) the app's server also
// mints on that setup's own collection. Everything that decides about it is in this file, so that the launcher, the
// process table, the doctor and the tmux helper only ask here. A start without --events asks nothing of it.
//
// Three things it keeps apart:
//   - the settings file gets public details only: the collection, the issuer's address, the limits, the relay's settings;
//   - the API's two keys are given to the API process alone (withIssuerKey), as the mail relay's key is given to the mail
//     process alone (mail-relay.mjs). The issuer's is read from the setup when the processes are started. The one that
//     signs the wallet challenge is made anew at that moment (readIssuerKey). Neither is in a file of the rig or printed,
//     and no sentence here repeats the words of an error that came from reading one;
//   - the server never speaks to Testnet itself. It speaks to a relay on this computer (nft-relay, judge-relay.mjs),
//     which passes a few kinds of calls, a bounded number of transactions and a bounded sum of fees. The relay is given
//     its own settings and none of the copy's other ones (RELAY_TAKES).
//
// Loading this file loads neither the Stellar library nor anything of scripts/pass-nft: rig:down has to work without
// installed packages, and a tree that holds scripts/rig alone must still start. What needs them is loaded by
// pilotReaders, and only for a Testnet start with --events or for the API process of such a copy.
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { NFT_SIM_BASE_PORT, ROOT, loopbackUrl, rigFiles } from './config.mjs';

/** What the relay calls itself in its health answer. judge-relay.mjs holds the same words (RELAY_KIND), and the test holds the two together. */
export const KEEPSAKE_RELAY_KIND = 'novapass-keepsake-testnet-relay';
/** The folder of the counts of what was sent, relative to the repo root. It holds no key. */
export const RECORD_FOLDER = '.rig/keepsake-testnet';
/** The command that makes a collection, or goes on with one that was begun. */
export const SETUP_COMMAND = 'npm run keepsake:testnet -- setup';
/** The folder of the setup's keys, as a sentence here names it. judge-setup.mjs has the same words, and the test holds the two together. */
export const KEYS_FOLDER = '.rig/keepsake-testnet-keys';
/** How a person comes to a new collection by hand. Both folders are renamed, because the setup stops when it finds only one of them. */
const NEW_COLLECTION = `rename ${RECORD_FOLDER} and ${KEYS_FOLDER}, then run ${SETUP_COMMAND}`;
/** The most keepsake transactions that a person can allow for one collection. */
export const MOST_MINTS = 20;

const RELAY_PROGRAM = 'scripts/pass-nft/judge-relay.mjs';
/**
 * What every Testnet start with --events writes, with the keepsake or without it. RIG_NO_RELOAD is here as it is for a
 * simulated copy with the keepsake (envfile.mjs passNftSettings): Vite must not reload a page in the middle of a walk by
 * clicks (vite.config.ts), and a rig started with --tmux takes its settings from the settings file only.
 */
const EVENT_PAGES = Object.freeze({ TICKET_EVENTS: '1', VITE_TICKET_EVENTS: 'true', RIG_NO_RELOAD: '1' });
/** The server's own upper bound for the setting (server/src/lib/tickets/nft/config.ts). */
const HIGHEST_MAX_FEE_STROOPS = 1_000_000_000;
/** What a start uses when its shell asks for nothing. The first mint of a collection cost 45,068,583 stroops when it was measured, a later one 166,905. */
const UNASKED = Object.freeze({
  approval: "a person's own run with throwaway keys (npm run demo:testnet -- --events)",
  maxFeeStroops: '65000000',
  mostMints: '5',
});

// ---------------------------------------------------------------- what the launching shell and the options say

/**
 * The three things that the launching shell can ask, each only for the start it is given to:
 *   KEEPSAKE_APPROVAL          the reference under which this copy uses Testnet, in one line;
 *   KEEPSAKE_MAX_FEE_STROOPS   the most that one keepsake transaction may cost;
 *   KEEPSAKE_MOST_MINTS        how many keepsake transactions may be sent on this collection, over all starts together.
 * Unset or empty means the value above. Anything out of form is refused by its name and without its value. The approval
 * takes no double quote and no backslash, because the settings file writes such a text between double quotes.
 */
export function readAsks(env = process.env) {
  const ask = (name, unasked, isRight, rule) => {
    const given = (env[name] ?? '').trim();
    if (given === '') return unasked;
    if (!isRight(given)) throw new Error(`${name} has to be ${rule}. Nothing was started.`);
    return given;
  };
  return {
    approval: ask('KEEPSAKE_APPROVAL', UNASKED.approval, (text) => text.length <= 200 && !/["\\\p{Cc}\p{Zl}\p{Zp}]/u.test(text),
      'one line of at most 200 characters, without a double quote or a backslash'),
    maxFeeStroops: ask('KEEPSAKE_MAX_FEE_STROOPS', UNASKED.maxFeeStroops, (text) => /^[1-9]\d{0,9}$/.test(text) && Number(text) <= HIGHEST_MAX_FEE_STROOPS,
      `a whole number of stroops from 1 to ${HIGHEST_MAX_FEE_STROOPS}`),
    mostMints: ask('KEEPSAKE_MOST_MINTS', UNASKED.mostMints, (text) => /^[1-9]\d?$/.test(text) && Number(text) <= MOST_MINTS,
      `a whole number from 1 to ${MOST_MINTS}`),
  };
}

/**
 * The keepsake on Testnet is for this computer's own browser, the throwaway wallet and the local mail inbox. Anything
 * else is refused before the start. So is a shell that names a proxy, because the Stellar library would send the
 * server's calls for the relay on 127.0.0.1 through it: the same names, and the same words for them, as the setup's own
 * stop (checkNoProxy in scripts/pass-nft/judge-setup.mjs). By name only, because an address can hold a password.
 */
export function refuseWithEvents({ origin = null, realWallet = false, realMail = false, env = process.env } = {}) {
  if (origin) throw new Error('--events does not work with RIG_PUBLIC_ORIGIN: a copy with the keepsake stays on this computer. Leave one of the two out. Nothing was started.');
  if (realWallet) throw new Error('--events does not work with --real-wallet: on Stellar Testnet the keepsake is for the throwaway test wallet only. Leave one of the two out. Nothing was started.');
  if (realMail) throw new Error('--events does not work with --real-mail: on Stellar Testnet the invitations of an event go to the local mail inbox only. Leave one of the two out. Nothing was started.');
  const proxies = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NODE_USE_ENV_PROXY'].filter((name) => [name, name.toLowerCase()].some((spelling) => (env[spelling] ?? '') !== ''));
  if (proxies.length) throw new Error(`This shell sets ${proxies.join(', ')}, and a proxy would stand between the app and its relay on this computer. Start it again without that. Nothing was started.`);
}

// ---------------------------------------------------------------- the relay as a process of the rig

/** The relay has the port of the stand-in ledger of a simulated copy: a copy runs in one mode, so it never needs both. */
export const relayPort = (offset) => NFT_SIM_BASE_PORT + offset;

/**
 * All that the relay's process is given of its copy's environment (processes.mjs envOf): its own six settings, and what a
 * program needs of the computer it runs on. It passes on transactions that are signed already, so it needs no key, no
 * password and no address of anything else of the copy. Nothing by which a shell changes how Node itself starts or whom it
 * trusts is among them (NODE_OPTIONS, NODE_EXTRA_CA_CERTS), nor a proxy.
 */
const RELAY_TAKES = Object.freeze([
  'KEEPSAKE_RELAY_PORT', 'KEEPSAKE_RELAY_SEND_RECORD', 'KEEPSAKE_RELAY_MOST_SENDS',
  'KEEPSAKE_RELAY_ISSUER', 'KEEPSAKE_RELAY_COLLECTION', 'KEEPSAKE_RELAY_MINTS_STROOPS',
  'PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ',
]);

/** Its row in the process table (processes.mjs). A program that is well but names another kind on that port is not the rig's. */
export const relayRow = (port) => ({
  name: 'nft-relay',
  marker: RELAY_PROGRAM,
  command: [process.execPath, RELAY_PROGRAM],
  takes: RELAY_TAKES,
  port,
  identity: { path: '/health', matches: ({ json }) => json?.ok === true && json?.kind === KEEPSAKE_RELAY_KIND },
});

/**
 * For the window inside tmux of a row with a list (run-in-env.mjs): takes everything that is not on the list out of `env`,
 * this process's own environment, which tmux gave it, and answers the settings on the list from the copy's settings file.
 * Without the keepsake that file has none of them, and the answer is empty. No other line of the file becomes a text here:
 * the others hold the copy's keys and passwords, so the bytes that were read are overwritten before this returns. The
 * settings of the list are numbers, addresses and a path, which serializeEnv (envfile.mjs) never puts in quotes.
 */
export function onlyListed({ takes }, path, env = process.env) {
  for (const name of Object.keys(env)) if (!takes.includes(name)) delete env[name];
  const bytes = readFileSync(path);
  const settings = {};
  for (let start = 0; start < bytes.length;) {
    const end = bytes.indexOf('\n', start) === -1 ? bytes.length : bytes.indexOf('\n', start);
    const line = bytes.subarray(start, end);
    const name = takes.find((one) => line.indexOf(`${one}=`) === 0);
    if (name) settings[name] = line.toString('utf8', name.length + 1);
    start = end + 1;
  }
  bytes.fill(0);
  return settings;
}

/**
 * Whether the last Testnet start at this offset ran the relay, for rig:reset, which refuses while one of the copy's processes
 * runs. The settings file of that start says so. It is read as text, as rig:down reads it, so no installed package is needed.
 */
export function relayWasOn(offset) {
  const { env } = rigFiles('testnet', offset);
  return existsSync(env) && /^PASS_NFT=1$/m.test(readFileSync(env, 'utf8'));
}

/**
 * The count of one collection's mints, relative to the repo root. The collection's address is in the name, so a new
 * setup begins a new count and an old one keeps its own. In small letters, because the relay takes no other file name;
 * the letters of an address are all capitals, so two addresses never share a name.
 * The setup makes it, empty, before the collection can exist (judge-setup.mjs), and the relay writes into it. No start
 * makes one: a count that began anew would give the whole allowance a second time.
 */
export const mintRecordOf = (collection) => `${RECORD_FOLDER}/mints-${collection.toLowerCase()}.json`;
const countOf = (records, collection) => join(records, basename(mintRecordOf(collection)));

/** Whether anything lies at that path, also a link that leads nowhere. */
const isThere = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

// ---------------------------------------------------------------- the one database that belongs to a collection

// A copy's database counts the keepsake numbers of a collection. Another database begins at 1, finds number 1 issued on
// Testnet, and the server then marks the collection out of step for good (server/src/lib/tickets/nft/mint.ts). The setup
// belongs to the checkout, but each RIG_PORT_OFFSET has a database of its own. So the first start on a collection leaves
// a note beside its count that says which offset that was.
const offsetNoteOf = (records, collection) => join(records, `offset-${collection.toLowerCase()}.json`);

/** The offset in the note, or null without one. Throws when the note cannot be read. */
function notedOffset(records, collection) {
  const note = offsetNoteOf(records, collection);
  if (!existsSync(note)) return null;
  const { offset } = JSON.parse(readFileSync(note, 'utf8'));
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('The note of the offset is not in its form');
  return offset;
}

/**
 * Claims the collection for the copy at this offset: for a start with the keepsake on that has passed its preflight, and
 * before it writes its settings or starts a process (launcher.mjs). Two copies can both have found no note a moment ago
 * (testnetEvents). So the note is made new or not at all, which the file system gives to one of them only, and then it is
 * read back: only the copy whose offset stands in it goes on. For the other one, and when the note cannot be written or
 * read, this throws, and nothing is started. At the later starts the note is there and says the same.
 */
export function noteOffset({ PASS_NFT_COLLECTION: collection }, offset, records = join(ROOT, RECORD_FOLDER)) {
  let home = null;
  try {
    writeFileSync(offsetNoteOf(records, collection), `${JSON.stringify({ offset })}\n`, { mode: 0o600, flag: 'wx', flush: true });
  } catch { /* It is there already, or it cannot be made. What can be read now decides. */ }
  try {
    home = notedOffset(records, collection);
  } catch { /* It is not in its form, for example because the other start has not finished writing it. */ }
  if (home === offset) return;
  throw new Error(home === null
    ? `The note that says which copy this checkout's keepsake collection belongs to cannot be written or read in ${RECORD_FOLDER}. Start again, or start without --events to run the rest. Nothing was started.`
    : `Another start took this checkout's keepsake collection just now: it belongs to the copy at RIG_PORT_OFFSET=${home}. Start again to read what can be done, or start without --events to run the rest. Nothing was started.`);
}

/**
 * What rig:reset adds before it wipes the Testnet database at this offset (reset.mjs): one line when keepsakes were sent
 * from it, else none. A count that cannot be read is taken for one that holds something, and one whose note is missing or
 * cannot be read for this copy's: a line too many is better than one too few. The reset leaves this folder as it is, so
 * the count and the note are still there at the next start.
 */
export function resetLines(offset, records = join(ROOT, RECORD_FOLDER)) {
  const collections = existsSync(records) ? readdirSync(records).map((name) => /^mints-([a-z0-9]+)\.json$/.exec(name)?.[1]).filter(Boolean) : [];
  const holdsAny = (collection) => {
    try {
      return JSON.parse(readFileSync(countOf(records, collection), 'utf8')).sent.length !== 0;
    } catch {
      return true;
    }
  };
  const isHere = (collection) => {
    try {
      return (notedOffset(records, collection) ?? offset) === offset;
    } catch {
      return true;
    }
  };
  return collections.some((collection) => holdsAny(collection) && isHere(collection))
    ? [`The database to be wiped also knows which keepsake numbers were issued on Stellar Testnet, so Save as NFT stays unavailable in this checkout afterwards, until there is a new collection: ${NEW_COLLECTION}.`]
    : [];
}

// ---------------------------------------------------------------- the settings

/**
 * The keepsake's settings for the copy's settings file, all of them public. This is the one place that makes them.
 * artwork: the picture's recorded hash as a simulated copy gets it, or nothing (envfile.mjs passNftArtwork); without it
 * the pages offer nothing. setup: readSetup's answer (testnet-settings.mjs), which names the ledger and the collection.
 * asks: readAsks's answer. budget: what may be spent (budgetFor). One keepsake may cost the ceiling that was asked or
 * what is left of the budget, whichever is less. The server holds the sum of what it signs against PASS_NFT_ROUND_LEFT_STROOPS,
 * and the relay the sum in the count against KEEPSAKE_RELAY_MINTS_STROOPS.
 * No setting of the stand-in ledger is among them, none that says "simulation" to the pages, and none of the copy's own
 * Soroban addresses. No key is either (readIssuerKey).
 */
export function keepsakeSettings({ offset, artwork, setup, asks: { approval, maxFeeStroops, mostMints }, budget: { mintsStroops, leftStroops } }) {
  const port = relayPort(offset);
  const ceiling = String(Math.min(Number(maxFeeStroops), leftStroops));
  return {
    PASS_NFT: '1',
    VITE_PASS_NFT: artwork.PASS_NFT_ARTWORK_SHA256 ? 'true' : 'false',
    PASS_NFT_SWEEP: '0',
    ...artwork,
    ...setup.serverSettings({ rpcUrl: loopbackUrl(port), approval, maxFeeStroops: ceiling }).shared,
    PASS_NFT_ROUND_LEFT_STROOPS: String(leftStroops),
    // What the relay reads as a program of its own (judge-relay.mjs relayProgramSettings).
    KEEPSAKE_RELAY_PORT: String(port),
    KEEPSAKE_RELAY_SEND_RECORD: mintRecordOf(setup.collection),
    KEEPSAKE_RELAY_MOST_SENDS: mostMints,
    KEEPSAKE_RELAY_ISSUER: setup.settings.issuer,
    KEEPSAKE_RELAY_COLLECTION: setup.collection,
    KEEPSAKE_RELAY_MINTS_STROOPS: String(mintsStroops),
  };
}

/** What a person is told of the ledger when the keepsake is on. used: how many transactions the count holds already. */
export function keepsakeLedgerLines(settings, used) {
  const most = Number(settings.KEEPSAKE_RELAY_MOST_SENDS);
  const more = used < MOST_MINTS ? `Start again with KEEPSAKE_MOST_MINTS=${used + 1} or more, up to ${MOST_MINTS}.` : `${MOST_MINTS} is the most for one collection.`;
  const left = Number(settings.PASS_NFT_ROUND_LEFT_STROOPS);
  return [
    "The keepsake's ledger is Stellar Testnet, a public test network. The app speaks to it through a relay on this computer (nft-relay).",
    `The collection's address there: ${settings.PASS_NFT_COLLECTION}`,
    'What is saved there is public, and it stays until Testnet is reset.',
    `Left of the setup's budget for keepsakes: ${left} stroops (${(left / 10_000_000).toFixed(7)} test XLM), with each one sent before counted at the most it could cost. One keepsake may cost at most ${settings.PASS_NFT_MAX_FEE_STROOPS} stroops.`,
    used < most
      ? `This copy may still send ${most - used} of ${most} keepsake transactions. KEEPSAKE_MOST_MINTS in the launching shell sets that number, 1 to ${MOST_MINTS} for all starts together.`
      : `This copy has sent all ${most} keepsake transactions that it may send, so a Save as NFT begun now would fail for good. ${more}`,
  ];
}

// ---------------------------------------------------------------- the decision for one start

/** The pilot's own readers. All three files load the Stellar library; none needs the loader for TypeScript, and loading them does nothing else. */
export async function pilotReaders() {
  const [{ cutShortSentence, placesOf }, { checkPrivateFolder, readSendRecord }, { issuerSettings, readSetup }] = await Promise.all([
    import('../../pass-nft/judge-setup.mjs'),
    import('../../pass-nft/judge-relay.mjs'),
    import('../../pass-nft/testnet-settings.mjs'),
  ]);
  return { placesOf, cutShortSentence, checkPrivateFolder, readSendRecord, issuerSettings, readSetup };
}

/** Why there is no setup to go by: the reader's own fixed reason (testnet-settings.mjs refuse), and for any other error one sentence without its words. */
function whyNoSetup(error) {
  const [, reason] = /^The rig's Testnet settings: (.+)\. Nothing is started$/.exec(error?.message ?? '') ?? [];
  if (reason === 'there is no state directory') return 'this checkout has no keepsake collection on Stellar Testnet yet';
  return reason ?? "this checkout's keepsake collection on Stellar Testnet cannot be read";
}

/**
 * What a start says when one of a finished setup's two records is missing. A folder that was only moved can be put back,
 * and then the count goes on where it was. The setup makes a new collection only where neither the keys nor the record of
 * an earlier setup are there (judge-setup.mjs), so both folders are renamed, the second one if it is there at all.
 */
const COUNT_MISSING = `The count of what was sent on this checkout's keepsake collection on Stellar Testnet is missing from ${RECORD_FOLDER}, so the limit on its keepsakes cannot be kept. ` +
  `If you moved that folder, put it back as it was. Otherwise make a new collection: rename ${KEYS_FOLDER}, and ${RECORD_FOLDER} if it is there, then run ${SETUP_COMMAND}. ` +
  'Start without --events to run the rest. Nothing was started.';

/**
 * What the count of a finished setup's collection holds: { used, bidsStroops }, the number of transactions and the sum of
 * the most that each of them could cost. Null when one of the setup's two records is missing or is not that of this setup
 * (readSetup's isAllSent): nobody knows then what was sent, and a new count would begin at 0 again.
 *
 * A finished setup has both, so that a missing one can only mean that it was removed. The setup writes each of its three
 * transactions into its own record before it leaves, and it makes the collection's count, empty, before the transaction
 * that creates the collection can leave (judge-setup.mjs). Neither is ever made again, by the setup or by a start.
 * No setup of this kind had been made on any machine when this was written, so there is no older folder to allow for.
 * It is no lock against the person whose files these are: a count that somebody writes by hand is believed.
 *
 * It makes nothing. Throws when the folder is a link or open to others, and when a record in it is out of form.
 */
function countedMints({ records, sendRecord }, setup, { checkPrivateFolder, readSendRecord }) {
  if (!checkPrivateFolder(records, 'The folder of the send records')) return null;
  const count = countOf(records, setup.collection);
  if (!isThere(count) || !isThere(sendRecord) || !setup.isAllSent(readSendRecord(sendRecord))) return null;
  const { sends, sent } = readSendRecord(count);
  if (!sent.every(({ bidStroops }) => Number.isSafeInteger(bidStroops) && bidStroops >= 0)) throw new Error('The count does not say what each transaction could cost');
  return { used: sends, bidsStroops: sent.reduce((sum, { bidStroops }) => sum + bidStroops, 0) };
}

/**
 * What may be spent on keepsakes, in stroops: `mintsStroops` in all, which is the setup's budget less what the setup
 * itself is counted with (readSetup: what each of its transactions was charged where that is known, otherwise the most it
 * could cost), and `leftStroops` of that after the keepsakes in the count, each at the most it could cost. The issuer's
 * balance on the ledger is not asked: it does not show the first transaction, and anybody can pay into it.
 */
export function budgetFor({ budgetStroops, countedStroops }, bidsStroops) {
  const mintsStroops = budgetStroops - countedStroops;
  return { mintsStroops, leftStroops: mintsStroops - bidsStroops };
}

/**
 * What a Testnet start with --events runs, decided before anything is started. Answers { on, settings, key, lines }:
 *   on        whether the keepsake is on, and with it the relay as one more process;
 *   settings  what goes into the settings file: the event pages always, and the keepsake's settings when it is on;
 *   key       the API's two keys as the settings that hold them, for withIssuerKey, or null;
 *   lines     what the person is told. Without a finished setup that is one line with the reason and the way out, and
 *             everything else starts as ever.
 * It throws, and nothing is started, when an option or a proxy does not go together with --events, when the shell asks
 * for something out of form, and when there is a finished setup whose count is missing although it has to be there or
 * whose issuer's key cannot be read. `load` is another one than the pilot's readers only in the test.
 */
export async function testnetEvents({ offset, artwork = {}, env = process.env, origin = null, realWallet = false, realMail = false }, load = pilotReaders) {
  refuseWithEvents({ origin, realWallet, realMail, env });
  const asks = readAsks(env);
  const off = (why, wayOut) => ({
    on: false, settings: { ...EVENT_PAGES }, key: null,
    lines: [`Save as NFT is not offered in this start: ${why}. ${wayOut} The event pages are on.`],
  });

  let readers;
  try {
    readers = await load();
  } catch {
    return off("the keepsake's programs (scripts/pass-nft) cannot be loaded", 'They are part of a whole checkout with its packages installed.');
  }
  let places;
  let setup;
  try {
    places = readers.placesOf();
    setup = readers.readSetup(places.state);
  } catch (error) {
    // From one point the setup itself cannot go on, so "run it again" would lead round in a circle. Its own sentence names
    // the way out, and only when nothing can have been sent (judge-setup.mjs cutShortSentence).
    const cutShort = places ? readers.cutShortSentence(places) : null;
    if (cutShort) return off("the setup of this checkout's keepsake collection was not finished", `${cutShort} Then start again.`);
    return off(whyNoSetup(error), `Run ${SETUP_COMMAND} to make a collection of your own on Stellar Testnet or to finish it, and start again.`);
  }
  let counted;
  let home;
  try {
    counted = countedMints(places, setup, readers);
    home = notedOffset(places.records, setup.collection) ?? offset;
  } catch {
    // Nothing can be sent in such a start, and none gets a second allowance out of it: without the file it refuses.
    return off("the records of this checkout's keepsakes cannot be read", `Look at ${RECORD_FOLDER} in this checkout.`);
  }
  if (counted === null) throw new Error(COUNT_MISSING);
  const { used, bidsStroops } = counted;
  if (home !== offset) {
    // The note is left before the processes start, so a start that failed after it has one too. While nothing was sent, no
    // database knows a number, and a new collection would cost three transactions for nothing: the line names the note.
    const note = `${RECORD_FOLDER}/${basename(offsetNoteOf(places.records, setup.collection))}`;
    return off(`this checkout's keepsake collection belongs to its copy at RIG_PORT_OFFSET=${home}, whose database knows which numbers were issued`,
      used === 0
        ? `No keepsake was sent on it yet, so there are two ways: start that copy, or see that it is stopped, rename ${note} and start this one again.`
        : `Start that copy, or make a new collection: ${NEW_COLLECTION}.`);
  }
  const budget = budgetFor(setup, bidsStroops);
  // Asked this way round, so that anything that is no number counts as nothing left.
  if (!(budget.leftStroops >= 1)) {
    return off("nothing is left of the budget of this checkout's keepsake collection, so nothing more may be spent on it", `To go on, make a new collection: ${NEW_COLLECTION}.`);
  }
  const settings = { ...EVENT_PAGES, ...keepsakeSettings({ offset, artwork, setup, asks, budget }) };
  let key;
  try {
    key = await readIssuerKey(settings, async () => readers, env);
  } catch (error) {
    if (error.code === 'keys_debug_output') throw error;
    throw new Error(`${error.message} Nothing was started.`);
  }
  return { on: true, settings, key, lines: keepsakeLedgerLines(settings, used) };
}

// ---------------------------------------------------------------- the two keys, for the API process alone

/**
 * The two keys of a copy with these settings, as the two settings that hold them. Null when the keepsake is off or its
 * ledger is the stand-in: then nothing is loaded and no file is opened.
 *   - The issuer's key, from the setup's folder. The setup has to be the one that the settings name, because a key of
 *     another collection could sign nothing here. Whatever goes wrong is one fixed sentence.
 *   - The key that signs the wallet challenge, made here and now. It is written nowhere: it is in this process and in the
 *     API's, and it ends with them. A guest who is approving a save while the app is started again asks for a new
 *     challenge, which would have expired after five minutes anyway (server/src/lib/tickets/nft/challenge.ts).
 * The launcher asks once for its child processes; inside tmux the API's own window asks (run-in-env.mjs).
 * Whoever asks is about to start the API with both. So first it is asked of the asking process itself whether Node prints
 * what a started program is given (processes.mjs childDebugProblem). If so, this throws with that code, and neither key is
 * read or made. The tmux server can be older than the launching shell, so its windows cannot go by what the launcher saw.
 */
export async function readIssuerKey(settings, load = pilotReaders, env = process.env) {
  if (settings.PASS_NFT !== '1' || settings.PASS_NFT_LEDGER !== 'testnet') return null;
  // Loaded only now, because processes.mjs loads this file.
  const { childDebugProblem } = await import('./processes.mjs');
  const problem = childDebugProblem(env);
  if (problem) throw Object.assign(new Error(problem.sentence), { code: problem.code });
  try {
    const { placesOf, readSetup, issuerSettings } = await load();
    const { state } = placesOf();
    const setup = readSetup(state);
    if (setup.collection !== settings.PASS_NFT_COLLECTION) throw new Error('another collection');
    const { Keypair } = await import('@stellar/stellar-sdk');
    return { ...issuerSettings(setup, state), PASS_NFT_CHALLENGE_SECRET: Keypair.random().secret() };
  } catch {
    throw new Error("The key that signs the keepsakes of this checkout's collection on Stellar Testnet cannot be read. Start without --events to run the rest.");
  }
}

/** Gives both keys (readIssuerKey's answer) to the API's row only: a row's extraEnv is added to that one process (processes.mjs envOf). Without them the rows are as they were. */
export function withIssuerKey(rows, key) {
  return key ? rows.map((row) => (row.name === 'api' ? { ...row, extraEnv: { ...row.extraEnv, ...key } } : row)) : rows;
}
