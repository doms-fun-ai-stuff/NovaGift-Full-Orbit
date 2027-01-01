// "Save as NFT" in a real browser: Maya's ticket, a scan at the door, the stamped stub, the optional save.
//   node scripts/pass-nft/outside.mjs run browser                 all parts
//   node scripts/pass-nft/outside.mjs run browser --only <text>   the parts whose name holds the text
//   node scripts/pass-nft/outside.mjs run browser --clip          only the short screen recording
// The ledger is the stand-in: what is shown is a simulation. The wallet is the app's development wallet with a key
// planted before any page loads, so the page never makes a key of its own or asks for funds. Each browser also holds an
// organizer's own wallet, a different one, which has to survive. The wallet kit and real wallets are not exercised.
//
// Where a check says that the door admits Maya, the application's own door page does it, unchanged: it starts its camera,
// decodes her QR code and sends its own scan. Only the camera is simulated, by Chromium's fake camera (door.mjs). The
// parts that are not about the door use the door's own call, without a page. The facts of each check say which it was.
//
// Every browser window, the door's too, can reach this machine only (openBrowser in support.mjs). Screenshots are taken
// only once the entry code is retired, and written after the test events are closed. None shows a QR, an entry code or
// a link. The recording starts in a window that never had the invitation or the QR, and every frame the page draws in
// it is looked at.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { chromium, expect } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { base, bodyOf, env, host, message, post, rig } from '../event-mode/fixture.mjs';
import { db, noLegacyChanges } from '../event-mode/guards.mjs';
import { invite, samples } from '../pass-wallet/sample.mjs';
import { greyOf, openDoorPhone } from './door.mjs';
import { requireOwnDatabase } from './ownership.mjs';
import { fresh, standIn } from './sim.mjs';
import {
  EXTRA_WEB, check, checkBook, chosenFrom, clearPilot, extraApi, extraWeb, firstCheck, isOnline, onlyThisMachine,
  openBrowser, pageError, pageErrorLines, pagesStayedHere, pilotSwitch, stopped, underWatch, until, waitingInDatabase,
  whileOpen,
} from './support.mjs';

onlyThisMachine();

const OUT = 'test-results/pass-nft/proof';
const CLIP = 'test-results/pass-nft/clip';
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const ROUTE = `${base}/guest/wallet/nft`;

// The page's own words (src/pages/tickets/pass/nft and server/src/lib/tickets/nft/view.ts; the first: GuestTicketPage.tsx).
const LINK_USED = 'This link has already been used or has been replaced. Each link works once; request a fresh one below.';
const ALREADY_REQUESTED = 'This keepsake already has a request.'; // the server's, to a second wallet confirmation (challenge.ts)
const HINT = 'Optional. A simulation: no blockchain is used here.';
const AGREE = 'I understand this is a simulation and optional. On a real network it would be public and permanent.';
const BANNER = 'Simulation. No blockchain transaction is made.';
const NOTHING_SAVED = 'Nothing was saved.';
const BUSY = 'Please try again in a moment.';
const PENDING = /^Saving your keepsake\./;
const SAVED = /^Simulation: edition #\d+ is recorded for the wallet you chose\. No blockchain was used\./;
const CONFLICT = 'This keepsake already has a request for another wallet. It cannot be changed.';
const UNAVAILABLE = 'The simulated save as NFT is not available right now. No blockchain is used. Your stub and souvenir are safe in NovaPass.';
// Without the guest's own session the page has one of these sentences and nothing else.
const DEVICE_PENDING = 'A simulated save is in progress for this keepsake. No blockchain is used. Sign in again to see it.';
const DEVICE_SAVED = 'A simulated save is on record for this keepsake. No blockchain was used. Sign in again to see the details.';

// How a guest was admitted, for the facts of each check.
const BY_CAMERA = 'simulated camera: Chromium\'s fake camera played her QR code to the door page, which decoded it and sent its own scan';
const BY_CALL = 'the door\'s own call, no page and no camera';
/**
 * How many door phones this run opened, and how many admissions through one it verified: they decide which note the run
 * ends with. A run that tried the camera and verified nothing through it must not say that the camera was not used.
 */
let camerasTried = 0;
let admissionsByCamera = 0;

const { scenario, write } = checkBook({ after: () => standIn.fault('clear') });
/** A connection of its own for the one lock held here. */
const holder = new PrismaClient({ datasourceUrl: env.DATABASE_URL, log: [] });
const frames = new Map();
const tickets = [];
const askedAtDoors = new Set(); // hosts outside this machine, from the door phones' own browsers
let owner;
let pilot;

// ---------------------------------------------------------------- pieces of the page

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const sheet = (page, name) => page.getByRole('dialog', { name, exact: true });
const anySheet = (page) => page.locator('dialog.pw-dialog');
const qr = (page) => page.getByRole('img', { name: 'Entry QR code' });
const shortWallet = (key) => `${key.publicKey().slice(0, 6)}…${key.publicKey().slice(-6)}`;

async function dismissBanner(page) {
  const consent = button(page, 'Necessary Only');
  await consent.waitFor({ timeout: 3500 }).catch(() => {});
  if (await consent.isVisible()) await consent.click();
}

/** Keeps a screenshot in memory, after making sure that nothing private is on screen and nothing overflows. */
async function snap(page, name) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  check((await qr(page).count()) === 0 && !new URL(page.url()).hash, 'no entry code and no private link on screen');
  const [inner, content] = await page.evaluate(() => [window.innerWidth, document.documentElement.scrollWidth]);
  check(content <= inner, `${name} fits the width of the screen`);
  frames.set(name, await page.screenshot({ animations: 'disabled' }));
}

async function closeSheet(page) {
  if (await anySheet(page).count()) await button(anySheet(page), 'Close').click();
  await expect(anySheet(page)).toHaveCount(0);
}

async function openKeepsake(page) {
  await closeSheet(page);
  const note = button(page, 'Dismiss'); // "Nothing was saved." from an earlier step
  if (await note.isVisible()) await note.click();
  await button(page, 'View keepsake').click();
  await sheet(page, 'Your keepsake').waitFor();
  return sheet(page, 'Your keepsake');
}

/** Opens the sheet "Save as NFT" from the keepsake sheet. `entry` is the button that leads there. */
async function openSave(page, entry = 'Save as NFT') {
  await button(await openKeepsake(page), entry).click();
  const save = sheet(page, 'Save as NFT');
  await save.getByText(BANNER, { exact: true }).waitFor();
  return save;
}

/** Everything below the title of the sheet is this one sentence: no banner, wallet, edition, ledger line or button. */
async function sentenceAlone(page, sentence) {
  const content = sheet(page, 'Save as NFT').locator('.pw-nft');
  await expect(content).toHaveText(sentence);
  await expect(content.getByRole('button')).toHaveCount(0);
  await expect(content.getByRole('checkbox')).toHaveCount(0);
}

/** Agrees and presses "Choose wallet"; the confirm screen names the wallet. */
async function chooseWallet(save, guest) {
  await save.getByRole('checkbox', { name: AGREE }).check();
  await button(save, 'Choose wallet').click();
  await button(save, 'Save to this wallet').waitFor();
  await save.getByText(`This keepsake will be sent to ${shortWallet(guest.key)}`).waitFor();
}

/** The middle of what two boxes on the screen have in common, or null when there is nothing. */
function sharedPoint(one, other) {
  const [left, top] = [Math.max(one.x, other.x), Math.max(one.y, other.y)];
  const [right, bottom] = [Math.min(one.x + one.width, other.x + other.width), Math.min(one.y + one.height, other.y + other.height)];
  return right - left > 2 && bottom - top > 2 ? [(left + right) / 2, (top + bottom) / 2] : null;
}

/** The page's own answer to which button is drawn at this point of its window, by its words, or null. */
const buttonAt = (page, point) =>
  page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.textContent.trim() ?? null, point);

/**
 * From now on the page writes down each click before anything of its own hears of it: which click in a row it is, and
 * the button that is the element at the click's point, only when the click also went to that button.
 */
const noteClicks = (page) =>
  page.evaluate(() => {
    window.passNftClicks = [];
    window.addEventListener(
      'click',
      (event) => {
        const there = document.elementFromPoint(event.clientX, event.clientY)?.closest('button');
        window.passNftClicks.push({ detail: event.detail, button: there?.contains(event.target) ? there.textContent.trim() : null });
      },
      true
    );
  });

/**
 * The wallet an organizer connected in this browser before the guest came: the app's own three entries
 * (src/stores/useWalletStore.ts) and the wallet kit's list of wallets used last. Never the guest's wallet.
 */
const organizersWallet = () => ({
  wallet_type: 'freighter',
  wallet_connected: 'true',
  wallet_address: Keypair.random().publicKey(),
  '@StellarWalletsKit/usedWalletsIds': '["freighter"]',
});

/**
 * The organizer's entries are exactly the planted ones, and whatever else this browser stores about wallets is as it
 * was at the first look. Never printed.
 */
async function organizersWalletKept(page, guest, when) {
  const stored = await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([name]) => /wallet/i.test(name)).sort()));
  const kept = Object.entries(guest.organizer).every(([name, value]) => stored[name] === value);
  check(kept && guest.organizer.wallet_address !== guest.key.publicKey(), `${when}: the organizer's own wallet, another one than the guest's, is as it was planted`);
  guest.walletEntries ??= stored;
  check(isDeepStrictEqual(stored, guest.walletEntries), `${when}: nothing else about a wallet was stored or changed`);
}

/** The browser keeps this pass, as the wallet page does it. The request is the page's own, so it is guarded like all others. */
async function remember(page) {
  const status = await page.evaluate(async (path) => {
    const session = sessionStorage.getItem('ng.ticket.session');
    const headers = { 'Content-Type': 'application/json' };
    return (await window.fetch(path, { method: 'POST', headers, body: JSON.stringify({ session, action: 'remember' }) })).status;
  }, `${base}/guest/wallet`);
  check(status === 200, `the pass is remembered on this device (HTTP ${status})`);
}

// ---------------------------------------------------------------- the guest

async function maya() {
  const email = `nft-${randomUUID()}@inbox.test`;
  const ticket = await invite(owner, samples[0], email, false); // she accepts in the browser
  tickets.push(ticket);
  const { id, edition } = await db.ticketGuest.findFirstOrThrow({ where: { eventId: ticket.event.id, email } });
  return { ticket, email, eventId: ticket.event.id, guestId: id, edition, key: Keypair.random(), organizer: organizersWallet() };
}

/**
 * Every window this run opens, the door phones included. Each is watched for script errors from before its first page
 * until it is closed, and the run ends by asking every one of them (windowsStayedQuiet), whatever became of its checks.
 * What is kept of an error is support.mjs's pageError: fixed words and plain file names, nothing as the page gave it.
 */
const windows = [];
const doorPhoneOf = (whose) => `the door phone of ${whose}`;

/** `during` answers the check that runs now, in this proof's own words. */
function watched(context, name, during) {
  const one = { name, errors: [], closed: false };
  context.on('page', (page) => page.on('pageerror', (error) => one.errors.push(pageError(error, page.url(), during()))));
  context.on('close', () => (one.closed = true));
  windows.push(one);
  return one;
}

/**
 * No script error in this window so far. A check asks this where it ends, so that an error has the name of its check.
 * It is not the last word: a check that fails or returns early does not reach it, and a window lives on after it. The
 * last word is windowsStayedQuiet, at the end of the run. The facts get what was kept of each error.
 */
function noScriptErrors(seen, facts, key = 'scriptErrors', where = 'the page') {
  if (facts && seen.errors.length) facts[key] = seen.errors;
  check(seen.errors.length === 0, `no script error on ${where} (${seen.errors.length}: ${pageErrorLines(seen.errors).join('; ')})`);
}

/**
 * The last word on script errors. `expected` names the windows that a run of the chosen parts opens, the door phones
 * included (PARTS). It passes only when exactly those were opened, each once, every one is closed, and none raised an
 * error. A run that opened fewer, because a check failed early or the run stopped, is INCOMPLETE and not a pass: silence
 * of windows that were never opened verifies nothing. It is asked after everything else, whatever happened before, so
 * neither an early end nor a late error escapes it. Its line stands beside those of the checks and replaces none.
 */
function windowsStayedQuiet(expected) {
  const opened = windows.map(({ name }) => name);
  const missing = expected.filter((name) => opened.filter((one) => one === name).length !== 1);
  const others = opened.filter((name) => !expected.includes(name));
  const open = windows.filter(({ closed }) => !closed).map(({ name }) => name);
  const raised = windows.flatMap(({ name, errors }) => pageErrorLines(errors, name));
  const complete = missing.length === 0 && others.length === 0;
  const quiet = open.length === 0 && raised.length === 0;
  const doors = expected.filter((name) => name.startsWith(doorPhoneOf(''))).length;
  const line = `the ${expected.length} windows of this run (${expected.length - doors} of guests, ${doors} door phones) were all opened, each watched from before its first page until it was closed, and none raised a script error`;
  const found = [
    raised.length ? `${raised.length} raised: ${raised.join('; ')}` : '',
    open.length ? `not closed: ${open.join(', ')}` : '',
    missing.length ? `INCOMPLETE, not opened exactly once: ${missing.join(', ')}` : '',
    others.length ? `not expected: ${others.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('; ');
  console.log(complete && quiet ? `PASS · ${line}` : `FAIL · ${line} (${found})`);
  if (!complete || !quiet) process.exitCode = 1;
  return {
    result: complete && quiet ? 'PASS' : !quiet ? 'FAIL' : 'INCOMPLETE',
    expected,
    opened,
    notOpenedExactlyOnce: missing,
    notExpected: others,
    notClosed: open,
    scriptErrors: windows.flatMap(({ name, errors }) => errors.map((error) => ({ window: name, ...error }))),
  };
}

/** A private window. Requests leave it for the web app only; anything else is cut off and counted. */
async function windowFor(browser, guest, { viewport, name, origin = rig.web, ...more }) {
  // No service worker: it could make requests that the rule below does not see. It is the sandbox that keeps the browser
  // on this machine, not this switch (sandbox.sh).
  const context = await browser.newContext({ viewport, baseURL: origin, timezoneId: 'America/Toronto', serviceWorkers: 'block', ...more });
  context.setDefaultTimeout(15_000);
  // This runs before every page load. What was planted is therefore written once only: a second time would hide a loss.
  // A new tab begins on the blank page, which has no site of its own and may not read storage: there it does nothing.
  // Until 28 Dec 2026 it tried there too, and each new tab counted one script error that was this proof's own.
  await context.addInitScript(
    ({ site, planted }) => {
      if (location.origin !== site) return;
      if (localStorage.getItem('pass-nft:planted')) return;
      for (const [name, value] of Object.entries(planted)) localStorage.setItem(name, value);
      localStorage.setItem('pass-nft:planted', 'yes');
    },
    { site: origin, planted: { ...guest.organizer, novagift_dev_wallet_secret: guest.key.secret() } }
  );
  const seen = { guest, actions: [], nftModules: 0, cutOff: 0, errors: null, limited: false, during: 'before its first check' };
  seen.errors = watched(context, name, () => seen.during).errors; // before its first page
  context.on('response', (response) => (seen.limited ||= response.status() === 429));
  await context.route(/^https?:/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      seen.cutOff++;
      return route.abort();
    }
    if (url.pathname === ROUTE) seen.actions.push(request.postDataJSON()?.action);
    if (/\/pass\/nft\/(NftEntry|SaveAsNft)/.test(url.pathname)) seen.nftModules++;
    return route.continue();
  });
  return { context, seen };
}

/**
 * One scenario in this window. Its facts say how the guest was admitted, once she is. When the rig's own rate limit got
 * in the way, that is the reason given, and no other.
 */
const step = (seen, name, run) =>
  scenario({
    name,
    run: async (facts) => {
      seen.during = name;
      try {
        await run(facts);
      } finally {
        if (seen.guest.admittedBy) facts.admittedBy = seen.guest.admittedBy;
        if (seen.errors.length) facts.scriptErrors = seen.errors; // of this window so far, whichever check they came in
        check(!seen.limited, 'the rig\'s rate limit (a 429: too many calls in one minute), which says nothing about the page');
      }
    },
  });

/** Opens the private invitation and accepts it. Answers the entry code, which stays in memory. */
async function accept(page, link) {
  await page.goto(link);
  await dismissBanner(page);
  await button(page, 'Open my invitation').click();
  const [answer] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/guest/rsvp')),
    page.getByTestId('guest-accept').click(),
  ]);
  await page.getByRole('heading', { name: 'After Hours', exact: true }).waitFor();
  return (await answer.json()).guest.code;
}

/**
 * A door phone's camera sees the QR on Maya's screen, and the door page does the rest. Her own page then hears of it by
 * itself: nothing here loads it again.
 */
async function admitAtTheDoor(page, guest, whose) {
  await isOnline(page); // otherwise it would not ask for news. The door page is asked the same in ready()
  await button(page, 'Show ticket').click();
  await qr(page).waitFor();
  const picture = await greyOf(qr(page));
  camerasTried += 1;
  const door = await openDoorPhone({
    chromium, web: rig.web, owner, path: guest.ticket.path, gate: 'East',
    watch: (context) => watched(context, doorPhoneOf(whose), () => 'the admission at the door'),
  });
  try {
    await door.ready();
    check(door.scans() === 0, 'the door page has sent no scan before a code is shown');
    await door.show(picture);
    await door.result('ADMIT');
    await door.show(null);
    check(door.scans() === 1, `the door page sent one scan of its own (${door.scans()})`);
    guest.admission = await admissionOf(guest);
    check(
      guest.admission.method === 'QR' && guest.admission.deviceId === door.deviceId,
      'her admission is written as a QR scan by this door phone, not as a typed name and not by another device'
    );
    guest.admittedBy = BY_CAMERA;
    admissionsByCamera += 1;
  } finally {
    for (const host of await door.close()) askedAtDoors.add(host);
  }
  // Reached only when the admission worked, so a failure above stays the failure. The end of the run asks this window too.
  noScriptErrors(door.window(), null, null, 'the door page');
  await page.getByText(/^Admitted /).waitFor();
  await expect(qr(page)).toHaveCount(0);
}

/** The same admission through the door's own call, for runs that are not about the door. */
async function admitByCall(guest, code) {
  const { setup } = await guest.ticket.door('East');
  const { session } = bodyOf(await post('/gate/pair', { setup }), 'pair a door');
  const { outcome } = bodyOf(await post('/gate/scan', { session, attemptId: randomUUID(), code }), 'scan');
  check(outcome === 'ADMITTED', 'the guest is admitted');
  guest.admittedBy = BY_CALL;
}

/** The server was asked for nothing that could save anything. */
async function nothingAsked(guest) {
  const { id: admissionId } = await db.ticketAdmission.findUniqueOrThrow({ where: { guestId: guest.guestId } });
  const challenges = await db.ticketNftChallenge.count({ where: { admissionId } });
  const requests = await db.ticketNftMint.count({ where: { admissionId } });
  check(challenges === 0 && requests === 0, `no challenge and no request for this admission (${challenges}, ${requests})`);
}

/** Her admission as the door wrote it: exactly one, with its one keepsake. */
async function admissionOf(guest) {
  const rows = await db.ticketAdmission.findMany({ where: { guestId: guest.guestId }, include: { keepsake: true } });
  check(rows.length === 1 && !!rows[0].keepsake, `exactly one admission, with its keepsake (${rows.length})`);
  return rows[0];
}

/** A call that the server refuses, by its status and its code. Nothing else of the answer is printed. */
function refusedWith(answer, status, code, what) {
  const got = /^[a-z_]{1,40}$/.test(answer.body?.error) ? answer.body.error : 'no code';
  check(answer.status === status && got === code, `${what} is refused with ${status} ${code} (got ${answer.status} ${got})`);
}

/**
 * What "saved" stands on for a guest who came back: the same single admission as before she left, one request that
 * belongs to it, one attempt, and on the stand-in the token of that request's number in that request's wallet, put
 * there by the one transaction the request names.
 */
async function savedOnceForTheSameAdmission(guest) {
  check(!!guest.admission, 'her admission was read at the door, before she left');
  const admission = await admissionOf(guest);
  check(
    admission.id === guest.admission.id && admission.checkedInAt.getTime() === guest.admission.checkedInAt.getTime(),
    'the same admission as before she left, not another one'
  );
  const rows = await db.ticketNftMint.findMany({
    where: { admission: { guestId: guest.guestId } },
    include: { tries: true, deployment: true },
  });
  check(rows.length === 1 && rows[0].status === 'SAVED' && rows[0].tries.length === 1, 'one request, saved with one transaction');
  const [row] = rows;
  check(row.admissionId === admission.id, 'the request belongs to that admission');
  check(row.destination === guest.key.publicKey(), 'for the wallet that was shown');
  // On the stand-in, as journey.mjs's savedOnce asks it: the token of THIS request's number, and THIS request's transaction.
  const { tokens, transactions } = await standIn.state();
  const { collection } = row.deployment;
  const number = Number(row.tokenNumber);
  check(tokens[collection]?.[number]?.owner === row.destination, 'the token of the request\'s own number is in the request\'s wallet');
  const hers = Object.values(tokens[collection] ?? {}).filter((one) => one.owner === row.destination).length;
  const applied = Object.entries(transactions)
    .filter(([, tx]) => tx.collection === collection && tx.tokenNumber === number && tx.status === 'SUCCESS')
    .map(([hash, tx]) => ({ hash, ...tx }));
  check(hers === 1 && applied.length === 1, `that wallet holds one token of the collection, and one transaction was applied for that number (${hers}, ${applied.length})`);
  const [attempt] = row.tries;
  check(attempt.outcome === 'succeeded' && row.issuedTxHash === attempt.txHash, 'the saved request names its one attempt\'s transaction');
  check(applied[0].hash === row.issuedTxHash && applied[0].to === row.destination, 'and it is the one the stand-in applied, for this wallet');
  return {
    sameAdmissionBeforeAndAfter: true, admissions: 1, keepsakes: 1, requestRows: rows.length, attemptRows: row.tries.length,
    tokenOfTheRequestsNumberIsInItsWallet: true, tokensInThatWallet: hers, appliedTransactionsForThatNumber: applied.length,
    appliedTransactionIsTheRequestsOwn: true,
  };
}

/**
 * She tries once more. The page offers nothing to press: no consent box, no wallet choice, no save. And with her own
 * live session the server refuses a new wallet confirmation, for her wallet and for another one. The session is read
 * from her tab for these two calls and kept nowhere.
 */
async function secondAttemptRefused(page, guest) {
  await closeSheet(page);
  const again = await openSave(page, 'View NFT status');
  await again.getByText(SAVED).waitFor();
  await expect(again.getByRole('checkbox')).toHaveCount(0);
  await expect(button(again, 'Choose wallet')).toHaveCount(0);
  await expect(button(again, 'Save to this wallet')).toHaveCount(0);
  const session = await page.evaluate(() => sessionStorage.getItem('ng.ticket.session'));
  check(!!session, 'her tab holds a live session');
  const confirm = (destination) => post('/guest/wallet/nft', { session, edition: guest.edition, action: 'challenge', destination });
  const own = await confirm(guest.key.publicKey());
  refusedWith(own, 409, 'nft_unavailable', 'a second wallet confirmation for her own wallet');
  // That code is also the server's answer when Save as NFT is not available for any other reason. What makes it this
  // reason: the sentence of challenge.ts 154, and the view that rides along (ticketNft.ts, refusalWithView) says saved.
  check(
    own.body.message === ALREADY_REQUESTED && own.body.nft?.state === 'saved' && !('challenge' in own.body),
    'and the reason is that this keepsake already has a request, which is saved; no new confirmation is given'
  );
  refusedWith(await confirm(Keypair.random().publicKey()), 409, 'destination_conflict', 'a wallet confirmation for another wallet');
  return 'refused: nothing to press on the page; 409 nft_unavailable "already has a request" with the saved view for her own wallet; 409 destination_conflict for another';
}

/** Exactly one request exists for this admission: saved, with one transaction, for the wallet that was shown. */
async function oneRequest(guest) {
  const rows = await db.ticketNftMint.findMany({ where: { admission: { guestId: guest.guestId } }, include: { tries: true } });
  check(rows.length === 1 && rows[0].status === 'SAVED' && rows[0].tries.length === 1, 'one request, saved with one transaction');
  check(rows[0].destination === guest.key.publicKey(), 'for the wallet that was shown');
  return { requestRows: rows.length, attemptRows: rows[0].tries.length };
}

// ---------------------------------------------------------------- the journey at one screen size

async function journey(browser, viewport) {
  const size = `${viewport.width}x${viewport.height}`;
  const guest = await maya();
  const { context, seen } = await windowFor(browser, guest, { viewport, name: `the journey at ${size}` });
  try {
    const page = await context.newPage();

    const admitted = await step(seen, `${size}: a door admits Maya; her stub is stamped and the code is gone`, async () => {
      await accept(page, guest.ticket.link);
      await pilot.set(guest);
      // It stands after her answer: the server offers the save only to a guest who has accepted.
      await admitAtTheDoor(page, guest, `the journey at ${size}`);
      await page.waitForTimeout(1500); // the stamp comes down
      await snap(page, `${size}-1-stamped-stub`);
      const keepsake = await openKeepsake(page);
      await button(keepsake, 'Save souvenir').waitFor();
      await button(keepsake, 'Save as NFT').waitFor();
      await keepsake.getByText(HINT, { exact: true }).waitFor();
      await snap(page, `${size}-2-keepsake`);
      await organizersWalletKept(page, guest, 'before any choice');
    });
    if (!admitted) return;

    await step(seen, `${size}: consent comes first, and the ordinary stub is always a choice`, async () => {
      const save = await openSave(page);
      const agree = save.getByRole('checkbox', { name: AGREE });
      await expect(agree).not.toBeChecked();
      await expect(button(save, 'Choose wallet')).toBeDisabled();
      const lowest = await save.locator('.pw-btn').evaluateAll((all) => Math.min(...all.map((one) => one.getBoundingClientRect().height)));
      check(lowest >= 43.5, `buttons are at least 44 px high (${Math.round(lowest)})`);
      await agree.check();
      await expect(button(save, 'Choose wallet')).toBeEnabled();
      await snap(page, `${size}-3-consent`);
      await button(save, 'Keep the ordinary stub').click();
      await expect(anySheet(page)).toHaveCount(0);
      await nothingAsked(guest);
    });

    await step(seen, `${size}: going back or closing after choosing a wallet saves nothing`, async () => {
      const save = await openSave(page);
      await chooseWallet(save, guest);
      await save.getByText('Test wallet', { exact: true }).waitFor();
      await save.getByText('This cannot be changed later.', { exact: true }).waitFor();
      await save.getByText(BANNER, { exact: true }).waitFor();
      await snap(page, `${size}-4-confirm-wallet`);
      await button(save, 'Use another wallet').click();
      await save.getByText(NOTHING_SAVED, { exact: true }).waitFor();
      await expect(save.getByRole('checkbox', { name: AGREE })).not.toBeChecked();
      await chooseWallet(save, guest);
      await closeSheet(page);
      await page.getByRole('status').filter({ hasText: NOTHING_SAVED }).waitFor();
      await nothingAsked(guest);
      await organizersWalletKept(page, guest, 'after choosing a wallet and going back');
    });

    // A second click says something only when it lands on the button that saves. So its press waits until that button is
    // the element at the pointer, and the page itself then says what each click went to.
    await step(seen, `${size}: a double-click on "Choose wallet" does not also save`, async (facts) => {
      const [choose, confirm] = ['Choose wallet', 'Save to this wallet'];
      const agreed = async () => {
        const save = await openSave(page);
        await save.getByRole('checkbox', { name: AGREE }).check();
        await button(save, choose).scrollIntoViewIfNeeded();
        return save;
      };
      // Once with a single click, to find a point that lies on both buttons.
      const trial = await agreed();
      const before = await button(trial, choose).boundingBox();
      await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2);
      await button(trial, confirm).waitFor();
      await page.waitForTimeout(500);
      const point = sharedPoint(before, await button(trial, confirm).boundingBox());
      check(point, `"${confirm}" comes up at least partly where "${choose}" was`);
      await closeSheet(page);

      await noteClicks(page);
      const pauses = [0, 60, 150];
      const secondPressAfterMs = [];
      for (const pause of pauses) {
        const save = await agreed();
        await page.mouse.move(...point);
        await page.mouse.down();
        await page.mouse.up();
        const clicked = Date.now();
        await until(`"${confirm}" comes up under the pointer`, async () => (await buttonAt(page, point)) === confirm, { timeoutMs: 2000, everyMs: 10 });
        secondPressAfterMs.push(Date.now() - clicked);
        await page.mouse.down({ clickCount: 2 });
        await sleep(pause);
        await page.mouse.up({ clickCount: 2 });
        const clicks = await page.evaluate(() => window.passNftClicks.slice(-2));
        check(
          isDeepStrictEqual(clicks, [{ detail: 1, button: choose }, { detail: 2, button: confirm }]),
          `the first click went to "${choose}" and the second of the two to "${confirm}" (${clicks.map((one) => `${one.detail}: ${one.button ?? 'no button'}`).join(', ')})`
        );
        await page.waitForTimeout(1500);
        check(await button(save, confirm).isVisible(), `the confirm screen is still showing (${pause} ms between press and release)`);
        await nothingAsked(guest);
        await closeSheet(page);
      }
      check(seen.actions.every((action) => action === 'status'), 'the page only ever asked for the status');
      Object.assign(facts, {
        madeBy: 'the browser driver\'s mouse, at one place on the screen; the page was told that the second click is the second of two',
        pressAndReleaseMs: pauses,
        secondPressAfterMs,
        secondClickWentTo: confirm,
      });
    });

    // The server's own answer: every place of its queue for guests is taken, by calls that wait at a lock held here.
    await step(seen, `${size}: a busy server changes nothing: the choice stays, and the guest can press again`, async (facts) => {
      const save = await openSave(page);
      await chooseWallet(save, guest);
      const session = await page.evaluate(() => sessionStorage.getItem('ng.ticket.session'));
      const status = () =>
        post('/guest/wallet/nft', { session, edition: guest.edition, action: 'status' }, rig.web, { signal: AbortSignal.timeout(60_000) });
      const { waiting } = await whileOpen(
        holder,
        (tx) => tx.$executeRaw`LOCK TABLE "TicketNftPilot" IN ACCESS EXCLUSIVE MODE`,
        async () => {
          const calls = Array.from({ length: 8 }, status);
          for (const call of calls) call.catch(() => {}); // looked at below
          await waitingInDatabase(db, 'two calls are at work and wait at the lock', '%"TicketNftPilot"%', 2);
          await sleep(500); // the other six are in the queue by then
          const ninth = await status();
          check(ninth.status === 503 && ninth.body.error === 'nft_busy' && ninth.body.message === BUSY, `the ninth call is refused as busy (HTTP ${ninth.status})`);
          const earlier = seen.actions.length;
          await button(save, 'Save to this wallet').click();
          await save.getByText(BUSY, { exact: true }).waitFor();
          check(seen.actions[earlier] === 'challenge', 'the page asked for its challenge, and the server refused it');
          await save.getByText(`This keepsake will be sent to ${shortWallet(guest.key)}`).waitFor();
          await expect(button(save, 'Save to this wallet')).toBeEnabled();
          return { waiting: calls };
        }
      );
      check((await Promise.all(waiting)).every((answer) => answer.status === 200), 'the eight that had a place were all answered');
      await closeSheet(page);
      await nothingAsked(guest);
      facts.answer = 'the server\'s own, with its queue full';
    });

    const saved = await step(seen, `${size}: pending, one sentence in a second tab, then saved, all marked as a simulation`, async (facts) => {
      const earlier = seen.actions.length; // the page's calls of the steps before this one
      // A second tab has no session of its own; it knows the pass because this browser remembers it.
      await remember(page);
      await standIn.fault('hold'); // the ledger takes its time, so that pending can be seen
      const save = await openSave(page);
      await chooseWallet(save, guest);
      await button(save, 'Save to this wallet').click();
      await save.getByText(PENDING).waitFor();
      await save.getByText(BANNER, { exact: true }).waitFor();
      await snap(page, `${size}-5-pending`);

      const tab = await context.newPage();
      let asked = 0;
      tab.on('request', (request) => (asked += new URL(request.url()).pathname === ROUTE ? 1 : 0));
      const openThere = async () => {
        const keepsake = await openKeepsake(tab);
        await button(keepsake, 'View NFT status').waitFor();
        await expect(keepsake.getByText(/^Optional\./)).toHaveCount(0);
        await button(keepsake, 'View NFT status').click();
      };
      await tab.goto('/passes');
      await tab.getByText(/^Admitted /).waitFor();
      await openThere();
      await sentenceAlone(tab, DEVICE_PENDING);
      const before = asked;
      await tab.waitForTimeout(6000); // the guest's own page asks every 4 seconds
      check(asked === before, 'the second tab does not go on asking');
      await sentenceAlone(tab, DEVICE_PENDING);

      await page.bringToFront();
      await standIn.fault('clear');
      await save.getByText(SAVED).waitFor({ timeout: 45_000 });
      await openThere();
      await sentenceAlone(tab, DEVICE_SAVED);
      await organizersWalletKept(tab, guest, 'in the second tab');
      await tab.close();
      await page.bringToFront();
      for (const line of [BANNER, 'Ledger: Simulation (no blockchain)', 'The wallet type was not checked in this simulation.']) {
        await save.getByText(line, { exact: true }).waitFor();
      }
      await save.getByText(/^Edition number: \d+$/).waitFor();
      await save.getByText(`Wallet: ${shortWallet(guest.key)}`).waitFor();
      await snap(page, `${size}-6-saved`);

      Object.assign(facts, await oneRequest(guest));
      const count = (wanted) => seen.actions.slice(earlier).filter((action) => action === wanted).length;
      check(count('challenge') === 1 && count('request') === 1, 'one challenge and one request from this browser');
      await organizersWalletKept(page, guest, 'after saving');
    });
    if (!saved) return;

    await step(seen, `${size}: opened again and after a reload it shows the saved keepsake, with no second question`, async (facts) => {
      const calls = () => seen.actions.filter((action) => action !== 'status').length;
      const before = calls();
      for (const reload of [false, true]) {
        await closeSheet(page);
        if (reload) await page.reload();
        await page.getByText(/^Admitted /).waitFor();
        const again = await openSave(page, 'View NFT status');
        await again.getByText(SAVED).waitFor();
        await expect(again.getByRole('checkbox')).toHaveCount(0);
        await expect(button(again, 'Choose wallet')).toHaveCount(0);
      }
      await organizersWalletKept(page, guest, 'after a reload');
      check(calls() === before, 'no further challenge or request');
      noScriptErrors(seen, facts);
      facts.requestsCutOff = seen.cutOff;
    });
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------- declined first, back later

/** She accepts, the pilot names her, the door's camera admits her, and in the sheet "Save as NFT" she keeps the ordinary stub. */
async function keepTheStub(page, guest, whose) {
  await accept(page, guest.ticket.link);
  await pilot.set(guest);
  // It stands after her answer: the server offers the save only to a guest who has accepted.
  await admitAtTheDoor(page, guest, whose);
  await button(await openSave(page), 'Keep the ordinary stub').click();
  await expect(anySheet(page)).toHaveCount(0);
  await nothingAsked(guest);
}

/** She is back at her stamped stub: no code, and still nothing asked for. Now she saves it. `name` is for the pictures. */
async function saveAfterAll(page, guest, name) {
  await page.waitForURL('**/passes');
  await page.getByRole('heading', { name: 'After Hours', exact: true }).waitFor();
  await page.getByText(/^Admitted /).waitFor();
  await expect(button(page, 'Show ticket')).toHaveCount(0);
  await expect(qr(page)).toHaveCount(0);
  await nothingAsked(guest);
  await snap(page, `${name}-1-stamped-stub`);

  const save = await openSave(page);
  await chooseWallet(save, guest);
  await button(save, 'Save to this wallet').click();
  await save.getByText(SAVED).waitFor({ timeout: 45_000 });
  await save.getByText(BANNER, { exact: true }).waitFor();
  await snap(page, `${name}-2-saved`);
  const secondAttempt = await secondAttemptRefused(page, guest);
  // Counted after the second attempt, so that it shows what that attempt left behind: nothing.
  return { ...(await savedOnceForTheSameAdmission(guest)), secondAttempt };
}

/**
 * The app has no view called Past Events: her passes, attended or not, are the pass list at /passes. And once a keepsake
 * exists, the wallet page offers her no link away: its "Print ticket or manage RSVP" is hidden then (PassDialog.tsx 150).
 * So she leaves by the address of her ticket page, /ticket?classic=1, typed into the same tab, and comes back by that
 * page's own link "Open Clover Passes". The tab still holds her session; the page starts anew.
 */
async function backInTheSameTab(browser) {
  const guest = await maya();
  const { context, seen } = await windowFor(browser, guest, { viewport: PHONE, name: 'check 05' });
  try {
    await step(seen, '05 · Maya keeps the ordinary stub, leaves by the address of her ticket page, comes back to her pass list in the same tab and then saves', async (facts) => {
      const page = await context.newPage();
      await keepTheStub(page, guest, 'check 05');
      await page.goto('/ticket?classic=1');
      await page.getByRole('link', { name: 'Open Clover Passes', exact: true }).click();
      Object.assign(facts, await saveAfterAll(page, guest, 'back-later'), {
        cameBackBy: 'her ticket page, opened by its address in the same tab, and that page\'s link "Open Clover Passes"',
      });
      noScriptErrors(seen, facts);
    });
  } finally {
    await context.close();
  }
}

/**
 * Her invitation link works once, so in a new window the page refuses it and offers a new one by e-mail. She asks for it
 * and opens it in a new tab, as a link in an e-mail does. The rig's own mail server catches the mail: it goes nowhere.
 * Neither link is ever in a message of ours.
 */
async function signInAgain(context, guest, facts) {
  const page = await context.newPage();
  await page.goto(guest.ticket.link).catch(() => check(false, 'her invitation link opens in the fresh window'));
  await dismissBanner(page);
  const [answer] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/guest/open')),
    button(page, 'Open my invitation').click(),
  ]);
  refusedWith({ status: answer.status(), body: await answer.json().catch(() => ({})) }, 410, 'link_used', 'her used invitation link');
  facts.usedLink = 'refused with 410 link_used';
  await page.getByText(LINK_USED, { exact: true }).waitFor();
  await page.getByLabel('Email address', { exact: true }).fill(guest.email);
  await button(page, 'Email me a new link').click();
  await page.getByTestId('guest-recover-sent').waitFor();

  const invitation = new Set([guest.ticket.id]); // the mail she had before
  const { link } = await until('the new link is in the mail that the rig caught', () => message(guest.email, invitation).catch(() => null), {
    timeoutMs: 15_000,
  });
  const invitationIn = (address) => new URL(address).hash;
  check(invitationIn(link).length > 1 && invitationIn(link) !== invitationIn(guest.ticket.link), 'the new link carries another invitation than the used one');
  facts.newLink = 'another invitation than the used one';
  const tab = await context.newPage();
  await tab.goto(link).catch(() => check(false, 'the new link opens'));
  await page.close();
  await dismissBanner(tab); // her choice is stored for the whole window, so it should stay away
  await button(tab, 'Open my invitation').click();
  return tab;
}

async function backInAFreshWindow(browser) {
  const guest = await maya();
  const { context, seen } = await windowFor(browser, guest, { viewport: PHONE, name: 'check 08, the first window' });
  try {
    await step(seen, '08 · In a fresh window her used link is refused; she asks for a new link by e-mail, opens it, reaches her pass list and then saves', async (facts) => {
      const first = await context.newPage();
      await keepTheStub(first, guest, 'check 08');
      const firstSession = await first.evaluate(() => sessionStorage.getItem('ng.ticket.session')); // compared below, kept nowhere
      await context.close(); // her session goes with the window
      const fresh = await windowFor(browser, guest, { viewport: PHONE, name: 'check 08, the fresh window' });
      fresh.seen.during = 'check 08, in the fresh window';
      try {
        const page = await signInAgain(fresh.context, guest, facts);
        await page.waitForURL('**/passes');
        const session = await page.evaluate(() => sessionStorage.getItem('ng.ticket.session'));
        check(!!firstSession && !!session && session !== firstSession, 'she has a new session, not the one of the closed window');
        facts.session = 'a new one, from the new link; the first went with its window';
        Object.assign(facts, await saveAfterAll(page, guest, 'new-link'), {
          cameBackBy: 'a fresh window, signed in again through a new link sent to her e-mail and read from the mail this rig caught',
        });
        noScriptErrors(seen, facts);
        noScriptErrors(fresh.seen, facts, 'scriptErrorsOfTheFreshWindow');
      } finally {
        seen.limited ||= fresh.seen.limited;
        await fresh.context.close();
      }
    });
  } finally {
    await context.close(); // does nothing when it is closed already
  }
}

// ---------------------------------------------------------------- the session gone, and another wallet first

/** The one request of this guest, made for another wallet somewhere else: the same session, no page. */
async function requestElsewhere(guest, session, key) {
  const ask = async (action, extra = {}) =>
    bodyOf(await post('/guest/wallet/nft', { session, edition: guest.edition, action, ...extra }), action);
  const destination = key.publicKey();
  const { challenge } = await ask('challenge', { destination });
  const tx = TransactionBuilder.fromXDR(challenge.xdr, challenge.networkPassphrase);
  tx.sign(key);
  await ask('request', { destination, consent: 'v2', signedXdr: tx.toXDR() });
  // Finished before the page goes on, so that this part leaves nothing on its way.
  await until('the other request is saved', async () => {
    await sleep(500);
    return (await ask('status')).nft.state === 'saved';
  });
}

async function withoutAnAnswerOfItsOwn(browser) {
  const guest = await maya();
  const { context, seen } = await windowFor(browser, guest, { viewport: PHONE, name: 'the session gone, and another wallet first' });
  try {
    const page = await context.newPage();
    let session;
    const ready = await step(seen, 'The session is gone with the sheet at hand: one sentence, and nothing to press', async () => {
      const code = await accept(page, guest.ticket.link);
      await pilot.set(guest);
      // It stands after her answer: the server offers the save only to a guest who has accepted.
      await admitByCall(guest, code);
      await page.reload();
      await page.getByText(/^Admitted /).waitFor();
      await remember(page);
      session = await page.evaluate(() => sessionStorage.getItem('ng.ticket.session'));
      const keepsake = await openKeepsake(page);
      await button(keepsake, 'Save as NFT').waitFor();
      await page.evaluate(() => sessionStorage.removeItem('ng.ticket.session'));
      await button(keepsake, 'Save as NFT').click();
      await sentenceAlone(page, UNAVAILABLE);
      await snap(page, 'session-gone');
      await page.evaluate((value) => sessionStorage.setItem('ng.ticket.session', value), session);
      await nothingAsked(guest);
    });
    if (!ready) return;

    await step(seen, 'Another wallet was first: the page says so, names it shortened, and shows nothing else of its request', async (facts) => {
      await page.reload();
      await page.getByText(/^Admitted /).waitFor();
      const save = await openSave(page);
      await chooseWallet(save, guest);
      const other = Keypair.random();
      await requestElsewhere(guest, session, other);
      await button(save, 'Save to this wallet').click();
      await save.getByText(CONFLICT, { exact: true }).waitFor();
      await save.getByText(BANNER, { exact: true }).waitFor();
      await save.getByText(`Wallet: ${shortWallet(other)}`, { exact: true }).waitFor();
      const content = save.locator('.pw-nft');
      await expect(content.getByRole('button')).toHaveCount(0);
      await expect(content.getByText(/^(Ledger|Edition number):|edition #/)).toHaveCount(0);
      check(!(await page.content()).includes(other.publicKey()), 'the other wallet\'s full address is nowhere on the page');
      await snap(page, 'another-wallet-first');
      check(seen.actions.filter((action) => action === 'request').length === 0, 'the page made no request');
      const rows = await db.ticketNftMint.findMany({ where: { admission: { guestId: guest.guestId } } });
      check(rows.length === 1 && rows[0].destination === other.publicKey(), 'the one request is still the first wallet\'s');
      noScriptErrors(seen, facts);
    });
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------- the flag off

/** The same guest journey on a second web server and a second API that were both started without the feature. */
async function flagOff(browser, facts) {
  const web = Object.fromEntries(['APP_BASE_URL', 'APP_URL', 'API_URL', 'QR_BASE_URL', 'CLAIM_SHORT_DOMAIN'].map((name) => [name, EXTRA_WEB]));
  const off = { PASS_NFT: '', VITE_PASS_NFT: '' };
  const api = await extraApi({ ...web, ...off });
  let server;
  try {
    server = await extraWeb(api.origin, { ...web, ...off });
    const guest = await maya();
    const { context, seen } = await windowFor(browser, guest, { viewport: PHONE, name: 'the flag off', origin: server.origin });
    seen.during = 'With the flag off';
    try {
      const page = await context.newPage();
      const code = await accept(page, guest.ticket.link.replace(rig.web, server.origin));
      await pilot.set(guest); // so that only the flag can be the reason
      // It stands after her answer: the server offers the save only to a guest who has accepted.
      await admitByCall(guest, code);
      facts.admittedBy = guest.admittedBy;
      await page.reload();
      await page.getByText(/^Admitted /).waitFor();
      const keepsake = await openKeepsake(page);
      await button(keepsake, 'Save souvenir').waitFor();
      await page.waitForTimeout(2000);
      check((await page.getByText(/\bNFT\b/i).count()) === 0, 'the page does not mention it');
      check((await page.getByRole('button', { name: /NFT/i }).count()) === 0, 'there is no control for it');
      check(seen.actions.length === 0 && seen.nftModules === 0, 'no request to its route, and none of its screens is loaded');
      await snap(page, 'flag-off-keepsake');
      const direct = await post('/guest/wallet/nft', { edition: randomUUID(), action: 'status' }, api.origin);
      check(direct.status === 404, `the route does not exist (${direct.status})`);
      Object.assign(facts, { nftRequests: seen.actions.length, routeStatus: direct.status });
      noScriptErrors(seen, facts);
    } finally {
      await context.close();
    }
  } finally {
    await server?.stop();
    await api.stop();
  }
}

// ---------------------------------------------------------------- the short recording

/**
 * Runs in the recorded page before anything of its own, as text so that no loader rewrites it. It looks at every state
 * of the page that can reach the screen: at each frame the browser is about to draw, and at each change in between.
 * `words` are [kind, text without spaces]; only the kinds of what was found are kept.
 */
const lookAtEveryFrame = (words) => `((words) => {
  const seen = (window.passNftLooked = { frames: 0, changes: 0, shown: [] });
  const note = (kind) => seen.shown.includes(kind) || seen.shown.push(kind);
  const look = () => {
    const text = (document.body ? document.body.textContent : '').replace(/\\s+/g, '');
    for (const [kind, word] of words) if (text.includes(word)) note(kind);
    if (document.querySelector('img[alt="Entry QR code"], [data-view="qr"]')) note('QR');
    if (location.hash.length > 1) note('private link');
  };
  new MutationObserver(() => {
    seen.changes += 1;
    look();
  }).observe(document, { subtree: true, childList: true, characterData: true, attributeFilter: ['alt', 'data-view'] });
  const frame = () => {
    seen.frames += 1;
    look();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
})(${JSON.stringify(words)})`;

async function clip(browser, facts) {
  const guest = await maya();
  // The invitation is accepted in another window, which is not recorded.
  const quiet = await windowFor(browser, guest, { viewport: PHONE, name: 'before the recording' });
  const first = await quiet.context.newPage();
  const code = await accept(first, guest.ticket.link);
  await pilot.set(guest);
  // It stands after her answer: the server offers the save only to a guest who has accepted.
  const session = await first.evaluate(() => sessionStorage.getItem('ng.ticket.session'));
  const storageState = await quiet.context.storageState();
  await quiet.context.close();
  noScriptErrors(quiet.seen, facts, 'scriptErrorsBeforeTheRecording');

  const filmed = await windowFor(browser, guest, { viewport: PHONE, name: 'the recording', storageState, recordVideo: { dir: CLIP, size: PHONE } });
  filmed.seen.during = 'the recording';
  // Like the planted wallet: only on the app's own pages, never on the blank page a tab begins with.
  await filmed.context.addInitScript(
    ({ site, value }) => {
      if (location.origin === site) sessionStorage.setItem('ng.ticket.session', value);
    },
    { site: rig.web, value: session }
  );
  const words = Object.entries({
    'entry code': code,
    'invitation': guest.ticket.invite,
    'session': session,
    'wallet key': guest.key.secret(),
    'full wallet address': guest.key.publicKey(),
    'organizer\'s wallet': guest.organizer.wallet_address,
  }).map(([kind, text]) => [kind, text.replace(/\s+/g, '')]);
  await filmed.context.addInitScript({ content: lookAtEveryFrame(words) });
  const page = await filmed.context.newPage();
  const video = page.video();
  let loads = 0; // a second load would begin the count of frames anew and forget what was seen
  page.on('domcontentloaded', () => (loads += 1));
  const started = Date.now();
  const at = () => Number(((Date.now() - started) / 1000).toFixed(1));
  const hold = (ms) => page.waitForTimeout(ms);
  let clean = false;
  try {
    await page.goto('/passes');
    await page.getByRole('heading', { name: 'After Hours', exact: true }).waitFor();
    facts.ticketShownAtSeconds = at();
    await hold(1500);
    await admitByCall(guest, code);
    facts.admittedBy = guest.admittedBy;
    await page.getByText(/^Admitted /).waitFor();
    facts.admittedAtSeconds = at();
    await hold(2500);
    const keepsake = await openKeepsake(page);
    await hold(1000);
    await button(keepsake, 'Save as NFT').click();
    const save = sheet(page, 'Save as NFT');
    await save.getByRole('checkbox', { name: AGREE }).waitFor();
    await hold(1200);
    await chooseWallet(save, guest);
    await hold(1200);
    await button(save, 'Save to this wallet').click();
    await save.getByText(SAVED).waitFor({ timeout: 45_000 });
    facts.savedAtSeconds = at();
    await hold(2000);
    facts.seconds = at();
    const looked = await page.evaluate(() => window.passNftLooked);
    check(loads === 1, `the page was loaded once, so nothing that was seen is forgotten (${loads})`);
    check(looked.shown.length === 0, `no frame from the first to the last showed anything private (${looked.shown.join(', ')})`);
    check(looked.frames >= 2 * facts.seconds, `every frame was looked at (${looked.frames} in ${facts.seconds} s)`);
    Object.assign(facts, { framesLookedAt: looked.frames, changesLookedAt: looked.changes });
    noScriptErrors(filmed.seen, facts);
    clean = true;
  } finally {
    await filmed.context.close();
    if (!clean) await video.delete(); // a recording that was not looked at to its end is not kept
  }
  await video.saveAs(`${CLIP}/after-hours-keepsake.webm`);
  await video.delete();
}

// ---------------------------------------------------------------- the run

/**
 * Each part has its own guests and windows, so any of them can run alone. `windows` names every window the part opens,
 * a door phone after the window it admits for: a whole run opens 11, seven of guests and four door phones, and the
 * recording two more of its own. The run ends by requiring exactly those of its parts (windowsStayedQuiet).
 */
const PARTS = [
  {
    name: 'The whole journey at 390x844',
    seconds: 80,
    windows: ['the journey at 390x844', doorPhoneOf('the journey at 390x844')],
    run: (browser) => journey(browser, PHONE),
  },
  {
    name: 'The whole journey at 1440x900',
    seconds: 80,
    windows: ['the journey at 1440x900', doorPhoneOf('the journey at 1440x900')],
    run: (browser) => journey(browser, DESKTOP),
  },
  {
    name: 'Declined first, back later',
    seconds: 65,
    windows: ['check 05', doorPhoneOf('check 05'), 'check 08, the first window', doorPhoneOf('check 08'), 'check 08, the fresh window'],
    run: async (browser) => {
      await backInTheSameTab(browser);
      await backInAFreshWindow(browser);
    },
  },
  {
    name: 'The session gone, and another wallet first',
    seconds: 25,
    windows: ['the session gone, and another wallet first'],
    run: withoutAnAnswerOfItsOwn,
  },
  {
    name: 'The flag off',
    seconds: 45,
    windows: ['the flag off'],
    run: (browser) =>
      scenario({ name: 'With the flag off: the same keepsake, no NFT control and no NFT request', run: (facts) => flagOff(browser, facts) }),
  },
];
const RECORDING = {
  name: 'The short recording',
  seconds: 40,
  windows: ['before the recording', 'the recording'],
  run: (browser) => scenario({ name: 'A recording without codes, links or credentials in any frame', run: (facts) => clip(browser, facts) }),
};

/** What a PASS of this script says nothing about. Printed with every result. */
/** Said of the door only in a run that used the camera. A run without it says so instead. */
const CAMERA_SIMULATED =
  'simulated: the door phone\'s camera. Chromium\'s fake camera played a file made from her QR code. No real phone camera and no second physical phone was used';
const CAMERA_NOT_USED = 'not used in this run: the door page and its camera. Every admission here was made by the door\'s own call, without a door page';
const CAMERA_NOT_VERIFIED = 'tried, nothing verified: this run opened a door page with the simulated camera, and no admission through it was verified';
const cameraNote = () => (admissionsByCamera ? CAMERA_SIMULATED : camerasTried ? CAMERA_NOT_VERIFIED : CAMERA_NOT_USED);

const NOT_COVERED = [
  'not shown: a view called Past Events. The app has none. In 05 and 08 the guest comes back to her pass list at /passes, where her stamped pass is',
  'not exercised: a real wallet, and the opening of the wallet kit\'s own list of wallets. Every wallet step here used the app\'s development wallet',
  'not looked at: text drawn on a canvas. The recording\'s check reads the page\'s text, its QR image and its address, and no picture',
];

async function prove(parts) {
  await requireOwnDatabase(env.DATABASE_URL); // before anything is changed
  check(!!env.PASS_NFT_ARTWORK_SHA256, 'the public picture is recorded (first: node scripts/pass-nft/outside.mjs run paint)');
  await standIn.fault('clear');
  const waiting = await db.ticketNftMint.count({
    where: { issuedAt: null, txHash: { not: null }, deployment: { ledger: 'simulated', issuer: env.PASS_NFT_ISSUER } },
  });
  check(waiting === 0, 'no request of an earlier run still waits for the ledger (a run of journey.mjs, also with --only, resolves it first)');
  await fresh();
  await clearPilot(); // left over when an earlier run was cut short
  owner = await host();
  pilot = pilotSwitch(owner);
  const { browser, outside } = await openBrowser(chromium, { args: ['--enable-unsafe-swiftshader'] });
  try {
    for (const { run } of parts) await run(browser);
  } finally {
    await pilot.set(null).catch(() => {});
    for (const ticket of tickets) await ticket.release().catch(() => console.log('NOTE · one test event could not be closed'));
    await browser.close();
    await holder.$disconnect();
    pagesStayedHere(new Set([...outside, ...askedAtDoors]));
  }
}

async function main() {
  const onlyClip = process.argv.includes('--clip');
  const parts = onlyClip ? [RECORDING] : chosenFrom(PARTS);
  if (!parts) return;
  firstCheck();
  try {
    await underWatch(() => noLegacyChanges(() => prove(parts)));
    mkdirSync(OUT, { recursive: true });
    for (const [name, frame] of frames) writeFileSync(`${OUT}/${name}.png`, frame);
  } catch (error) {
    stopped(error);
  }
  const windowsOfTheRun = windowsStayedQuiet(parts.flatMap((part) => part.windows)); // after everything is closed, whatever happened above
  for (const what of [cameraNote(), ...NOT_COVERED]) console.log(`NOTE · ${what}`);
  const whole = parts.length === PARTS.length;
  write(onlyClip ? `${CLIP}/checks.json` : `${OUT}/${whole ? 'checks.json' : 'checks-partial.json'}`, { windows: windowsOfTheRun });
}

await main().catch(stopped);
