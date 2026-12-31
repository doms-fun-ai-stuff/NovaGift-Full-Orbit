// The parts of demo-clicks.mjs that need no browser: which addresses and ports it accepts, the times it types, what it
// takes from the saved view, what it keeps, when Maya's window may be shown, how both windows are watched from frame to
// frame, and which films count as whole. Then what is different for Stellar Testnet, with stand-ins for the pages and without
// a network. Below them the loopback gate (loopback-gate.mjs), against small servers that the tests open on 127.0.0.1 and
// close again, and at the end the way from the browser's own network to the gate (gate-bridge.mjs), without the network
// itself. No browser and no bubblewrap is started, and nothing outside this computer is asked. That a real browser paints,
// watches and plays as the stand-ins here do is shown by a real walk only.
//   node --test scripts/pass-nft/demo-clicks.test.mjs
// It runs without tsx. So it also fails when demo-clicks.mjs loads the recorder, which is TypeScript, at its top.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import { PICTURE_NAME, SIMULATED, keepable, textProblems } from '../../tests/rig/support/capture-folder.mjs';
import { hideAndNameLedger } from '../../tests/rig/support/capture-safety.mjs';
import { ROOT, TESTNET_FRIENDBOT, TESTNET_HORIZON, TESTNET_SOROBAN_RPC } from '../rig/lib/config.mjs';
import {
  CODE_PICTURE, LEDGERS, MAYA_STYLE, NOT_IN_THE_PICTURE, NOT_SHOWN, OUTSIDE_NAMES, STEPS, STOPPED, WATCH, WINDOWS, Watch, act,
  adviceAfterFailure, askWatcher, asksToSave, beforeSavingProblem, browserPath, buildName, changedProblem, closeAll, closeWindows, codesIn,
  countSaves, eventTimes, everyCodeKnown, evidenceProblem, filmProblem, gatePorts, invitationIn, knownNotice, launchProblem, ledgerOf,
  linkProblem, loopbackOrigin, mayBeShown, onlyAddresses, openKeepsakeAgain, playFilms, playPieces, playThrough, privatePartShows,
  proofProblem, readOptions, recordOf, refusalProblem, saveKeepsake, savedViewProblem, saysOnline, tellOnline, valueAfter,
  watchEveryDocument, watchPage, watchProblem, whyOf, windowFor,
} from './demo-clicks.mjs';
import {
  BRIDGE_SERVER, devicesReported, makePrivateFolder, networkNamespace, onlyLoopback, readReport, startBridge, wrapperText, writeWrapper,
} from './gate-bridge.mjs';
import { GATE_BROWSER_ARGS, GATE_PROXY_BYPASS, gateDestination, startLoopbackGate } from './loopback-gate.mjs';

const NOW = Date.parse('2026-12-29T00:02:30.000Z'); // 7:02 PM on the 28th in Toronto
const WEB = 'http://127.0.0.1:25173';
const MAIL = 'http://127.0.0.1:24025';
const settings = () => ({ APP_BASE_URL: WEB, RESEND_BASE_URL: MAIL, HORIZON_URL: 'http://127.0.0.1:24080' });
const PROOF = { edition: '1', collection: 'after-hours-pilot', transaction: 'ab'.repeat(32) };

// Made-up codes in the forms of the real ones.
const INVITE = `${'Ab-_'.repeat(10)}xyz`;
const SESSION = `${'0Cd_'.repeat(10)}uvw`;
const ENTRY = `NGT1${'eF-9'.repeat(10)}rst`;
const LINK = `${WEB}/ticket?event=1#${INVITE}`;

/** The saved view as the page draws it, on a phone. */
const savedView = ({ edition = 1, more = '' } = {}) => `After Hours
Admitted 7:05 p.m. EST
Save as NFT
Simulation. No blockchain transaction is made.
Simulation: edition #${edition} is recorded for the wallet you chose. No blockchain was used. Checked 7:06 p.m. EST.
Wallet: GABCDE…UVWXYZ Test wallet
Edition number: ${edition}
Ledger: Simulation (no blockchain)
Simulated collection: after-hours-pilot
Simulated transaction: ${'ab'.repeat(32)}
Simulated ledger. This transaction is not on any blockchain.
The wallet type was not checked in this simulation.
${more}`;

/** The error that this throws. */
function errorOf(act) {
  try {
    act();
  } catch (error) {
    return error;
  }
  return assert.fail('nothing was thrown');
}

test('only an address on this computer is accepted', () => {
  assert.equal(loopbackOrigin(`${WEB}/studio/projects`, 'the web app'), WEB);
  assert.equal(loopbackOrigin('http://localhost:25173', 'the web app'), 'http://localhost:25173');
  const others = [
    'https://novagift.example', 'http://192.168.1.20:25173', 'http://127.0.0.1.example:25173', 'http://localhost@example.org',
    'ftp://127.0.0.1', '127.0.0.1:25173', '', undefined,
  ];
  for (const address of others) {
    assert.throws(() => loopbackOrigin(address, 'the web app'), /must be on this computer/, String(address));
  }
});

test('the addresses and the ports come from the rig\'s settings, and the folder from the time', () => {
  assert.deepEqual(readOptions([], settings, NOW), {
    web: WEB,
    mail: MAIL,
    out: join(ROOT, 'test-results/pass-nft/demo-clicks/2026-12-29T00-02-30-000Z'),
    ports: [25173, 24025, 24080],
  });
  const elsewhere = readOptions(['--origin', 'http://localhost:26173'], settings, NOW);
  assert.equal(elsewhere.web, 'http://localhost:26173');
  assert.ok(elsewhere.ports.includes(26173), 'the gate lets through the address that is opened');
  assert.equal(readOptions(['--out', 'somewhere'], settings, NOW).out, resolve('somewhere'));
});

test('without readable settings both addresses must be given, and only their ports are let through', () => {
  const unread = () => {
    throw new Error('/home/someone/.rig/sim.env does not exist yet');
  };
  const both = readOptions(['--origin', WEB, '--mail', MAIL], unread, NOW);
  assert.deepEqual([both.web, both.mail, both.ports], [WEB, MAIL, [25173, 24025]]);
  for (const argv of [[], ['--origin', WEB], ['--mail', MAIL]]) {
    const error = errorOf(() => readOptions(argv, unread, NOW));
    assert.match(error.message, /settings of the demo could not be read/);
    assert.equal(whyOf(error), error.message, 'a sentence of our own');
    assert.doesNotMatch(error.message, /someone/, 'without the words of the error behind it');
  }
});

test('a wrong option or address is refused in a sentence of our own', () => {
  for (const argv of [['--api', WEB], ['--origin'], ['somewhere']]) {
    const error = errorOf(() => readOptions(argv, settings, NOW));
    assert.equal(whyOf(error), 'The options are --origin, --mail and --out, each with a value. Nothing was opened.', argv.join(' '));
  }
  assert.throws(() => readOptions(['--origin', 'https://novagift.example'], settings, NOW), /must be on this computer/);
  assert.throws(() => readOptions([], () => ({ ...settings(), APP_BASE_URL: 'https://novagift.example' }), NOW), /must be on this computer/);
});

test('the gate lets through the ports of this computer that the settings name in a web address, each once', () => {
  const named = {
    APP_BASE_URL: WEB,
    API_URL: 'http://localhost:24000/api',
    HORIZON_URL: 'http://127.0.0.1:24080',
    SEVERAL: 'http://127.0.0.1:24090, http://127.0.0.1:25173',
    DATABASE_URL: 'postgresql://127.0.0.1:25432/novagift',
    PUBLIC_URL: 'https://horizon.example.org:8443',
    ANOTHER_COMPUTER: 'http://192.168.1.20:25999',
    NOWHERE: 'https://nothing.invalid:9443',
    NAME: 'NovaGift',
    NUMBER: '24111',
  };
  assert.deepEqual(gatePorts({ web: WEB, mail: MAIL }, named), [25173, 24025, 24000, 24080, 24090]);
});

test('an address without a port has the port of its scheme', () => {
  assert.deepEqual(gatePorts({ web: 'http://localhost', mail: 'https://127.0.0.1' }, {}), [80, 443]);
});

test('the event has begun and is not over, on the clock of the venue', () => {
  assert.deepEqual(eventTimes(NOW), {
    start: { date: '2026-12-28', time: '18:57' },
    end: { date: '2026-12-28', time: '23:02' },
    rsvp: { date: '2026-12-28', time: '22:02' },
  });
});

test('shortly after midnight the event began on the day before', () => {
  const { start, end } = eventTimes(Date.parse('2026-12-29T05:02:00.000Z'));
  assert.deepEqual(start, { date: '2026-12-28', time: '23:57' });
  assert.deepEqual(end, { date: '2026-12-29', time: '04:02' });
});

test('a line of the saved view gives its value, or nothing', () => {
  assert.equal(valueAfter('Simulated collection:', 'Simulated collection: after-hours-pilot'), 'after-hours-pilot');
  assert.equal(valueAfter('Simulated collection:', 'Simulated collection: '), '');
  assert.equal(valueAfter('Simulated collection:', 'Simulated transaction: abc'), '');
  assert.equal(valueAfter('Simulated collection:', 'Collection: after-hours-pilot'), '', 'a label that does not say simulated');
});

test('of a notice only the known beginning is repeated, and of any other one nothing', () => {
  const refused = 'Save as NFT is already switched on for another event or guest.';
  assert.equal(knownNotice(`  ${refused} Switch that off first.\n maya@inbox.test`), refused);
  const early = 'Save as NFT can be offered once this guest has accepted the invitation.';
  assert.equal(knownNotice(early), early);
  assert.equal(knownNotice('Saving is\n paused. Ask http://127.0.0.1:25173/ticket#abc'), 'Saving is paused');
  assert.equal(knownNotice('We could not save it as an NFT, because'), 'We could not save it as an NFT');
  for (const other of ['Sent to maya@inbox.test', `Notice: ${early}`, '']) assert.equal(knownNotice(other), 'another notice, not kept', other);
});

test('the three facts of a save pass in their form only, and a refused one is not repeated', () => {
  assert.equal(proofProblem(PROOF), null);
  assert.equal(proofProblem({ edition: '1234567890', collection: 'a', transaction: '0123456789abcdef'.repeat(4) }), null);
  const refused = {
    edition: ['0', '01', '+1', '-1', '1.0', '1e3', ' 1', '1\n', '12345678901', '', 1, null, undefined],
    collection: [
      'After-hours', 'after hours', 'after/hours', '-after', 'after_hours', 'a'.repeat(65), 'after-hours\n', '', null, undefined,
      `C${'A2'.repeat(27)}A`, // the address of a contract on a real network
    ],
    transaction: [
      'AB'.repeat(32), 'a'.repeat(63), 'a'.repeat(65), `0x${'ab'.repeat(31)}`, `${'ab'.repeat(32)}\n`, 'g'.repeat(64), '', null, undefined,
      `C${'A2'.repeat(27)}A`,
    ],
  };
  const labels = { edition: 'Edition number', collection: 'Simulated collection', transaction: 'Simulated transaction' };
  for (const [name, values] of Object.entries(refused)) {
    for (const value of values) {
      const problem = `the value after "${labels[name]}" does not have the form it must have, and is not kept`;
      assert.equal(proofProblem({ ...PROOF, [name]: value }), problem, `${name}: ${JSON.stringify(value)}`);
    }
  }
  assert.match(proofProblem(null), /does not have the form/);
});

test('the saved view passes when it calls itself a simulation in each of its four sentences', () => {
  assert.equal(savedViewProblem(savedView(), '1'), null);
  const sentences = [
    'Simulation. No blockchain transaction is made.',
    'Simulation: edition #1 is recorded for the wallet you chose. No blockchain was used.',
    'Ledger: Simulation (no blockchain)',
    'Simulated ledger. This transaction is not on any blockchain.',
  ];
  for (const sentence of sentences) {
    assert.match(savedViewProblem(savedView().replace(sentence, ''), '1'), /does not say/, sentence);
  }
  const other = savedViewProblem(savedView({ edition: 2 }), '1');
  assert.match(other, /edition #… is recorded/, 'the sentence must name the edition of the proof, and that is not repeated');
});

test('the saved view fails when anything else speaks of a real ledger', () => {
  const claims = ['Ledger: Stellar Testnet', 'Saved on the blockchain.', 'It is on-chain.', 'On a test network.', 'Open the explorer'];
  for (const more of claims) {
    assert.equal(savedViewProblem(savedView({ more }), '1'), 'the saved view speaks of a real ledger, although this is a simulation', more);
  }
});

test('of an error that is not our own, the words are never used', () => {
  const ours = errorOf(() => loopbackOrigin('elsewhere', 'the web app'));
  assert.equal(whyOf(ours), ours.message);
  const theirs = (name) => Object.assign(new Error('waiting for http://127.0.0.1:25173/ticket?event=1#abc'), { name });
  assert.equal(whyOf(theirs('TimeoutError')), 'something happened that this journey does not expect (TimeoutError)');
  for (const error of [theirs('maya@inbox.test'), theirs('Error'), 'maya@inbox.test', undefined, null]) {
    assert.equal(whyOf(error), 'something happened that this journey does not expect');
  }
});

test('the build is a commit as the runners name it, or "unknown"', () => {
  for (const commit of ['85becf8', '83f9523b4f5a041ad8b1a722e16ccc64013b0431']) assert.equal(buildName(commit), commit);
  for (const other of [undefined, '', '85becf', '85BECF8', 'main 85becf8', 'a'.repeat(41)]) assert.equal(buildName(other), 'unknown', other);
});

/** What a journey has gathered at its end: every step passed, unless `change` says otherwise. */
const gathered = (change = {}) => ({
  startedAt: '2026-12-29T00:02:30.000Z',
  finishedAt: '2026-12-29T00:04:00.000Z',
  savedAt: '2026-12-29T00:03:40.000Z',
  build: '85becf8',
  steps: STEPS.map(() => ({ result: 'pass' })),
  proof: PROOF,
  reopened: false,
  devices: ['lo'],
  gate: { passed: 640, refused: { outside: 0, otherPort: 0, malformed: 0 } },
  lastStepAt: 95_000, // by performance.now(), so no time of day
  filmKept: true,
  films: [{ file: 'host.webm', seconds: 92, frames: 2300 }, { file: 'guest.webm', seconds: 90, frames: 2250 }],
  problems: [],
  codes: new Set([INVITE, SESSION, ENTRY]),
  ...change,
});

test('the record of a passed run has the steps, the three facts, the films, the network and the gate\'s counts, and the recorder keeps it', () => {
  const record = recordOf(gathered(), 'passed', []);
  const { notAClickOrATypedField: notClicks, whatAPassDoesNotShow: notShown, ...rest } = record;
  const said = { step: 'keepsake-saved', who: 'guest', at: '2026-12-29T00:03:40.000Z' };
  assert.deepEqual(rest, {
    schema: 1,
    journey: 'keepsake-by-clicks',
    ledger: 'simulation',
    build: '85becf8',
    startedAt: '2026-12-29T00:02:30.000Z',
    finishedAt: '2026-12-29T00:04:00.000Z',
    result: 'passed',
    problems: [],
    whatThePagesSaid: [
      { ...said, what: 'Edition number', text: '1' },
      { ...said, what: 'Simulated collection', text: 'after-hours-pilot' },
      { ...said, what: 'Simulated transaction', hash: 'ab'.repeat(32) },
    ],
    whatTheLedgerSays: {
      askedByTheJourney: 'nothing',
      meaning:
        'This journey asked the ledger nothing, so no word of the ledger itself is kept here. ' +
        'The ledger is a stand-in on this computer, and what it answers is seen only as the pages themselves show it.',
    },
    steps: STEPS.map(({ name }, index) => ({ step: index + 1, name, result: 'pass' })),
    filmsArePrivateEvidence: 'The films are private evidence and may hold private codes: do not show them.',
    filmsPlayedNotLookedThrough: {
      meaning:
        'When both windows were closed, this browser played each video to its end. ' +
        'Nobody looked through their pictures for what nobody may see.',
      films: [{ file: 'host.webm', seconds: 92, frames: 2300 }, { file: 'guest.webm', seconds: 90, frames: 2250 }],
    },
    browserNetwork: {
      devices: ['lo'],
      meaning:
        'The browser ran in a network namespace of its own whose only device was loopback. ' +
        'Over a network it reached this computer only through the gate.',
    },
    gate: { passed: 640, refused: { outside: 0, otherPort: 0, malformed: 0 } },
  });
  assert.equal(notClicks.length, 6);
  assert.match(notClicks.at(-1), /^Every page is told that the browser is online\./);
  assert.deepEqual(notShown, [...NOT_SHOWN]);
  const kept = keepable(record, gathered().codes);
  assert.deepEqual(kept.problems, []);
  assert.deepEqual(JSON.parse(kept.text), record);
});

test('the record of a failed run says where and why it stopped, what was not reached, and that the event was opened again', () => {
  const error = errorOf(() => loopbackOrigin('elsewhere', 'the web app'));
  const steps = STEPS.map((_, index) => ({ result: index < 5 ? 'pass' : 'not reached' }));
  steps[5] = { result: 'fail', error };
  const problems = ['the folder was not checked to its end'];
  const record = recordOf(gathered({ steps, proof: null, savedAt: null, reopened: true }), 'failed', problems);
  assert.deepEqual([record.result, record.problems, record.whatThePagesSaid], ['failed', problems, []]);
  assert.deepEqual(record.steps.map(({ result }) => result), [...Array(5).fill('pass'), 'fail', ...Array(5).fill('not reached')]);
  assert.deepEqual(record.steps[5], { step: 6, name: 'admitted-at-the-door', result: 'fail', why: error.message });
  assert.equal(record.notAClickOrATypedField.length, 7);
  assert.match(record.notAClickOrATypedField.at(-1), /opened the event's address again/);
  assert.deepEqual(keepable(record).problems, problems);
});

test('a problem of the journey\'s own stands in the record after the recorder\'s, once, and the recorder then says "failed"', () => {
  const refused = { outside: 2, otherPort: 1, malformed: 0 };
  const own = refusalProblem(refused);
  const run = gathered({ gate: { passed: 640, refused }, problems: [own] });
  const record = recordOf(run, 'passed', ['the folder was not checked to its end']);
  assert.deepEqual(record.problems, ['the folder was not checked to its end', own]);
  assert.deepEqual(record.gate, { passed: 640, refused });
  assert.deepEqual(recordOf(run, 'passed', record.problems).problems, record.problems, 'the recorder asks for the record twice');
  assert.equal(JSON.parse(keepable(recordOf(run, 'passed', [])).text).result, 'failed');
});

test('a page that is told so says that the browser is online, whatever the browser says, and nothing else of it is touched', () => {
  class Navigator {
    get onLine() { return false; }
    get language() { return 'en-CA'; }
  }
  const before = globalThis.window;
  globalThis.window = { Navigator, navigator: new Navigator() };
  try {
    assert.equal(globalThis.window.navigator.onLine, false);
    tellOnline();
    assert.equal(globalThis.window.navigator.onLine, true);
    assert.equal(globalThis.window.navigator.language, 'en-CA');
    assert.deepEqual(Object.getOwnPropertyNames(Navigator.prototype).sort(), ['constructor', 'language', 'onLine']);
  } finally {
    if (before === undefined) delete globalThis.window;
    else globalThis.window = before;
  }
});

test('a run whose browser never had a network of its own does not say that it had one', () => {
  assert.equal(recordOf(gathered({ devices: null }), 'failed', []).browserNetwork, null);
});

test('a run whose films were not played does not say that they were, and of a film only two whole numbers are kept', () => {
  assert.equal(recordOf(gathered({ films: null }), 'failed', []).filmsPlayedNotLookedThrough, null);
  const alien = 'ALIEN http://127.0.0.1:25173/ticket?event=1#abc';
  const films = [{ file: 'guest.webm', seconds: alien, frames: 1.5, path: alien }, { file: alien, seconds: 1, frames: 1 }];
  const kept = recordOf(gathered({ films }), 'failed', []).filmsPlayedNotLookedThrough.films;
  assert.deepEqual(kept, [{ file: 'host.webm', seconds: null, frames: null }, { file: 'guest.webm', seconds: null, frames: null }]);
});

test('the record of a run that keeps a film calls the films private evidence, passed or failed, and that of a run without one does not', () => {
  const sentence = 'The films are private evidence and may hold private codes: do not show them.';
  const failed = gathered({ films: null, problems: [WINDOWS.host.notClosed] });
  for (const [run, result] of [[gathered(), 'passed'], [failed, 'failed']]) {
    const kept = JSON.parse(keepable(recordOf(run, result, []), run.codes).text);
    assert.deepEqual([kept.result, kept.filmsArePrivateEvidence], [result, sentence]);
  }
  assert.equal(recordOf(gathered({ films: null, filmKept: false }), 'failed', []).filmsArePrivateEvidence, null);
});

test('what a pass does not show stands in the record and below the pictures it is about', () => {
  assert.equal(NOT_SHOWN.length, 4);
  for (const word of [/owner .* Nobody checked/, /No code was scanned/, /wallet of their own/, /stand-in on this computer/]) {
    assert.equal(NOT_SHOWN.filter((sentence) => word.test(sentence)).length, 1, String(word));
  }
  const captionOf = (step) => STEPS.find(({ name }) => name === step).caption;
  assert.match(captionOf('admitted-at-the-door'), /No code was scanned/);
  assert.match(captionOf('wallet-to-confirm'), /No person signs with a wallet of their own/);
  assert.match(captionOf('keepsake-saved'), /a stand-in on this computer\. The owner is what the page says and was not checked independently\.$/);
});

/** Every caption that the journey can write: those of the steps on both ledgers, and that of a step that stopped it. */
const everyCaption = () => {
  const steps = Object.values(LEDGERS).flatMap((ledger) => ledger.steps.map(({ name, caption }) => [`${ledger.name}, ${name}`, caption]));
  return [...steps, ['stopped', STOPPED]];
};
const shownIn = (caption) => caption.split(NOT_IN_THE_PICTURE)[0];

test('each caption says first what its picture shows and then, after the same words every time, what is not in it', () => {
  assert.equal(NOT_IN_THE_PICTURE, ' · Not in the picture: ');
  for (const [name, caption] of everyCaption()) {
    const parts = caption.split(NOT_IN_THE_PICTURE);
    assert.equal(parts.length, 2, name);
    for (const part of parts) assert.match(part, /^\S.{10,}\S$/, name);
    assert.doesNotMatch(parts[0], /\.$/, `${name}: the first part ends with the words between`);
    assert.match(parts[1], /[^.]\.$/, `${name}: the second ends with a full stop, before what the recorder adds`);
    assert.ok(caption.length <= 360, `${name}: ${caption.length} signs`); // the recorder has no limit, but a reader has
    assert.deepEqual(textProblems(JSON.stringify({ caption: `${caption} ${SIMULATED}` })), [], name);
    // Looked for in the pictures of a whole run and not found there, so none of it is said to be seen.
    assert.doesNotMatch(parts[0], /Midnight Vinyl|accepted|by (her )?name|scan|stand-in|this computer|own mail inbox/, name);
  }
});

test('what a caption puts in quotation marks as shown is what the app writes there', () => {
  const tickets = 'src/pages/tickets';
  const sources = {
    'Event created': [`${tickets}/TicketEventPage.tsx`, 'title="Event created"'],
    Invited: [`${tickets}/ticketUi.tsx`, 'INVITED: { label: \'Invited\''],
    Confirmed: [`${tickets}/ticketUi.tsx`, 'CONFIRMED: { label: \'Confirmed\''],
    'Email sent': [`${tickets}/ticketUi.tsx`, 'SENT: { label: \'Email sent\''],
    'Checked in': [`${tickets}/GuestRoster.tsx`, 'Checked in {formatInZone(guest.checkedInAt'],
    'You are invited': ['server/src/lib/tickets/emails.ts', 'heading = \'You are invited\''],
    'Show ticket': [`${tickets}/pass/PassActions.tsx`, '<QrCode /> Show ticket'],
    'This page offered Save as NFT to Maya Chen.': [`${tickets}/GuestRoster.tsx`, 'This page offered Save as NFT to {guest.name}.'],
    'On this copy it is a simulation: no blockchain is used.': [`${tickets}/GuestRoster.tsx`],
    'Save as NFT is not offered to anyone in this event now.': [`${tickets}/GuestRoster.tsx`],
    ADMIT: [`${tickets}/doorOutcome.ts`, 'title: \'ADMIT\', action: \'Let this guest in.\', name: d.name'],
    'Let this guest in.': [`${tickets}/doorOutcome.ts`],
    'Your keepsake': [`${tickets}/pass/PassDialog.tsx`, 'perk: \'Your keepsake\''],
    'Save as NFT': [`${tickets}/pass/nft/NftEntry.tsx`, ': \'Save as NFT\'}'],
    'Optional. A simulation: no blockchain is used here.': [`${tickets}/pass/nft/NftEntry.tsx`],
    'Optional. A public collectible in your own wallet.': [`${tickets}/pass/nft/NftEntry.tsx`],
    'Simulation. No blockchain transaction is made.': [`${tickets}/pass/nft/nftFlow.ts`],
    'This keepsake will be sent to': [`${tickets}/pass/nft/nftFlow.ts`],
    'Test wallet': [`${tickets}/pass/nft/SaveAsNft.tsx`, '<span className="pw-nft-tag">Test wallet</span>'],
    'This cannot be changed later.': [`${tickets}/pass/nft/SaveAsNft.tsx`],
    'Simulated ledger. This transaction is not on any blockchain.': [`${tickets}/pass/nft/SaveAsNft.tsx`],
    'Ledger: Stellar Testnet': [`${tickets}/pass/nft/SaveAsNft.tsx`, 'Ledger: {request.ledgerLabel}'], // the label is looked for below
    'was issued to your wallet and was there when we checked.': ['server/src/lib/tickets/nft/view.ts'],
  };
  const quoted = new Set(everyCaption().flatMap(([, caption]) => [...shownIn(caption).matchAll(/"([^"]+)"/g)].map(([, words]) => words)));
  assert.deepEqual([...quoted].sort(), Object.keys(sources).sort(), 'each is looked for, and none that no caption says any more');
  for (const [words, [file, written = words]] of Object.entries(sources)) {
    assert.ok(readFileSync(join(ROOT, file), 'utf8').replace(/\s+/g, ' ').includes(written), `"${words}" in ${file}`);
  }
});

test('what the ledger says has a part of its own beside what the pages said: that the journey asked it nothing, on both ledgers', () => {
  for (const [name, ledger] of Object.entries(LEDGERS)) {
    for (const result of ['passed', 'failed']) {
      const run = gathered({ steps: ledger.steps.map(() => ({ result: result === 'passed' ? 'pass' : 'not reached' })), saves: 0, proof: null });
      const record = recordOf(run, result, [], ledger);
      const names = Object.keys(record);
      assert.equal(names.indexOf('whatTheLedgerSays'), names.indexOf('whatThePagesSaid') + 1, name);
      const { askedByTheJourney, meaning, command, ...more } = record.whatTheLedgerSays;
      assert.deepEqual([askedByTheJourney, more], ['nothing', {}], name);
      assert.match(meaning, /^This journey asked .* nothing, so no word of the ledger itself is kept here\. /, name);
      assert.equal(command, { simulation: undefined, testnet: 'npm run keepsake:testnet -- verify <number>' }[name]);
      const kept = keepable(record, run.codes);
      assert.deepEqual([kept.problems, JSON.parse(kept.text).whatTheLedgerSays], [[], record.whatTheLedgerSays], name);
    }
  }
  assert.match(LEDGERS.simulation.ledgerSays.meaning, /a stand-in on this computer, and what it answers is seen only as the pages /);
  // The page of the pictures says that the two stand apart in the record. The names are those of the judge's journey.
  const recorder = readFileSync(join(ROOT, 'tests/rig/support/capture-folder.mjs'), 'utf8');
  assert.ok(recorder.includes('What the pages said and what the ledger says stand apart in'));
  const judge = readFileSync(join(ROOT, 'tests/rig/support/judge-journey.ts'), 'utf8');
  for (const name of ['whatThePagesSaid: ', 'whatTheLedgerSays: ']) assert.ok(judge.includes(name), name);
  assert.ok(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts['keepsake:testnet'], 'the command is there');
});

test('the gate refused nothing, or the run does not pass and says how often and nothing else', () => {
  assert.equal(refusalProblem({ outside: 0, otherPort: 0, malformed: 0 }), null);
  const counts = [[1, 0, 0], [0, 2, 0], [0, 0, 3], [4, 5, 6]];
  for (const [outside, otherPort, malformed] of counts) {
    assert.equal(
      refusalProblem({ outside, otherPort, malformed, address: 'ALIEN' }),
      `the gate refused what the browser asked for: ${outside} outside this computer, ${otherPort} at another port of it, ${malformed} malformed`,
    );
  }
});

test('a pass needs a picture of every step and a film of each person, each one whole at its beginning', () => {
  const png = (name) => ({ name, size: 90_000, start: '89504e47' });
  const film = (name) => ({ name, size: 900_000, start: '1a45dfa3' });
  const names = STEPS.map(({ name }, index) => `${String(index + 1).padStart(2, '0')}-${name}.png`);
  const whole = [...names.map(png), film('host.webm'), film('guest.webm'), { name: 'index.json', size: 9, start: '7b0a2020' }];
  assert.equal(evidenceProblem(whole), null);
  const swapped = (name, change) => whole.map((file) => (file.name === name ? { ...file, ...change } : file));
  const broken = {
    'one picture less': whole.slice(1),
    'a picture of another step': swapped(names[4], { name: '05-stopped.png' }),
    'a picture that is none': swapped(names[10], { start: '3c68746d' }),
    'an empty picture': swapped(names[0], { size: 0, start: '' }),
    'no film of the host': whole.filter(({ name }) => name !== 'host.webm'),
    'no film of Maya': swapped('guest.webm', { name: 'guest-2.webm' }),
    'an empty film': swapped('guest.webm', { size: 0, start: '' }),
    'a film of four bytes': swapped('guest.webm', { size: 4 }),
    'a film that is none': swapped('host.webm', { start: '89504e47' }),
  };
  for (const [name, files] of Object.entries(broken)) assert.match(evidenceProblem(files) ?? 'nothing', /^the folder holds 12 of the 13 files/, name);
  assert.match(evidenceProblem([]), /^the folder holds 0 of the 13 files/);
});

test('nothing that a page, an error or the environment says gets into the record', () => {
  const alien = 'ALIEN http://127.0.0.1:25173/ticket?event=1#abc';
  const steps = STEPS.map(() => ({ result: alien, name: alien, why: alien }));
  steps[0] = { result: 'pass', name: alien, why: alien, error: new Error(alien) };
  steps[1] = { result: 'fail', name: alien, why: alien, error: Object.assign(new Error(alien), { name: alien }) };
  const refused = { outside: alien, otherPort: 1.5, malformed: null, [alien]: 1 };
  const codes = new Set([alien]);
  const run = gathered({ steps, build: alien, notice: alien, reopened: alien, codes, gate: { passed: alien, refused, asked: [alien] } });
  for (const name of ['edition', 'collection', 'transaction']) {
    const record = recordOf({ ...run, proof: { ...PROOF, [name]: alien } }, 'failed', []);
    assert.doesNotMatch(JSON.stringify(record), /ALIEN/, name);
    assert.deepEqual(record.whatThePagesSaid, [], 'one fact without its form, and none is kept');
  }
  const record = recordOf({ ...run, proof: { ...PROOF, notice: alien } }, 'failed', []);
  assert.doesNotMatch(JSON.stringify(record), /ALIEN/);
  assert.deepEqual(record.steps.slice(0, 3), [
    { step: 1, name: 'event-created', result: 'pass' },
    { step: 2, name: 'guest-invited', result: 'fail', why: 'something happened that this journey does not expect' },
    { step: 3, name: 'invitation-email', result: 'not reached' },
  ]);
  assert.deepEqual(record.gate, { passed: null, refused: { outside: null, otherPort: null, malformed: null } });
});

test('each step has a name and words that the recorder takes for its picture', () => {
  assert.equal(STEPS.length, 11);
  assert.equal(new Set(STEPS.map(({ name }) => name)).size, STEPS.length);
  for (const [index, { name, caption }] of STEPS.entries()) {
    assert.match(`${String(index + 1).padStart(2, '0')}-${name}`, PICTURE_NAME);
    assert.deepEqual(textProblems(JSON.stringify({ step: `${index + 1}. ${name}`, caption: `${caption} ${SIMULATED}` })), [], name);
  }
});

test('the invitation email shows its link in one place, and that place is hidden in Maya\'s window', () => {
  const template = readFileSync(join(ROOT, 'server/src/lib/tickets/emails.ts'), 'utf8');
  const shown = template.match(/<[^<>]*>\$\{url\}/g);
  assert.equal(shown?.length, 1);
  assert.match(shown[0], /^<a class="ng-link" /);
  assert.ok(MAYA_STYLE.some((rule) => /^a\.ng-link \{ opacity: 0 !important;/.test(rule)));
});

test('the dark behind a sheet of the pass begins where the recorder\'s strip ends', () => {
  const strip = /height: (\d+)px !important/.exec(hideAndNameLedger('the ledger').css.split('\n').find((rule) => rule.startsWith(':root::after')));
  assert.ok(MAYA_STYLE.includes(`.pw-dialog::backdrop { inset: ${strip[1]}px 0 0 0 !important; }`));
});

test('each place where the app draws the code of a ticket is hidden in Maya\'s window', () => {
  assert.equal(CODE_PICTURE, 'img[alt^="Entry QR code"]');
  assert.ok(MAYA_STYLE.some((rule) => rule.startsWith(`${CODE_PICTURE} { opacity: 0 !important;`)));
  // The two pages that draw it, and the third user of the QR library, which draws a door's link for the staff. A new one shows here.
  const folder = join(ROOT, 'src/pages/tickets');
  const sources = readdirSync(folder, { recursive: true }).filter((name) => /(?<!\.test)\.tsx?$/.test(name));
  const drawing = sources.filter((name) => readFileSync(join(folder, name), 'utf8').includes('QRCode.toDataURL('));
  assert.deepEqual(drawing.sort(), ['GuestTicketPage.tsx', 'LiveDoorStaff.tsx', 'pass/PassWalletPage.tsx']);
  const pictures = { 'GuestTicketPage.tsx': 'alt={`Entry QR code for ${event.name}`}', 'pass/visual/PassStage.tsx': 'alt="Entry QR code"' };
  for (const [name, alt] of Object.entries(pictures)) {
    assert.ok(readFileSync(join(folder, name), 'utf8').includes(alt), name);
  }
});

test('the private part of the invitation\'s link is found in the form that the server gives it, and in no other', () => {
  const server = readFileSync(join(ROOT, 'server/src/routes/tickets.ts'), 'utf8');
  assert.ok(server.includes('/ticket?event=${encodeURIComponent(eventId)}#${invite}`'), 'the server\'s own form');
  assert.equal(invitationIn(LINK), INVITE);
  const others = [
    `${WEB}/ticket?event=1`, `${WEB}/ticket?event=1#`, `${LINK}x`, LINK.slice(0, -1), `${WEB}/ticket#${INVITE}`, `${WEB}/other?event=1#${INVITE}`,
    '', null, undefined,
  ];
  for (const href of others) assert.equal(invitationIn(href), null, String(href));
});

test('the codes of a guest are found in the server\'s answers by the forms that the server gives them', () => {
  const server = readFileSync(join(ROOT, 'server/src/lib/tickets/credentials.ts'), 'utf8');
  for (const form of ['[A-Za-z0-9_-]{43}$/', '\'NGT1\'', '.digest(\'base64url\')']) assert.ok(server.includes(form), form);
  const event = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'After Hours', startsAt: '2026-12-28T23:57:00.000Z' };
  assert.deepEqual(codesIn(JSON.stringify({ session: SESSION, event, guest: { name: 'Maya Chen', code: ENTRY } })), [SESSION, ENTRY]);
  assert.deepEqual(codesIn(JSON.stringify({ event, hash: 'ab'.repeat(32), wallet: `G${'A2'.repeat(27)}A`, code: null })), []);
  assert.deepEqual(codesIn(''), []);
});

test('all of Maya\'s codes are known only with her invitation, her session and the code of her ticket', () => {
  assert.equal(everyCodeKnown(new Set([INVITE, SESSION, ENTRY])), true);
  for (const some of [[], [INVITE], [INVITE, SESSION], [INVITE, ENTRY], [ENTRY, `NGT1${INVITE}`], [INVITE, SESSION, 'NGT1']]) {
    assert.equal(everyCodeKnown(new Set(some)), false, `${some.length} of them`);
  }
});

/**
 * Makes this the page that a function for a page finds: the addresses of its links, its texts and its fields as [words,
 * whether they are drawn], and for each picture of a code whether it is drawn. It has only what is asked of it.
 */
function pageWith(t, { links = [], texts = [], fields = [], pictures = [] }) {
  const element = (drawn, more = {}) => ({ checkVisibility: ({ opacityProperty } = {}) => drawn || !opacityProperty, ...more });
  const nodes = texts.map(([data, drawn]) => ({ data, parentElement: element(drawn) }));
  const places = {
    'a[href*="/ticket"][href*="#"]': links.filter((href) => /\/ticket.*#/.test(href)).map((href) => ({ getAttribute: () => href })),
    'input, textarea': fields.map(([value, drawn]) => element(drawn, { value })),
    [CODE_PICTURE]: pictures.map((drawn) => element(drawn)),
  };
  globalThis.document = {
    body: {},
    querySelectorAll: (selector) => places[selector] ?? assert.fail(`the page is asked for "${selector}"`),
    // Each look has a walk of its own, because a page is looked through more than once.
    createTreeWalker: () => {
      let at = -1;
      return {
        nextNode: () => (at += 1) < nodes.length,
        get currentNode() {
          return nodes[at];
        },
      };
    },
  };
  t.after(() => {
    delete globalThis.document;
  });
}

test('a page of Maya\'s on which something private can be read is noticed, also when nothing of it is known', (t) => {
  const opening = ['Open your invitation', true];
  const nothingKnown = [
    ['an email with its link hidden', { links: [LINK, LINK], texts: [opening, [LINK, false]] }, false],
    ['an email with its link shown', { links: [LINK, LINK], texts: [opening, [LINK, true]] }, true],
    ['the link in two pieces', { texts: [[LINK.slice(0, -30), true], [LINK.slice(-30), true]] }, true],
    ['the link of another page without a query', { texts: [[`${WEB}/ticket#${INVITE}`, true]] }, true],
    ['the private part without its address', { links: [LINK], texts: [[`Your code is ${INVITE}`, true]] }, true],
    ['the inbox', { texts: [['maya@inbox.test', true], ['You are invited: After Hours', true]] }, false],
    ['a page with a short mark in a link', { links: [`${WEB}/tickets/help#top`], texts: [['Back to top of the ticket #1', true]] }, false],
    ['a page with nothing on it', {}, false],
    ['a drawn picture of a code', { pictures: [false, true] }, true],
    ['a hidden picture of a code', { pictures: [false] }, false],
  ];
  const known = [INVITE, SESSION, ENTRY];
  const allKnown = [
    ['the ticket\'s code', { texts: [[`Code: ${ENTRY}`, true]] }, true],
    ['the ticket\'s code in groups and small letters', { texts: [[ENTRY.toLowerCase().match(/.{1,4}/g).join(' - '), true]] }, true],
    ['the session in a field', { fields: [[SESSION, true]] }, true],
    ['the session in a hidden field', { fields: [[SESSION, false]] }, false],
    ['the ticket\'s code hidden', { texts: [['After Hours', true], [ENTRY, false]] }, false],
  ];
  for (const [codes, cases] of [[[], nothingKnown], [known, allKnown]]) {
    for (const [name, page, answer] of cases) {
      pageWith(t, page);
      assert.equal(privatePartShows({ known: codes, picture: CODE_PICTURE }), answer, name);
    }
  }
});

/**
 * What a page answers that says the browser is online, is watched and shows nothing private: yes to the first question, yes to
 * the one to its watcher, no to the look through it.
 */
const onlineAndNothingPrivate = async (asked) => asked === saysOnline || asked === askWatcher;

/** A page on which everything is there at once and every press works. `other` is what this one does in another way. */
function willingPage(other = {}) {
  let open = true;
  const done = async () => {};
  const answers = {
    waitFor: done, click: done, fill: done, selectOption: done, goto: done, evaluate: onlineAndNothingPrivate, isVisible: async () => true,
    getAttribute: async () => LINK, url: () => `${WEB}/studio/events/1`, isClosed: () => !open, close: async () => { open = false; },
    context: () => ({ pages: () => [page] }), frames: () => [page], mainFrame: () => page, ...other,
  };
  // Whatever else it is asked for is a place on it, which does the same. It is no promise, so it has no `then`.
  const page = new Proxy({}, { get: (_, name) => (name === 'then' ? undefined : answers[name] ?? (() => page)) });
  return page;
}

/** The watch over this page as the window of this person. */
const watchOver = (person, page, codes) => Object.assign(new Watch(person, codes), { page });

/**
 * The journey with these two pages: which pictures it takes, and what it gathers. `over` gives the watches over them from the
 * codes that the journey is learning. The tests that are not about the watch have none.
 */
async function acted(host, maya, over = () => []) {
  const pictures = [];
  const recorder = { capture: async (_page, name) => pictures.push(name) };
  const run = gathered({ steps: STEPS.map(() => ({ result: 'not reached' })), proof: null, codes: new Set() });
  await act({ web: WEB, mail: MAIL }, { host, maya, gate: { counts: () => ({ passed: 1 }) }, watches: over(run.codes) }, recorder, run);
  return { pictures, run };
}

const gone = async () => { throw new Error('net::ERR_CONNECTION_REFUSED'); };

test('a step of Maya\'s that fails before anything was looked at gives no picture of a page that may show something private', async () => {
  const cannotAnswer = async () => { throw new Error('Execution context was destroyed'); };
  for (const evaluate of [async () => true, async () => undefined, cannotAnswer]) {
    const host = willingPage();
    const maya = willingPage({ goto: gone, evaluate });
    const { pictures, run } = await acted(host, maya);
    assert.equal(whyOf(run.steps[2].error), 'the demo\'s mail inbox did not open', 'the step says why it failed');
    assert.deepEqual(pictures, ['01-event-created', '02-guest-invited']);
    assert.deepEqual([host.isClosed(), maya.isClosed()], [false, true]);
    assert.equal(run.problems.length, 1);
    assert.match(run.problems[0], /^Maya's window may show her private link or her code, or could not be looked through/);
  }
});

test('a first page that says the browser is offline stops the journey there, the host\'s at step 1 and Maya\'s at step 3', async () => {
  const cannotAnswer = async () => { throw new Error('Execution context was destroyed'); };
  for (const evaluate of [async () => false, async () => undefined, cannotAnswer]) {
    const { pictures, run } = await acted(willingPage({ evaluate }), willingPage());
    assert.match(whyOf(run.steps[0].error), /^the host's page says that the browser is offline, so the door would not scan/);
    assert.deepEqual([run.steps[1].result, pictures], ['not reached', ['01-stopped']]);
  }
  // Maya's page says offline, and to the look through it that nothing private shows.
  const { pictures, run } = await acted(willingPage(), willingPage({ evaluate: async () => false }));
  assert.match(whyOf(run.steps[2].error), /^Maya's page says that the browser is offline, so the door would not scan/);
  assert.deepEqual([run.steps[3].result, pictures], ['not reached', ['01-event-created', '02-guest-invited', '03-stopped']]);
});

test('a step of Maya\'s that fails gives its picture when the look through her page finds nothing private', async () => {
  const maya = willingPage({ goto: gone });
  const { pictures, run } = await acted(willingPage(), maya);
  assert.deepEqual(pictures, ['01-event-created', '02-guest-invited', '03-stopped']);
  assert.deepEqual([maya.isClosed(), run.problems], [false, []]);
});

test('a step that passes is no pass when Maya\'s page may show something private at that moment', async () => {
  const maya = willingPage({ evaluate: async () => true });
  const { pictures, run } = await acted(willingPage(), maya);
  assert.deepEqual(pictures, ['01-event-created', '02-guest-invited']);
  assert.match(whyOf(run.steps[2].error), /nothing recorded of her is kept$/);
  assert.equal(maya.isClosed(), true);
});

test('when Maya\'s private link cannot be read from her email, both windows are closed and nothing is kept', async () => {
  for (const getAttribute of [async () => `${WEB}/ticket?event=1`, async () => null, gone]) {
    const [host, maya] = [willingPage(), willingPage({ getAttribute })];
    const { pictures, run } = await acted(host, maya);
    assert.match(whyOf(run.steps[2].error), /^one of Maya's private codes could not be read/);
    assert.deepEqual([host.isClosed(), maya.isClosed()], [true, true]);
    assert.deepEqual(pictures, ['01-event-created', '02-guest-invited'], 'taken before, and given up by the recorder with the windows');
  }
});

test('Maya\'s page is looked through with the codes that are known by then, and one that does not answer is not shown', async (t) => {
  const alive = setInterval(() => {}, 5); // the wait itself keeps no process running
  t.after(() => clearInterval(alive));
  let asked;
  const run = gathered();
  const evaluate = async (_look, about) => {
    asked = about;
    return false;
  };
  assert.equal(await mayBeShown(willingPage({ evaluate }), run), true);
  assert.deepEqual(asked, { known: [INVITE, SESSION, ENTRY], picture: CODE_PICTURE });
  const silent = willingPage({ evaluate: () => new Promise(() => {}) });
  assert.equal(await mayBeShown(silent, run, 20), false);
  assert.deepEqual([silent.isClosed(), run.problems.length], [true, 1]);
  assert.equal(await mayBeShown(silent, run), false, 'a window that is closed is not looked through again');
  assert.equal(run.problems.length, 1);
});

// ---------------------------------------------------------------- the watch from frame to frame

/** These words as a page hands them over. */
const plain = (words) => words.replace(/[\s-]+/g, '').toUpperCase();

/**
 * The parts of a browser that the watcher in a page uses, beside the document (pageWith). `frame` makes one frame: every
 * callback that was asked for by then, in that order, and then what was posted meanwhile. `changed` says that a script has
 * changed the page. `handed` is what came out of the page by `way`.
 */
function pageThatPaints(t, { way, protocol = 'http:', paints = [] } = {}) {
  const handed = [];
  const posted = [];
  let callbacks = [];
  let changed = null;
  globalThis.window = {
    location: { protocol },
    performance: { getEntriesByType: () => paints },
    requestAnimationFrame: (callback) => callbacks.push(callback),
    MutationObserver: class {
      constructor(callback) { changed = callback; }
      observe() {}
    },
    MessageChannel: class {
      port1 = {};
      port2 = { postMessage: () => posted.push(() => this.port1.onmessage()) };
    },
    [WATCH]: way ?? (async (what) => { handed.push(what); }),
  };
  t.after(() => {
    delete globalThis.window;
  });
  const frame = () => {
    const now = callbacks;
    callbacks = [];
    for (const callback of now) callback();
    for (const arrives of posted.splice(0)) arrives();
  };
  return { handed, frame, changed: () => changed() };
}

const startWatcher = (look = privatePartShows) => watchPage(look, { name: WATCH, picture: CODE_PICTURE });
const OPENING = ['After Hours', true];

test('a page hands over what can be read when it differs from the frame before, so what was there for one frame is known', (t) => {
  pageWith(t, { texts: [OPENING] });
  const page = pageThatPaints(t);
  startWatcher();
  assert.deepEqual(page.handed, [{ began: true, late: false }], 'before the first frame');
  page.frame();
  page.frame();
  pageWith(t, { texts: [OPENING, [ENTRY, true]] });
  page.frame();
  pageWith(t, { texts: [OPENING, [ENTRY, false]] });
  page.frame();
  assert.deepEqual(page.handed.slice(1), [{ text: 'AFTERHOURS' }, { text: `AFTERHOURS${plain(ENTRY)}` }, { text: 'AFTERHOURS' }]);
  const watch = new Watch(WINDOWS.maya, new Set([ENTRY]));
  const answers = page.handed.map((what) => {
    watch.handed(what);
    return watch.showed();
  });
  assert.deepEqual(answers, [false, false, true, true], 'and it is not forgotten');
});

test('what a script shows and takes away again within the making of one frame is looked at, and what needs no code is a yes, once', (t) => {
  pageWith(t, {});
  const page = pageThatPaints(t);
  startWatcher();
  const change = (shown) => {
    pageWith(t, shown);
    page.changed();
  };
  // Between two frames nothing is painted, so nothing is looked at.
  change({ texts: [[SESSION, true]] });
  change({});
  page.frame();
  assert.deepEqual(page.handed.slice(1), []);
  // Both callbacks come after the watcher's own in the same frame.
  globalThis.window.requestAnimationFrame(() => change({ texts: [[LINK, true]] }));
  globalThis.window.requestAnimationFrame(() => change({ pictures: [true] }));
  page.frame();
  assert.deepEqual(page.handed.slice(1), [{ text: plain(LINK) }, { showed: true }, { text: '' }]);
  const watch = new Watch(WINDOWS.host, new Set());
  watch.handed({ showed: true });
  assert.equal(watch.showed(), true, 'without any code known');
});

test('a page answers for its watcher after one more frame, when all it handed over has arrived, and not at all when that was refused', async (t) => {
  pageWith(t, { texts: [OPENING] });
  const arrive = [];
  const page = pageThatPaints(t, { way: () => new Promise((done) => arrive.push(done)) });
  startWatcher();
  const soon = (asked) => Promise.race([asked, new Promise((done) => { setImmediate(done, 'waits'); })]);
  const asked = askWatcher(WATCH);
  assert.equal(await soon(asked), 'waits', 'for the frame');
  page.frame();
  assert.equal(await soon(asked), 'waits', 'for what was handed over');
  assert.equal(arrive.length, 2);
  for (const done of arrive) done();
  assert.equal(await asked, true);

  const refusing = pageThatPaints(t, { way: async () => { throw new Error('gone'); } });
  startWatcher();
  const refused = askWatcher(WATCH);
  refusing.frame();
  await assert.rejects(refused, /gone/);
  pageThatPaints(t);
  delete globalThis.window[WATCH];
  assert.throws(() => askWatcher(WATCH), TypeError, 'a page without a watcher');
});

test('a page whose look fails says so once and without a reason, and one that has painted before its watcher came says that', (t) => {
  pageWith(t, {});
  const blind = pageThatPaints(t);
  startWatcher(() => { throw new Error(ENTRY); });
  blind.frame();
  blind.frame();
  assert.deepEqual(blind.handed, [{ began: true, late: false }, { blind: true }]);
  globalThis.document.body = null;
  const early = pageThatPaints(t);
  startWatcher();
  early.frame();
  assert.deepEqual(early.handed, [{ began: true, late: false }], 'a document without a body shows nothing yet');
  const late = pageThatPaints(t, { paints: [{ startTime: 12 }] });
  startWatcher();
  assert.deepEqual(late.handed, [{ began: true, late: true }]);
  const empty = pageThatPaints(t, { protocol: 'about:' });
  startWatcher();
  assert.deepEqual(empty.handed, [], 'the empty page of a new window is not counted');
});

/** What Playwright says when the answer to a navigation of this frame has come. */
const navigation = (frame, address = frame.url(), status = 200) => ({
  request: () => ({ isNavigationRequest: () => true, frame: () => frame }),
  url: () => address,
  status: () => status,
});

test('the watcher goes into every document of a window, needs nothing of its file there, and reports to the watch of that window', async (t) => {
  const given = {};
  const context = {
    exposeBinding: async (name, callback) => Object.assign(given, { name, callback }),
    addInitScript: async (script) => Object.assign(given, { script }),
    on: (name, callback) => Object.assign(given, { [name]: callback }),
  };
  const watch = new Watch(WINDOWS.host, new Set([ENTRY]));
  await watchEveryDocument(context, watch);
  assert.equal(given.name, WATCH);
  pageWith(t, { texts: [[ENTRY, true]] });
  const page = pageThatPaints(t, { way: async (what) => given.callback({}, what) });
  runInThisContext(given.script); // as a page runs it: nothing of the module is in reach
  assert.equal(watch.showed(), false);
  page.frame();
  assert.equal(watch.showed(), true);

  const frame = willingPage();
  let navigated = null;
  given.page({ on: (name, callback) => { navigated = name === 'framenavigated' && callback; } });
  for (const complete of [true, false]) {
    given.response(navigation(frame, `${WEB}/studio/events/1#abc`));
    navigated(frame);
    assert.equal(watch.complete(), complete, complete ? 'the document that said it is watched' : 'another one, which did not');
  }
});

test('a window in which a document was shown and not watched is closed and given up, the host\'s as well as Maya\'s', async (t) => {
  const alive = setInterval(() => {}, 5); // the wait itself keeps no process running
  t.after(() => clearInterval(alive));
  const unwatched = {
    'a page without a watcher': [{ evaluate: async () => { throw new TypeError('window[name] is not a function'); } }],
    'a watcher that counts no more frames': [{ evaluate: async () => false }],
    'the way out alone, which answers nothing': [{ evaluate: async () => undefined }],
    'no answer in time': [{ evaluate: () => new Promise(() => {}) }],
    'a watcher that came after the first paint': [{}, (watch) => watch.handed({ began: true, late: true })],
    'a look that failed': [{}, (watch) => watch.handed({ blind: true })],
    'a document that is gone and never said that it was watched': [{}, (watch, page) => {
      watch.answered(navigation(page));
      watch.arrived(page);
    }],
    'a document of which nobody can say where it was': [{}, (watch) => watch.answered({
      ...navigation(null, WEB),
      request: () => ({ isNavigationRequest: () => true, frame: () => { throw new Error('Frame for this navigation request is not available'); } }),
    })],
    'a frame in the page': [{ frames: () => [willingPage(), willingPage({ evaluate: async () => false })] }],
    'a second page of the window': [{ context: () => ({ pages: () => [willingPage(), willingPage({ evaluate: async () => false })] }) }],
  };
  for (const person of Object.values(WINDOWS)) {
    for (const [name, [page, happens = () => {}]] of Object.entries(unwatched)) {
      const shown = willingPage(page);
      const run = gathered();
      const watch = watchOver(person, shown, run.codes);
      happens(watch, shown);
      assert.equal(await watchProblem(watch, run, 20), person.unwatched, name);
      assert.deepEqual([shown.isClosed(), run.problems], [true, [person.unwatched]], name);
      assert.equal(await watchProblem(watch, run, 20), null, 'a window that is closed is not asked again');
      assert.deepEqual(run.problems, [person.unwatched], name);
    }
  }
});

test('a window whose documents were all watched stays open, whatever moved within them and whatever the browser gave up', async () => {
  const blank = willingPage({ url: () => 'about:blank', evaluate: async () => false });
  const page = willingPage();
  const run = gathered();
  assert.equal(await watchProblem(watchOver(WINDOWS.maya, blank, run.codes), run), null, 'the empty page of a new window');
  assert.equal(await watchProblem(new Watch(WINDOWS.maya, run.codes), run), null, 'a window that never opened');
  const watch = watchOver(WINDOWS.maya, page, run.codes);
  watch.handed({ began: true, late: false });
  watch.answered(navigation(page, `${WEB}/elsewhere`)); // given up: another navigation came before its document did
  watch.answered(navigation(page, page.url(), 302));
  watch.arrived(page);
  watch.answered(navigation(page));
  watch.answered({ ...navigation(page), request: () => ({ isNavigationRequest: () => false }) });
  for (let moves = 0; moves < 3; moves++) watch.arrived(page); // the document, and two moves within it
  for (const what of [undefined, null, 'began', { text: 5 }, { showed: 'true' }]) watch.handed(what);
  assert.equal(await watchProblem(watch, run), null);
  assert.deepEqual([page.isClosed(), blank.isClosed(), run.problems], [false, false, []]);
});

/** The watches over both windows, which know SESSION from the beginning. The other codes are learned on the way. */
const overBoth = (host, maya, keep) => (codes) => {
  codes.add(SESSION);
  const watches = { host: watchOver(WINDOWS.host, host, codes), maya: watchOver(WINDOWS.maya, maya, codes) };
  keep(watches);
  return Object.values(watches);
};

test('what Maya\'s window showed for one frame between two pictures fails the run and gives up her recording', async () => {
  const shown = {
    'a code that was known': { text: `HELLO${plain(SESSION)}` },
    'a code that was learned only after it had been shown': { text: `HELLO${plain(INVITE)}` },
    'what the page itself knows to be private': { showed: true },
  };
  for (const [name, what] of Object.entries(shown)) {
    let watches;
    const host = willingPage();
    // It is there while the inbox opens, and is gone before anybody looks from outside.
    const maya = willingPage({
      goto: async () => {
        for (const one of [what, { text: 'CAPTUREDMAIL' }]) watches.maya.handed(one);
      },
    });
    const { pictures, run } = await acted(host, maya, overBoth(host, maya, (both) => { watches = both; }));
    assert.deepEqual(pictures, ['01-event-created', '02-guest-invited'], name);
    assert.equal(whyOf(run.steps[2].error), WINDOWS.maya.showed, name);
    assert.deepEqual([run.problems, run.steps[3].result], [[WINDOWS.maya.showed], 'not reached'], name);
    assert.deepEqual([host.isClosed(), maya.isClosed()], [false, true], name);
  }
});

test('the host\'s window is watched as Maya\'s is, and a code that it showed before anybody knew it is found when it is learned', async () => {
  const first = { text: `HELLO${plain(INVITE)}` };
  const cases = {
    'found at once': [{ showed: true }, 0, []],
    'found when Maya\'s email is open': [first, 2, ['01-event-created', '02-guest-invited', '03-stopped']],
  };
  for (const [name, [what, step, taken]] of Object.entries(cases)) {
    let watches;
    const host = willingPage({ click: async () => watches.host.handed(what) });
    const maya = willingPage();
    const { pictures, run } = await acted(host, maya, overBoth(host, maya, (both) => { watches = both; }));
    assert.equal(run.steps.findIndex(({ result }) => result === 'fail'), step, name);
    assert.equal(whyOf(run.steps[step].error), WINDOWS.host.showed, name);
    assert.deepEqual([run.problems, pictures], [[WINDOWS.host.showed], taken], name);
    assert.deepEqual([host.isClosed(), maya.isClosed()], [true, false], name);
  }
});

test('a step that failed by itself gives no picture of a window that was not watched', async () => {
  let watches;
  const host = willingPage();
  const maya = willingPage({
    goto: async () => {
      watches.maya.handed({ blind: true });
      return gone();
    },
  });
  const { pictures, run } = await acted(host, maya, overBoth(host, maya, (both) => { watches = both; }));
  assert.equal(whyOf(run.steps[2].error), 'the demo\'s mail inbox did not open', 'the step says why it failed');
  assert.deepEqual([pictures, run.problems], [['01-event-created', '02-guest-invited'], [WINDOWS.maya.unwatched]]);
});

test('nothing of what a page handed over is printed, kept in the record or said in an error', async (t) => {
  const printed = [];
  t.mock.method(console, 'log', (...words) => printed.push(words.join(' ')));
  let watches;
  const host = willingPage();
  const maya = willingPage({ goto: async () => watches.maya.handed({ text: `ALIEN${plain(INVITE)}` }) });
  const { run } = await acted(host, maya, overBoth(host, maya, (both) => { watches = both; }));
  const { error } = run.steps[2];
  assert.deepEqual([run.problems, printed.length], [[WINDOWS.maya.showed], 3]);
  watches.maya.page = null;
  const said = [...printed, error.message, error.stack, JSON.stringify(recordOf(run, 'failed', [])), JSON.stringify(watches.maya)];
  for (const words of said) {
    assert.doesNotMatch(words, /ALIEN/);
    assert.ok(!plain(words).includes(plain(INVITE)));
  }
  assert.deepEqual(keepable(recordOf(run, 'failed', []), run.codes).problems, [WINDOWS.maya.showed], 'and the recorder finds nothing in the record');
});

/**
 * One window that is closed at the end of a journey: whether it was given up before the recorder's last look, and what is said of
 * it. `closes` is what comes of the closing itself.
 */
async function closedAtTheEnd(person, { page = willingPage(), before = null, meanwhile = null, closes = async () => {} } = {}) {
  const run = gathered();
  const watch = watchOver(person, page, run.codes);
  watch.handed(before);
  let givenUp = null;
  const context = {
    close: async () => {
      givenUp = page?.isClosed() ?? null;
      watch.handed(meanwhile);
      await page?.close();
      await closes();
    },
  };
  const one = { context, watch, since: performance.now() - 93_000, openFor: 0 };
  await closeWindows([one], run);
  assert.ok(one.openFor >= 93_000);
  return { givenUp, problems: run.problems };
}

test('each window is asked for the last time right before it is closed, and what it showed while it was closed fails the run as well', async () => {
  const text = { text: plain(ENTRY) };
  for (const person of Object.values(WINDOWS)) {
    assert.deepEqual(await closedAtTheEnd(person), { givenUp: false, problems: [] });
    assert.deepEqual(await closedAtTheEnd(person, { before: text }), { givenUp: true, problems: [person.showed] });
    assert.deepEqual(await closedAtTheEnd(person, { before: { blind: true } }), { givenUp: true, problems: [person.unwatched] });
    assert.deepEqual(await closedAtTheEnd(person, { meanwhile: text }), { givenUp: false, problems: [person.showedLate] });
    assert.deepEqual(await closedAtTheEnd(person, { page: null }), { givenUp: null, problems: [] }, 'a window that never opened');
  }
  // The look through Maya's page as it is now stays beside the watch, and is hers alone.
  const yes = () => ({ page: willingPage({ evaluate: async () => true }) });
  const { givenUp, problems } = await closedAtTheEnd(WINDOWS.maya, yes());
  assert.deepEqual([givenUp, problems.length], [true, 1]);
  assert.match(problems[0], /^Maya's window may show her private link or her code, or could not be looked through/);
  assert.deepEqual(await closedAtTheEnd(WINDOWS.host, yes()), { givenUp: false, problems: [] });
});

test('a window whose watch went blind while it was being closed, or into which a document came late, fails the run', async () => {
  for (const [person, whose] of [[WINDOWS.host, 'the host\'s'], [WINDOWS.maya, 'Maya\'s']]) {
    for (const meanwhile of [{ blind: true }, { began: true, late: true }]) {
      assert.deepEqual(await closedAtTheEnd(person, { meanwhile }), { givenUp: false, problems: [person.unwatchedLate] });
    }
    const sentence =
      `a page in ${whose} window was shown without being watched while the window was being closed, ` +
      'so its video may show what nobody looked for: show this folder to nobody';
    assert.equal(person.unwatchedLate, sentence);
    const before = { blind: true };
    const { problems } = await closedAtTheEnd(person, { before, meanwhile: before });
    assert.deepEqual(problems, [person.unwatched], 'given up before, so no film of it is kept');
  }
});

test('a window that could not be closed in its order fails the run, and the other one is closed all the same', async () => {
  const closes = async () => { throw new Error(`Target crashed ${LINK}`); };
  for (const [person, whose] of [[WINDOWS.host, 'the host\'s'], [WINDOWS.maya, 'Maya\'s']]) {
    assert.deepEqual(await closedAtTheEnd(person, { closes }), { givenUp: false, problems: [person.notClosed] });
    assert.equal(person.notClosed, `${whose} window could not be closed in its order, so its recording is no whole one`);
  }
  const run = gathered();
  const closed = [];
  const windows = Object.values(WINDOWS).map((person) => {
    const close = async () => {
      closed.push(person);
      if (person === WINDOWS.host) await closes();
    };
    return { context: { close }, watch: watchOver(person, willingPage(), run.codes), since: performance.now(), openFor: 0 };
  });
  await closeWindows(windows, run);
  assert.deepEqual([closed, run.problems], [[WINDOWS.host, WINDOWS.maya], [WINDOWS.host.notClosed]]);
});

// ---------------------------------------------------------------- the films

/** What comes of playing a film that is whole. Its window was open for 93 seconds, and the last step ended after 91.5. */
const WHOLE = { how: 'ended', width: 1440, height: 900, seconds: 92.4, frames: 2310, damaged: 0 };
const OPEN_FOR = 93_000;
const TO_LAST_STEP = 91_500;
const TOO_SHORT = 'it does not last from its opening to the end of the last step';

test('a film counts when it was decoded to its end and lasts until the last step had ended, less half a second, and for no less', () => {
  assert.equal(filmProblem('host.webm', WHOLE, TO_LAST_STEP), null);
  assert.equal(filmProblem('host.webm', { ...WHOLE, seconds: 91, frames: 25 }, TO_LAST_STEP), null, 'half a second less');
  const broken = {
    'it did not come to its end in the time it was given': [{ how: 'late' }],
    'the browser could not play it': [{ ...WHOLE, how: 'error' }, {}, undefined],
    'it has no width or no height': [{ ...WHOLE, width: 0 }, { ...WHOLE, height: 0 }, { ...WHOLE, width: undefined }],
    'too few of its pictures were decoded': [{ ...WHOLE, frames: 0 }, { ...WHOLE, frames: 24 }, { ...WHOLE, frames: undefined }],
    'some of its pictures were damaged': [{ ...WHOLE, damaged: 1 }, { ...WHOLE, damaged: undefined }],
    [TOO_SHORT]: [90.9, 70, 0, NaN, undefined].map((seconds) => ({ ...WHOLE, seconds })),
  };
  for (const [reason, films] of Object.entries(broken)) {
    const sentence = `the video guest.webm is no whole record of its window: ${reason}`;
    for (const film of films) assert.equal(filmProblem('guest.webm', film, TO_LAST_STEP), sentence);
  }
  for (const unknown of [undefined, null, NaN, null - performance.now()]) {
    assert.ok(filmProblem('host.webm', WHOLE, unknown)?.endsWith(TOO_SHORT), 'nobody knows when the last step ended');
  }
  const unable = filmProblem('host.webm', { how: 'no player' }, TO_LAST_STEP);
  assert.match(unable, /^this browser cannot play the videos that Playwright writes \(WebM with VP9\) at all/);
});

test('a film that plays in the page is made of the pieces that the page was given, and its end or its error is what counts', async (t) => {
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
  });
  for (const how of ['ended', 'error']) {
    const heard = {};
    const video = {
      style: {}, videoWidth: 1440, videoHeight: 900, currentTime: 92.4,
      addEventListener: (name, told) => { heard[name] = told; },
      getVideoPlaybackQuality: () => ({ totalVideoFrames: 2310, corruptedVideoFrames: 0 }),
      play: async () => heard[how](),
    };
    let film = null;
    const URL = { createObjectURL: (blob) => { film = blob; return 'blob:null/1'; } };
    globalThis.document = { createElement: (name) => name === 'video' && video, body: { append: () => {} } };
    globalThis.window = { filmPieces: [Buffer.from('one, '), Buffer.from('two')], Blob, URL };
    assert.deepEqual(await playPieces(8), { ...WHOLE, how });
    assert.deepEqual([await film.text(), video.src, video.defaultPlaybackRate, video.muted], ['one, two', 'blob:null/1', 8, true]);
  }
});

/** A browser that only plays films. `plays` gives what comes of one. `seen` has the options of its windows, those still open, and the bytes. */
function playerWith(plays, knows = true) {
  const seen = { options: [], open: 0, films: [] };
  const newPage = async () => {
    seen.films.push([]);
    return {
      evaluate: async (asked, about) => {
        if (asked === playPieces) return plays(seen.films.length);
        if (asked.name === 'knowsFilms') return knows;
        assert.equal(asked.name, 'takePiece');
        return void seen.films.at(-1).push(Buffer.from(about, 'base64'));
      },
    };
  };
  const newContext = async (...options) => {
    seen.options.push(options);
    seen.open += 1;
    return { newPage, close: async () => { seen.open -= 1; } };
  };
  return { newContext, seen, close: async () => { seen.closed = true; } };
}

/** A folder with a film of each person. The host's is longer than one piece. */
function folderWithFilms(t) {
  const folder = makePrivateFolder();
  t.after(() => folder.remove());
  const films = { 'host.webm': Buffer.alloc(7_000_001, 'the host '), 'guest.webm': Buffer.from('Maya') };
  for (const [name, bytes] of Object.entries(films)) writeFileSync(join(folder.path, name), bytes);
  return { path: folder.path, films };
}

const BOTH = Object.values(WINDOWS).map((person) => ({ watch: { person }, since: gathered().lastStepAt - TO_LAST_STEP, openFor: OPEN_FOR }));

test('two films that play to their end let the run pass, each in a window of its own that nobody films, and their numbers are kept', async (t) => {
  const { path, films } = folderWithFilms(t);
  const browser = playerWith(() => WHOLE);
  const run = gathered({ films: null });
  await playFilms(browser, BOTH, path, run);
  assert.deepEqual(run.problems, []);
  assert.deepEqual(run.films, [{ file: 'host.webm', seconds: 92, frames: 2310 }, { file: 'guest.webm', seconds: 92, frames: 2310 }]);
  assert.deepEqual([browser.seen.options, browser.seen.open], [[[], []], 0]);
  assert.ok(browser.seen.films[0].length > 1);
  browser.seen.films.forEach((pieces, index) => assert.ok(Buffer.concat(pieces).equals(Object.values(films)[index])));
});

test('a film that cannot be played, has no pictures, is too short or is not there keeps the run from passing, and no numbers are kept', async (t) => {
  const { path } = folderWithFilms(t);
  const broken = {
    'the browser could not play it': async () => { throw new Error(`Target crashed ${LINK}`); },
    'too few of its pictures were decoded': () => ({ ...WHOLE, frames: 0 }),
    [TOO_SHORT]: () => ({ ...WHOLE, seconds: 5 }),
  };
  for (const [reason, guests] of Object.entries(broken)) {
    const run = gathered({ films: null });
    await playFilms(playerWith((film) => (film === 1 ? WHOLE : guests())), BOTH, path, run);
    assert.deepEqual([run.films, run.problems], [null, [`the video guest.webm is no whole record of its window: ${reason}`]]);
  }
  const without = gathered({ films: null });
  await playFilms(playerWith(() => WHOLE), BOTH, join(path, 'nowhere'), without);
  assert.deepEqual([without.films, without.problems.length], [null, 2]);
  const unable = gathered({ films: null });
  await playFilms(playerWith(() => WHOLE, false), BOTH, path, unable);
  assert.equal(unable.problems.length, 1, 'said once, for both');
  assert.match(unable.problems[0], /^this browser cannot play/);
  assert.equal(recordOf(unable, 'failed', []).filmsPlayedNotLookedThrough, null);
});

/**
 * The end of a journey whose steps have all passed, the last one 29 seconds after both windows had opened, with films of these
 * lengths in seconds: the run, the result that the recorder would keep, and the browser that played them.
 */
async function endedWith(t, { host, guest }) {
  const { path: out } = folderWithFilms(t);
  const since = performance.now() - 30_000;
  const run = gathered({ films: null, filmKept: false, lastStepAt: since + 29_000 });
  const windows = Object.values(WINDOWS).map((person) => {
    const page = willingPage();
    return { context: { close: () => page.close() }, watch: watchOver(person, page, run.codes), since, openFor: 0 };
  });
  const browser = playerWith((film) => {
    assert.ok(!browser.seen.closed && windows.every(({ watch }) => watch.page.isClosed()), 'after both windows and before the browser');
    const seconds = film === 1 ? host : guest;
    return { ...WHOLE, seconds, frames: Math.round(seconds * 25) };
  });
  const gate = { close: async () => assert.ok(browser.seen.closed), counts: () => ({ ...run.gate, passed: 641 }) };
  await closeAll({ windows, browser, gate, out }, run);
  assert.deepEqual([run.gate.passed, run.filmKept], [641, true]);
  return { run, browser, result: JSON.parse(keepable(recordOf(run, 'passed', []), run.codes).text).result };
}

test('the end of a journey plays both films, and a film of 23 seconds whose last step ended after 29 keeps the run from passing', async (t) => {
  const whole = await endedWith(t, { host: 29.96, guest: 28.6 });
  assert.deepEqual([whole.run.problems, whole.result], [[], 'passed']);
  assert.deepEqual(whole.run.films, [{ file: 'host.webm', seconds: 30, frames: 749 }, { file: 'guest.webm', seconds: 29, frames: 715 }]);
  for (const [short, file] of [[{ host: 23, guest: 30 }, 'host.webm'], [{ host: 30, guest: 23 }, 'guest.webm']]) {
    const { run, result } = await endedWith(t, short);
    assert.deepEqual([run.problems, run.films], [[`the video ${file} is no whole record of its window: ${TOO_SHORT}`], null]);
    assert.equal(result, 'failed');
  }
});

test('the end of a journey that failed plays no film, and says whether one was kept', async (t) => {
  const { path } = folderWithFilms(t);
  const empty = makePrivateFolder();
  t.after(() => empty.remove());
  for (const [out, kept] of [[path, true], [empty.path, false]]) {
    const run = gathered({ steps: STEPS.map(() => ({ result: 'not reached' })), films: null, filmKept: null });
    const browser = playerWith(() => WHOLE);
    await closeAll({ windows: [], browser, gate: null, out }, run);
    assert.deepEqual([browser.seen.films, browser.seen.closed, run.films, run.filmKept], [[], true, null, kept]);
  }
});

test('the journey notes when its last step ended, after the picture of it and also when it failed', async (t) => {
  let clock = 0;
  t.mock.method(performance, 'now', () => (clock += 1_000));
  const noted = [];
  const run = gathered({ steps: STEPS.map(() => ({ result: 'not reached' })), proof: null, codes: new Set(), lastStepAt: 0 });
  const recorder = { capture: async () => noted.push(run.lastStepAt) };
  const pages = { host: willingPage(), maya: willingPage({ goto: gone }) };
  await act({ web: WEB, mail: MAIL }, { ...pages, gate: { counts: () => ({ passed: 1 }) }, watches: [] }, recorder, run);
  assert.deepEqual([run.steps[2].result, noted.length, noted[0]], ['fail', 3, 0]);
  assert.ok(noted[1] > 0 && noted[2] > noted[1] && run.lastStepAt > noted[2], 'one moment for each step, the failed one included');
});

test('a film that is too short keeps the run from passing also when the computer\'s clock is set back during the walk', async (t) => {
  let elapsed = 5_000; // the milliseconds that have really gone by
  let day = NOW;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.method(Date, 'now', () => day);
  const tooShort = Object.values(WINDOWS).map(({ film }) => `the video ${film} is no whole record of its window: ${TOO_SHORT}`);
  for (const [seconds, problems, result] of [[29, [], 'passed'], [23, tooShort, 'failed']]) {
    const lines = ['Edition number: 1', 'Simulated collection: after-hours-pilot', `Simulated transaction: ${'ab'.repeat(32)}`, savedView()];
    const pages = {
      host: willingPage(),
      maya: willingPage({
        innerText: async () => lines.shift(),
        count: async () => 0,
        // Her inbox takes 29 seconds, and the clock is set back by ten of them. By that clock 23 seconds would be enough.
        goto: async () => { elapsed += 29_000; day += 19_000; },
      }),
    };
    const run = gathered({ steps: STEPS.map(() => ({ result: 'not reached' })), proof: null, films: null, lastStepAt: null });
    const gate = { close: async () => {}, counts: () => run.gate };
    const windows = [];
    for (const [name, page] of Object.entries(pages)) {
      // The stand-in page does for its window as well: it takes whatever is put into it, opens itself, and closes.
      await windowFor({ newContext: async () => page }, windows, { options: {}, start: async () => {} }, new Watch(WINDOWS[name], run.codes));
    }
    await act({ web: WEB, mail: MAIL }, { ...pages, gate, watches: windows.map(({ watch }) => watch) }, { capture: async () => {} }, run);
    assert.deepEqual(run.steps, STEPS.map(() => ({ result: 'pass' })));
    const browser = playerWith(() => ({ ...WHOLE, seconds, frames: seconds * 25 }));
    await closeAll({ windows, browser, gate, out: folderWithFilms(t).path }, run);
    assert.deepEqual([run.problems, windows.map(({ openFor }) => openFor)], [problems, [29_000, 29_000]]);
    assert.equal(JSON.parse(keepable(recordOf(run, 'passed', []), run.codes).text).result, result);
  }
});

test('a film that never ends is given up after its time, and its window is closed', async (t) => {
  const alive = setInterval(() => {}, 5); // the wait itself keeps no process running
  t.after(() => clearInterval(alive));
  const { path } = folderWithFilms(t);
  const browser = playerWith(() => new Promise(() => {}));
  assert.deepEqual(await playThrough(browser, join(path, 'guest.webm'), 10, 10), { how: 'late' });
  assert.equal(browser.seen.open, 0);
});

test('the browser is the headless shell beside the one that Playwright names, or the one that is asked for', () => {
  const browsers = '/home/someone/.cache/ms-playwright';
  const shell = `${browsers}/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell`;
  assert.equal(browserPath(undefined, `${browsers}/chromium-1259/chrome-linux64/chrome`), shell);
  assert.equal(browserPath('', `${browsers}/chromium-1259/chrome-linux-arm64/chrome`), shell.replace('linux64', 'linux-arm64'));
  assert.equal(browserPath(undefined, '/opt/chromium/chrome'), '/opt/chromium/chrome', 'another layout stays as it is');
  assert.equal(browserPath('/opt/other/chrome', `${browsers}/chromium-1259/chrome-linux64/chrome`), '/opt/other/chrome');
});

test('without a network of its own no browser is used, whether it started or not', () => {
  assert.equal(launchProblem(true, ['lo']), null);
  assert.match(launchProblem(false, ['lo']), /^Chromium did not start/);
  for (const started of [true, false]) {
    assert.match(launchProblem(started, null), /could not be given a network of its own, so no window was opened\. .*Linux with bubblewrap/);
  }
});

// ---------------------------------------------------------------- the same on Stellar Testnet

const { simulation, testnet } = LEDGERS;
// Made-up facts in the forms of the real ones. The checksum of this contract's address is not right, so it is nobody's.
const CONTRACT = `C${'A2'.repeat(27)}A`;
const ON_TESTNET = { edition: '7', collection: CONTRACT, transaction: 'cd'.repeat(32) };
const explorerLinks = ({ collection, transaction }) => ({
  transaction: `https://stellar.expert/explorer/testnet/tx/${transaction}`,
  collection: `https://stellar.expert/explorer/testnet/contract/${collection}`,
});
const SAVED_SENTENCE = 'Edition #7 was issued to your wallet and was there when we checked.';
/** The saved view of a real save, as the page draws it on a phone. */
const testnetView = ({ more = '' } = {}) => `After Hours
Admitted 7:05 p.m. EST
Save as NFT
${SAVED_SENTENCE} Checked 7:06 p.m. EST.
Wallet: GABCDE…UVWXYZ
Edition number: 7
Ledger: Stellar Testnet
Collection: ${CONTRACT}
Transaction: ${'cd'.repeat(32)}
See the transaction on stellar.expert, a public website
See the collection on stellar.expert, a public website
${more}`;
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

test('testnet: the ledger is the simulation unless --ledger names Testnet, and any other word stops the journey', () => {
  for (const argv of [[], ['--ledger', 'simulation'], ['--origin', WEB, '--out', 'testnet']]) {
    assert.equal(ledgerOf(argv), simulation, argv.join(' '));
  }
  for (const argv of [['--ledger', 'testnet'], ['--ledger=testnet'], ['--out', 'somewhere', '--ledger', 'testnet']]) {
    assert.equal(ledgerOf(argv), testnet, argv.join(' '));
  }
  for (const word of ['mainnet', 'public', 'Testnet', 'testnet ', 'sim', '', 'constructor', '__proto__']) {
    assert.match(whyOf(errorOf(() => ledgerOf(['--ledger', word]))), /^The ledger is --ledger simulation, .* Nothing was opened\.$/, `"${word}"`);
  }
  assert.throws(() => ledgerOf(['--ledger']), /Nothing was opened/);
  assert.throws(() => readOptions(['testnet'], settings, NOW), /each with a value/, 'the word alone is no choice of a ledger');
});

test('testnet: of the settings file the two addresses are taken and nothing else, and no file with keys is asked for', () => {
  const taken = onlyAddresses({ ...settings(), DATABASE_URL: 'postgresql://127.0.0.1:25432/novagift', ANOTHER: 'http://127.0.0.1:24000' });
  assert.deepEqual(taken, { APP_BASE_URL: WEB, RESEND_BASE_URL: MAIL });
  const { ports } = readOptions(['--ledger', 'testnet'], () => taken, NOW, testnet);
  assert.deepEqual(ports, [25173, 24025], 'the gate lets through the ports of these two');
  assert.doesNotMatch(String(testnet.settings), /loadRigEnv|wallets/, 'loadRigEnv opens the wallets\' file for Testnet');
  const unread = () => {
    throw new Error('ENOENT');
  };
  assert.match(errorOf(() => readOptions([], unread, NOW, testnet)).message, /Is it running \(npm run demo:testnet -- --events\)/);
  assert.match(errorOf(() => readOptions([], unread, NOW)).message, /Is it running \(npm run demo -- --events\)/);
});

test('testnet: the three facts pass in the form of the real ledger only, and those of one ledger never on the other', () => {
  assert.equal(proofProblem(ON_TESTNET, testnet), null);
  const refused = {
    edition: ['0', '01', '7 ', '', null],
    collection: [
      'after-hours-pilot', `G${CONTRACT.slice(1)}`, CONTRACT.slice(0, -1), `${CONTRACT}A`, CONTRACT.toLowerCase(), ` ${CONTRACT}`, `${CONTRACT}\n`,
      CONTRACT.replace('A2', 'A1'), CONTRACT.replace('A2', 'A8'), '', null, undefined,
    ],
    transaction: ['CD'.repeat(32), 'c'.repeat(63), 'c'.repeat(65), `0x${'cd'.repeat(31)}`, `${'cd'.repeat(32)}\n`, CONTRACT, '', null],
  };
  const labels = { edition: 'Edition number', collection: 'Collection', transaction: 'Transaction' };
  for (const [name, values] of Object.entries(refused)) {
    for (const value of values) {
      const problem = `the value after "${labels[name]}" does not have the form it must have, and is not kept`;
      assert.equal(proofProblem({ ...ON_TESTNET, [name]: value }, testnet), problem, `${name}: ${JSON.stringify(value)}`);
    }
  }
  assert.match(proofProblem(PROOF, testnet), /after "Collection"/);
  assert.match(proofProblem(ON_TESTNET, simulation), /after "Simulated collection"/);
});

test('testnet: the two links lead to exactly the public page of what the view names, and the simulation has none', () => {
  const right = explorerLinks(ON_TESTNET);
  assert.equal(linkProblem(right, ON_TESTNET, testnet), null);
  const wrong = {
    transaction: [
      null, '', right.collection, right.transaction.replace('testnet', 'public'), right.transaction.replace('stellar.expert', 'stellar.example'),
      right.transaction.replace('https:', 'http:'), right.transaction.replace('cd', 'ab'), `${right.transaction}?a=1`,
    ],
    collection: [null, right.transaction, right.collection.replace('contract', 'account'), right.collection.toLowerCase()],
  };
  for (const [name, addresses] of Object.entries(wrong)) {
    for (const address of addresses) {
      const problem = linkProblem({ ...right, [name]: address }, ON_TESTNET, testnet);
      assert.match(problem, new RegExp(`^the saved view has no link to its ${name} on the public explorer`), String(address));
      assert.doesNotMatch(problem, /stellar\.expert/, 'the address itself is not repeated');
    }
  }
  assert.equal(linkProblem({ transaction: null, collection: null }, PROOF), null);
  for (const address of ['', right.transaction]) {
    assert.match(linkProblem({ transaction: address, collection: null }, PROOF), /although this is a simulation/, `"${address}"`);
  }
});

test('testnet: the saved view passes with its two sentences, and not when anything on it speaks of a simulation', () => {
  assert.equal(savedViewProblem(testnetView(), '7', testnet), null);
  for (const sentence of [SAVED_SENTENCE, 'Ledger: Stellar Testnet']) {
    assert.match(savedViewProblem(testnetView().replace(sentence, ''), '7', testnet), /does not say/, sentence);
  }
  assert.match(savedViewProblem(testnetView(), '8', testnet), /Edition #… was issued/, 'the sentence must name the edition of the proof');
  assert.match(savedViewProblem(savedView(), '1', testnet), /does not say/);
  assert.match(savedViewProblem(testnetView(), '7'), /does not say/);
  const still = testnetView().replace(SAVED_SENTENCE, 'Saving your keepsake. This can take a minute. You can close this and come back.');
  assert.match(savedViewProblem(still, '7', testnet), /does not say/, 'a save that is on its way is no saved one');
  for (const more of ['Simulated collection: a', 'Local test network. Not public.', 'This is a simulation.', 'No blockchain was used.']) {
    assert.match(savedViewProblem(testnetView({ more }), '7', testnet), /speaks of a simulation or a local network/, more);
  }
});

test('testnet: before the save a page that calls it a simulation is noticed, and on the simulation nothing is asked', () => {
  const alarming = [
    'Simulation. No blockchain transaction is made.', 'Optional. A simulation: no blockchain is used here.', 'Local test network. Not public.',
  ];
  for (const words of alarming) {
    assert.match(beforeSavingProblem(words, testnet), /although the journey was started for Stellar Testnet/, words);
    assert.equal(beforeSavingProblem(words, simulation), null);
  }
  for (const words of ['Optional. A public collectible in your own wallet.', 'A test network may be reset and the NFT may disappear.', '']) {
    assert.equal(beforeSavingProblem(words, testnet), null, words);
  }
});

test('testnet: the words, the links and the names that the journey goes by are those of the app and of the rig', () => {
  const view = read('server/src/lib/tickets/nft/view.ts');
  assert.ok(view.includes('`Edition #${edition} was issued to your wallet and was there when we checked.`'));
  assert.match(SAVED_SENTENCE, testnet.saved);
  assert.ok(read('server/src/lib/tickets/nft/metadata.ts').includes('testnet: \'Stellar Testnet\''));
  const page = read('src/pages/tickets/pass/nft/SaveAsNft.tsx');
  const links = ['https://stellar.expert/explorer/testnet/', 'EXPLORER + \'tx/\' + txHash', 'EXPLORER + \'contract/\''];
  for (const words of [testnet.agree, simulation.agree, ...links]) assert.ok(page.includes(words), words);
  const entry = read('src/pages/tickets/pass/nft/NftEntry.tsx');
  assert.ok(entry.includes('exists ? \'View NFT status\' : \'Save as NFT\''));
  const hosts = [TESTNET_FRIENDBOT, TESTNET_HORIZON, TESTNET_SOROBAN_RPC].map((address) => new URL(address).hostname);
  assert.deepEqual([...OUTSIDE_NAMES], hosts);
  // The journey waits longer than the page asks by itself, and as long again after "Check again".
  const asks = Number(/ASK_LIMIT_MS = ([\d_]+)/.exec(read('src/pages/tickets/pass/nft/useNftKeepsake.ts'))[1].replaceAll('_', ''));
  assert.ok(testnet.waits.saved > asks && testnet.waits.again > asks);
});

test('testnet: a request to save is known by its action, and nothing of it is answered but yes or no', () => {
  const address = `${WEB}/api/tickets/guest/wallet/nft`;
  const body = (action) => JSON.stringify({ session: SESSION, action, edition: 'e' });
  assert.ok(read('src/api/ticketNft.ts').includes('\'/api/tickets/guest/wallet/nft\''));
  assert.equal(asksToSave('POST', address, body('request')), true);
  for (const action of ['status', 'challenge']) assert.equal(asksToSave('POST', address, body(action)), false, action);
  assert.equal(asksToSave('GET', address, null), false);
  assert.equal(asksToSave('POST', `${WEB}/api/tickets/guest/wallet`, body('request')), false);
  assert.equal(asksToSave('POST', `${WEB}/other?a=/api/tickets/guest/wallet/nft`, body('request')), false);
  for (const unreadable of [null, '', 'no JSON']) assert.equal(asksToSave('POST', address, unreadable), true, 'in doubt it is one');
});

test('testnet: what the gate refused is no problem at the three known names, and is one at any other host, port or form', () => {
  const byName = Object.fromEntries(OUTSIDE_NAMES.map((name, index) => [name, index + 1]));
  const refused = { outside: 6, otherPort: 0, malformed: 0 };
  assert.equal(refusalProblem(refused, { byName, others: 0 }), null);
  assert.match(refusalProblem(refused), /^the gate refused .*: 6 outside this computer, 0 at/, 'without the names each refusal counts');
  const cases = [
    [{ outside: 8 }, 2, '2 outside this computer and at none of the known names'],
    [{ otherPort: 1 }, 0, '1 at another port'],
    [{ malformed: 3 }, 0, '3 malformed'],
  ];
  for (const [change, others, words] of cases) {
    const problem = refusalProblem({ ...refused, ...change }, { byName, others });
    assert.ok(problem.includes(words), words);
    assert.doesNotMatch(problem, /stellar/);
  }
  assert.match(refusalProblem(refused, { byName }), /^the gate refused/, 'without the count of the others it is not known that there were none');
});

test('testnet: the steps are the same eleven and the reload at the end, with words that claim nothing of the ledger itself', () => {
  assert.equal(simulation.steps, STEPS);
  const names = testnet.steps.map(({ name }) => name);
  assert.deepEqual(names, [...STEPS.map(({ name }) => name), 'same-keepsake-after-reload']);
  for (const [index, { name, caption }] of testnet.steps.entries()) {
    assert.match(`${String(index + 1).padStart(2, '0')}-${name}`, PICTURE_NAME);
    assert.deepEqual(textProblems(JSON.stringify({ step: `${index + 1}. ${name}`, caption })), [], name);
    assert.doesNotMatch(caption, /simulat|stand-in|verified/i, name);
  }
  const captionOf = (step) => testnet.steps.find(({ name }) => name === step).caption;
  assert.match(captionOf('keepsake-saved'), /^The page says "Ledger: Stellar Testnet" and that the edition "was issued to your wallet/);
  assert.match(captionOf('keepsake-saved'), / What the page says, the owner included, was not checked independently here\.$/);
  // Until the save only the recorder's strip names the ledger, and each picture that is about it says so.
  for (const step of ['keepsake-offered', 'keepsake-opened', 'wallet-to-confirm']) {
    assert.doesNotMatch(shownIn(captionOf(step)), /Testnet/, step);
    assert.match(captionOf(step), / Only the recorder's strip at the top names Stellar Testnet, not the page itself\.$/, step);
  }
  assert.match(captionOf('admitted-at-the-door'), /No code was scanned/);
  assert.match(captionOf('wallet-to-confirm'), /No person signs with a wallet of their own/);
});

/** What a journey on Testnet has gathered at its end. */
const gatheredOnTestnet = (change = {}) =>
  gathered({
    steps: testnet.steps.map(() => ({ result: 'pass' })),
    proof: ON_TESTNET,
    saves: 1,
    gate: {
      passed: 900,
      refused: { outside: 6, otherPort: 0, malformed: 0 },
      refusedOutside: { byName: { [OUTSIDE_NAMES[0]]: 2, [OUTSIDE_NAMES[1]]: 1, [OUTSIDE_NAMES[2]]: 3 }, others: 0 },
    },
    ...change,
  });

test('testnet: the record names the ledger, what the page said, the requests to save and the refusals by name, and claims no more', () => {
  const run = gatheredOnTestnet();
  const record = recordOf(run, 'passed', [], testnet);
  const said = { step: 'keepsake-saved', who: 'guest', at: '2026-12-29T00:03:40.000Z' };
  assert.equal(record.ledger, 'testnet');
  assert.deepEqual(record.whatThePagesSaid, [
    { ...said, what: 'Edition number', text: '7' },
    { ...said, what: 'Collection', text: CONTRACT },
    { ...said, what: 'Transaction', hash: 'cd'.repeat(32) },
  ]);
  assert.equal(record.requestsToSave.count, 1);
  assert.deepEqual(record.steps.map(({ step, result }) => [step, result]), testnet.steps.map((_, index) => [index + 1, 'pass']));
  assert.deepEqual(record.gate, {
    passed: 900,
    refused: { outside: 6, otherPort: 0, malformed: 0 },
    refusedOutside: {
      byName: { 'friendbot.stellar.org': 2, 'horizon-testnet.stellar.org': 1, 'soroban-testnet.stellar.org': 3 },
      others: 0,
      meaning:
        'The browser was let through to none of these three names, which the pages ask for by themselves, ' +
        'so the pages\' own throwaway wallets were never funded.',
    },
  });
  const [ownerAndFacts, behind, ...both] = record.whatAPassDoesNotShow;
  assert.match(ownerAndFacts, /are what the page says\. Nobody checked them independently in this run\. /);
  assert.match(ownerAndFacts, /`npm run keepsake:testnet -- verify <number>` reads the keepsake back from the ledger\.$/);
  assert.match(behind, /^The journey sees the pages and nothing behind them\./);
  assert.deepEqual(both, NOT_SHOWN.slice(1, 3));
  assert.match(record.notAClickOrATypedField.at(-1), /loads her page again, once/);
  assert.doesNotMatch(JSON.stringify(record), /verified|simulat|stand-in/i);
  const kept = keepable(record, run.codes);
  assert.deepEqual([kept.problems, JSON.parse(kept.text)], [[], record]);
});

test('testnet: nothing that a page, an error or the gate could add gets into the record', () => {
  const alien = 'ALIEN http://127.0.0.1:25173/ticket?event=1#abc';
  const refusedOutside = { byName: { [alien]: 1, [OUTSIDE_NAMES[0]]: alien }, others: alien };
  const gate = { passed: 1, refused: { outside: 1, otherPort: 0, malformed: 0 }, refusedOutside };
  const record = recordOf(gatheredOnTestnet({ gate, saves: alien, proof: { ...ON_TESTNET, collection: alien } }), 'failed', [], testnet);
  assert.doesNotMatch(JSON.stringify(record), /ALIEN/);
  assert.deepEqual([record.whatThePagesSaid, record.requestsToSave.count, record.gate.refusedOutside.others], [[], null, null]);
  assert.deepEqual(Object.values(record.gate.refusedOutside.byName), [null, null, null]);
  // A run that never opened its gate has no counts by name.
  const unopened = recordOf(gatheredOnTestnet({ gate: { passed: 0, refused: { outside: 0, otherPort: 0, malformed: 0 } } }), 'failed', [], testnet);
  assert.deepEqual(Object.values(unopened.gate.refusedOutside.byName), [null, null, null]);
});

test('testnet: a pass needs the picture of the reload as well', () => {
  const png = ({ name }, index) => ({ name: `${String(index + 1).padStart(2, '0')}-${name}.png`, size: 90_000, start: '89504e47' });
  const films = ['host.webm', 'guest.webm'].map((name) => ({ name, size: 900_000, start: '1a45dfa3' }));
  assert.equal(evidenceProblem([...testnet.steps.map(png), ...films], testnet), null);
  assert.match(evidenceProblem([...STEPS.map(png), ...films], testnet), /^the folder holds 13 of the 14 files/);
});

test('testnet: after a run that did not pass it is said whether a request to save had left the page', () => {
  assert.match(adviceAfterFailure(0), /had not asked .* asked for no keepsake$/);
  for (const saves of [1, 2, undefined]) {
    assert.match(adviceAfterFailure(saves), /may still come\. Look at what became of it before this is started again$/, String(saves));
  }
});

/**
 * Maya's page from "Save to this wallet" on, with nothing on it but what `views` say: `texts` that can be read, `ids` with
 * the text or the address of a place, `box` when there is a box to tick, and `buttons`, each with the view that it leads to.
 * `presses` lists what was pressed, and the reload, which leads to the view "reloaded". What is not there is waited for in
 * vain, at once.
 */
function guestPage(views, start) {
  let view = views[start];
  const presses = [];
  const place = (find) => {
    const there = async () => find() || gone();
    return {
      find,
      waitFor: there,
      count: async () => (find() ? 1 : 0),
      isVisible: async () => Boolean(find()),
      innerText: async () => (await there()).text ?? '',
      getAttribute: async () => (await there()).href ?? null,
      click: async () => (await there()).press(),
      first: () => place(find),
      or: (other) => place(() => find() || other.find()),
    };
  };
  const pressing = (name) => () => {
    presses.push(name);
    view = views[view.buttons[name]];
  };
  const page = {
    presses,
    getByRole: (role, { name } = {}) => {
      if (role === 'dialog') return page;
      if (role === 'checkbox') return place(() => view.box && {});
      return place(() => view.buttons?.[name] && { press: pressing(name) });
    },
    getByText: (words) =>
      place(() => {
        const text = view.texts.find((one) => words.test(one));
        return text && { text };
      }),
    getByTestId: (id) => place(() => view.ids?.[id]),
    locator: () => place(() => ({ text: view.texts.join('\n') })),
    reload: async () => {
      presses.push('(reload)');
      view = views.reloaded;
    },
  };
  return page;
}

/** The sheet of a finished save with these facts, and what `change` says beside or in place of it. */
const savedSheet = (proof = ON_TESTNET, change = {}) => ({
  texts: [
    `Edition #${proof.edition} was issued to your wallet and was there when we checked. Checked 7:06 p.m. EST.`,
    `Edition number: ${proof.edition}`,
    'Ledger: Stellar Testnet',
  ],
  ids: {
    'nft-proof-collection': { text: `Collection: ${proof.collection}` },
    'nft-proof-tx': { text: `Transaction: ${proof.transaction}` },
    'nft-proof-tx-link': { href: explorerLinks(proof).transaction },
    'nft-proof-collection-link': { href: explorerLinks(proof).collection },
  },
  ...change,
});
const PENDING = 'Saving your keepsake. This can take a minute. You can close this and come back.';
/** The views of a save that goes well and of the page after a reload. `change` puts others in the place of some. */
const viewsOf = (change = {}) => ({
  confirm: { texts: ['This keepsake will be sent to GABCDE…UVWXYZ'], buttons: { 'Save to this wallet': 'saved', 'Use another wallet': 'confirm' } },
  saved: savedSheet(),
  reloaded: { texts: ['Admitted 7:05 p.m. EST'], buttons: { 'View keepsake': 'keepsake' } },
  keepsake: { texts: ['Optional. A public collectible in your own wallet.'], buttons: { 'View NFT status': 'saved' } },
  ...change,
});
/** Our own sentence with which this ends. It fails when it ends well. */
const reasonOf = (promise) => promise.then(() => assert.fail('nothing was thrown'), whyOf);
const SAVE = 'Save to this wallet';

test('testnet: Maya presses "Save to this wallet" once, and the three facts come from a page that says it is saved', async () => {
  const quick = guestPage(viewsOf(), 'confirm');
  assert.deepEqual(await saveKeepsake(quick, testnet), ON_TESTNET);
  assert.deepEqual(quick.presses, [SAVE]);
  // The page has asked for three minutes and stops. "Check again" asks how the same save went.
  const slow = guestPage(viewsOf({
    confirm: { texts: [], buttons: { [SAVE]: 'waiting' } },
    waiting: { texts: [PENDING, 'It was not finished when this page last looked. You can close this and check again later.'], buttons: { 'Check again': 'saved' } },
  }), 'confirm');
  assert.deepEqual(await saveKeepsake(slow, testnet), ON_TESTNET);
  assert.deepEqual(slow.presses, [SAVE, 'Check again']);
});

test('testnet: a save that the page does not call saved is never taken for one, and is not pressed again', async () => {
  const from = (views) => ({ confirm: { texts: [], buttons: { [SAVE]: 'next' } }, ...views });
  const cases = {
    'on its way, also after "Check again"': [
      { next: { texts: [PENDING], buttons: { 'Check again': 'still' } }, still: { texts: [PENDING] } },
      'the page did not say that the keepsake is saved. The notice on the page: Saving your keepsake.', [SAVE, 'Check again'],
    ],
    failed: [
      { next: { texts: ['We could not save it as an NFT. Your stub and souvenir are safe in NovaPass.'] } },
      'the page did not say that the keepsake is saved. The notice on the page: We could not save it as an NFT', [SAVE],
    ],
    paused: [
      { next: { texts: ['Saving is paused. Nothing is being sent right now.'] } },
      'the page did not say that the keepsake is saved. The notice on the page: Saving is paused', [SAVE],
    ],
    'no word of it at all': [{ next: { texts: [PENDING] } }, 'the page did not show how the save went', [SAVE]],
    'turned away, with the same button there again': [
      { next: { texts: ['Too many requests. Wait a minute before trying again.'], buttons: { [SAVE]: 'saved' } } },
      'the page did not show how the save went', [SAVE],
    ],
  };
  for (const [name, [views, reason, presses]] of Object.entries(cases)) {
    const maya = guestPage(viewsOf(from(views)), 'confirm');
    assert.equal(await reasonOf(saveKeepsake(maya, testnet)), reason, name);
    assert.deepEqual(maya.presses, presses, name);
  }
});

test('testnet: a saved view without its links, with a fact out of form or with a word of a simulation stops the journey', async () => {
  const reasonWith = (saved) => reasonOf(saveKeepsake(guestPage(viewsOf({ saved }), 'confirm'), testnet));
  const { ids, texts } = savedSheet();
  const without = (id) => savedSheet(ON_TESTNET, { ids: { ...ids, [id]: undefined } });
  assert.match(await reasonWith(without('nft-proof-tx')), /did not show the line "Transaction"/);
  assert.match(await reasonWith(without('nft-proof-tx-link')), /did not show the link to the transaction/);
  assert.match(await reasonWith(without('nft-proof-collection-link')), /no link to its collection/);
  assert.match(await reasonWith(savedSheet({ ...ON_TESTNET, collection: 'after-hours-pilot' })), /after "Collection" does not have the form/);
  assert.match(await reasonWith(savedSheet(ON_TESTNET, { texts: [...texts, 'No blockchain was used.'] })), /speaks of a simulation/);
});

test('testnet: after the reload the same keepsake is there, and the journey saw one request to save in all', async () => {
  const run = gatheredOnTestnet();
  const maya = guestPage(viewsOf(), 'saved');
  await openKeepsakeAgain(maya, run, testnet);
  assert.deepEqual(maya.presses, ['(reload)', 'View keepsake', 'View NFT status']);
  for (const saves of [0, 2]) {
    const reason = await reasonOf(openKeepsakeAgain(guestPage(viewsOf(), 'saved'), { ...run, saves }, testnet));
    assert.equal(reason, 'Maya\'s pages did not ask the app\'s server to save exactly once', String(saves));
  }
});

/**
 * The end of a journey on Testnet whose steps all passed, with one request to save by then. Maya's pages ask the server for
 * more `afterwards`, before anything is closed, `meanwhile`, while her window is being closed, or `lastly`, with the browser.
 * Both windows were watched and both films are whole, so nothing else keeps the run from passing.
 */
async function endedOnTestnet(t, { afterwards = [], meanwhile = [], lastly = [] }) {
  const since = performance.now() - OPEN_FOR;
  const run = gatheredOnTestnet({ saves: 0, lastStepAt: since + TO_LAST_STEP });
  const order = [];
  let heard = null;
  const ask = (action) =>
    heard({ method: () => 'POST', url: () => `${WEB}/api/tickets/guest/wallet/nft`, postData: () => JSON.stringify({ action }) });
  const closing = (name, actions = []) => async () => {
    order.push(name);
    actions.forEach(ask);
  };
  const window = { on: (name, told) => { if (name === 'request') heard = told; }, close: closing('Maya', meanwhile) };
  countSaves({ context: () => window }, run);
  ask('request');
  assert.equal(run.saves, 1);
  afterwards.forEach(ask);
  const opened = (person, context) => ({ context, watch: watchOver(person, willingPage(), run.codes), since, openFor: 0 });
  const windows = [opened(WINDOWS.host, { close: closing('host') }), opened(WINDOWS.maya, window)];
  const player = playerWith(() => {
    order.push('film');
    return WHOLE;
  });
  const browser = { ...player, close: closing('browser', lastly) };
  const gate = { close: closing('gate'), counts: () => run.gate };
  await closeAll({ windows, browser, gate, out: folderWithFilms(t).path }, run);
  assert.deepEqual(order, ['host', 'Maya', 'film', 'film', 'browser', 'gate']);
  return run;
}

test('testnet: a second request to save after the last picture or while everything is closed keeps the run from passing', async (t) => {
  const second = ['request'];
  for (const late of [{ afterwards: second }, { meanwhile: second }, { lastly: second }]) {
    const [when] = Object.keys(late);
    const run = await endedOnTestnet(t, late);
    assert.deepEqual(run.problems, ['by the time everything was closed, Maya\'s pages had asked the app\'s server to save more than once'], when);
    const kept = JSON.parse(keepable(recordOf(run, 'passed', [], testnet), run.codes).text);
    assert.deepEqual([kept.result, kept.problems, kept.requestsToSave.count], ['failed', run.problems, 2], when);
  }
  // Asking how the save went is no second one, whenever it is asked.
  const asking = ['status'];
  const once = await endedOnTestnet(t, { afterwards: asking, meanwhile: asking, lastly: asking });
  assert.deepEqual([once.problems, recordOf(once, 'passed', [], testnet).requestsToSave.count], [[], 1]);
});

test('testnet: after the reload another fact, no saved keepsake or a way to save again stops the journey', async () => {
  const change = (views) => guestPage(viewsOf(views), 'saved');
  const other = (fact) => ({ saved: savedSheet({ ...ON_TESTNET, ...fact }) });
  const saved = savedSheet();
  const second = 'after Maya had loaded her page again, it offered to save the keepsake a second time';
  const anotherOne = (label) => `after Maya had loaded her page again, the value after "${label}" was another one`;
  const cases = [
    [other({ edition: '8' }), anotherOne('Edition number')],
    [other({ transaction: 'ce'.repeat(32) }), anotherOne('Transaction')],
    [other({ collection: `C${'A3'.repeat(27)}A` }), anotherOne('Collection')],
    [{ keepsake: { texts: [], buttons: { 'Save as NFT': 'confirm' } } }, second],
    [{ saved: { ...saved, box: true } }, second],
    [{ saved: { ...saved, buttons: { 'Choose wallet': 'confirm' } } }, second],
    [{ saved: { ...saved, buttons: { [SAVE]: 'saved' } } }, second],
    [
      { saved: { texts: [PENDING] } },
      'after Maya had loaded her page again, it did not show the saved keepsake. The notice on the page: Saving your keepsake.',
    ],
    [{ keepsake: { texts: [] } }, 'the page did not show in her keepsake what had become of it, after Maya had loaded her page again'],
    [{ reloaded: { texts: [] } }, 'the page did not show the button "View keepsake" after Maya had loaded her page again'],
  ];
  for (const [views, reason] of cases) {
    const maya = change(views);
    assert.equal(await reasonOf(openKeepsakeAgain(maya, gatheredOnTestnet(), testnet)), reason);
    assert.ok(!maya.presses.some((name) => ['Save as NFT', 'Choose wallet', SAVE].includes(name)), 'she presses nothing that leads to a save');
  }
  const cut = { ...change({}), reload: gone };
  assert.equal(await reasonOf(openKeepsakeAgain(cut, gatheredOnTestnet(), testnet)), 'Maya\'s page could not be loaded again');
  assert.equal(changedProblem(ON_TESTNET, { ...ON_TESTNET }, testnet), null);
});

/** Maya's page on Testnet: a willing one until it names the wallet, and from then on the one of `views`. */
function mayaOnTestnet(views = viewsOf()) {
  const later = guestPage(views, 'confirm');
  let named = false;
  const maya = willingPage({
    innerText: async () => 'Optional. A public collectible in your own wallet.',
    getByRole: (...asked) => (named ? later.getByRole(...asked) : maya),
    getByTestId: (id) => (named ? later.getByTestId(id) : maya),
    getByText: (words) => {
      if (named) return later.getByText(words);
      named = words instanceof RegExp && words.test('This keepsake will be sent to GABCDE…UVWXYZ');
      return maya;
    },
    locator: () => (named ? later.locator() : maya),
    reload: later.reload,
  });
  return { maya, presses: later.presses };
}

/** The journey on Testnet with these two pages, both of them watched. Maya's codes are known from the start. */
async function actedOnTestnet(host, maya) {
  const pictures = [];
  const recorder = { capture: async (_page, name) => pictures.push(name) };
  const run = gatheredOnTestnet({ steps: testnet.steps.map(() => ({ result: 'not reached' })), proof: null });
  const watches = [watchOver(WINDOWS.host, host, run.codes), watchOver(WINDOWS.maya, maya, run.codes)];
  await act({ web: WEB, mail: MAIL }, { host, maya, gate: { counts: () => ({ passed: 1 }) }, watches }, recorder, run, testnet);
  return { pictures, run };
}

test('testnet: the journey goes its twelve steps in their order, with a picture of each', async () => {
  const host = willingPage({ innerText: async () => 'This page offered Save as NFT to Maya Chen.' });
  const { maya, presses } = mayaOnTestnet();
  const { pictures, run } = await actedOnTestnet(host, maya);
  assert.deepEqual(run.steps.map(({ result, error }) => (error ? whyOf(error) : result)), testnet.steps.map(() => 'pass'));
  assert.deepEqual(pictures, testnet.steps.map(({ name }, index) => `${String(index + 1).padStart(2, '0')}-${name}`));
  assert.deepEqual(run.proof, ON_TESTNET);
  assert.deepEqual(presses, [SAVE, '(reload)', 'View keepsake', 'View NFT status']);
  assert.deepEqual([run.reopened, run.problems], [false, []]);
});

test('testnet: a host\'s page that calls it a simulation stops the journey there, and what was offered is withdrawn', async () => {
  const simulated = 'On this copy it is a simulation: no blockchain is used.';
  // The words above the list are looked at before the offer is pressed, and those of the offer after it.
  for (const [words, reopened] of [[[simulated], false], [['Save as NFT is for one guest at a time.', simulated], true]]) {
    const host = willingPage({ innerText: async () => words.shift() });
    const { pictures, run } = await actedOnTestnet(host, mayaOnTestnet().maya);
    assert.match(whyOf(run.steps[4].error), /^a page calls this a simulation .* nothing was agreed to$/);
    assert.deepEqual([pictures.at(-1), run.steps[5].result, run.reopened], ['05-stopped', 'not reached', reopened]);
  }
});

// ---------------------------------------------------------------- the gate

// The loopback gate against small servers of the test's own. Every one of them listens on 127.0.0.1, at a port that the
// system chooses. `dialled` lists each connection that the gate asked for, so an empty list proves that nothing left it.
// The outside addresses are ones reserved for examples (.example, example.org, 203.0.113.0/24, 2001:db8::/32).

const NOTHING_REFUSED = { outside: 0, otherPort: 0, malformed: 0 };
const FORBIDDEN = 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n';
const TUNNEL_OPEN = 'HTTP/1.1 200 Connection Established\r\n\r\n';

/** Starts a server on 127.0.0.1 and ends it after the test, with its connections. `sockets` has every one it was given. */
async function listening(t, server) {
  const sockets = [];
  server.on('connection', (socket) => sockets.push(socket.on('error', () => {})));
  await new Promise((ready) => { server.listen(0, '127.0.0.1', ready); });
  t.after(() => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
  return { port: server.address().port, sockets };
}

const echo = () => net.createServer((socket) => socket.pipe(socket));

/** A web server that keeps what it was asked, with the body, and answers with `answer`. */
async function webServer(t, answer = (request, response) => response.end('hello')) {
  const asked = [];
  const server = http.createServer((request, response) => {
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      asked.push({ method: request.method, path: request.url, headers: request.headers, body: Buffer.concat(parts).toString('utf8') });
      answer(request, response);
    });
  });
  return { ...(await listening(t, server)), server, asked };
}

/** A gate for these ports. `connect` is what its connections are made with, else Node's own. With `socketFile` it has no port. */
async function gateFor(t, ports, connect = net.connect, socketFile = undefined, knownNames = undefined) {
  const dialled = [];
  const gate = await startLoopbackGate({
    ports,
    socketFile,
    knownNames,
    connect: (options) => {
      dialled.push(`${options.host} ${options.port}`);
      return connect(options);
    },
  });
  t.after(() => gate.close());
  return { gate, dialled, port: gate.server && Number(new URL(gate.server).port) };
}

/** One request to the gate as a browser makes it to a proxy: `address` stands whole in the request line. */
const through = (port, address, { host = '127.0.0.1', socketPath, method = 'GET', headers = {}, body } = {}) =>
  new Promise((answered, failed) => {
    const request = http.request({ host, port, socketPath, method, path: address, headers, agent: false }, (response) => {
      const parts = [];
      response.on('data', (part) => parts.push(part)).on('error', failed);
      response.on('end', () => answered({ status: response.statusCode, headers: response.headers, body: Buffer.concat(parts).toString('utf8') }));
    });
    request.on('error', failed);
    request.end(body);
  });

/** Exactly these bytes on a connection of their own to the gate. */
function write(port, bytes) {
  const connection = net.connect({ host: '127.0.0.1', port }, () => connection.write(bytes));
  connection.setEncoding('latin1').on('error', () => {});
  return connection;
}

/**
 * What comes back on this connection until `enough` says so, or until it is closed. Five seconds without a byte close it
 * from this side, so that a test fails and does not wait for ever.
 */
const heard = (connection, enough = () => false) =>
  new Promise((done) => {
    let got = '';
    const finish = () => {
      connection.off('data', more).off('close', finish).setTimeout(0);
      done(got);
    };
    const more = (part) => {
      got += part;
      if (enough(got)) finish();
    };
    connection.on('data', more).on('close', finish);
    connection.setTimeout(5_000, () => connection.destroy());
  });

const connectTo = (target) => `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`;
const closed = (socket) => new Promise((done) => { if (socket.closed) done(); else socket.once('close', done); });

/** A connection that fails with this code, as Node's own does: soon, and not at once. */
function failing(code) {
  const socket = new net.Socket();
  setImmediate(() => socket.destroy(Object.assign(new Error('no connection'), { code })));
  return socket;
}

test('gate: 127.0.0.1 and localhost pass at the demo\'s ports, and only written just so', () => {
  const ports = [25173, 24025];
  for (const host of ['127.0.0.1', 'localhost', 'LOCALHOST', 'LocalHost']) {
    assert.deepEqual(gateDestination(host, '25173', ports), { host: '127.0.0.1', port: 25173 }, host);
    assert.deepEqual(gateDestination(host, '24025', new Set(ports)), { host: '127.0.0.1', port: 24025 }, host);
  }
  const others = [
    '[::1]', '::1', '0.0.0.0', '127.1', '127.0.0.2', '127.0.0.01', '2130706433', '0x7f.0.0.1', 'localhost.', '127.0.0.1.', 'app.localhost',
    '', ' localhost', 'localhost ', '203.0.113.7', 'novagift.example', '127.0.0.1.example.org', 'localhost.example.org',
    'localhost@example.org', '127.0.0.1@example.org', '[2001:db8::1]', '[::ffff:127.0.0.1]',
  ];
  for (const host of others) assert.deepEqual(gateDestination(host, '25173', ports), { refused: 'outside' }, `"${host}"`);
});

test('gate: another port of this computer is refused, and so is a port that is no plain number', () => {
  const ports = [25173, 80];
  for (const port of ['24025', '1', '65535', '2517', '51730']) {
    assert.deepEqual(gateDestination('127.0.0.1', port, ports), { refused: 'otherPort' }, port);
  }
  const unreadable = [
    '0', '65536', '99999', '251730', '', '80abc', 'abc', '-80', '+80', ' 80', '80 ', '80\n', '080', '80.0', '8e1', '0x50', undefined, null, 80,
  ];
  for (const port of unreadable) assert.deepEqual(gateDestination('127.0.0.1', port, ports), { refused: 'malformed' }, `"${port}"`);
  assert.deepEqual(gateDestination(undefined, '80', ports), { refused: 'malformed' });
  assert.deepEqual(gateDestination('novagift.example', '80abc', ports), { refused: 'malformed' }, 'the port is read first');
});

test('gate: a page of the demo passes, with its answer unchanged and without the headers meant for a proxy', async (t) => {
  const demo = await webServer(t, (request, response) => {
    response.writeHead(201, 'Made', { 'x-demo': 'yes', 'set-cookie': ['a=1', 'b=2'] });
    response.end('the page');
  });
  const { gate, dialled, port } = await gateFor(t, [demo.port]);
  const host = `localhost:${demo.port}`;
  const headers = {
    host, 'x-page': 'kept', 'Proxy-Connection': 'keep-alive', 'Proxy-Authorization': 'Basic bm9ib2R5', 'Proxy-Authenticate': 'Basic',
  };
  const answer = await through(port, `http://${host}/studio/projects?tab=1&q=a%20b`, { headers });

  assert.deepEqual([answer.status, answer.headers['x-demo'], answer.body], [201, 'yes', 'the page']);
  assert.deepEqual(answer.headers['set-cookie'], ['a=1', 'b=2'], 'two headers of one name stay two');
  const [asked] = demo.asked;
  assert.deepEqual([asked.method, asked.path], ['GET', '/studio/projects?tab=1&q=a%20b']);
  assert.deepEqual([asked.headers.host, asked.headers['x-page']], [host, 'kept']);
  assert.deepEqual(Object.keys(asked.headers).filter((name) => name.startsWith('proxy-')), []);
  assert.deepEqual(dialled, [`127.0.0.1 ${demo.port}`]);
  assert.deepEqual(gate.counts(), { passed: 1, refused: NOTHING_REFUSED });
});

test('gate: an address without a path asks for "/"', async (t) => {
  const demo = await webServer(t);
  const { port } = await gateFor(t, [demo.port]);
  await through(port, `http://127.0.0.1:${demo.port}`);
  await through(port, `http://127.0.0.1:${demo.port}?a=1`);
  assert.deepEqual(demo.asked.map(({ path }) => path), ['/', '/?a=1']);
});

test('gate: what a page posts arrives whole, with its length told or in pieces', async (t) => {
  const demo = await webServer(t);
  const { gate, port } = await gateFor(t, [demo.port]);
  const body = `${'0123456789'.repeat(40_000)} é end`;
  const address = `http://127.0.0.1:${demo.port}/api/events`;
  for (const headers of [{ 'content-length': Buffer.byteLength(body) }, { 'transfer-encoding': 'chunked' }]) {
    assert.equal((await through(port, address, { method: 'POST', headers, body })).status, 200);
    const { method, body: arrived } = demo.asked.at(-1);
    assert.equal(method, 'POST');
    assert.ok(arrived === body, 'the same bytes'); // not assert.equal, which would print all of them
  }
  assert.equal(gate.counts().passed, 2);
});

test('gate: the first bytes of an answer do not wait for the last', async (t) => {
  let finish;
  const demo = await webServer(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.flushHeaders();
    finish = () => response.end('data: 1\n\n');
  });
  const { port } = await gateFor(t, [demo.port]);
  const connection = write(port, `GET http://127.0.0.1:${demo.port}/live HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);
  assert.match(await heard(connection, (got) => got.includes('\r\n\r\n')), /^HTTP\/1\.1 200 /);
  const rest = heard(connection, (got) => got.includes('data: 1'));
  finish();
  assert.match(await rest, /data: 1/);
  connection.destroy();
});

test('gate: a name or an address outside this computer is refused, and nothing is dialled or looked up', async (t) => {
  const demo = await webServer(t);
  const { gate, dialled, port } = await gateFor(t, [demo.port, 80]);
  const addresses = [
    'http://novagift.example/', `http://novagift.example:${demo.port}/`, 'http://203.0.113.7/', `http://127.0.0.1.example.org:${demo.port}/`,
    `http://127.1:${demo.port}/`, `http://[::1]:${demo.port}/`, `http://0.0.0.0:${demo.port}/`,
  ];
  for (const address of addresses) {
    const answer = await through(port, address);
    assert.deepEqual([answer.status, answer.body], [403, ''], address);
  }
  assert.deepEqual(gate.counts(), { passed: 0, refused: { ...NOTHING_REFUSED, outside: addresses.length } });
  assert.deepEqual(dialled, []);
});

test('gate: with known names it counts how often it refused each, and lets none through. Of any other host it answers only how many', async (t) => {
  const demo = await webServer(t);
  const { gate, dialled, port } = await gateFor(t, [demo.port, 443], net.connect, undefined, OUTSIDE_NAMES);
  const byName = Object.fromEntries(OUTSIDE_NAMES.map((name) => [name, 0]));
  assert.deepEqual(gate.counts(), { passed: 0, refused: NOTHING_REFUSED, refusedOutside: { byName, others: 0 } }, 'each name from the start');

  const [faucet, horizon, contracts] = OUTSIDE_NAMES;
  for (const target of [`${faucet}:443`, `${faucet.toUpperCase()}:443`, `${horizon}:443`]) {
    assert.equal(await heard(write(port, connectTo(target))), FORBIDDEN, target);
  }
  assert.equal((await through(port, `http://${horizon}/accounts/G`)).status, 403);
  const upgrade = `GET http://${contracts}/ HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`;
  assert.equal(await heard(write(port, upgrade)), FORBIDDEN);
  const others = [
    'novagift.example:443', `${faucet}.example.org:443`, `novagift.${faucet}:443`, `${faucet}.:443`, 'horizon.stellar.org:443', 'stellar.org:443',
    '203.0.113.7:443', '__proto__:443', 'constructor:443',
  ];
  for (const target of others) assert.equal(await heard(write(port, connectTo(target))), FORBIDDEN, target);
  assert.equal((await through(port, `http://novagift.example/${faucet}`)).status, 403, 'the name in the path is no host');
  assert.equal((await through(port, 'http://127.0.0.1:1/')).status, 403);
  assert.equal((await through(port, `http://${faucet}@novagift.example/`)).status, 400);

  assert.deepEqual(gate.counts(), {
    passed: 0,
    refused: { outside: 5 + others.length + 1, otherPort: 1, malformed: 1 },
    refusedOutside: { byName: { [faucet]: 2, [horizon]: 2, [contracts]: 1 }, others: others.length + 1 },
  });
  assert.doesNotMatch(JSON.stringify(gate.counts()), /example|proto|constructor|203/);
  assert.deepEqual(dialled, []);
});

test('gate: another port of this computer is refused, although a server listens there', async (t) => {
  const demo = await webServer(t);
  const another = await webServer(t);
  const { gate, dialled, port } = await gateFor(t, [demo.port]);
  assert.equal((await through(port, `http://127.0.0.1:${another.port}/`)).status, 403);
  assert.equal((await through(port, 'http://localhost/')).status, 403, 'without a port it is 80');
  assert.deepEqual(gate.counts(), { passed: 0, refused: { ...NOTHING_REFUSED, otherPort: 2 } });
  assert.deepEqual(dialled, []);
  assert.equal(another.sockets.length, 0);
});

test('gate: a redirect to the outside goes back as it is, and the request it leads to is refused', async (t) => {
  const demo = await webServer(t, (request, response) => response.writeHead(302, { location: 'http://novagift.example/next' }).end());
  const { gate, dialled, port } = await gateFor(t, [demo.port]);
  const answer = await through(port, `http://127.0.0.1:${demo.port}/away`);
  assert.deepEqual([answer.status, answer.headers.location], [302, 'http://novagift.example/next']);
  assert.equal((await through(port, answer.headers.location)).status, 403);
  assert.deepEqual(gate.counts(), { passed: 1, refused: { ...NOTHING_REFUSED, outside: 1 } });
  assert.deepEqual(dialled, [`127.0.0.1 ${demo.port}`]);
});

test('gate: what is no whole http:// address is refused as malformed', async (t) => {
  const demo = await webServer(t);
  const { gate, dialled, port } = await gateFor(t, [demo.port]);
  const targets = [
    '/', '/studio/projects', `https://127.0.0.1:${demo.port}/`, `ws://127.0.0.1:${demo.port}/`, `http://maya@127.0.0.1:${demo.port}/`,
    'http://localhost@example.org/', `http://127.0.0.1:${demo.port}@example.org/`, 'http://127.0.0.1:/', 'http://127.0.0.1:99999/',
  ];
  for (const target of targets) assert.equal((await through(port, target)).status, 400, target);
  assert.match(await heard(write(port, 'no HTTP at all\r\n\r\n')), /^HTTP\/1\.1 400 /);
  assert.deepEqual(gate.counts(), { passed: 0, refused: { ...NOTHING_REFUSED, malformed: targets.length + 1 } });
  assert.deepEqual(dialled, []);
});

test('gate: a caller that hangs up in the middle of its request is not counted as refused', async (t) => {
  const { gate, port } = await gateFor(t, [25173]);
  const connection = net.connect({ host: '127.0.0.1', port }, () => connection.end('GET http://127.0.0.1:25173/ HTTP/1.1\r\nHo'));
  connection.on('error', () => {}).resume();
  await closed(connection);
  assert.deepEqual(gate.counts(), { passed: 0, refused: NOTHING_REFUSED });
});

test('gate: CONNECT to a port of the demo opens a tunnel, and bytes go both ways', async (t) => {
  const demo = await listening(t, echo());
  const { gate, dialled, port } = await gateFor(t, [demo.port]);
  const connection = write(port, `${connectTo(`localhost:${demo.port}`)}early `);
  assert.equal(await heard(connection, (got) => got.endsWith('early ')), `${TUNNEL_OPEN}early `, 'bytes sent with the request arrive too');
  const back = heard(connection, (got) => got.length >= 6);
  connection.write('\x00later');
  assert.equal(await back, '\x00later');
  assert.deepEqual(gate.counts(), { passed: 1, refused: NOTHING_REFUSED });
  assert.deepEqual(dialled, [`127.0.0.1 ${demo.port}`]);
  connection.end();
  await closed(connection);
  await closed(demo.sockets[0]);
});

test('gate: CONNECT to anything else is refused, and nothing is dialled', async (t) => {
  const demo = await listening(t, echo());
  const another = await listening(t, echo());
  const { gate, dialled, port } = await gateFor(t, [demo.port]);
  const refused = {
    outside: ['novagift.example:443', '203.0.113.7:443', `[::1]:${demo.port}`, `127.0.0.1.example.org:${demo.port}`],
    otherPort: [`127.0.0.1:${another.port}`, 'localhost:443'],
    malformed: ['garbage', '127.0.0.1', '127.0.0.1:80abc', '127.0.0.1:0', `maya@127.0.0.1:${demo.port}`],
  };
  for (const target of Object.values(refused).flat()) {
    assert.match(await heard(write(port, connectTo(target))), /^HTTP\/1\.1 40[03] [^\r]*\r\nContent-Length: 0\r\nConnection: close\r\n\r\n$/, target);
  }
  assert.equal(await heard(write(port, connectTo('novagift.example:443'))), FORBIDDEN);
  assert.deepEqual(gate.counts(), {
    passed: 0,
    refused: { outside: refused.outside.length + 1, otherPort: refused.otherPort.length, malformed: refused.malformed.length },
  });
  assert.deepEqual(dialled, []);
  assert.equal(demo.sockets.length + another.sockets.length, 0);
});

test('gate: a WebSocket asked for without CONNECT is judged by the same rules', async (t) => {
  const demo = await webServer(t);
  let asked;
  demo.server.on('upgrade', (request, socket) => {
    asked = { path: request.url, headers: request.headers };
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    socket.pipe(socket);
  });
  const { gate, dialled, port } = await gateFor(t, [demo.port]);
  const upgrade = (address) =>
    `GET ${address} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nProxy-Connection: keep-alive\r\n\r\n`;

  const connection = write(port, upgrade(`http://127.0.0.1:${demo.port}/live?a=1`));
  assert.match(await heard(connection, (got) => got.endsWith('\r\n\r\n')), /^HTTP\/1\.1 101 /);
  assert.deepEqual([asked.path, asked.headers.upgrade, asked.headers['proxy-connection']], ['/live?a=1', 'websocket', undefined]);
  const back = heard(connection, (got) => got === 'ping');
  connection.write('ping');
  assert.equal(await back, 'ping');
  connection.destroy();

  assert.equal(await heard(write(port, upgrade('http://novagift.example/live'))), FORBIDDEN);
  assert.match(await heard(write(port, upgrade('/live'))), /^HTTP\/1\.1 400 /);
  assert.deepEqual(gate.counts(), { passed: 1, refused: { ...NOTHING_REFUSED, outside: 1, malformed: 1 } });
  assert.equal(dialled.length, 1);
});

test('gate: a server that listens on ::1 only is reached, after 127.0.0.1 refused', async (t) => {
  const demo = await webServer(t);
  // The machine of the test may have no IPv6. So the connection to ::1 is made to the test's server on 127.0.0.1.
  const onlyOnV6 = ({ host, port }) => (host === '::1' ? net.connect({ host: '127.0.0.1', port }) : failing('ECONNREFUSED'));
  const { gate, dialled, port } = await gateFor(t, [demo.port], onlyOnV6);
  const both = [`127.0.0.1 ${demo.port}`, `::1 ${demo.port}`];
  const answer = await through(port, `http://localhost:${demo.port}/`);
  assert.deepEqual([answer.status, answer.body], [200, 'hello']);
  assert.deepEqual(dialled, both);

  const connection = write(port, connectTo(`localhost:${demo.port}`));
  assert.equal(await heard(connection, (got) => got.endsWith('\r\n\r\n')), TUNNEL_OPEN);
  connection.destroy();
  assert.deepEqual(dialled, [...both, ...both]);
  assert.equal(gate.counts().passed, 2);
});

test('gate: ::1 is tried once, and only when 127.0.0.1 refused the connection', async (t) => {
  for (const [code, tried] of [['ECONNREFUSED', ['127.0.0.1 25173', '::1 25173']], ['ETIMEDOUT', ['127.0.0.1 25173']]]) {
    const { gate, dialled, port } = await gateFor(t, [25173], () => failing(code));
    const answer = await through(port, 'http://127.0.0.1:25173/');
    assert.deepEqual([answer.status, answer.body], [502, ''], code);
    assert.deepEqual(dialled, tried, code);
    assert.match(await heard(write(port, connectTo('127.0.0.1:25173'))), /^HTTP\/1\.1 502 /, code);
    assert.deepEqual(dialled, [...tried, ...tried], code);
    assert.deepEqual(gate.counts(), { passed: 2, refused: NOTHING_REFUSED }, 'they were allowed, although nobody answered');
  }
});

test('gate: closing ends the listener and every open connection, and may be done twice', async (t) => {
  const demo = await listening(t, echo());
  const silent = await webServer(t, () => {}); // it takes a request and never answers
  const { gate, port } = await gateFor(t, [demo.port, silent.port]);
  const tunnel = write(port, connectTo(`127.0.0.1:${demo.port}`));
  assert.equal(await heard(tunnel, (got) => got.endsWith('\r\n\r\n')), TUNNEL_OPEN);
  const arrived = new Promise((done) => { silent.server.once('request', done); });
  const unanswered = assert.rejects(through(port, `http://127.0.0.1:${silent.port}/`));
  await arrived;

  await Promise.all([gate.close(), gate.close()]);
  await gate.close();
  await unanswered;
  await Promise.all([tunnel, demo.sockets[0], silent.sockets[0]].map(closed));
  await assert.rejects(through(port, `http://127.0.0.1:${silent.port}/`), { code: 'ECONNREFUSED' });
});

test('gate: it listens on 127.0.0.1 and on no other address', async (t) => {
  const { gate, port } = await gateFor(t, [25173]);
  assert.match(gate.server, /^http:\/\/127\.0\.0\.1:[1-9]\d*$/);
  // 127.0.0.2 is this computer as well. A gate that listened on every address would answer there.
  await assert.rejects(through(port, 'http://novagift.example/', { host: '127.0.0.2' }));
  assert.deepEqual(gate.counts().refused, NOTHING_REFUSED);
});

test('gate: it does not open without the demo\'s ports as numbers', async () => {
  for (const ports of [[], [''], ['25173'], [0], [65536], [NaN], [25173, undefined]]) {
    // Should one open after all, it is closed, so that the test fails and does not keep running.
    await assert.rejects(startLoopbackGate({ ports }).then((gate) => gate.close()), TypeError, JSON.stringify(ports));
  }
});

test('gate: the browser sends this computer\'s addresses to it too, and looks up no name by itself', () => {
  assert.equal(GATE_PROXY_BYPASS, '<-loopback>');
  const rule = '--host-resolver-rules=';
  const rules = GATE_BROWSER_ARGS.filter((arg) => arg.startsWith(rule));
  assert.equal(rules.length, 1);
  const parts = rules[0].slice(rule.length).split(',').map((part) => part.trim());
  assert.deepEqual(parts, ['MAP * ~NOTFOUND', 'EXCLUDE 127.0.0.1', 'EXCLUDE localhost']);
  for (const arg of ['--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--dns-prefetch-disable']) {
    assert.ok(GATE_BROWSER_ARGS.includes(arg), arg);
  }
  assert.deepEqual(GATE_BROWSER_ARGS.filter((arg) => arg.startsWith('--proxy')), [], 'Playwright writes the proxy\'s own switches');
});

// ---------------------------------------------------------------- from the browser's own network to the gate

/** A private folder as a run makes one. It is gone after the test. */
function folderFor(t) {
  const folder = makePrivateFolder();
  t.after(() => folder.remove());
  return folder;
}

const BRIDGE = fileURLToPath(new URL('./gate-bridge.mjs', import.meta.url));
const LOOPBACK_DEVICE = [{ address: '127.0.0.1', internal: true }, { address: '::1', internal: true }];
const NETWORK_CARD = [{ address: '203.0.113.7', internal: false }];

test('gate: on a socket file it has no port, judges as it always does, and takes the file away when it closes', async (t) => {
  const demo = await webServer(t);
  const { socketFile } = folderFor(t);
  const { gate, port } = await gateFor(t, [demo.port], net.connect, socketFile);
  assert.deepEqual([gate.server, port], [null, null]);
  assert.equal((await through(port, `http://127.0.0.1:${demo.port}/`, { socketPath: socketFile })).body, 'hello');
  assert.equal((await through(port, 'http://novagift.example/', { socketPath: socketFile })).status, 403);
  assert.deepEqual(gate.counts(), { passed: 1, refused: { ...NOTHING_REFUSED, outside: 1 } });
  await gate.close();
  assert.equal(existsSync(socketFile), false);
});

test('bridge: what comes to its port goes to the gate behind the socket file and back, through a tunnel too', async (t) => {
  const demo = await webServer(t);
  const behind = await listening(t, echo());
  const { socketFile } = folderFor(t);
  const { gate } = await gateFor(t, [demo.port, behind.port], net.connect, socketFile);
  const bridge = await startBridge(socketFile, 0);
  t.after(() => bridge.close());
  const { address, port } = bridge.address();
  assert.equal(address, '127.0.0.1');

  const body = '0123456789'.repeat(40_000);
  const headers = { 'content-length': body.length };
  const answer = await through(port, `http://127.0.0.1:${demo.port}/api/events`, { method: 'POST', headers, body });
  assert.deepEqual([answer.status, answer.body], [200, 'hello']);
  assert.ok(demo.asked[0].body === body, 'the same bytes');
  assert.equal((await through(port, 'http://novagift.example/')).status, 403);

  const tunnel = write(port, connectTo(`127.0.0.1:${behind.port}`));
  assert.equal(await heard(tunnel, (got) => got.endsWith('\r\n\r\n')), TUNNEL_OPEN);
  const back = heard(tunnel, (got) => got === 'ping');
  tunnel.write('ping');
  assert.equal(await back, 'ping');
  tunnel.end();
  await Promise.all([tunnel, behind.sockets[0]].map(closed));
  assert.deepEqual(gate.counts(), { passed: 2, refused: { ...NOTHING_REFUSED, outside: 1 } });

  await gate.close();
  await assert.rejects(through(port, `http://127.0.0.1:${demo.port}/`), 'with nobody behind the file the connection ends');
});

test('bridge: only loopback devices are accepted, by the kernel\'s own mark and not by their name', () => {
  assert.equal(onlyLoopback({ lo: LOOPBACK_DEVICE }), true);
  assert.equal(onlyLoopback({ loop7: LOOPBACK_DEVICE }), true, 'a loopback device with another name');
  const refused = {
    'a network card beside it': { lo: LOOPBACK_DEVICE, eth0: NETWORK_CARD },
    'no device at all': {},
    'a network card with the name of the loopback device': { lo: NETWORK_CARD },
    'a device with one address that is not of a loopback': { lo: [...LOOPBACK_DEVICE, ...NETWORK_CARD] },
    'a device without an address': { lo: LOOPBACK_DEVICE, eth0: [] },
    'a device without the mark': { lo: [{ address: '127.0.0.1' }] },
  };
  for (const [name, devices] of Object.entries(refused)) assert.equal(onlyLoopback(devices), false, name);
});

test('bridge: its report counts only from another network namespace than the reader\'s, with loopback devices only', () => {
  const outside = 'net:[4026531840]';
  const report = (change = {}) => JSON.stringify({ namespace: 'net:[4026532701]', devices: ['lo'], loopbackOnly: true, ...change });
  assert.deepEqual(devicesReported(report(), outside), ['lo']);
  const refused = [
    null, '', 'no report', 'null', report({ namespace: outside }), report({ namespace: undefined }), report({ namespace: 'mnt:[4026532701]' }),
    report({ loopbackOnly: false }), report({ loopbackOnly: 'true' }), report({ devices: [] }), report({ devices: 'lo' }),
    report({ devices: ['lo', 'a name of several words'] }), report({ devices: ['x'.repeat(16)] }),
  ];
  for (const text of refused) assert.equal(devicesReported(text, outside), null, String(text));
});

test('bridge: where there is another device it says so in the private folder and starts nothing', async (t) => {
  const { path, socketFile } = folderFor(t);
  const mark = join(path, 'started');
  const program = [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(mark)}, '')`];
  const { status } = spawnSync(process.execPath, [BRIDGE, socketFile, '18080', '--', ...program], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], timeout: 20_000,
  });
  const report = JSON.parse(readReport(path));
  if (report.loopbackOnly) return t.skip('this computer has no network device but loopback');
  assert.equal(status, 90);
  assert.equal(existsSync(mark), false);
  assert.equal(report.namespace, networkNamespace());
  assert.equal(devicesReported(readReport(path), 'net:[1]'), null);
});

test('bridge: the wrapper asks for a network and a process tree of its own, covers /run, and quotes every path', () => {
  const paths = {
    node: '/opt/node 20/bin/node',
    bridge: '/home/a $HOME `b`/gate-bridge.mjs',
    socketFile: '/tmp/keepsake-gate-abc123/gate.sock',
    chromium: '/home/a\\b & c/chrome',
  };
  const walls = '--unshare-net --unshare-pid --dev-bind / / --proc /proc --tmpfs /run --die-with-parent';
  const command = `'${paths.node}' '${paths.bridge}' '${paths.socketFile}' 18080 -- '${paths.chromium}' "$@"`;
  assert.equal(wrapperText(paths), `#!/bin/sh\nexec /usr/bin/bwrap ${walls} -- ${command}\n`);
  assert.equal(BRIDGE_SERVER, 'http://127.0.0.1:18080', 'where the browser looks for its proxy');
  assert.match(wrapperText({ ...paths, chromium: '/runner/chrome' }), /\/runner\/chrome/, 'only /run itself is covered');
  const refused = [
    '/home/o\'neil/x', '/home/a"b/x', '/home/a\nb/x', '/home/a\rb/x', '/home/a\0b/x', 'some/x', '', '/run', '/run/user/1000/x', '/proc/self/exe',
  ];
  for (const name of Object.keys(paths)) {
    for (const path of refused) assert.throws(() => wrapperText({ ...paths, [name]: path }), TypeError, `${name}: ${JSON.stringify(path)}`);
  }
});

test('bridge: the wrapper is written into the private folder, for this user alone to start, and once', (t) => {
  const { path, socketFile } = folderFor(t);
  const chromium = '/opt/chromium/chrome';
  const wrapper = writeWrapper(path, chromium);
  assert.equal(dirname(wrapper), path);
  assert.equal(statSync(wrapper).mode & 0o777, 0o700);
  assert.equal(readFileSync(wrapper, 'utf8'), wrapperText({ node: process.execPath, bridge: BRIDGE, socketFile, chromium }));
  assert.throws(() => writeWrapper(path, chromium), { code: 'EEXIST' });
});

test('bridge: the private folder is this user\'s alone, and no other folder is ever removed in its place', (t) => {
  const folder = folderFor(t);
  const aside = `${folder.path}-aside`;
  t.after(() => {
    for (const left of [aside, folder.path]) rmSync(left, { recursive: true, force: true });
  });
  assert.equal(statSync(folder.path).mode & 0o777, 0o700);
  assert.equal(dirname(folder.socketFile), folder.path);
  writeFileSync(join(folder.path, 'something'), '');

  renameSync(folder.path, aside);
  assert.equal(folder.remove(), true, 'there is nothing to remove');
  mkdirSync(folder.path);
  assert.equal(folder.remove(), false, 'another folder is in its place');
  assert.equal(existsSync(folder.path), true);

  rmSync(folder.path, { recursive: true });
  renameSync(aside, folder.path);
  assert.equal(folder.remove(), true);
  assert.equal(existsSync(folder.path), false);
});
