#!/usr/bin/env node
// npm run demo:real [-- --auto-guests]
// The end-to-end run on real accounts: the public Stellar Testnet, the host's own
// wallet app (Freighter or xBull) and, once npm run mail:setup has stored a
// Resend key, real email to the approved inboxes. It checks the machine, starts
// the Testnet rig with --real-wallet (and --real-mail), then runs a co-pilot in
// this terminal that says what to click next and reports each step as it really
// happens. Ctrl-C writes test-results/rig-real.json and stops the rig.
// Run with the tsx loader (the npm script does): it reuses server and test code.
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { Keypair } from '@stellar/stellar-sdk';
import { TESTNET_HORIZON, portOffset, rigFiles } from './lib/config.mjs';
import { signInWatcher } from './lib/copilot.mjs';
import { loadRigEnv } from './lib/envfile.mjs';
import { testnetGate } from './lib/gate.mjs';
import { playGuests } from './lib/guests.mjs';
import { loadAccount } from './lib/horizon.mjs';
import { startRig } from './lib/launcher.mjs';
import { readRelay } from './lib/mail-relay.mjs';
import { say } from './lib/output.mjs';
import { createCopilot } from './lib/real-run.mjs';
import { readWalletsFile } from './lib/wallets-file.mjs';
import { windowsReach } from './lib/windows.mjs';

const POLL_MS = 2000;
const { values } = parseArgs({ options: { 'auto-guests': { type: 'boolean', default: false } } });
const offset = portOffset();
const files = rigFiles('testnet', offset);

function printChecklist(origin, relay) {
  console.log(`
Your part, in your own browser (about 5 minutes):
  1. Wallet: open Varial (formerly Freighter) or xBull, switch it to Testnet, and pick an account with test XLM.
     No test XLM yet? Open https://friendbot.stellar.org/?addr=YOUR_G_ADDRESS once (it adds 10,000 test XLM).
  2. Open exactly ${origin}/studio/projects  (use 127.0.0.1, not localhost).
  3. Click Connect wallet and approve the sign-in in your wallet.
  4. Click the Volunteer Night demo shortcut (or open ${origin}/studio/projects?demo=volunteer-night&minutes=5),
     check the form (2 gifts of 3 XLM, ends in 5 minutes) and click Create Event.
  5. Click Fund with wallet and approve the 6 XLM payment in your wallet.
  6. Click Activate event.
${relay ? `Real mail is on for: ${relay.allowlist.join(', ')}.` : 'Real mail is off: every email lands in the local inbox at http://127.0.0.1:24025/ (npm run mail:setup turns it on).'}
I report each step below as it really happens. Ctrl-C stops the rig and writes test-results/rig-real.json.
`);
}

function printGuestGuide(snapshot, origin, relay) {
  const [one, two] = snapshot.tickets;
  const inbox = relay ? `your approved inbox (${relay.allowlist[0]})` : 'any email address (it lands in the local inbox at http://127.0.0.1:24025/)';
  console.log(`
Now play the guests:
  Guest A: open ${origin}/qr-claim?code=${one?.code} , paste any Testnet address and claim.
  Guest B: open ${origin}/qr-claim?code=${two?.code} , tap Save My Spot with ${inbox}.
           After the event ends (${snapshot.event.endAt}) the reminder email arrives: open it and claim.
  Or type g and Enter to let me play both guests with the disposable wallets from .rig/wallets.testnet.json.
`);
}

/** The server's own Funding view, loaded once the rig env is in this process. */
async function totalsLoader(prisma) {
  const { loadFunding } = await import('../../server/src/lib/funding.ts');
  return (eventId) => loadFunding(prisma, eventId);
}

async function autoGuests(snapshot, env, relay) {
  const { wallets } = readWalletsFile(files.wallets);
  if (await loadAccount(TESTNET_HORIZON, wallets.guestB.publicKey)) {
    say('Note: guestB already has an account, so its payout is a plain payment (npm run wallets -- rotate-guest-b gives a fresh one).');
  }
  return playGuests({
    rig: { web: env.APP_BASE_URL, mailSink: env.RESEND_BASE_URL },
    tickets: snapshot.tickets.map((t) => ({ code: t.code, url: `${env.APP_BASE_URL}/qr-claim?code=${t.code}` })),
    guestA: wallets.guestA.publicKey,
    guestB: wallets.guestB.publicKey,
    inboxB: relay ? relay.allowlist[0] : `guest-b-${Date.now().toString(36)}@inbox.test`,
    redeemB: !relay,
    endAt: new Date(snapshot.event.endAt),
    say,
  });
}

let rig = null;
try {
  const relay = readRelay();
  await testnetGate(offset);
  const since = new Date();
  rig = await startRig({ mode: 'testnet', offset, quiet: true, realWallet: true, realMail: Boolean(relay) });
  const env = loadRigEnv('testnet');
  Object.assign(process.env, env); // the server's funding code reads its settings from the environment
  const origin = env.APP_BASE_URL;
  const reach = windowsReach(`${origin}/`);
  if (reach.tested) say(reach.ok ? `Windows reaches ${origin} (HTTP 200): open it in your Windows browser.` : `WARNING: Windows did not reach ${origin} (${reach.code}). Check WSL localhost forwarding, or run wsl --shutdown and try again.`);
  printChecklist(origin, relay);

  const prisma = new PrismaClient({ datasourceUrl: env.DATABASE_URL, log: [] });
  let guestsPlaying = false;
  let activeSnapshot = null;
  const startGuests = (snapshot) => {
    if (guestsPlaying) return;
    guestsPlaying = true;
    autoGuests(snapshot, env, relay).catch((error) => say(`Auto guests stopped: ${error.message}`));
  };
  const copilot = createCopilot({
    prisma,
    since,
    origin,
    horizon: env.HORIZON_URL,
    readSignIns: signInWatcher(`${files.logs}/web.log`),
    loadTotals: await totalsLoader(prisma),
    say,
    onMilestone: async (m, snapshot) => {
      if (m.kind !== 'activated') return;
      activeSnapshot = snapshot;
      if (values['auto-guests']) startGuests(snapshot);
      else printGuestGuide(snapshot, origin, relay);
    },
  });

  createInterface({ input: process.stdin }).on('line', (line) => {
    if (line.trim() === 'g' && activeSnapshot) startGuests(activeSnapshot);
  });
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await copilot.tick();
    } catch (error) {
      say(`Could not read the rig just now (${error.message}); retrying.`);
    } finally {
      busy = false;
    }
  }, POLL_MS);

  const stop = async () => {
    clearInterval(timer);
    const path = await copilot.writeEvidence({
      realWallet: true,
      realMail: { enabled: Boolean(relay), approvedInboxes: relay?.allowlist.length ?? 0 },
      autoGuests: guestsPlaying,
      distribution: Keypair.fromSecret(env.DISTRIBUTION_SECRET).publicKey(),
    });
    say(`Wrote ${path.replace(process.cwd() + '/', '')}`);
    await prisma.$disconnect();
    await rig.stop();
    say('Stopped the rig. The database container keeps running.');
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (error) {
  say(error.message);
  if (rig) await rig.stop();
  process.exit(1);
}
