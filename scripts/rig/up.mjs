#!/usr/bin/env node
// npm run demo              sim mode: simulated Horizon, test clock, local mail
// npm run demo:testnet      real Testnet Horizon and Friendbot, local mail
// npm run rig:up -- [--mode sim|testnet] [--offer-usdc] [--events] [--tmux] [--keep-going] [--no-reload] [--real-wallet] [--real-mail]
// --offer-usdc (npm run demo and npm run demo:testnet have it): a host can pay an event from USDC, unless
//   RIG_STUDIO_USDC_FUNDING=0 says no. It changes defaults only (lib/config.mjs studioUsdcSwitches).
// --events (npm run demo -- --events): the ticket events pages and the keepsake, Save as NFT, for this start. The
//   keepsake's ledger is a simulated stand-in, one more process on this computer (nft-sim), and nothing of it is on a
//   blockchain. It does not go together with RIG_PUBLIC_ORIGIN.
//   In Testnet mode (npm run demo:testnet -- --events) the ledger is Stellar Testnet, through a relay on this computer
//   (nft-relay), and the keepsake is on only with a finished setup of this checkout; without one the event pages are on
//   alone (lib/keepsake-testnet.mjs). There it goes together with neither --real-wallet nor --real-mail nor a proxy.
// --no-reload: for a rig that a spec will drive. Vite stops watching the source files, so an edit or a checkout in
//   this tree cannot reload a page in the middle of the spec (as demo:verify and the rehearsal wrappers start it).
//   A start with --events has this by itself, in either mode: its settings file says RIG_NO_RELOAD=1.
// --real-wallet (Testnet only): the host signs in with Freighter or xBull.
// --real-mail (Testnet only): approved inboxes get real email (npm run mail:setup).
// Default: every process in this terminal with labelled output; Ctrl-C stops
// them all. --tmux starts session ng-orbit-<mode> instead and returns.
import { parseArgs } from 'node:util';
import { parseMode, portOffset, publicOrigin } from './lib/config.mjs';
import { readAsks, refuseWithEvents } from './lib/keepsake-testnet.mjs';
import { startRig } from './lib/launcher.mjs';
import { say } from './lib/output.mjs';

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'sim' },
    'offer-usdc': { type: 'boolean', default: false },
    events: { type: 'boolean', default: false },
    tmux: { type: 'boolean', default: false },
    'keep-going': { type: 'boolean', default: false },
    'no-reload': { type: 'boolean', default: false },
    'real-wallet': { type: 'boolean', default: false },
    'real-mail': { type: 'boolean', default: false },
  },
});

/**
 * --events asks for the event line and the keepsake together, in this program's own environment. envfile.mjs already
 * asks the launching shell for exactly these two names whenever it writes a simulated copy's settings, so both writes
 * of the file see the same answer: the option is that question asked with one word instead of with two variables.
 * Refused before anything starts: a public origin, because a copy with the keepsake may name no address outside this
 * computer (envfile.mjs refuseOutsideAddresses, which would list each one). A Testnet start is asked with the option
 * itself (startRig events), and what cannot go together with it is refused here already, before docker is asked anything.
 */
function askForEvents(mode) {
  if (mode === 'testnet') {
    refuseWithEvents({ origin: publicOrigin(), realWallet: values['real-wallet'], realMail: values['real-mail'] });
    readAsks();
    return;
  }
  if (publicOrigin()) throw new Error('--events does not work with RIG_PUBLIC_ORIGIN: a copy with the keepsake stays on this computer. Leave one of the two out. Nothing was started.');
  Object.assign(process.env, { TICKET_EVENTS: '1', PASS_NFT: '1' });
}

let rig;
try {
  const mode = parseMode(values.mode);
  if (values.events) askForEvents(mode);
  rig = await startRig({
    mode,
    offset: portOffset(),
    offerUsdc: values['offer-usdc'],
    events: values.events,
    useTmux: values.tmux,
    keepGoing: values['keep-going'],
    noReload: values['no-reload'],
    realWallet: values['real-wallet'],
    realMail: values['real-mail'],
  });
} catch (error) {
  say(error.message);
  process.exit(1);
}

if (!values.tmux) {
  // A closed output pipe (for example `| grep` ending on Ctrl-C) must not abort the shutdown.
  process.stdout.on('error', () => {});
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    say('Stopping every rig process...');
    await rig.stop();
    say('Stopped. The database container keeps running (npm run rig:down -- --db stops it).');
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  // rig:down from another terminal stops the children; leave when they are all gone.
  await rig.whenAllExited();
  await stop();
}
