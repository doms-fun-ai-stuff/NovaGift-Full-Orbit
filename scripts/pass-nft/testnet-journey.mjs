// One guest saves her keepsake as an NFT, with the app's NFT ledger on Stellar Testnet: Maya's ticket, a scan at the door,
// the stamped stub, the consent, the page's own wallet step, a real mint by the server, and then a read of the ledger by
// other code than the server's. One journey, at one screen size, in the manner of browser.mjs.
//   node scripts/pass-nft/outside.mjs run testnet <its options>      inside.mjs starts this file, with the address of the
//        listener that leads to the relay outside and the reference of the approval (README)
// It sends nothing itself. What is sent is sent by the server, for this one guest, through the relay, which counts every
// send before it leaves. The rest of the rig is as in every run: the gift side's simulated ledger, the private database,
// no other way out.
//
// Maya's wallet. The page's development wallet signs, with a key planted in the browser before any page loads, as in
// browser.mjs. Here it is the recipient's key of the setup, read from the state directory (testnet-settings.mjs). It is
// in this process's memory and in the storage of her one browser window, which is in memory too and ends with the
// window. It is on no command line, in no environment and in no file: no trace, recording or copy of the storage is
// made, a screenshot is taken only after a look that the page's text and markup do not hold it, and what is printed or
// written of an error is support.mjs's own wording, never the error's.
//
// browser.mjs exports nothing (loading it runs it). So these small pieces are copies of its own: button, sheet, anySheet,
// qr, shortWallet, dismissBanner, snap, closeSheet, openKeepsake, chooseWallet, the organizer's wallet, windowFor and
// step (without what only its other parts need), accept, admitAtTheDoor and admissionOf. The watch on connections
// (underWatch in support.mjs) is not used: it expects the stand-in ledger's port, and no stand-in runs here. What keeps
// this run on its one way out is the sandbox, which has no network device, and the relay.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, expect } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { base, env, host, rig } from '../event-mode/fixture.mjs';
import { db, noLegacyChanges } from '../event-mode/guards.mjs';
import { invite, samples } from '../pass-wallet/sample.mjs';
import { greyOf, openDoorPhone } from './door.mjs';
import { refuseLinkedFolders, requireOwnDatabase } from './ownership.mjs';
import { insideSandbox } from './record.mjs';
import {
  check, checkBook, clearPilot, isOnline, networkLine, onlyThisMachine, openBrowser, pageError, pageErrorLines,
  pagesStayedHere, pilotSwitch, stopped, until,
} from './support.mjs';
import { isIssued, readIndependently } from './testnet-read.mjs';
import { readSetup, recipientKey } from './testnet-settings.mjs';

onlyThisMachine(); // for fetch, which the fixtures use. The Stellar library has its own client, given only the listener's address

const [rpcUrl, approval] = process.argv.slice(2);
const OUT = 'test-results/pass-nft/testnet';
const PHONE = { width: 390, height: 844 };
const ROUTE = `${base}/guest/wallet/nft`;
/** The page asks for three minutes and then offers "Check again". A mint's transaction can land for 90 seconds. */
const SAVED_WITHIN_MS = 300_000;

// The page's own words for a ledger that is no simulation (src/pages/tickets/pass/nft, server/src/lib/tickets/nft/view.ts).
const HINT = 'Optional. A public collectible in your own wallet.';
const AVAILABLE = 'You can save this keepsake as an NFT. It is optional.';
const MAY_DISAPPEAR = 'A test network may be reset and the NFT may disappear.'; // the consent's one sentence on a test network
const CONSENT_SENTENCES = 8; // CONSENT_TEXT, version v2
const AGREE = 'I understand this is public, permanent and optional';
const PENDING = /^Saving your keepsake\. This can take a minute\./;
const SAVED = /^Edition #\d+ was issued to your wallet and was there when we checked\./;
const FAILED = /^We could not save it as an NFT\./;
const LEDGER_LINE = 'Ledger: Stellar Testnet';

const { scenario, write } = checkBook();
const frames = new Map();
const windows = []; // Maya's and the door phone's, each with its script errors
let owner;
let pilot;

/** A check that is also said when it holds: every fact this run is for has a line of its own. */
function said(ok, what) {
  check(ok, what);
  console.log(`CHECK · ${what}`);
}

/** Waits for something on the page, and says in this proof's own words what was not there. */
const shown = (locator, what, timeout = 30_000) => locator.waitFor({ timeout }).catch(() => check(false, `the page shows ${what}`));

// ---------------------------------------------------------------- pieces of the page (from browser.mjs)

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const sheet = (page, name) => page.getByRole('dialog', { name, exact: true });
const anySheet = (page) => page.locator('dialog.pw-dialog');
const qr = (page) => page.getByRole('img', { name: 'Entry QR code' });
const shortWallet = (address) => `${address.slice(0, 6)}…${address.slice(-6)}`;

async function dismissBanner(page) {
  const consent = button(page, 'Necessary Only');
  await consent.waitFor({ timeout: 3500 }).catch(() => {});
  if (await consent.isVisible()) await consent.click();
}

/**
 * Keeps a screenshot in memory, after making sure that nothing private is on screen: no entry code, no private link,
 * and the wallet's key nowhere in the page's text or markup. (Text drawn on a canvas is not looked at. The canvas shows
 * the wallet and the ticket's face, and nothing gives it a key.)
 */
async function snap(page, guest, name) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  check((await qr(page).count()) === 0 && !new URL(page.url()).hash, 'no entry code and no private link on screen');
  check(!(await page.content()).includes(guest.key.secret()), 'the page does not hold the wallet\'s key');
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
  await button(page, 'View keepsake').click();
  await sheet(page, 'Your keepsake').waitFor();
  return sheet(page, 'Your keepsake');
}

/** The sheet "Save as NFT", opened from the keepsake by the button that leads there. */
async function openSave(page, entry) {
  await button(await openKeepsake(page), entry).click();
  const save = sheet(page, 'Save as NFT');
  await save.waitFor();
  return save;
}

/** Agrees and presses "Choose wallet"; the confirm screen names the wallet. */
async function chooseWallet(save, guest) {
  await save.getByRole('checkbox', { name: AGREE }).check();
  await button(save, 'Choose wallet').click();
  await shown(button(save, 'Save to this wallet'), 'the confirm screen');
  await shown(save.getByText(`This keepsake will be sent to ${shortWallet(guest.key.publicKey())}`), 'the recipient\'s address on the confirm screen');
}

/** What this place says must not call itself a simulation, in any of the words that the app has for one. */
async function noSimulation(scope, where) {
  const text = await scope.innerText();
  check(text.trim().length > 0 && !/simulat|no blockchain/i.test(text), `${where} has no word of a simulation`);
}

/** The wallet that an organizer connected in this browser before the guest came. Never the guest's. */
const organizersWallet = () => ({
  wallet_type: 'freighter',
  wallet_connected: 'true',
  wallet_address: Keypair.random().publicKey(),
  '@StellarWalletsKit/usedWalletsIds': '["freighter"]',
});

// ---------------------------------------------------------------- the guest

/** Maya, with a ticket of her own and the setup's recipient as her wallet. */
async function maya(setup) {
  const email = `nft-${randomUUID()}@inbox.test`;
  const ticket = await invite(owner, samples[0], email, false); // she accepts in the browser
  const { id } = await db.ticketGuest.findFirstOrThrow({ where: { eventId: ticket.event.id, email } });
  return { ticket, eventId: ticket.event.id, guestId: id, key: recipientKey(setup), organizer: organizersWallet() };
}

/** Script errors of this window, from before its first page until it is closed, in support.mjs's fixed words. */
function watched(context, name, during) {
  const one = { name, errors: [] };
  context.on('page', (page) => page.on('pageerror', (error) => one.errors.push(pageError(error, page.url(), during()))));
  windows.push(one);
  return one;
}

/** Her private window. Requests leave it for the web app only; anything else is cut off and counted. */
async function windowFor(browser, guest) {
  const context = await browser.newContext({ viewport: PHONE, baseURL: rig.web, timezoneId: 'America/Toronto', serviceWorkers: 'block' });
  context.setDefaultTimeout(15_000);
  // Before every page load, and written once only: a second time would hide a loss. A new tab's blank page has no storage.
  await context.addInitScript(
    ({ site, planted }) => {
      if (location.origin !== site || localStorage.getItem('pass-nft:planted')) return;
      for (const [name, value] of Object.entries(planted)) localStorage.setItem(name, value);
      localStorage.setItem('pass-nft:planted', 'yes');
    },
    { site: rig.web, planted: { ...guest.organizer, novagift_dev_wallet_secret: guest.key.secret() } }
  );
  const seen = { actions: [], cutOff: 0, limited: false, during: 'before its first check' };
  watched(context, 'the guest\'s window', () => seen.during);
  context.on('response', (response) => (seen.limited ||= response.status() === 429));
  await context.route(/^https?:/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== rig.web) {
      seen.cutOff++;
      return route.abort();
    }
    if (url.pathname === ROUTE) seen.actions.push(request.postDataJSON()?.action);
    return route.continue();
  });
  return { context, seen };
}

/** Opens the private invitation and accepts it. */
async function accept(page, link) {
  await page.goto(link).catch(() => check(false, 'the invitation opens')); // the error names the link
  await dismissBanner(page);
  await button(page, 'Open my invitation').click();
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/guest/rsvp')),
    page.getByTestId('guest-accept').click(),
  ]);
  await shown(page.getByRole('heading', { name: 'After Hours', exact: true }), 'her pass after she accepted');
}

/** Her admission as the door wrote it: exactly one, with its one keepsake. */
async function admissionOf(guest) {
  const rows = await db.ticketAdmission.findMany({ where: { guestId: guest.guestId }, include: { keepsake: true } });
  check(rows.length === 1 && !!rows[0].keepsake, `exactly one admission, with its keepsake (${rows.length})`);
  return rows[0];
}

/** The app's own door page sees the QR code on her screen through its simulated camera, and does the rest (door.mjs). */
async function admitAtTheDoor(page, guest) {
  await isOnline(page);
  await button(page, 'Show ticket').click();
  await qr(page).waitFor();
  const picture = await greyOf(qr(page));
  const door = await openDoorPhone({
    chromium, web: rig.web, owner, path: guest.ticket.path, gate: 'East',
    watch: (context) => watched(context, 'the door phone', () => 'the admission at the door'),
  });
  try {
    await door.ready();
    await door.show(picture);
    await door.result('ADMIT');
    await door.show(null);
    check(door.scans() === 1, `the door page sent one scan of its own (${door.scans()})`);
    guest.admission = await admissionOf(guest);
    check(guest.admission.method === 'QR' && guest.admission.deviceId === door.deviceId, 'her admission is a QR scan by this door phone');
  } finally {
    guest.askedAtTheDoor = await door.close(); // hosts outside this machine, for the end of the run
  }
  await shown(page.getByText(/^Admitted /), 'that she was admitted');
  await expect(qr(page)).toHaveCount(0);
}

/**
 * Her ticket and her check-in, as the app shows them to a guest who was admitted. It has no buttons called "View ticket"
 * and "View check-in". What it has for them: the ticket's face behind the wallet (the control "View ticket face"), and
 * the check-in on the ticket page (/ticket?classic=1, the gold seal and the time). Answers the two times as they read.
 */
async function ticketAndCheckIn(page) {
  await closeSheet(page);
  const back = button(page, 'Back to wallet');
  if (await back.isVisible()) await back.click(); // after the scan the pass lies with its face up
  const cover = button(page, 'View ticket face');
  await shown(cover, 'the wallet with her pass in it');
  await cover.press('Enter');
  await shown(back, 'the face of her ticket');
  await shown(page.getByText(/^Maya Chen/).first(), 'her name beside the face of her ticket');
  await back.click();
  const onThePass = (await page.getByText(/^Admitted /).innerText()).trim();

  await page.goto('/ticket?classic=1');
  const arrival = page.getByTestId('guest-checked-in');
  await shown(arrival, 'her check-in');
  await shown(page.getByTestId('guest-arrival-stamp'), 'the seal of her check-in');
  const onTheTicketPage = (await arrival.getByText(/^Admitted at /).innerText()).trim();
  await page.getByRole('link', { name: 'Open Clover Passes', exact: true }).click();
  await shown(page.getByText(/^Admitted /), 'her pass again');
  return { onThePass, onTheTicketPage };
}

// ---------------------------------------------------------------- the ledger and the database

/**
 * Before anything is asked for on the page. A request of an earlier run whose transaction nobody looked up holds the
 * issuer's turn: this one would only wait. And a number that this database would give out next, but the contract has
 * issued, would make the server mark the collection as out of step for good. (Both can only come from an earlier run.)
 */
async function readyToMint(setup) {
  const { network: ledger, passphrase: networkPassphrase, issuer } = setup.settings;
  const waiting = await db.ticketNftMint.count({ where: { issuedAt: null, txHash: { not: null }, deployment: { ledger, networkPassphrase, issuer } } });
  check(waiting === 0, `no request of an earlier run still waits for its transaction to be looked up (${waiting})`);
  const deployment = await db.ticketNftDeployment.findUnique({
    where: { ledger_networkPassphrase_collection: { ledger, networkPassphrase, collection: setup.collection } },
    include: { mints: { select: { tokenNumber: true }, orderBy: { tokenNumber: 'desc' }, take: 1 } },
  });
  check(!deployment || deployment.state === 'ACTIVE', `the collection is in use, as far as this database knows (${deployment?.state})`);
  const tokenNumber = Number(deployment?.mints[0]?.tokenNumber ?? 0n) + 1;
  check(!(await isIssued({ setup, rpcUrl, approval, tokenNumber })), `the next number, ${tokenNumber}, is not issued on the ledger yet (this database and the contract agree)`);
  console.log(`LEDGER · Stellar Testnet, collection ${setup.collection}; the next number is ${tokenNumber}`);
}

/** Every request of this admission, with its attempts and its collection. */
const requestsOf = (guest) =>
  db.ticketNftMint.findMany({ where: { admission: { guestId: guest.guestId } }, include: { tries: { orderBy: { number: 'asc' } }, deployment: true } });

/** Exactly one request: saved, for the wallet that was shown, on this collection, and issued by one of its attempts. */
async function oneRequest(guest, setup, tokenNumber) {
  const rows = await requestsOf(guest);
  said(rows.length === 1, `exactly one request for this admission in the database (${rows.length})`);
  const [row] = rows;
  const { deployment, tries } = row;
  const { issuer, baseUri, passphrase } = setup.settings;
  check(row.admissionId === guest.admission.id && row.status === 'SAVED' && row.realm === 'real' && row.ledger === 'testnet', 'it is this admission\'s, saved, and on the real kind of ledger');
  check(
    deployment.collection === setup.collection && deployment.issuer === issuer && deployment.baseUri === baseUri &&
      deployment.networkPassphrase === passphrase && deployment.ledger === 'testnet' && deployment.state === 'ACTIVE',
    'it is on the collection of the setup'
  );
  check(row.destination === setup.recipient, 'it is for the wallet that was shown');
  said(Number(row.tokenNumber) === tokenNumber, `its number is the one on the page, ${tokenNumber}`);
  // One Save is one transaction here: the server runs with PASS_NFT_MAX_ATTEMPTS=1 (testnet-settings.mjs), so a
  // transaction that died would have ended the request, and nothing is prepared a second time.
  const issuedBy = tries.filter(({ outcome }) => outcome === 'succeeded');
  said(
    tries.length === 1 && row.attempts === 1 && issuedBy.length === 1 && /^[0-9a-f]{64}$/.test(row.issuedTxHash ?? '') && issuedBy[0].txHash === row.issuedTxHash,
    `it has exactly one attempt, that one issued it, and the request names that transaction (attempts: ${tries.length})`
  );
  return { txHash: row.issuedTxHash, requests: rows.length, attempts: tries.length, issuedLedger: row.issuedLedger };
}

/** What a run that did not come to its end left of this guest's request. Hashes, numbers and outcome codes are public. */
async function whatBecameOfIt(guest) {
  const rows = guest ? await requestsOf(guest) : [];
  if (!rows.length) return console.log('NOTE · there is no request for this guest, so nothing was sent for her');
  for (const { status, failure, tokenNumber, tries } of rows) {
    const attempts = tries.map(({ number, outcome, txHash }) => `attempt ${number}, ${outcome}, ${txHash}`).join('; ') || 'no transaction yet';
    console.log(`NOTE · her request is ${status}${failure ? ` (${failure})` : ''}, number ${tokenNumber}: ${attempts}`);
  }
}

// ---------------------------------------------------------------- the journey

/** One part of the journey, as a line of its own. The rig's rate limit is the reason given when it got in the way. */
const step = (seen, name, run) =>
  scenario({
    name,
    run: async (facts) => {
      seen.during = name;
      try {
        await run(facts);
      } finally {
        check(!seen.limited, 'the rig\'s rate limit (a 429: too many calls in one minute), which says nothing about the page');
      }
    },
  });

/** Waits until the page says that it is saved. After its three minutes the page offers to look again: a guest would. */
async function untilSaved(save) {
  const again = button(save, 'Check again');
  await until(
    'the page says that her keepsake is saved',
    async () => {
      check(!(await save.getByText(FAILED).isVisible()), 'the page does not say that it could not be saved');
      if (await again.isVisible()) await again.click();
      return save.getByText(SAVED).isVisible();
    },
    { timeoutMs: SAVED_WITHIN_MS, everyMs: 500 }
  );
}

/** Answers what was issued when every part held, otherwise null: each part needs the one before it. */
async function journey(browser, guest, setup) {
  const { context, seen } = await windowFor(browser, guest);
  const page = await context.newPage();
  let before; // her ticket and her check-in before the save
  let issued = null;
  const parts = [
    ['The door admits Maya; her stub is stamped and the code is gone', async (facts) => {
      await accept(page, guest.ticket.link);
      await pilot.set(guest);
      // It stands after her answer: the server offers the save only to a guest who has accepted.
      await admitAtTheDoor(page, guest);
      await page.waitForTimeout(1500); // the stamp comes down
      await snap(page, guest, '1-stamped-stub');
      before = await ticketAndCheckIn(page);
      facts.admittedBy = 'the app\'s own door page, with Chromium\'s fake camera';
    }],

    ['The page offers the optional save, and calls nothing a simulation', async () => {
      // The first question makes the server look at the collection on the ledger. When that took too long, a guest finds
      // a sentence in the place of the button, and the button when she opens the keepsake again.
      await until('her keepsake offers "Save as NFT"', async () => {
        const offer = button(await openKeepsake(page), 'Save as NFT');
        return offer.waitFor({ timeout: 12_000 }).then(() => true, () => false);
      });
      const keepsake = sheet(page, 'Your keepsake');
      await shown(keepsake.getByText(HINT, { exact: true }), 'the hint for a real ledger');
      await noSimulation(keepsake, 'the keepsake sheet');
      await snap(page, guest, '2-keepsake');
    }],

    ['She reads the consent, agrees, and chooses her wallet', async () => {
      const save = await openSave(page, 'Save as NFT');
      await shown(save.getByText(AVAILABLE, { exact: true }), 'that the save is optional');
      check((await save.getByRole('listitem').count()) === CONSENT_SENTENCES, `the consent has its ${CONSENT_SENTENCES} sentences`);
      await shown(save.getByText(MAY_DISAPPEAR, { exact: true }), 'the sentence on a test network');
      await expect(save.getByRole('checkbox', { name: AGREE })).not.toBeChecked();
      await expect(button(save, 'Choose wallet')).toBeDisabled();
      await noSimulation(save, 'the consent');
      await snap(page, guest, '3-consent');
      await chooseWallet(save, guest);
      await shown(save.getByText('This cannot be changed later.', { exact: true }), 'that the choice is for good');
      await noSimulation(save, 'the confirm screen');
      await snap(page, guest, '4-confirm-wallet');
      check(seen.actions.every((action) => action === 'status'), 'until here the page only asked for the status');
      check((await requestsOf(guest)).length === 0, 'and no request exists yet');
    }],

    ['She confirms: the page shows pending, and then saved', async (facts) => {
      const save = sheet(page, 'Save as NFT');
      await button(save, 'Save to this wallet').click();
      await Promise.all([
        shown(save.getByText(PENDING), 'that her keepsake is being saved', 60_000),
        // Said as soon as it is known: a run that is ended from outside from here on has at least named its transaction.
        until('her request has a transaction of its own', () => db.ticketNftAttempt.findFirst({ where: { mint: { admission: { guestId: guest.guestId } } } }), { everyMs: 250 })
          .then(({ txHash }) => console.log(`LEDGER · her request's transaction is ${txHash}; its outcome is not known yet`)),
      ]);
      await noSimulation(save, 'the pending view');
      await snap(page, guest, '5-pending');
      await untilSaved(save);
      const count = (wanted) => seen.actions.filter((action) => action === wanted).length;
      check(count('challenge') === 1 && count('request') === 1, 'one challenge and one request from this browser');
      facts.statusCalls = count('status');
    }],

    ['The saved view names the ledger, the number and the wallet, and no simulation', async (facts) => {
      const save = sheet(page, 'Save as NFT');
      await shown(save.getByText(LEDGER_LINE, { exact: true }), `"${LEDGER_LINE}"`);
      await shown(save.getByText(`Wallet: ${shortWallet(setup.recipient)}`), 'the recipient\'s wallet');
      await shown(save.getByText(/ Checked .+\.$/), 'when it was checked');
      await expect(save.locator('.pw-nft-banner')).toHaveCount(0);
      await noSimulation(save, 'the saved view');
      said(true, `the saved view says "${LEDGER_LINE}" and carries no simulation wording`);
      const line = await save.getByText(/^Edition number: \d+$/).innerText();
      const tokenNumber = Number(/\d+/.exec(line)[0]);
      check((await save.getByText(SAVED).innerText()).startsWith(`Edition #${tokenNumber} `), 'the sentence and the line below it have the same number');
      await snap(page, guest, '6-saved');
      issued = { tokenNumber, ...(await oneRequest(guest, setup, tokenNumber)) };
      Object.assign(facts, issued);
    }],

    ['After a reload it is still saved, and her ticket and her check-in are as before', async () => {
      await closeSheet(page);
      await page.reload();
      await shown(page.getByText(/^Admitted /), 'her pass after a reload');
      const again = await openSave(page, 'View NFT status');
      await shown(again.getByText(SAVED), 'the saved keepsake again');
      await expect(again.getByRole('checkbox')).toHaveCount(0);
      await expect(button(again, 'Choose wallet')).toHaveCount(0);
      const after = await ticketAndCheckIn(page);
      said(after.onThePass === before.onThePass && after.onTheTicketPage === before.onTheTicketPage, 'the ticket and the check-in open as before the save, with the same times');
      const now = await admissionOf(guest);
      check(now.id === guest.admission.id && now.checkedInAt.getTime() === guest.admission.checkedInAt.getTime(), 'it is the same single admission');
      check(seen.actions.filter((action) => action === 'request').length === 1, 'and no second request was made');
    }],

    ['The ledger, asked by other code than the server\'s, says the same', async (facts) => {
      const { tokenNumber, txHash } = issued;
      const { collection, byTheTool, byItself } = await readIndependently({ setup, rpcUrl, approval, tokenNumber, txHash });
      const uri = `${setup.settings.baseUri}${tokenNumber}`;
      said(collection === setup.collection, 'the chain tool works out the same address for the collection');
      said(byTheTool.owner === setup.recipient && byItself.owner === setup.recipient, 'the token\'s owner is the recipient\'s address (asked twice, the second time with nothing of the server\'s)');
      said(byTheTool.uri === uri && byItself.uri === uri, `the token's URI is the base URI and the number: ${uri}`);
      said(byItself.status === 'SUCCESS' && byTheTool.status === 'success', 'getTransaction for the recorded hash says SUCCESS');
      check(byItself.ledger === byTheTool.ledger && byItself.ledger === issued.issuedLedger, `in the ledger that the server recorded (${issued.issuedLedger})`);
      // Both readings are written down, each by itself: whoever reads this file sees two, and not one sentence about two.
      Object.assign(facts, {
        collection, uri, owner: byItself.owner, transactionStatus: byItself.status, ledger: byItself.ledger,
        byTheTool: { owner: byTheTool.owner, uri: byTheTool.uri, ledger: byTheTool.ledger },
        byItself: { owner: byItself.owner, uri: byItself.uri, ledger: byItself.ledger },
      });
    }],
  ];
  try {
    for (const [name, run] of parts) if (!(await step(seen, name, run))) return null;
    return issued;
  } finally {
    await context.close();
    if (seen.cutOff) console.log(`NOTE · ${seen.cutOff} requests of her pages to other addresses were cut off`);
  }
}

/** Answers what was issued, or null. */
async function prove(setup) {
  await requireOwnDatabase(env.DATABASE_URL); // before anything is changed
  await readyToMint(setup);
  await clearPilot(); // left over when an earlier run was cut short
  owner = await host();
  pilot = pilotSwitch(owner);
  const { browser, outside } = await openBrowser(chromium, { args: ['--enable-unsafe-swiftshader'] });
  let guest = null;
  let issued = null;
  try {
    guest = await maya(setup);
    issued = await journey(browser, guest, setup);
    return issued;
  } finally {
    if (!issued) await whatBecameOfIt(guest).catch(() => console.log('NOTE · her request could not be read from the database'));
    await pilot.set(null).catch(() => {});
    await guest?.ticket.release().catch(() => console.log('NOTE · the test event could not be closed'));
    await browser.close();
    pagesStayedHere(new Set([...outside, ...(guest?.askedAtTheDoor ?? [])]));
  }
}

/** Before anything else. firstCheck of support.mjs is not used: it asks that the ledger is the stand-in. */
function startCheck() {
  check(insideSandbox(), 'this runs in the sandbox (start it with scripts/pass-nft/outside.mjs, see scripts/pass-nft/README.md)');
  refuseLinkedFolders([OUT]);
  check(/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(rpcUrl ?? '') && !!approval?.trim(), 'inside.mjs started it, with the listener\'s address and the reference of the approval');
  console.log(networkLine());
  console.log(`NETWORK · the NFT ledger is asked at ${rpcUrl}, the listener that leads to the relay outside; the stand-in ledger that the settings file names is not started`);
}

async function main() {
  let issued = null;
  let setup = null;
  const folder = `${OUT}/${new Date().toISOString().replace(/[:.]/g, '-')}`; // one for each run, so that none is written over
  try {
    startCheck();
    setup = readSetup();
    await noLegacyChanges(async () => { issued = await prove(setup); });
    mkdirSync(folder, { recursive: true });
    for (const [name, frame] of frames) writeFileSync(`${folder}/${name}.png`, frame); // after the test event is closed
  } catch (error) {
    stopped(error);
  }
  const raised = windows.flatMap(({ name, errors }) => pageErrorLines(errors, name));
  const quiet = windows.length === 2 && raised.length === 0; // hers and the door phone's, whatever became of the checks
  console.log(quiet ? 'PASS · no script error in her window and in the door phone\'s' : `FAIL · script errors (windows opened: ${windows.length} of 2): ${raised.join('; ') || 'none'}`);
  const good = quiet && issued !== null && !process.exitCode;
  if (!good) process.exitCode = 1;
  write(`${folder}/checks.json`, {
    ledger: 'Stellar Testnet, as the relay outside reached it',
    approval,
    collection: setup?.collection ?? null,
    issued,
    connections: 'not watched in this run: the sandbox has no network device, and the relay outside keeps the log of every call',
    scriptErrors: windows.flatMap(({ name, errors }) => errors.map((error) => ({ window: name, ...error }))),
  });
  if (issued) console.log(`TOKEN · number ${issued.tokenNumber} of ${setup.collection}, transaction ${issued.txHash}`);
  console.log(good
    ? `PASS · one keepsake was saved as an NFT through the page, and the ledger says the same (approval: ${approval})`
    : 'FAIL · the journey did not come to its end, or something beside it was wrong. See the lines above');
}

await main().catch(stopped);
