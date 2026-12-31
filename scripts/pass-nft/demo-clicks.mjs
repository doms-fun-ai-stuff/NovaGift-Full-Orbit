#!/usr/bin/env node
// The way to the keepsake as a person goes it: clicks and typed fields on the screens, and nothing else. It runs against a
// demo that is already up, and starts and stops nothing of it. There are two such demos, and the same steps for both:
//   npm run demo -- --events                                  the simulation, in one terminal, left running
//   node --import tsx scripts/pass-nft/demo-clicks.mjs        in another, with the same RIG_PORT_OFFSET if the demo has one
//
//   npm run demo:testnet -- --events                          Stellar Testnet, in the same way
//   node --import tsx scripts/pass-nft/demo-clicks.mjs --ledger testnet
//
// On Testnet the app's server makes a real keepsake on a public test network when Maya saves, once in each run, and nobody
// can delete it. When a step fails there, do NOT start this again before you have looked: a save that was pressed may have
// been sent. Everything in which the two differ is in LEDGERS below.
//     --origin <address>   the web app            (else APP_BASE_URL of the rig's settings file, .rig/<mode>[-offset].env)
//     --mail <address>     the demo's mail inbox  (else RESEND_BASE_URL of the same file)
//     --out <folder>       a new folder           (else test-results/pass-nft/demo-clicks/<UTC time>/)
// `--import tsx` is for the project's recorder, which is TypeScript. The helpers in support.mjs and door.mjs are for the
// pilot's own rig in its sandbox and refuse to load for any other, so none of them is used here.
//
// Two browser windows, two people. The host creates "After Hours" with the Midnight Vinyl design, invites Maya, offers
// her "Save as NFT" and checks her in at the door. Maya opens her email, accepts, opens her keepsake and saves it. On
// Testnet she then loads her page again and has to find the same keepsake there. This script sends no request of its own
// and reads no database: what the pages ask the server for is their own doing. What it puts into the pages is the recorder's
// style, three rules for Maya's window (MAYA_STYLE), the browser's word that it is online (tellOnline) and a watcher that
// only reads (watchPage), and no data. What is not a click or a typed field is listed in NOT_A_CLICK below, and in
// outcome.json.
//
// Where the browser may go. Chromium runs in a network of its own (gate-bridge.mjs, with bubblewrap): its whole process
// tree has no network device but a loopback one that nothing of this computer listens on. The one way out leads to the
// loopback gate in this process (loopback-gate.mjs), which passes the demo's ports on this computer and refuses everything
// else, redirects and WebSockets included. Without such a network no window is opened, so the journey runs on Linux with
// bubblewrap only. A pass means that the gate refused nothing. On Testnet the browser reaches nothing outside this computer
// either, but there the pages ask for three names by themselves (OUTSIDE_NAMES). The gate refuses and counts them, and only
// what it refused beside them keeps the run from passing. All this is a wall for the network and none for files: the
// browser could open what the user who started it can. With loopback as its only device Chromium calls itself offline, and
// the door's page and the pass then neither scan nor look again, though each of their requests is answered. So every page
// is told that the browser is online (tellOnline), and the journey asks each person's first page whether it says so.
//
// What is kept: what the project's recorder writes (tests/rig/support/capture.ts), and nothing beside it. That is a
// picture of each step, one video for each person, index.json, index.html and outcome.json, with the name of the ledger on
// every page. The recorder looks through a page before it keeps a picture of it, and gives up a person's whole recording
// when it finds what nobody may read. outcome.json holds the names of the steps, sentences of this file, the gate's counts,
// the length of each video and how many pictures of it were decoded, the browser's network devices and the three public
// facts of the save, each only in the form it must have. No notice of a page is copied, and nothing that Playwright says of
// an error is printed or kept. Email addresses are not hidden: Maya's made-up one can be read in the pictures, and in the
// video so can each address that the demo's mail inbox lists.
//   node tests/rig/support/capture-folder.mjs <folder>        checks a finished folder again
//
// What nobody may see of Maya: the private link of her invitation, her session and the code of her ticket. This script
// reads them from what her pages get, keeps them in memory only, and hands them to the recorder for its last search. Each
// picture of her, that of a failed step too, and the keeping of her video at the end come after a look through her page as
// it is at that moment (privatePartShows). When one of them can be read there, or the look itself fails, her window is
// closed, and for that the recorder gives up everything it has of her.
//
// What is shown to others are the pictures and nothing else, and that is safe because each was checked when it was taken. The
// videos are private evidence: they may hold private codes, and are not shown. A run that keeps one says so itself, in
// outcome.json and in its last line (FILMS_PRIVATE). The watch described next is an extra net, and no showing rests on it.
//
// Between the pictures both windows are watched, the host's as well as hers (watchPage inside the pages, Watch in this
// process). Each document makes the same look by itself before every frame that it paints, from its first one to its last,
// and again when a script changes it while a frame is being made. It hands over what could be read whenever that differs
// from the frame before. This process holds all of it against all of her codes, in memory only, after each step and before
// a window is closed: so a code that stood there for one frame is found, and one that stood there before this script had
// learned it. Then, and when a page was not watched or does not answer, that window is closed and its person's recording is
// given up. Both are asked once more when the window is closed. What comes out only then keeps the run from passing.
//
// This is what "continuous" means here: every frame that a page's own scripts could have painted is looked at, in the page.
// It does not mean that the videos are looked through. Their frames are still read for codes by nobody, not here and not by
// the recorder, which looks for QR pictures in the still pictures only. The watch reads texts, fields and links, and knows a
// picture of a code by its description. It does not see words that are drawn as a picture, or that a style alone brings.
// What a page hands over in the very moment in which another document takes its place can be lost with it.
//
// Before a run may pass, each video is played to its end in a window of the same browser that nobody films (playFilms). A
// video that is broken, or that does not last until the last step had ended, does not pass. It is played, and not looked
// through.
//
// What a pass does not show is listed for each ledger below (notShown). It stands in outcome.json and below the pictures it
// is about: each caption says first what the picture shows and then what is not in it (captioned). On Testnet too the
// journey sees what the pages say and nothing behind them. It asks no ledger anything, and outcome.json says so under
// whatTheLedgerSays.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { formatInTimeZone } from 'date-fns-tz';
import { OUTCOME, PAGE, captureFolderProblem, dropUnfinished } from '../../tests/rig/support/capture-folder.mjs';
import { answerPrivacyNotice } from '../rehearsal/lib/privacy-notice.mjs';
import { ROOT, portOffset, rigFiles } from '../rig/lib/config.mjs';
import { addressesOf, loadRigEnv, parseEnvFile } from '../rig/lib/envfile.mjs';
import { BRIDGE_SERVER, devicesReported, makePrivateFolder, namespacePossible, networkNamespace, readReport, writeWrapper } from './gate-bridge.mjs';
import { GATE_BROWSER_ARGS, GATE_PROXY_BYPASS, startLoopbackGate } from './loopback-gate.mjs';

const EVENT = 'After Hours';
const VENUE = 'The Listening Room, Toronto';
const GUEST = 'Maya Chen';
const ZONE = 'America/Toronto';
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

/** The first page of a demo that has just started is slow: Vite prepares the code when it is first asked for. */
const FIRST_PAGE_MS = 120_000;
/** How long a page may take to answer whether it shows what nobody may see. Without an answer it counts as one that does. */
const LOOK_MS = 6_000;
/** How long the answers with Maya's codes may take to be read to their end, once her page shows what they brought. */
const CODES_READ_MS = 10_000;

/** What Playwright writes: its ffmpeg makes VP9 in a WebM file, 25 pictures for each second (videoRecorder.ts, version 1.66). */
const FILM_KIND = 'video/webm; codecs="vp9"';
/** How many times faster than it was filmed a video is played, so that the check does not take as long as the walk did. */
const FILM_SPEED = 8;
/**
 * What a video may take to come to its end, beyond the time that its window was open. So a computer that cannot decode as
 * fast as FILM_SPEED still has the time to play it at the speed it was filmed in, and this long to begin.
 */
const FILM_EXTRA_MS = 30_000;
/**
 * How much shorter a video may be than the time from the opening of its window to the end of the last step. Measured on a whole
 * walk on the simulation: the videos began 0.2 s after the journey, its last picture was taken 27.4 s after that, and they
 * lasted 28.64 s and 28.96 s, because Playwright adds about a second of the last picture when it stops. So a whole video has more
 * than a second of room beside this. A walk on Testnet lasts longer, and this stays the same: Playwright writes each picture with
 * its time, so a video falls no further behind while a page waits.
 */
const FILM_SHORT_MS = 500;
/**
 * The least number of decoded pictures: one second's worth. A whole walk has thousands when a window that stands still is
 * filmed 25 times a second, and hundreds when only its changes are. Fewer than this is one still picture and no walk.
 */
const FILM_PICTURES = 25;
/** How many bytes of a video are handed to the browser at once. In pieces, because one message to it has a limit. */
const FILM_PIECE = 3 * 2 ** 20;

/** How the sheet's sentence begins when the save did not go through. */
const NOT_SAVED_WORDS = [
  'We could not save it as an NFT',
  'Saving is paused',
  'This test network was reset',
  'Nothing was saved',
  'This keepsake already has a request',
];
const NOT_SAVED = new RegExp(`^(${NOT_SAVED_WORDS.join('|')})`);
/** The notices that this journey knows, by how they begin. The last two refuse an offer (server/src/routes/ticketNft.ts). */
const NOTICES = [
  ...NOT_SAVED_WORDS,
  'Saving your keepsake.', // it is still on its way
  'Save as NFT is not available right now.', // among other things when the server cannot reach its ledger
  'Save as NFT is already switched on for another event or guest.',
  'Save as NFT can be offered once this guest has accepted the invitation.',
];

/** What stands between the two parts of every caption. */
export const NOT_IN_THE_PICTURE = ' · Not in the picture: ';
/**
 * The words below a picture, in two parts. First what the picture shows, and there words in quotation marks are the page's
 * own (demo-clicks.test.mjs looks for them in the app's sources). Then what nobody can see in it: what the journey did, or
 * knows, or did not check.
 */
const captioned = (shown, notInIt) => `${shown}${NOT_IN_THE_PICTURE}${notInIt}.`;

/**
 * The steps in their order: the name, and the words below the picture. In this order because Maya's page asks once, when
 * "View keepsake" opens, whether it can be saved. By then she must have been offered it and been checked in. Testnet has
 * the same ones, some with other words, and one more at the end (TESTNET_STEPS).
 */
export const STEPS = Object.freeze([
  {
    name: 'event-created',
    caption: captioned(
      'The page of the event After Hours says "Event created"',
      'the host chose the design Midnight Vinyl in the form before this page',
    ),
  },
  {
    name: 'guest-invited',
    caption: captioned(
      'On the guest list Maya Chen is "Invited", with "Email sent"',
      'the email went to the demo\'s own mail inbox on this computer, to an address made up for this run',
    ),
  },
  {
    name: 'invitation-email',
    caption: captioned(
      'An email says "You are invited", names After Hours and greets Maya Chen',
      'her private link, which is hidden on purpose. She opened the email in the demo\'s own mail inbox',
    ),
  },
  {
    name: 'invitation-accepted',
    caption: captioned(
      'A pass for After Hours, with the button "Show ticket"',
      'Maya accepted the invitation on the page before this one. The pass is hers',
    ),
  },
  {
    name: 'keepsake-offered',
    caption: captioned(
      'The guest list says "This page offered Save as NFT to Maya Chen." and "On this copy it is a simulation: no blockchain is used."',
      'the host pressed "Offer Save as NFT" for her',
    ),
  },
  {
    // ADMIT stays for two seconds, and the recorder takes its picture after about one.
    name: 'admitted-at-the-door',
    caption: captioned(
      'For Maya Chen the door\'s page says "ADMIT" and "Let this guest in."',
      'the staff found her by her name. No code was scanned',
    ),
  },
  {
    name: 'checked-in-on-the-guest-list',
    caption: captioned(
      'On the guest list Maya Chen is "Confirmed" and "Checked in", with the time',
      'the staff checked her in by her name. No code was scanned',
    ),
  },
  {
    name: 'keepsake-opened',
    caption: captioned(
      'The sheet "Your keepsake" has the button "Save as NFT" and says "Optional. A simulation: no blockchain is used here."',
      'Maya opened it with "View keepsake", after the host\'s offer and her check-in',
    ),
  },
  {
    name: 'wallet-to-confirm',
    caption: captioned(
      'The sheet says "Simulation. No blockchain transaction is made.", "This keepsake will be sent to" a wallet marked "Test wallet", ' +
        'and "This cannot be changed later."',
      'Maya ticked the box of the consent and pressed "Choose wallet". No person signs with a wallet of their own here',
    ),
  },
  {
    name: 'keepsake-saved',
    caption: captioned(
      'Below the edition number, the simulated collection and the simulated transaction the page says ' +
        '"Simulated ledger. This transaction is not on any blockchain."',
      'Maya pressed "Save to this wallet". The ledger is a stand-in on this computer. ' +
        'The owner is what the page says and was not checked independently',
    ),
  },
  {
    name: 'offer-withdrawn',
    caption: captioned(
      'The guest list says "Save as NFT is not offered to anyone in this event now."',
      'the host pressed "Withdraw Save as NFT for this event", so that the next run on this demo can make an offer',
    ),
  },
]);

/** Before the save no page names its ledger. The recorder's strip does, on every page, and that is not the page's word. */
const NOT_NAMED_YET = 'Only the recorder\'s strip at the top names Stellar Testnet, not the page itself';
const TESTNET_CAPTIONS = {
  'keepsake-offered': captioned(
    'The guest list says "This page offered Save as NFT to Maya Chen."',
    `the host pressed "Offer Save as NFT" for her. ${NOT_NAMED_YET}`,
  ),
  'keepsake-opened': captioned(
    'The sheet "Your keepsake" has the button "Save as NFT" and says "Optional. A public collectible in your own wallet."',
    `Maya opened it with "View keepsake", after the host's offer and her check-in. ${NOT_NAMED_YET}`,
  ),
  'wallet-to-confirm': captioned(
    'The sheet says "This keepsake will be sent to" a wallet marked "Test wallet", and "This cannot be changed later."',
    'Maya agreed that it is public, permanent and optional, and pressed "Choose wallet". ' +
      `No person signs with a wallet of their own here. ${NOT_NAMED_YET}`,
  ),
  'keepsake-saved': captioned(
    'The page says "Ledger: Stellar Testnet" and that the edition "was issued to your wallet and was there when we checked.", ' +
      'and names its collection and its transaction',
    'Maya pressed "Save to this wallet". What the page says, the owner included, was not checked independently here',
  ),
};
const TESTNET_STEPS = Object.freeze([
  ...STEPS.map(({ name, caption }) => ({ name, caption: TESTNET_CAPTIONS[name] ?? caption })),
  {
    name: 'same-keepsake-after-reload',
    caption: captioned(
      'The page says "Ledger: Stellar Testnet" and names the edition, its collection and its transaction, as in picture 10',
      'Maya loaded her page again and pressed "View NFT status". The journey found the same three facts as before, ' +
        'and nothing with which to save a second time',
    ),
  },
]);
export const STOPPED = captioned('The page as it was when the journey stopped at this step', 'why it stopped, which outcome.json says');

/**
 * The two windows: the film of each as the recorder names it, and what is said when the window is given up. `showed`: at some
 * moment something of Maya's could be read there. `unwatched`: nobody can say what one of its pages showed. `showedLate` and
 * `unwatchedLate`: the same, noticed only when the window had been closed and the recorder had kept its film. `notClosed`: the
 * closing itself went wrong.
 */
export const WINDOWS = Object.freeze({
  host: {
    film: 'host.webm',
    showed:
      'the host\'s window showed Maya\'s private link or one of her codes, if only for a moment, ' +
      'so it was closed and nothing recorded of the host is kept',
    showedLate:
      'the host\'s window showed Maya\'s private link or one of her codes while it was being closed, ' +
      'so its video may show that: show this folder to nobody',
    unwatched:
      'a page in the host\'s window was shown without being watched, or did not answer, ' +
      'so the window was closed and nothing recorded of the host is kept',
    unwatchedLate:
      'a page in the host\'s window was shown without being watched while the window was being closed, ' +
      'so its video may show what nobody looked for: show this folder to nobody',
    notClosed: 'the host\'s window could not be closed in its order, so its recording is no whole one',
  },
  maya: {
    film: 'guest.webm',
    showed:
      'Maya\'s window showed her private link or one of her codes, if only for a moment, ' +
      'so it was closed and nothing recorded of her is kept',
    showedLate:
      'Maya\'s window showed her private link or one of her codes while it was being closed, ' +
      'so its video may show that: show this folder to nobody',
    unwatched:
      'a page in Maya\'s window was shown without being watched, or did not answer, ' +
      'so the window was closed and nothing recorded of her is kept',
    unwatchedLate:
      'a page in Maya\'s window was shown without being watched while the window was being closed, ' +
      'so its video may show what nobody looked for: show this folder to nobody',
    notClosed: 'Maya\'s window could not be closed in its order, so its recording is no whole one',
  },
});
const FILMS = Object.values(WINDOWS).map(({ film }) => film);
/** What a run that keeps a film says of it, in its record and in its last line, passed or failed. */
const FILMS_PRIVATE = 'The films are private evidence and may hold private codes: do not show them.';
const keepsFilm = (folder) => FILMS.some((file) => existsSync(join(folder, file)));
/** What the record says of the films beside their length. */
const PLAYED_ONLY =
  'When both windows were closed, this browser played each video to its end. Nobody looked through their pictures for what nobody may see.';
const NO_PLAYER = 'this browser cannot play the videos that Playwright writes (WebM with VP9) at all, so none of them was played to its end';

const NOT_A_CLICK = [
  'The host types the address of Studio into the address bar, once.',
  'Maya types the address of the demo\'s mail inbox into the address bar, once. No page of the app leads there.',
  'Nobody signs in by hand: the demo\'s development wallet signs the host in when the page opens.',
  'Maya is not asked which wallet: "Choose wallet" takes the development wallet that her browser makes by itself.',
  'The host\'s browser has Chromium\'s test picture in place of a webcam. No code is scanned; Maya is found by name.',
  'Every page is told that the browser is online. In its network of loopback alone Chromium says that it is offline, and the door would not scan.',
];
const RELOADED = 'Maya loads her page again, once, at the end.';
const REOPENED = 'After the journey had stopped, the host opened the event\'s address again to withdraw the offer.';

const NO_CODE_SCANNED = 'No code was scanned at the door. The staff found Maya by her name.';
const NO_WALLET_OF_THEIR_OWN = 'No person signed with a wallet of their own. The demo\'s development wallets signed by themselves.';
/** What a pass does not show, for whoever reads the record. The captions of STEPS say the same below the pictures. */
export const NOT_SHOWN = Object.freeze([
  'The owner of the keepsake, its edition and its transaction are what the page says. Nobody checked them independently.',
  NO_CODE_SCANNED,
  NO_WALLET_OF_THEIR_OWN,
  'The ledger is a stand-in on this computer. No blockchain knows this keepsake.',
]);
const TESTNET_NOT_SHOWN = Object.freeze([
  'The owner of the keepsake, its edition, its collection and its transaction are what the page says. Nobody checked them independently in ' +
    'this run. The command `npm run keepsake:testnet -- verify <number>` reads the keepsake back from the ledger.',
  'The journey sees the pages and nothing behind them. It does not know what the app\'s server sent to Stellar Testnet, how often, or at what cost.',
  NO_CODE_SCANNED,
  NO_WALLET_OF_THEIR_OWN,
]);

/**
 * The names outside this computer that the pages ask for by themselves on Testnet: the faucet for each throwaway wallet
 * (src/lib/wallet/devWallet.ts), Horizon for its account, and the contract network for its tokens (UnifiedHeaderPill.tsx).
 * The browser is let through to none of them. The gate counts them by name and every other name in one count.
 */
export const OUTSIDE_NAMES = Object.freeze(['friendbot.stellar.org', 'horizon-testnet.stellar.org', 'soroban-testnet.stellar.org']);
const LET_THROUGH_TO_NONE =
  'The browser was let through to none of these three names, which the pages ask for by themselves, ' +
  'so the pages\' own throwaway wallets were never funded.';
/** What the record says beside the number of requests to save. */
const REQUESTS_TO_SAVE = 'This is how often Maya\'s pages asked the app\'s server to save. What the server did with it is not known here.';

const EDITION = { label: 'Edition number', form: /^[1-9][0-9]{0,9}$/, field: 'text' };
/** A transaction's hash. It is kept as "hash", because the recorder takes 64 hex characters in any other field for a raw key. */
const HASH = { form: /^[0-9a-f]{64}$/, field: 'hash' };
/** The public website that the page's own links lead to (EXPLORER in SaveAsNft.tsx). Nobody opens one of them here. */
const EXPLORER = 'https://stellar.expert/explorer/testnet/';
/** The words with which a page speaks of a stand-in ledger or of a network of this computer. */
const NOT_THE_TEST_NETWORK = /simulat|no blockchain|not on any blockchain|local test network/i;

/**
 * Everything in which the journey differs between the simulation on this computer and Stellar Testnet, in one place, as
 * tests/rig/support/judge-variant.ts does it for the judge's journey. What is not named here is the same on both, the order
 * of the clicks included.
 *
 * About the run:
 *   name, markOf    the recorder's name for the ledger, and its words for it on every page, from judge-variant.ts
 *   title           what the recording is called
 *   start, command  how the demo and how this journey are started
 *   settings        reads the settings of the running copy
 *   steps           the steps with the words below their pictures
 *   waits           at most, in milliseconds. answer: one answer about the keepsake. saved: the end of a save, from the press
 *                   on. again: the same once more, after "Check again"
 *   outsideNames    the names outside this computer whose refusal is no problem, or null when each refusal is one
 *   real            whether a save is for a public network. Then the requests to save are counted, and the end of a run that
 *                   did not pass says what may have come of them
 *   notAClick, notShown   what the record says of the journey itself
 *   ledgerSays      what the record says of the ledger's own word, which the journey never asked for
 * About the pages' own words (server/src/lib/tickets/nft/view.ts and metadata.ts, nftFlow.ts and SaveAsNft.tsx in
 * src/pages/tickets/pass/nft, and GuestRoster.tsx):
 *   banner, agree   what stands above the consent, if anything does, and the words of its box
 *   notBefore       words that no page may use before the save, or null
 *   saved           how the sentence of a finished save begins
 *   notSaved        what is said when that sentence did not come
 *   savedSays       the sentences that the saved view must have
 *   mayNotSay       words that it may not have beside them, with the sentence for that
 *   proof           the three facts it gives: how the line begins, the form of the value, and the field it is kept in
 *   linksOf         where its links to the public website must lead, with the sentence for another one
 *   lastLine        what stands below the transaction
 */
export const LEDGERS = Object.freeze({
  simulation: {
    name: 'simulation',
    markOf: ({ simulated }) => simulated(async () => {}).mark, // its other settings are for the judge's journey
    title: 'A keepsake saved as an NFT on the simulated ledger, by clicks',
    start: 'npm run demo -- --events',
    command: 'node --import tsx scripts/pass-nft/demo-clicks.mjs',
    settings: () => loadRigEnv('sim'),
    steps: STEPS,
    // The page asks for three minutes how the save went, and then offers "Check again" (useNftKeepsake.ts).
    waits: { answer: 30_000, saved: 200_000, again: 30_000 },
    outsideNames: null,
    real: false,
    notAClick: NOT_A_CLICK,
    notShown: NOT_SHOWN,
    ledgerSays: {
      askedByTheJourney: 'nothing',
      meaning:
        'This journey asked the ledger nothing, so no word of the ledger itself is kept here. ' +
        'The ledger is a stand-in on this computer, and what it answers is seen only as the pages themselves show it.',
    },
    banner: 'Simulation. No blockchain transaction is made.',
    agree: 'I understand this is a simulation and optional. On a real network it would be public and permanent.',
    notBefore: null, // the banner is looked for
    saved: /^Simulation: edition #\d+ is recorded for the wallet you chose\. No blockchain was used\./,
    notSaved: 'the keepsake was not saved',
    savedSays: (edition) => [
      'Simulation. No blockchain transaction is made.',
      `Simulation: edition #${edition} is recorded for the wallet you chose. No blockchain was used.`,
      'Ledger: Simulation (no blockchain)',
      'Simulated ledger. This transaction is not on any blockchain.',
    ],
    mayNotSay: /stellar|test ?net\b|test network|block ?chain|on[- ]chain|explorer/i,
    otherLedger: 'the saved view speaks of a real ledger, although this is a simulation',
    proof: {
      edition: EDITION,
      collection: { label: 'Simulated collection', form: /^[a-z0-9][a-z0-9-]{0,63}$/, field: 'text' },
      transaction: { label: 'Simulated transaction', ...HASH },
    },
    linksOf: () => ({ transaction: null, collection: null }),
    wrongLink: () => 'the saved view has a link to a public website, although this is a simulation',
    lastLine: { testId: 'nft-proof-simulated', what: 'the sentence that the transaction is simulated' },
  },
  testnet: {
    name: 'testnet',
    markOf: ({ onTestnet }) => onTestnet.mark,
    title: 'Saving a keepsake as an NFT on Stellar Testnet, by clicks: what the pages showed',
    start: 'npm run demo:testnet -- --events',
    command: 'node --import tsx scripts/pass-nft/demo-clicks.mjs --ledger testnet',
    // Not with loadRigEnv: for Testnet that opens the file with the wallets' keys as well.
    settings: () => onlyAddresses(parseEnvFile(rigFiles('testnet', portOffset()).env)),
    steps: TESTNET_STEPS,
    // answer: the server may ask the ledger first, one request after the other, each for up to 5 seconds (ledger-rpc.ts).
    // saved: the page's own three minutes, and half a minute for the signing and the first request before they begin.
    // again: the page then asks for three minutes more. The server sends one transaction for one save here, valid for 90
    // seconds (the start sets PASS_NFT_MAX_ATTEMPTS to 1; mint.ts, config.ts), so within the two it has most likely found it.
    waits: { answer: 60_000, saved: 210_000, again: 210_000 },
    outsideNames: OUTSIDE_NAMES,
    real: true,
    notAClick: [...NOT_A_CLICK, RELOADED],
    notShown: TESTNET_NOT_SHOWN,
    ledgerSays: {
      askedByTheJourney: 'nothing',
      meaning:
        'This journey asked Stellar Testnet nothing, so no word of the ledger itself is kept here. ' +
        'The command below asks it: it reads a keepsake back from the ledger, by the edition number that the page names.',
      command: 'npm run keepsake:testnet -- verify <number>',
    },
    banner: null,
    agree: 'I understand this is public, permanent and optional',
    notBefore: NOT_THE_TEST_NETWORK,
    saved: /^Edition #\d+ was issued to your wallet and was there when we checked\./,
    notSaved: 'the page did not say that the keepsake is saved',
    savedSays: (edition) => [`Edition #${edition} was issued to your wallet and was there when we checked.`, 'Ledger: Stellar Testnet'],
    mayNotSay: NOT_THE_TEST_NETWORK,
    otherLedger: 'the saved view speaks of a simulation or a local network, although the journey was started for Stellar Testnet',
    proof: {
      edition: EDITION,
      collection: { label: 'Collection', form: /^C[A-Z2-7]{55}$/, field: 'text' },
      transaction: { label: 'Transaction', ...HASH },
    },
    linksOf: ({ collection, transaction }) => ({ transaction: `${EXPLORER}tx/${transaction}`, collection: `${EXPLORER}contract/${collection}` }),
    wrongLink: (name) => `the saved view has no link to its ${name} on the public explorer of Stellar Testnet, or one that leads elsewhere`,
    lastLine: { testId: 'nft-proof-tx-link', what: 'the link to the transaction on a public website' },
  },
});

/** The links of the saved view, by what they lead to (SaveAsNft.tsx). */
const LINKS = { transaction: 'nft-proof-tx-link', collection: 'nft-proof-collection-link' };

const CALLED_SIMULATED =
  'a page calls this a simulation or a local network, although the journey was started for Stellar Testnet. ' +
  'So it went no further, and nothing was agreed to';
const SECOND_SAVE = 'after Maya had loaded her page again, it offered to save the keepsake a second time';
const SAVED_AGAIN = 'by the time everything was closed, Maya\'s pages had asked the app\'s server to save more than once';

/** What the record says of the browser's network, beside the names of the devices that were there. */
const APART =
  'The browser ran in a network namespace of its own whose only device was loopback. ' +
  'Over a network it reached this computer only through the gate.';
const NOT_APART =
  'the browser could not be given a network of its own, so no window was opened. This journey runs on Linux with bubblewrap (/usr/bin/bwrap) only';

/** Why Maya's recording, or everybody's, is given up. */
const GIVEN_UP =
  'Maya\'s window may show her private link or her code, or could not be looked through, so it was closed and nothing recorded of her is kept';
const UNREAD = 'one of Maya\'s private codes could not be read, so nothing could be searched for it, and nothing recorded of anybody is kept';

/** Where the app draws the code of a guest's ticket, on her ticket's page and in her pass wallet (src/pages/tickets). */
export const CODE_PICTURE = 'img[alt^="Entry QR code"]';
/** The one name that each page has for its watcher: first the way out for what it hands over, then what the journey asks (watchPage). */
export const WATCH = '__pageWatch';

/**
 * Three rules for the pages of Maya's window, beside the recorder's own style. None names a ledger: the one mark is the
 * recorder's strip.
 */
export const MAYA_STYLE = [
  // The invitation email writes her private link out below its button (server/src/lib/tickets/emails.ts), as the text of
  // a.ng-link. No other page of this walk shows it: the inbox lists only times, addresses and subjects, and her ticket's page
  // takes it out of the address before it draws anything and never prints it. Made invisible in the recorder's manner, not
  // removed. The button has the same link in its href only, which nobody can read in a picture, and can be pressed.
  'a.ng-link { opacity: 0 !important; transition: none !important; animation: none !important; }',
  // Her pass draws its code only after "Show ticket", which nobody presses here, and the recorder hides every such picture by
  // the form of its address. This is so that it stays hidden whatever its address looks like.
  `${CODE_PICTURE} { opacity: 0 !important; transition: none !important; animation: none !important; }`,
  // The sheets of the pass are native modal dialogs (PassDialog.tsx), which a browser draws over everything else. Their
  // backdrop darkens and blurs the whole window, and with it the recorder's strip that names the ledger. So it begins below
  // the strip, which is 18 px high (STRIP_PX in capture-safety.mjs). The sheets themselves keep further from that edge.
  '.pw-dialog::backdrop { inset: 18px 0 0 0 !important; }',
];

/** Why the journey ends early, in our own words. Only these are printed and kept: an error of Playwright's can quote a link. */
class Stop extends Error {}
const stop = (why) => {
  throw new Stop(why);
};
/** The same when a code of Maya's could not be read. A search that was not made is no search, so then nothing is kept. */
class Unread extends Stop {}

// ---------------------------------------------------------------- without a browser (demo-clicks.test.mjs)

const UNEXPECTED = 'something happened that this journey does not expect';
/** Kinds of errors that are named, because they tell a slow page from a mistake in this file. */
const ERROR_KINDS = ['TimeoutError', 'TypeError', 'ReferenceError'];

/** What is said of an error: our own sentence, or a fixed one. The words of any other error are never used. */
export function whyOf(error) {
  if (error instanceof Stop) return error.message;
  return ERROR_KINDS.includes(error?.name) ? `${UNEXPECTED} (${error.name})` : UNEXPECTED;
}

/** This address as a URL when it is a web address of this computer, else null. */
function onThisComputer(address) {
  const url = URL.canParse(address) ? new URL(address) : null;
  return url && /^https?:$/.test(url.protocol) && LOOPBACK.has(url.hostname) ? url : null;
}

/** This address's origin. An address that is not on this computer is refused. */
export function loopbackOrigin(address, what) {
  const url = onThisComputer(address);
  if (!url) stop(`The address of ${what} must be on this computer (127.0.0.1 or localhost). Nothing was opened.`);
  return url.origin;
}

/**
 * The ports of this computer that the gate lets through: the web app's, the mail inbox's, and each one that the copy's
 * settings name in a web address, because the demo's pages ask the simulated Horizon at a port of its own. An address
 * without a port has its scheme's. The database's address is no web address, so its port is not among them.
 */
export function gatePorts({ web, mail }, settings) {
  const urls = [web, mail, ...addressesOf(settings).map(({ address }) => address)].map(onThisComputer).filter(Boolean);
  return [...new Set(urls.map(({ port, protocol }) => Number(port || (protocol === 'https:' ? 443 : 80))))];
}

const TEXT = { type: 'string' };

/** The ledger that these arguments ask for, from LEDGERS: the simulation, unless they name Testnet. */
export function ledgerOf(argv) {
  // Only this one option is read here. Whatever else is wrong with the arguments, readOptions says.
  const { ledger = 'simulation' } = parseArgs({ args: argv, options: { ledger: TEXT }, strict: false }).values;
  if (Object.hasOwn(LEDGERS, ledger)) return LEDGERS[ledger];
  return stop('The ledger is --ledger simulation, which is also meant without the option, or --ledger testnet. Nothing was opened.');
}

/** What these arguments ask for, or a sentence of our own when they are not understood. */
function argumentsOf(argv) {
  try {
    return parseArgs({ args: argv, options: { ledger: TEXT, origin: TEXT, mail: TEXT, out: TEXT } }).values;
  } catch {
    return stop('The options are --origin, --mail and --out, each with a value. Nothing was opened.');
  }
}

/** Of a copy's settings the two addresses that this journey opens, and nothing else. */
export const onlyAddresses = ({ APP_BASE_URL, RESEND_BASE_URL }) => ({ APP_BASE_URL, RESEND_BASE_URL });

/** The settings of the running copy, or null when they cannot be read. */
function settingsOf(readSettings) {
  try {
    return readSettings();
  } catch {
    return null;
  }
}

/** What this run was asked for. Without the rig's settings it needs both addresses, and the gate passes only their ports. */
export function readOptions(argv, readSettings, now, { start } = LEDGERS.simulation) {
  const values = argumentsOf(argv);
  const settings = settingsOf(readSettings);
  if (!settings && !(values.origin && values.mail)) {
    stop(`The settings of the demo could not be read. Is it running (${start}), with the same RIG_PORT_OFFSET?`);
  }
  const web = loopbackOrigin(values.origin ?? settings.APP_BASE_URL, 'the web app');
  const mail = loopbackOrigin(values.mail ?? settings.RESEND_BASE_URL, 'the mail inbox');
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  return {
    web,
    mail,
    out: values.out ? resolve(values.out) : join(ROOT, 'test-results/pass-nft/demo-clicks', stamp),
    ports: gatePorts({ web, mail }, settings ?? {}),
  };
}

/**
 * The times the host types, as the venue's clock shows them. The event began five minutes ago, because staff can check
 * nobody in before the start. The form itself proposes tomorrow.
 */
export function eventTimes(now) {
  const typed = (minutes) => {
    const at = new Date(now + minutes * 60_000);
    return { date: formatInTimeZone(at, ZONE, 'yyyy-MM-dd'), time: formatInTimeZone(at, ZONE, 'HH:mm') };
  };
  return { start: typed(-5), end: typed(4 * 60), rsvp: typed(3 * 60) };
}

/** "Collection: abc" is the label and "abc". Nothing when there is no value, or when the line is another one. */
export const valueAfter = (label, line) => (line.startsWith(label) ? line.slice(label.length).trim() : '');

/** Which of the known notices these words of a page are. Of any other one nothing is repeated. */
export function knownNotice(words) {
  const plain = words.replace(/\s+/g, ' ').trim();
  return NOTICES.find((known) => plain.startsWith(known)) ?? 'another notice, not kept';
}

/** What is wrong with the form of the three facts of a save, or null. The value itself is not repeated. */
export function proofProblem(proof, ledger = LEDGERS.simulation) {
  const inForm = ([name, { form }]) => typeof proof?.[name] === 'string' && form.test(proof[name]);
  const wrong = Object.entries(ledger.proof).find((fact) => !inForm(fact));
  return wrong ? `the value after "${wrong[1].label}" does not have the form it must have, and is not kept` : null;
}

/**
 * What is wrong with the links of the saved view, or null. `links` has the address of each as the page has it, or null when
 * it is not there. On Testnet both must lead to exactly the page of what the view names, and the simulation has none.
 */
export function linkProblem(links, proof, ledger = LEDGERS.simulation) {
  const right = ledger.linksOf(proof);
  const wrong = Object.keys(LINKS).find((name) => links[name] !== right[name]);
  return wrong ? ledger.wrongLink(wrong) : null;
}

/**
 * What is wrong with the words of the saved view, or null. It must have each of its ledger's own sentences: on the
 * simulation the four that call it one. Beside them nothing on the page may speak of the other ledger. On the simulation
 * that is any word of Stellar, a test network or a blockchain.
 */
export function savedViewProblem(text, edition, ledger = LEDGERS.simulation) {
  let rest = text.replace(/\s+/g, ' ');
  for (const sentence of ledger.savedSays(edition)) {
    if (!rest.includes(sentence)) return `the saved view does not say "${sentence.replace(`#${edition} `, '#… ')}"`;
    rest = rest.replaceAll(sentence, ' ');
  }
  return ledger.mayNotSay.test(rest) ? ledger.otherLedger : null;
}

/** On Testnet, before the save: what is wrong with these words of a page, or null. On the simulation the banner is looked for. */
export const beforeSavingProblem = (text, ledger) => (ledger.notBefore?.test(text) ? CALLED_SIMULATED : null);

/** Whether the saved view still has the same three facts after Maya's page was loaded again. The values are not repeated. */
export function changedProblem(before, after, ledger) {
  const other = Object.entries(ledger.proof).find(([name]) => before[name] !== after[name]);
  return other ? `after Maya had loaded her page again, the value after "${other[1].label}" was another one` : null;
}

/**
 * Whether this is a page's request to save (nftCall in src/api/ticketNft.ts). Its body holds Maya's session, so nothing but
 * yes or no comes out of here. One that cannot be read counts as a request to save.
 */
export function asksToSave(method, address, body) {
  if (method !== 'POST' || new URL(address).pathname !== '/api/tickets/guest/wallet/nft') return false;
  try {
    return JSON.parse(body).action === 'request';
  } catch {
    return true;
  }
}

// The forms of a guest's codes (server/src/lib/tickets/credentials.ts): an invitation and a session are 43 signs, and the
// code of a ticket is NGT1 and 43 signs.
const ENTRY_CODE = /^NGT1[\w-]{43}$/;
const INVITE_OR_SESSION = /^[\w-]{43}$/;
/** A text as privatePartShows holds it against another one: without spaces and hyphens, in capitals. */
const flat = (text) => text.replace(/[\s-]+/g, '').toUpperCase();

/** The private part of the invitation's link, which stands behind its "#" (guestLink in server/src/routes/tickets.ts), or null. */
export const invitationIn = (href) => /\/ticket\?[^#]*#([\w-]{43})$/.exec(href ?? '')?.[1] ?? null;

/** Everything in an answer of the app's server that has the form of a guest's code. */
export const codesIn = (answer) => answer.match(/(?<![\w-])(?:NGT1)?[\w-]{43}(?![\w-])/g) ?? [];

/** Whether these are all of Maya's codes once she has accepted: her invitation, her session and the code of her ticket. */
export function everyCodeKnown(codes) {
  const known = [...codes];
  return known.some((code) => ENTRY_CODE.test(code)) && known.filter((code) => INVITE_OR_SESSION.test(code)).length >= 2;
}

/** An address without what stands behind its "#", which can be private and says nothing of which document it is. */
const withoutMark = (address) => address.split('#')[0];
const REDIRECTS = [301, 302, 303, 307, 308];

/**
 * The watch over one window, on this side of its pages (watchPage is the other). It gathers what the pages hand over: their
 * readable texts, whether one of them saw something private by itself, and that each document began to watch. Beside that it
 * counts the documents that came into the window by what Playwright says of its navigations, which no page has a say in.
 *
 * It is an extra net. What may be shown to others are the pictures, each checked when it was taken. The films are private
 * evidence, and a watch that found nothing does not change that.
 *
 * The texts are in a private field. Nothing writes them, prints them or puts them into an error, and what is answered about
 * them is yes or no. All of them are held against all codes known by then, each time that somebody asks: so the order in
 * which a code was shown and learned makes no difference.
 */
export class Watch {
  /** The page that the person began with, once it is open. */
  page = null;
  #codes;
  #texts = new Set();
  #showed = false;
  #missed = false;
  #onTheWay = [];
  #came = 0;
  #began = 0;

  /** `person` is one of WINDOWS. `codes` is the journey's own set, which grows while it learns them. */
  constructor(person, codes) {
    this.person = person;
    this.#codes = codes;
  }

  /** Takes what a page hands over. */
  handed(what) {
    if (typeof what?.text === 'string') this.#texts.add(what.text);
    if (what?.showed === true) this.#showed = true;
    if (what?.began === true) this.#began += 1;
    if (what?.late === true || what?.blind === true) this.#missed = true;
  }

  /** The answer to a navigation came. It brings a document, unless it sends the browser elsewhere. */
  answered(response) {
    try {
      const request = response.request();
      if (!request.isNavigationRequest() || REDIRECTS.includes(response.status())) return;
      this.#onTheWay.push({ frame: request.frame(), address: withoutMark(response.url()) });
    } catch {
      this.#missed = true; // Playwright does not say for which frame, so nobody can say whether that document was watched
    }
  }

  /**
   * A frame has another address. It is a new document when an answer for that address was on its way there. Else the page
   * moved within its document, as the app does with each change of its pages. An older answer was given up by the browser.
   */
  arrived(frame) {
    const address = withoutMark(frame.url());
    const place = this.#onTheWay.findLastIndex((one) => one.frame === frame && one.address === address);
    if (place < 0) return;
    this.#came += 1;
    this.#onTheWay = this.#onTheWay.filter((one, index) => one.frame !== frame || index > place);
  }

  /** Whether something private of Maya's could be read in this window in any frame so far. */
  showed() {
    const codes = [...this.#codes].map(flat);
    return this.#showed || [...this.#texts].some((text) => codes.some((code) => text.includes(code)));
  }

  /** Whether each document that came into the window began to watch before its first paint, and none of them was blind since. */
  complete() {
    return !this.#missed && this.#began >= this.#came;
  }
}

/**
 * The Chromium to start: the named one, else the one that Playwright starts by itself for a run without a screen, which is
 * its headless shell. Asked for a path, Playwright names the whole browser, which sits in a folder beside that one and has
 * errands of its own at its maker's addresses.
 */
export function browserPath(named, wholeBrowser) {
  if (named) return resolve(named);
  const shell = '/chromium_headless_shell-$1/chrome-headless-shell-$2/chrome-headless-shell';
  return wholeBrowser.replace(/\/chromium-(\d+)\/chrome-(linux[\w-]*)\/chrome$/, shell);
}

/** Why no window is opened, or null: whether Chromium started, and the devices that the bridge saw before it did (devicesReported). */
export function launchProblem(started, devices) {
  if (!devices) return NOT_APART;
  return started ? null : 'Chromium did not start. Is it installed (npx playwright install chromium)?';
}

/**
 * What keeps a run from passing when the gate refused something, or null. The three counts and nothing else: the gate keeps
 * no address. On Testnet it was given names that the pages ask for by themselves, and `refusedOutside` has their counts apart
 * from all others. A refusal at one of those names is no problem there, and every other one is.
 */
export function refusalProblem({ outside, otherPort, malformed }, refusedOutside = null) {
  const unexpected = refusedOutside ? refusedOutside.others : outside;
  if (unexpected === 0 && otherPort === 0 && malformed === 0) return null;
  const where = refusedOutside ? 'outside this computer and at none of the known names' : 'outside this computer';
  return `the gate refused what the browser asked for: ${unexpected} ${where}, ${otherPort} at another port of it, ${malformed} malformed`;
}

/** What to do after a run on Testnet that did not pass. `saves` is how often Maya's pages asked the app's server to save. */
export const adviceAfterFailure = (saves) =>
  saves === 0
    ? 'Maya\'s pages had not asked the app\'s server to save, so this run asked for no keepsake'
    : 'Maya\'s pages had asked the app\'s server to save, so a keepsake may be on the ledger or may still come. ' +
      'Look at what became of it before this is started again';

const numbered = (index, name) => `${String(index + 1).padStart(2, '0')}-${name}`;

/**
 * What keeps a run from passing when its folder does not hold a picture of every step and a film of each person, or null.
 * `files` are the folder's: name, size, and the first four bytes in hex, by which a PNG and a WebM file are known. The films
 * were played before this (filmProblem).
 */
export function evidenceProblem(files, { steps } = LEDGERS.simulation) {
  const needed = [...steps.map(({ name }, index) => [`${numbered(index, name)}.png`, '89504e47']), ...FILMS.map((name) => [name, '1a45dfa3'])];
  const there = needed.filter(([name, start]) => files.some((file) => file.name === name && file.size > 4 && file.start === start));
  if (there.length === needed.length) return null;
  return `the folder holds ${there.length} of the ${needed.length} files that a pass needs: a picture of every step and a film of each person`;
}

/**
 * What keeps this film from counting as a whole one, or null. `played` is what came of playing it (playThrough), and `toLastStep`
 * the time from the opening of its window to the end of the last step, in milliseconds. A value that is not there is as bad as a
 * wrong one. A browser may count a damaged picture or end the film with an error for it, so both are asked.
 */
export function filmProblem(file, { how, width, height, seconds, frames, damaged } = {}, toLastStep) {
  if (how === 'no player') return NO_PLAYER;
  const [, reason] =
    [
      [how === 'late', 'it did not come to its end in the time it was given'],
      [how !== 'ended', 'the browser could not play it'],
      [!(width > 0 && height > 0), 'it has no width or no height'],
      [!(frames >= FILM_PICTURES), 'too few of its pictures were decoded'],
      [damaged !== 0, 'some of its pictures were damaged'],
      [!(toLastStep > 0 && seconds * 1000 >= toLastStep - FILM_SHORT_MS), 'it does not last from its opening to the end of the last step'],
    ].find(([wrong]) => wrong) ?? [];
  return reason ? `the video ${file} is no whole record of its window: ${reason}` : null;
}

/** The build as the project's runners name it to a journey (USDC_BUILD, a commit), else "unknown". */
export const buildName = (named) => (/^[0-9a-f]{7,40}$/.test(named ?? '') ? named : 'unknown');

const wholeNumber = (value) => (Number.isSafeInteger(value) ? value : null);

/**
 * outcome.json as the recorder takes it (FoundByJourney in capture-folder.d.mts). Every value is picked by name and is a
 * fixed word or sentence of this file, a number of the gate or of a film, the name of a network device in its form, a time
 * of this computer's clock, or a fact of the save in its form. `run` is what the journey has gathered; result and `known` are
 * the recorder's, which names kinds and no values. The journey's own problems stand after those, and by standing here they
 * become the recorder's too: it then says "failed", and lists them on the page of the pictures. That page also says that the
 * pages' words and the ledger's stand apart here, so both have a part, named as in the judge's journey (judge-journey.ts):
 * the ledger's says that nothing was asked of it. On Testnet the record also has how often the pages asked to save, and what
 * the gate refused by its known names.
 */
export function recordOf(run, result, known, ledger = LEDGERS.simulation) {
  const { passed, refused, refusedOutside } = run.gate;
  const { outsideNames, real, steps } = ledger;
  const facts = proofProblem(run.proof, ledger) ? [] : Object.entries(ledger.proof);
  return {
    schema: 1,
    journey: 'keepsake-by-clicks',
    ledger: ledger.name,
    build: buildName(run.build),
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    result,
    problems: [...new Set([...known, ...run.problems])],
    whatThePagesSaid: facts.map(([name, { label, field }]) => ({
      step: 'keepsake-saved',
      who: 'guest',
      what: label,
      at: run.savedAt,
      [field]: run.proof[name],
    })),
    whatTheLedgerSays: { ...ledger.ledgerSays },
    ...(real ? { requestsToSave: { count: wholeNumber(run.saves), meaning: REQUESTS_TO_SAVE } } : {}),
    steps: steps.map(({ name }, index) => {
      const { result: ended, error } = run.steps[index] ?? {};
      if (ended === 'fail') return { step: index + 1, name, result: 'fail', why: whyOf(error) };
      return { step: index + 1, name, result: ended === 'pass' ? 'pass' : 'not reached' };
    }),
    notAClickOrATypedField: run.reopened ? [...ledger.notAClick, REOPENED] : [...ledger.notAClick],
    whatAPassDoesNotShow: [...ledger.notShown],
    filmsArePrivateEvidence: run.filmKept ? FILMS_PRIVATE : null,
    filmsPlayedNotLookedThrough: run.films
      ? {
          meaning: PLAYED_ONLY,
          films: FILMS.map((file) => {
            const film = run.films.find((one) => one.file === file);
            return { file, seconds: wholeNumber(film?.seconds), frames: wholeNumber(film?.frames) };
          }),
        }
      : null,
    browserNetwork: run.devices ? { devices: run.devices, meaning: APART } : null,
    gate: {
      passed: wholeNumber(passed),
      refused: {
        outside: wholeNumber(refused.outside),
        otherPort: wholeNumber(refused.otherPort),
        malformed: wholeNumber(refused.malformed),
      },
      ...(outsideNames
        ? {
            refusedOutside: {
              byName: Object.fromEntries(outsideNames.map((name) => [name, wholeNumber(refusedOutside?.byName[name])])),
              others: wholeNumber(refusedOutside?.others),
              meaning: LET_THROUGH_TO_NONE,
            },
          }
        : {}),
    },
  };
}

// ---------------------------------------------------------------- inside a page, so they can use nothing of this file

/**
 * Runs before the page's own scripts, in every document: the browser's word for being online is yes. With loopback as its
 * only device Chromium says no, and the door's page and the pass ask that word before they scan or look again
 * (doorController.ts, GuestTicketPage.tsx). Only the word is fixed: no request goes anywhere it did not go before.
 * Chromium's own switches for this (Network.emulateNetworkConditions, Network.overrideNetworkState) leave the word as it is.
 */
export function tellOnline() {
  Object.defineProperty(window.Navigator.prototype, 'onLine', { configurable: true, get: () => true });
}

/** Asked of a page: what the browser there says of being online. */
export function saysOnline() {
  return window.navigator.onLine;
}

/** Runs before the page's own scripts, in every document: puts this style beside the recorder's. */
function adoptStyle(css) {
  const sheet = new window.CSSStyleSheet();
  sheet.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

/**
 * Whether a person can see something private of Maya's on this page as it is now. That is one of her codes in `known`, a link
 * of an invitation, by its form or by what stands behind the "#" of any such link on the page, or a drawn `picture` of a
 * code. The last two need nothing to be known, so the answer holds also for a page that was never expected. Like the
 * recorder's look it takes no notice of spaces, hyphens and capitals. The answer is yes or no. The readable text itself is
 * told only to `tell`, which the page's own watcher gives and the journey does not (watchPage).
 */
export function privatePartShows({ known, picture, tell = () => {} }) {
  const flat = (text) => text.replace(/[\s-]+/g, '').toUpperCase();
  const drawn = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const texts = document.createTreeWalker(document.body, 4); // 4: text nodes only (NodeFilter.SHOW_TEXT)
  let readable = '';
  while (texts.nextNode()) {
    const { data, parentElement } = texts.currentNode;
    if (drawn(parentElement)) readable += data;
  }
  for (const field of document.querySelectorAll('input, textarea')) if (drawn(field)) readable += field.value;
  readable = flat(readable);
  tell(readable);
  const links = [...document.querySelectorAll('a[href*="/ticket"][href*="#"]')];
  const linked = links.map((link) => link.getAttribute('href').split('#')[1]).filter((part) => part.length >= 8);
  if (/\/TICKET(\?[^#]*)?#\w{8}/.test(readable)) return true;
  if ([...known, ...linked].some((part) => readable.includes(flat(part)))) return true;
  return [...document.querySelectorAll(picture)].some(drawn);
}

/**
 * Runs before the page's own scripts, in every document of both windows, frames included: the watch, on the page's side.
 * `look` is privatePartShows, which watchEveryDocument puts in with this function, so that both looks have the same rules.
 *
 * The look is made in each animation frame, just before the browser paints. Whatever a script changes while that frame is
 * still being made, in a later callback for instance, is looked at as well, in the moment it is changed. So there is no
 * frame of the page's own making that was not looked at. Only the value of a field and a rule in a style sheet can change
 * without the page noticing: when that happens after the look of a frame, the look of the next one finds it.
 *
 * What needs nothing to be known is decided here and handed over as a yes. For her codes the text itself is handed over when
 * it differs from the last one, and the journey compares it (Watch).
 *
 * Under `name` stands at first the way out to the journey. In its place comes what the journey asks (askWatcher): after one
 * more frame, and after all that was handed over has arrived, whether the frames were still counted. When a hand-over was
 * refused that question is refused too. The page itself is only read: nothing is put into it or waits for this.
 */
export function watchPage(look, { name, picture }) {
  const way = window[name];
  let frames = 0;
  let painting = false;
  let text = '';
  let showed = false;
  let blind = false;
  let arrived = Promise.resolve();
  const hand = (what) => {
    const handed = (async () => way(what))(); // at once. A way that is not there is a refusal like any other
    arrived = Promise.all([arrived, handed]).then(() => {});
    arrived.catch(() => {}); // the page is to notice nothing of it
  };
  const tell = (readable) => {
    if (readable !== text) hand({ text: (text = readable) });
  };
  const lookNow = () => {
    if (!document.body) return; // before that nothing is drawn
    try {
      if (look({ known: [], picture, tell }) && !showed) hand({ showed: (showed = true) });
    } catch {
      if (!blind) hand({ blind: (blind = true) });
    }
  };
  // What is posted within a frame arrives when that frame is finished.
  const finished = new window.MessageChannel();
  finished.port1.onmessage = () => {
    painting = false;
  };
  const frame = () => {
    window.requestAnimationFrame(frame);
    frames += 1;
    painting = true;
    finished.port2.postMessage(null);
    lookNow();
  };
  window.requestAnimationFrame(frame);
  const changed = () => {
    if (painting) lookNow();
  };
  new window.MutationObserver(changed).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  // An empty page has no address of the web. The journey counts only documents that have one.
  if (/^http/.test(window.location.protocol)) hand({ began: true, late: window.performance.getEntriesByType('paint').length > 0 });
  window[name] = async () => {
    const before = frames;
    await new Promise((next) => {
      window.requestAnimationFrame(next); // called after `frame`, which asked first
    });
    await arrived;
    return frames > before;
  };
}

/** Asked of a document: whether its watcher still works and everything it handed over has arrived. Without a watcher this fails. */
export function askWatcher(name) {
  return window[name]();
}

/** Asked of the page that plays the films: whether this browser knows films of this kind. */
function knowsFilms(kind) {
  return document.createElement('video').canPlayType(kind) !== '';
}

/** Given to the page that plays the films: the next piece of the film, in base64. */
function takePiece(piece) {
  window.filmPieces ??= [];
  window.filmPieces.push(window.Uint8Array.from(window.atob(piece), (sign) => sign.charCodeAt(0)));
}

/**
 * Plays the film whose pieces the page was given, so many times faster than it was filmed, and answers how it ended. The film
 * has no address outside this page. It stands on the page with a size, because a browser need not decode what nobody can see.
 */
export async function playPieces(speed) {
  const video = document.createElement('video');
  const ended = new Promise((done) => {
    for (const how of ['ended', 'error']) video.addEventListener(how, () => done(how), { once: true });
  });
  video.muted = true;
  video.defaultPlaybackRate = speed; // which a film begins with
  video.style.width = '320px';
  document.body.append(video);
  video.src = window.URL.createObjectURL(new window.Blob(window.filmPieces, { type: 'video/webm' }));
  video.play().catch(() => {}); // what is wrong with the film comes as "error"
  const how = await ended;
  const { totalVideoFrames: frames, corruptedVideoFrames: damaged } = video.getVideoPlaybackQuality();
  return { how, width: video.videoWidth, height: video.videoHeight, seconds: video.currentTime, frames, damaged };
}

// ---------------------------------------------------------------- what a person does with a page

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const sheet = (page, name) => page.getByRole('dialog', { name, exact: true });

const press = (control, name) => control.click().catch(() => stop(`"${name}" could not be pressed`));
const type = (field, name, words) => field.fill(words).catch(() => stop(`the field "${name}" could not be filled in`));
const appears = (place, timeout) => place.waitFor({ timeout }).then(() => true, () => false);
const see = async (place, what, timeout = 30_000) => (await appears(place, timeout)) || stop(`the page did not show ${what}`);

/** Which notice stands on the page, to end one of our own sentences with. */
async function noticed(notice) {
  const words = await notice.innerText({ timeout: 1_000 }).catch(() => '');
  return words ? `. The notice on the page: ${knownNotice(words)}` : '';
}

/** On Testnet, on the way to a save: whatever stands in this place of a page may not call it a simulation. */
async function goesOn(place, ledger) {
  if (!ledger.notBefore) return;
  const words = await place.innerText().catch(() => stop('a part of the page could not be read, so the journey went no further'));
  const problem = beforeSavingProblem(words, ledger);
  if (problem) stop(problem);
}

/** Stops unless a person's first page says that the browser is online: for one that says no, the door and the pass do nothing. */
async function mustSayOnline(page, whose) {
  const online = await page.evaluate(saysOnline).catch(() => null);
  if (online !== true) stop(`${whose} page says that the browser is offline, so the door would not scan and the pass would not look again`);
}

/** Puts the watcher into every document of this window, before its first page is opened, and lets `watch` count the documents. */
export async function watchEveryDocument(context, watch) {
  await context.exposeBinding(WATCH, (_source, what) => watch.handed(what));
  await context.addInitScript(`(${watchPage})(${privatePartShows}, ${JSON.stringify({ name: WATCH, picture: CODE_PICTURE })});`);
  context.on('response', (response) => watch.answered(response));
  context.on('page', (page) => page.on('framenavigated', (frame) => watch.arrived(frame)));
}

/**
 * One person's browser window, with nothing in its storage, filmed by the recorder from its first page on, and watched by
 * `watch` just as long. `style` is what its pages are given beside the recorder's own. Like that one, and like the watcher,
 * it is put into each document before the document's own scripts run and before anything of it is painted. Only the empty page
 * that a new window begins with is older than it.
 *
 * `since` is read from performance.now(), and so is everything that a film's length is held against: that clock only goes on,
 * while the time of day can be set back during a walk, and a film that is too short would then be long enough.
 */
export async function windowFor(browser, windows, film, watch, style) {
  const context = await browser.newContext({ ...film.options, timezoneId: ZONE, serviceWorkers: 'block' });
  const opened = { context, watch, since: performance.now(), openFor: 0 };
  windows.push(opened);
  context.setDefaultTimeout(30_000);
  await film.start(context);
  await context.addInitScript(tellOnline);
  if (style) await context.addInitScript(adoptStyle, style.join('\n'));
  await watchEveryDocument(context, watch);
  watch.page = await context.newPage();
  opened.since = performance.now(); // the film begins with the page
  await answerPrivacyNotice(watch.page); // "Necessary Only", whenever the notice is in the way
  return watch.page;
}

// ---------------------------------------------------------------- the host

const guestRow = (host) => host.getByTestId('guest-row').filter({ hasText: GUEST });

/** The host opens Studio, goes to Event Mode, presses "New event", fills in the form and presses "Create event". */
async function createEvent(host, web, { start }) {
  await host
    .goto(`${web}/studio/projects`, { waitUntil: 'domcontentloaded', timeout: FIRST_PAGE_MS })
    .catch(() => stop(`Studio did not open. Is the demo running (${start})?`));
  await mustSayOnline(host, 'the host\'s');
  const entry = host.getByTestId('ticket-events-entry');
  await see(entry, 'the entry "Event Mode". Either the host was not signed in, or the demo was started without --events', FIRST_PAGE_MS);
  await press(entry, 'Event Mode');
  await press(host.getByTestId('ticket-event-new'), 'New event');

  await type(host.locator('#te-name'), 'Event name', EVENT);
  await type(host.locator('#te-venue'), 'Venue', VENUE);
  await host.locator('#te-timezone').selectOption(ZONE).catch(() => stop('the venue\'s time zone could not be chosen'));
  for (const [key, { date, time }] of Object.entries(eventTimes(Date.now()))) {
    await type(host.locator(`#te-${key}-date`), `${key} date`, date);
    await type(host.locator(`#te-${key}-time`), `${key} time`, time);
  }
  // It is the design the form begins with. The host presses it all the same, looks at the preview and puts it away.
  await press(button(host, 'Midnight Vinyl'), 'Midnight Vinyl');
  await press(button(host, 'Hide guest preview'), 'Hide guest preview');
  await see(host.getByRole('button', { name: 'Midnight Vinyl', exact: true, pressed: true }), 'Midnight Vinyl as the chosen design');

  await press(host.getByTestId('ticket-event-create-submit'), 'Create event');
  const created = host.getByTestId('ticket-event-created');
  if (!(await appears(created, 30_000))) stop(`the event was not created${await noticed(host.getByTestId('ticket-create-error'))}`);
  return created;
}

/** On the event's page the host types Maya's name and address and presses "Send invitation". */
async function inviteMaya(host, address) {
  await type(host.locator('#invite-name'), 'Guest name', GUEST);
  await type(host.locator('#invite-email'), 'Email address', address);
  await press(host.getByTestId('invite-one-submit'), 'Send invitation');
  const sent = guestRow(host).and(host.locator('[data-guest-delivery="SENT"]'));
  if (!(await appears(sent, 30_000))) {
    stop(`the guest list does not say that the invitation was sent${await noticed(host.getByTestId('invite-one-result'))}`);
  }
  return sent;
}

/** After Maya's reply the host presses "Refresh", sees her as confirmed and presses "Offer Save as NFT" in her row. */
async function offerKeepsake(host, ledger) {
  await press(host.getByTestId('ticket-event-refresh'), 'Refresh');
  await see(guestRow(host).and(host.locator('[data-guest-status="CONFIRMED"]')), 'Maya as confirmed in the guest list');
  const offer = host.getByTestId('guest-nft-offer');
  await see(offer, 'the button "Offer Save as NFT". Was the demo started without --events?');
  await goesOn(host.getByTestId('guest-nft-hint'), ledger);
  await press(offer, 'Offer Save as NFT');
  const offered = host.getByTestId('guest-nft-offered');
  const refused = host.getByTestId('guest-action-result');
  await see(offered.or(refused).first(), 'an answer to the offer');
  if (!(await offered.isVisible())) {
    // The server keeps one offer over all events and hosts, and only the wallet that made that event can withdraw it.
    stop(`"Save as NFT" was not offered. An offer made in another browser can be withdrawn in that browser only${await noticed(refused)}`);
  }
  return offered;
}

/** Staff open Event Mode, press "Scan Ticket", look Maya up by name instead of scanning, and check her in. */
async function admitMaya(host) {
  await press(host.getByTestId('ticket-event-live'), 'Open Event Mode');
  await press(host.getByTestId('live-scan'), 'Scan Ticket');
  await see(host.getByTestId('door-event-name'), 'the door page', 60_000);
  await press(host.getByTestId('door-open-lookup'), 'Find guest by name');
  await type(host.getByTestId('door-lookup-input'), 'Guest\'s name', 'Maya');
  await press(host.getByTestId('door-lookup-results').getByRole('button').filter({ hasText: GUEST }), GUEST);
  await press(host.getByTestId('door-manual-yes'), 'Yes, check in Maya');
  // It is on the screen for two seconds, so the picture is taken at once.
  await see(host.getByTestId('door-result-title').filter({ hasText: /^ADMIT$/ }), 'ADMIT at the door');
}

/** Staff leave the door for Event Mode and the guest list, where Maya is now checked in. */
async function seeCheckIn(host) {
  await press(host.getByTestId('door-lookup-back'), 'Back to camera');
  await press(host.getByTestId('door-back-to-event'), 'Back to Event Mode');
  await press(host.getByTestId('live-guest-list'), 'Guest List');
  await press(host.getByTestId('ticket-event-refresh'), 'Refresh');
  await see(guestRow(host).getByTestId('guest-checked-in'), 'Maya as checked in on the guest list');
  return guestRow(host);
}

/**
 * On the guest list the host withdraws the offer. The demo has room for one offer in all, so without this the next run,
 * or the next person, could not make one. A finished save stays as it is.
 */
async function withdrawOffer(host) {
  const withdraw = host.getByTestId('guest-nft-withdraw');
  // The guest list forgets its offer when it is left. Offering it to the same guest again changes nothing on the server
  // and brings the button that withdraws it back.
  await see(withdraw.or(host.getByTestId('guest-nft-offer')).first(), 'Maya\'s row with its offer');
  if (!(await withdraw.isVisible())) await press(host.getByTestId('guest-nft-offer'), 'Offer Save as NFT');
  await press(withdraw, 'Withdraw Save as NFT for this event');
  const done = host.getByTestId('guest-action-result').filter({ hasText: 'Save as NFT is not offered to anyone in this event now.' });
  await see(done, 'that the offer is withdrawn');
  return done;
}

// ---------------------------------------------------------------- what of Maya's may be shown

/** Keeps each code that the server gives her pages, from now on. When one could not be read, acceptInvitation notices. */
function learnCodes(maya, codes) {
  maya.context().on('response', (response) => {
    if (!new URL(response.url()).pathname.startsWith('/api/tickets/guest/')) return;
    response.text().then((answer) => codesIn(answer).forEach((code) => codes.add(code)), () => {});
  });
}

/**
 * Whether Maya's window may be shown as it is at this moment: not when something private can be read there, and not when the
 * page does not answer. Then the window is closed, and because the recorder has not had its last look at it, the recorder
 * gives up all it has of her, pictures and video.
 */
export async function mayBeShown(maya, run, within = LOOK_MS) {
  if (maya.isClosed()) return false;
  const shows = maya.evaluate(privatePartShows, { known: [...run.codes], picture: CODE_PICTURE }).catch(() => true);
  if ((await Promise.race([shows, sleep(within, true, { ref: false })])) === false) return true;
  run.problems.push(GIVEN_UP);
  await maya.close().catch(() => {});
  return false;
}

/**
 * Whether every document that this window shows now is watched: each one answers after one more frame, when all that it
 * handed over has arrived. The empty page that a window begins with is passed over, as the recorder does.
 */
async function everyDocumentAnswers(page) {
  const begun = (one, frame) => frame !== one.mainFrame() || frame.url() !== 'about:blank';
  const documents = page.context().pages().flatMap((one) => one.frames().filter((frame) => begun(one, frame)));
  const answers = await Promise.all(documents.map((frame) => frame.evaluate(askWatcher, WATCH).catch(() => false)));
  return answers.every((answer) => answer === true);
}

/**
 * What the watch over this window has found by now, or null: that something private of Maya's could be read there in any frame
 * so far, or that a document was shown and not watched. For a page that does not answer in time nobody can say, so that is the
 * second. Then the window is closed before the recorder's last look at it, and the recorder gives up all it has of the person.
 */
export async function watchProblem(watch, run, within = LOOK_MS) {
  const { page, person } = watch;
  if (!page || page.isClosed()) return null;
  const answered = await Promise.race([everyDocumentAnswers(page), sleep(within, false, { ref: false })]);
  const unwatched = answered && watch.complete() ? null : person.unwatched;
  const problem = watch.showed() ? person.showed : unwatched;
  if (!problem) return null;
  run.problems.push(problem);
  await page.close().catch(() => {});
  return problem;
}

/**
 * Closes the windows one after the other. Each film is kept on the same condition as a picture: right before its window is
 * closed the watch is asked for the last time, and Maya's page is looked through as it is now. Then the recorder looks at the
 * page once more, and gives up the recording of a window that was closed for it. What a page shows from that last question
 * on still arrives until the browser begins to close it, and so does that it was not watched. So the watch is asked for both
 * once more when the window is gone. A window that cannot be closed is a problem too, and does not keep the other one open.
 */
export async function closeWindows(windows, run) {
  for (const one of windows) {
    const { context, watch } = one;
    await watchProblem(watch, run);
    if (watch.page && watch.person === WINDOWS.maya) await mayBeShown(watch.page, run);
    const kept = Boolean(watch.page) && !watch.page.isClosed();
    one.openFor = performance.now() - one.since;
    await context.close().catch(() => run.problems.push(watch.person.notClosed));
    if (kept && watch.showed()) run.problems.push(watch.person.showedLate);
    if (kept && !watch.complete()) run.problems.push(watch.person.unwatchedLate);
  }
}

// ---------------------------------------------------------------- the films

/** What comes of playing this film to its end in a window of its own, which is neither filmed nor recorded and opens no address. */
export async function playThrough(browser, path, openFor, extra = FILM_EXTRA_MS) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    if (!(await page.evaluate(knowsFilms, FILM_KIND))) return { how: 'no player' };
    const bytes = readFileSync(path);
    for (let at = 0; at < bytes.length; at += FILM_PIECE) await page.evaluate(takePiece, bytes.toString('base64', at, at + FILM_PIECE));
    const played = page.evaluate(playPieces, FILM_SPEED).catch(() => ({ how: 'error' }));
    return await Promise.race([played, sleep(openFor + extra, { how: 'late' }, { ref: false })]);
  } finally {
    await context.close().catch(() => {});
  }
}

/** Plays each person's film, which the recorder has put into the folder by now. Keeps the numbers of both, or says what is wrong. */
export async function playFilms(browser, windows, out, run) {
  const films = [];
  for (const { watch, since, openFor } of windows) {
    const file = watch.person.film;
    const played = await playThrough(browser, join(out, file), openFor).catch(() => ({ how: 'error' }));
    const problem = filmProblem(file, played, run.lastStepAt - since);
    if (!problem) films.push({ file, seconds: Math.round(played.seconds), frames: played.frames });
    else if (!run.problems.includes(problem)) run.problems.push(problem); // that nothing can be played is said once
  }
  if (films.length === FILMS.length) run.films = films;
}

// ---------------------------------------------------------------- Maya

/** Maya opens the demo's mail inbox, a page for people, and presses the subject of her own message. */
async function openEmail(maya, mail, address, codes) {
  await maya.goto(`${mail}/`).catch(() => stop('the demo\'s mail inbox did not open'));
  await mustSayOnline(maya, 'Maya\'s');
  const subject = `You are invited: ${EVENT}`;
  // The inbox loads itself again every five seconds, so a message that is not there yet appears by itself.
  const message = maya.getByRole('row').filter({ hasText: address }).getByRole('link', { name: subject, exact: true });
  await see(message, 'her invitation in the mail inbox');
  await press(message, subject);
  const opening = maya.getByRole('link', { name: 'Open your invitation', exact: true });
  await see(opening, 'the button "Open your invitation" in her email');
  const invitation = invitationIn(await opening.getAttribute('href').catch(() => null));
  if (!invitation) throw new Unread(UNREAD); // and the page is not the email that this journey knows
  codes.add(invitation);
}

/** She presses the button in the email, opens the invitation and accepts it. Her pass wallet opens by itself. */
async function acceptInvitation(maya, codes) {
  await press(maya.getByRole('link', { name: 'Open your invitation', exact: true }), 'Open your invitation');
  const open = maya.getByTestId('guest-open-invite');
  await see(open, 'the button "Open my invitation"', FIRST_PAGE_MS);
  await press(open, 'Open my invitation');
  await press(maya.getByTestId('guest-accept'), 'Accept invitation');
  await see(button(maya, 'Show ticket'), 'her pass wallet with the ticket', FIRST_PAGE_MS);
  await see(maya.getByRole('heading', { name: EVENT, exact: true }), 'the event on her ticket');
  // Her pages have her session and her ticket's code by now, and learnCodes has them a moment later.
  for (const until = Date.now() + CODES_READ_MS; !everyCodeKnown(codes); await sleep(100)) {
    if (Date.now() > until) throw new Unread(UNREAD);
  }
}

/** Counts how often her pages ask the app's server to save, from now on until everything is closed (closeAll). */
export function countSaves(maya, run) {
  maya.context().on('request', (request) => {
    if (asksToSave(request.method(), request.url(), request.postData())) run.saves += 1;
  });
}

/** Her pass says that she was admitted, without a reload. She presses "View keepsake" and finds "Save as NFT" there. */
async function openKeepsake(maya, ledger) {
  await see(maya.getByText(/^Admitted /), 'on her pass that she was admitted', 60_000);
  await press(button(maya, 'View keepsake'), 'View keepsake');
  const keepsake = sheet(maya, 'Your keepsake');
  const save = button(keepsake, 'Save as NFT');
  if (!(await appears(save, ledger.waits.answer))) {
    // The first hint is about the souvenir. A second one is the server's reason; with none it says the feature is off.
    stop(`her keepsake does not offer "Save as NFT"${await noticed(keepsake.locator('.pw-hint').nth(1))}`);
  }
  await goesOn(keepsake, ledger);
  return save;
}

/** She opens "Save as NFT", ticks the box and presses "Choose wallet". The sheet names the wallet and waits for her. */
async function chooseWallet(maya, ledger) {
  await press(button(sheet(maya, 'Your keepsake'), 'Save as NFT'), 'Save as NFT');
  const save = sheet(maya, 'Save as NFT');
  const { banner, agree, waits } = ledger;
  const box = save.getByRole('checkbox', { name: agree });
  // On the simulation, not a word about one would mean a real ledger. On Testnet it is the other way round. When the page is
  // not of the ledger that the journey was started for, she goes no further.
  if (banner) await see(save.getByText(banner, { exact: true }), `"${banner}", so nothing was agreed to`);
  else await see(box, `the box "${agree}", so nothing was agreed to`, waits.answer);
  await goesOn(save, ledger);
  await box.check().catch(() => stop('the box of the consent could not be ticked'));
  await press(button(save, 'Choose wallet'), 'Choose wallet');
  const named = save.getByText(/^This keepsake will be sent to G/);
  await see(named, 'which wallet the keepsake will be sent to');
  await see(button(save, 'Save to this wallet'), 'the button "Save to this wallet"');
  return named;
}

/** What the saved view shows: its three facts, after checking their form, its links and its words. */
async function savedKeepsake(maya, ledger) {
  const save = sheet(maya, 'Save as NFT');
  const line = async (place, { label }) => {
    await see(place, `the line "${label}"`);
    return valueAfter(`${label}:`, await place.innerText());
  };
  const proof = {
    edition: await line(save.getByText(/^Edition number: \d+$/), ledger.proof.edition),
    collection: await line(save.getByTestId('nft-proof-collection'), ledger.proof.collection),
    transaction: await line(save.getByTestId('nft-proof-tx'), ledger.proof.transaction),
  };
  await see(save.getByTestId(ledger.lastLine.testId), ledger.lastLine.what);
  const links = {};
  for (const [name, testId] of Object.entries(LINKS)) {
    const link = maya.getByTestId(testId);
    links[name] = (await link.count()) ? ((await link.first().getAttribute('href')) ?? '') : null; // a link to nowhere is one too
  }
  const problem =
    proofProblem(proof, ledger) ??
    linkProblem(links, proof, ledger) ??
    savedViewProblem(await maya.locator('body').innerText(), proof.edition, ledger);
  if (problem) stop(problem);
  return proof;
}

/**
 * She presses "Save to this wallet", once and never again, and waits. "Check again" only asks how that save went. Answers
 * the three facts, and only when the page has said that the keepsake is saved.
 */
export async function saveKeepsake(maya, ledger) {
  const save = sheet(maya, 'Save as NFT');
  const again = button(save, 'Check again');
  const saved = save.getByText(ledger.saved);
  const ended = saved.or(save.getByText(NOT_SAVED)).or(again).first();
  await press(button(save, 'Save to this wallet'), 'Save to this wallet');
  await see(ended, 'how the save went', ledger.waits.saved);
  const asked = await again.isVisible();
  if (asked) await press(again, 'Check again');
  if (!(await appears(saved, asked ? ledger.waits.again : ledger.waits.answer))) {
    stop(`${ledger.notSaved}${await noticed(save.locator('.pw-nft-status'))}`);
  }
  return savedKeepsake(maya, ledger);
}

/**
 * On Testnet, at the end: she loads her page again, which forgets everything that the page itself knew, and opens the same
 * keepsake again. The journey knows three things from the page alone. "View NFT status" stands where "Save as NFT" was, which
 * the page writes only for a save that the server has on record (NftEntry.tsx). The sheet behind it says "issued" with the
 * same three facts, and has neither the box of the consent nor a button that leads to a save. And until now her pages asked
 * the server to save once, which is asked again when everything is closed (closeAll). That the server and the contract would
 * refuse a second save is not tried here.
 */
export async function openKeepsakeAgain(maya, run, ledger) {
  await maya
    .reload({ waitUntil: 'domcontentloaded', timeout: FIRST_PAGE_MS })
    .catch(() => stop('Maya\'s page could not be loaded again'));
  const view = button(maya, 'View keepsake');
  await see(view, 'the button "View keepsake" after Maya had loaded her page again', FIRST_PAGE_MS);
  await press(view, 'View keepsake');
  const keepsake = sheet(maya, 'Your keepsake');
  const status = button(keepsake, 'View NFT status');
  const anew = button(keepsake, 'Save as NFT');
  await see(status.or(anew).first(), 'in her keepsake what had become of it, after Maya had loaded her page again', ledger.waits.answer);
  if (await anew.count()) stop(SECOND_SAVE);
  await press(status, 'View NFT status');

  const save = sheet(maya, 'Save as NFT');
  if (!(await appears(save.getByText(ledger.saved), ledger.waits.answer))) {
    stop(`after Maya had loaded her page again, it did not show the saved keepsake${await noticed(save.locator('.pw-nft-status'))}`);
  }
  const problem = changedProblem(run.proof, await savedKeepsake(maya, ledger), ledger);
  if (problem) stop(problem);
  for (const control of [save.getByRole('checkbox'), button(save, 'Choose wallet'), button(save, 'Save to this wallet')]) {
    if (await control.count()) stop(SECOND_SAVE);
  }
  if (run.saves !== 1) stop('Maya\'s pages did not ask the app\'s server to save exactly once');
  return maya.getByTestId(ledger.lastLine.testId);
}

// ---------------------------------------------------------------- the journey

/** The recorder is TypeScript, and demo-clicks.test.mjs runs without tsx. So it is loaded here and not at the top. */
async function loadRecorder(ledger) {
  try {
    const [recorder, variants] = await Promise.all([
      import('../../tests/rig/support/capture.ts'),
      import('../../tests/rig/support/judge-variant.ts'),
    ]);
    // The words that name the ledger, from the one place that has them.
    return { ...recorder, mark: ledger.markOf(variants) };
  } catch {
    return stop(`The recorder could not be loaded. Start it as: ${ledger.command}`);
  }
}

/**
 * A film that nobody has looked through to its end may not stay. When this process is told to stop, no browser is closed in
 * its order, so the unfinished films are removed here, as tests/rig/usdc/run.mjs does for the judge's journey.
 */
function dropFilmsWhenToldToStop(out, run, ledger) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, () => {
      console.error(`STOPPED · unfinished films removed: ${dropUnfinished(out)}. If "Save as NFT" was offered by then, it still is`);
      if (ledger.real) console.error(`NOTE · ${adviceAfterFailure(run.saves)}`);
      if (keepsFilm(out)) console.error(FILMS_PRIVATE); // told to stop when a window was closed already
      process.exit(130);
    });
  }
}

/** The two people act, step by step, until the last step or the first one that fails. `watches` are those over their windows. */
export async function act({ web, mail }, { host, maya, gate, watches }, recorder, run, ledger = LEDGERS.simulation) {
  const address = `maya-${randomUUID().slice(0, 8)}@inbox.test`; // made up for this run, and never printed
  let offered = false;
  // Each `go` may answer the place that its picture has to show.
  const story = {
    'event-created': { page: host, go: () => createEvent(host, web, ledger) },
    'guest-invited': { page: host, go: () => inviteMaya(host, address) },
    'invitation-email': { page: maya, go: () => openEmail(maya, mail, address, run.codes) },
    'invitation-accepted': { page: maya, go: () => acceptInvitation(maya, run.codes) },
    'keepsake-offered': {
      page: host,
      go: async () => {
        const notice = await offerKeepsake(host, ledger);
        offered = true; // before its words are looked at, so that it is withdrawn whatever they say
        await goesOn(notice, ledger);
        return notice;
      },
    },
    'admitted-at-the-door': { page: host, go: () => admitMaya(host) },
    'checked-in-on-the-guest-list': { page: host, go: () => seeCheckIn(host) },
    'keepsake-opened': { page: maya, go: () => openKeepsake(maya, ledger) },
    'wallet-to-confirm': { page: maya, go: () => chooseWallet(maya, ledger) },
    'keepsake-saved': {
      page: maya,
      go: async () => {
        run.proof = await saveKeepsake(maya, ledger);
        run.savedAt = new Date().toISOString();
        return maya.getByTestId(ledger.lastLine.testId);
      },
    },
    'offer-withdrawn': {
      page: host,
      go: async () => {
        const notice = await withdrawOffer(host);
        offered = false;
        return notice;
      },
    },
    'same-keepsake-after-reload': { page: maya, go: () => openKeepsakeAgain(maya, run, ledger) }, // a step of Testnet only
  };
  // Both windows are asked, whoever has acted, and at once: ADMIT stays for two seconds only. What is wrong with one of them
  // is in run.problems by then, and that window is closed.
  const askWatches = async () => (await Promise.all(watches.map((watch) => watchProblem(watch, run)))).find(Boolean);
  // Every picture of the journey is taken here and nowhere else, that of a step that failed too. So none of Maya is taken
  // without a look through her page as it is now, whatever the step was and however far it came.
  const picture = async (page, name, about) => {
    if (page === maya && !(await mayBeShown(maya, run))) stop(GIVEN_UP);
    if (page.isClosed()) return; // the host's, when it was given up
    await recorder.capture(page, name, about);
  };
  let eventPage = null;
  for (const [index, { name, caption }] of ledger.steps.entries()) {
    const { page, go } = story[name];
    const step = `${index + 1}. ${name}`;
    try {
      const at = await go();
      // The gate is the only witness of where the browser went. One that nothing came to is no witness.
      if (index === 0 && !gate.counts().passed) stop('the browser did not go through the loopback gate, so it goes no further');
      const seen = await askWatches();
      if (seen) stop(seen);
      await picture(page, numbered(index, name), { step, caption, at: at || undefined });
      run.steps[index] = { result: 'pass' };
      eventPage ??= host.url(); // the first step ends on the event's own page
      console.log(`PASS · ${index + 1} ${name}`);
    } catch (error) {
      noteFailure(run, index, error, ledger);
      // Both windows are closed before the recorder's last look, for which it gives up everything it has. No offer is made by then.
      if (error instanceof Unread) for (const one of [host, maya]) await one.close().catch(() => {});
      await askWatches(); // a step that failed by itself was not asked about yet
      await picture(page, numbered(index, 'stopped'), { step, caption: STOPPED }).catch(() => {});
      break;
    } finally {
      run.lastStepAt = performance.now(); // passed or not: until here at least each film must last
    }
  }
  if (offered) {
    // It stopped with the offer still made. The next run would be refused, so the host takes it back.
    run.reopened = true;
    await host
      .goto(eventPage)
      .then(() => withdrawOffer(host))
      .then(() => console.log('NOTE · the offer was withdrawn after the journey had stopped'))
      .catch(() => console.log('NOTE · the offer could not be withdrawn. The next run on this demo will be refused one'));
  }
}

function noteFailure(run, index, error, { steps }) {
  run.steps[index] = { result: 'fail', error };
  console.log(`FAIL · ${index + 1} ${steps[index].name}: ${whyOf(error)}`);
}

/** The private folder of this run, for the gate's socket file. It goes when this process ends, also when it is told to stop. */
function folderOfThisRun() {
  const folder = makePrivateFolder();
  process.once('exit', () => {
    if (!folder.remove()) console.error(`NOTE · a folder of this run could not be removed: ${folder.path}`);
  });
  return folder;
}

/** The wrapper that starts Chromium in a network of its own (gate-bridge.mjs), for Playwright to start in Chromium's place. */
function wrapperIn(folder) {
  try {
    return writeWrapper(folder, browserPath(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, chromium.executablePath()));
  } catch {
    // The paths of Node, of this checkout, of Chromium and of the temporary folder all stand in it.
    return stop('no browser was opened: one of the paths it needs has a quote or a line break in it, or is under /run');
  }
}

/**
 * Starts Chromium in a network of its own, and before it answers makes sure of that network from what the bridge saw there.
 * Until then the browser has no window, so no page that could have a say in it.
 */
async function startBrowser(folder, run) {
  const executablePath = wrapperIn(folder);
  const browser = await chromium
    .launch({
      executablePath,
      proxy: { server: BRIDGE_SERVER, bypass: GATE_PROXY_BYPASS },
      args: ['--enable-unsafe-swiftshader', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...GATE_BROWSER_ARGS],
    })
    .catch(() => null);
  const devices = devicesReported(readReport(folder), networkNamespace());
  const problem = launchProblem(Boolean(browser), devices);
  if (problem) {
    await browser?.close().catch(() => {});
    stop(problem);
  }
  run.devices = devices;
  return browser;
}

const everyStepPassed = (run) => run.steps.every(({ result }) => result === 'pass');

/**
 * The end of every journey, whatever came of it and on both ledgers. The windows are closed before the browser: the recorder
 * looks at a page once more before it keeps its video, and gives up the recording of a window that the browser closed for it.
 * The films are whole only then, and are played while the browser is still there. A run that failed needs none. The gate is
 * closed after all that needs it.
 *
 * Only then are the two counts taken, the gate's and that of the requests to save, because no page can ask for anything any
 * more. So a request to save that was made after the last picture, or while a window was being closed, is counted too, and
 * more than one keeps the run from passing. The record is made after this and has the same number.
 */
export async function closeAll({ windows, browser, gate, out }, run) {
  await closeWindows(windows, run);
  if (everyStepPassed(run) && !run.problems.length) await playFilms(browser, windows, out, run);
  await browser?.close().catch(() => {});
  run.filmKept = keepsFilm(out);
  await gate?.close();
  if (gate) run.gate = gate.counts();
  if (run.saves > 1) run.problems.push(SAVED_AGAIN);
}

/** Opens the gate, the browser and the two windows, and closes them whatever happens (closeAll). */
async function play(options, recorder, run, ledger) {
  const windows = [];
  let gate = null;
  let browser = null;
  try {
    const { path, socketFile } = folderOfThisRun();
    gate = await startLoopbackGate({ ports: options.ports, socketFile, knownNames: ledger.outsideNames })
      .catch(() => stop('the loopback gate did not open, so no browser was opened'));
    browser = await startBrowser(path, run);
    const open = (person, film, style) =>
      windowFor(browser, windows, film, new Watch(person, run.codes), style)
        .catch(() => stop('a window did not open. Is Playwright\'s ffmpeg there for the video?'));
    const host = await open(WINDOWS.host, recorder.recorder('host', 'The host', recorder.DESK));
    const maya = await open(WINDOWS.maya, recorder.recorder('guest', 'Maya, the guest', recorder.PHONE), MAYA_STYLE);
    learnCodes(maya, run.codes);
    if (ledger.real) countSaves(maya, run);
    await act(options, { host, maya, gate, watches: windows.map(({ watch }) => watch) }, recorder, run, ledger);
  } catch (error) {
    noteFailure(run, 0, error, ledger); // without a window there is no first step
  } finally {
    await closeAll({ windows, browser, gate, out: options.out }, run);
  }
}

/** The files of this folder, as evidenceProblem takes them. */
function filesIn(folder) {
  const files = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile());
  return files.map(({ name }) => {
    const bytes = readFileSync(join(folder, name));
    return { name, size: bytes.length, start: bytes.toString('hex', 0, 4) };
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const ledger = ledgerOf(argv);
  const options = readOptions(argv, ledger.settings, Date.now(), ledger);
  if (!namespacePossible()) stop(NOT_APART);
  const { out } = options;
  // The recorder asks this again when it makes the folder. Here it is asked for the sentence.
  const refusal = captureFolderProblem(out, ROOT);
  if (refusal) stop(`The folder for the pictures ${refusal}. Nothing was opened.`);
  const recorder = await loadRecorder(ledger);
  const run = {
    startedAt: new Date().toISOString(),
    finishedAt: null,
    build: buildName(process.env.USDC_BUILD),
    steps: ledger.steps.map(() => ({ result: 'not reached' })),
    proof: null,
    savedAt: null,
    saves: 0, // counted on Testnet only (countSaves)
    reopened: false,
    devices: null,
    gate: { passed: 0, refused: { outside: 0, otherPort: 0, malformed: 0 } },
    lastStepAt: null, // when the last recorded step ended, passed or not, by performance.now() and not the time of day
    filmKept: false, // whether a film is in the folder when all is closed
    films: null, // the length of each film and its decoded pictures, once both were played to their end
    problems: [], // sentences of this file, for what is wrong with the run beside a failed step
    codes: new Set(), // Maya's, in memory only: recordOf does not take them, and nothing prints them
  };
  process.env.RIG_CAPTURE_DIR = out; // this switches the recorder on, for this folder and no other
  try {
    recorder.describeCapture({ title: ledger.title, ledger: ledger.name, mark: recorder.mark, build: run.build });
  } catch {
    stop('The folder for the pictures could not be made. Nothing was opened.');
  }
  dropFilmsWhenToldToStop(out, run, ledger);

  await play(options, recorder, run, ledger);
  run.finishedAt = new Date().toISOString();
  const everyStep = everyStepPassed(run);
  // The second one asks for each file by its name. The recorder is told the two numbers as well and counts for itself
  // (`least` below). After a failed step the folder is not expected to be whole, so neither asks then.
  const { refused, refusedOutside } = run.gate;
  const own = [refusalProblem(refused, refusedOutside), everyStep ? evidenceProblem(filesIn(out), ledger) : null].filter(Boolean);
  run.problems.push(...own);
  const ended = everyStep && !run.problems.length ? 'passed' : 'failed';
  // What it answers has the journey's own problems among its own, because recordOf puts them into the record.
  const problems = recorder.finishCapture(ended, (result, known) => recordOf(run, result, known, ledger), {
    codes: run.codes,
    least: everyStep ? { pictures: ledger.steps.length, films: FILMS.length } : null,
    elsewhere: join(out, OUTCOME), // asked for by the recorder, and used only while it is off
  });
  dropUnfinished(out); // one that is still there was a problem just now, and may not stay

  for (const problem of problems) console.log(`PROBLEM · ${problem}`);
  const passed = ended === 'passed' && !problems.length;
  if (passed) {
    const { edition, collection, transaction } = run.proof;
    const said = ledger.real ? 'SAVED, SAYS THE PAGE' : 'SAVED';
    console.log(`${said} · edition ${edition}, collection ${collection}, ${ledger.proof.transaction.label.toLowerCase()} ${transaction}`);
  } else if (ledger.real) console.log(`NOTE · ${adviceAfterFailure(run.saves)}`);
  // What the recorder found, or what a window showed, or may have shown, when its film could no longer be given up.
  const late = Object.values(WINDOWS).flatMap(({ showedLate, unwatchedLate }) => [showedLate, unwatchedLate]);
  const unsafe = problems.some((problem) => !run.problems.includes(problem) || late.includes(problem));
  const folder = unsafe ? 'do not show this folder to anyone' : 'the pictures and videos';
  console.log(`${passed ? 'PASS' : 'FAIL'} · ${folder}: ${join(out, PAGE)}`);
  if (run.filmKept) console.log(FILMS_PRIVATE);
  return passed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(`FAIL · ${whyOf(error)}`);
    process.exitCode = 1;
  }
}
