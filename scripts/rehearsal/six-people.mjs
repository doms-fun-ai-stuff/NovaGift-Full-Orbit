// Six people use NovaGift one after another on one copy that is never reset, on the simulated ledger: gifts passed round,
// thank-yous, drafts, two campaigns, and a look at everything a day later. By request, or by six people in browsers.
//   export RIG_PORT_OFFSET=<offset>
//   node scripts/rehearsal/six-people.mjs [--browser] [--campaign-a xlm|usdc] [--only 1|3|4] [--no-wait]
//
// --browser     the same story on screen: six browsers, one for each person, with a profile of its own that is closed and
//               opened again on the last day. Nothing that the plan gives to a person is done by request.
// --campaign-a  how Sam's first campaign is paid: plain XLM (the default), or USDC converted into exactly the XLM due.
//               The second needs RIG_STUDIO_USDC_FUNDING=1 in the line that starts the run, and is refused with a sentence
//               without it. The expected tables differ.
// --only        one stage alone, with its own set-up: 1 (the round of seven gifts), 3 (drafts) or 4 (both campaigns).
// --no-wait     do not wait for the observer after each stage: a trial of this program, never the rehearsal itself.
//
// It starts the rig, with gifts to a wallet and verified usernames switched on, and makes 260 earlier payments first when
// the copy holds fewer than 250. It writes run-record.jsonl, marks.jsonl and cast.json to .rig/six-people/<run>/ (what is
// in them: scripts/rehearsal/lib/six-people-record.mjs) and after each mark waits for observer/<stage>.ok there. The
// observer is a separate program and gives the verdict; this one only says whether its own steps worked. After each stage
// it also reads the money check and the simulator's request counter, for stages.json in the same folder.
// Nothing is tried twice. A step that fails, or a stage without the observer's word, ends the run, and the rig is left
// standing as it is (npm run rig:down stops it). Only a run that reaches its end stops the rig. The story moves the copy's
// clock forward by days: the run starts only on a clock at real time, and puts it back when it ends, whatever ends it, but
// not before the observer has answered the last stage, whose reading belongs to the moved clock. The six profiles hold the
// people's simulated wallets: a run that reaches its end removes them; one that stops keeps them, with a picture of the
// page (failure.png) and what was waited for (failure.txt) in its private folder, until the next run starts.
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { Asset, Horizon, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { runClock, readOffset } from '../rig/clock.mjs';
import { clockEnv } from '../rig/rig-clock.mjs';
import { ROOT, loopbackUrl, portOffset, rigPorts } from '../rig/lib/config.mjs';
import { startRig } from '../rig/lib/launcher.mjs';
import { takeCreationTurns } from './lib/creation-turns.mjs';
import { browserHands } from './lib/six-people-browsers.mjs';
import { clockGoesBackAtTheEnd, clockProblem } from './lib/six-people-clock.mjs';
import { PEOPLE, stepsOf } from './lib/six-people-plan.mjs';
import { createBrowsers, forgetEarlierProfiles } from './lib/six-people-profiles.mjs';
import { countsBetween, createRecord, rollingPeak } from './lib/six-people-record.mjs';
import { requestHands } from './lib/six-people-requests.mjs';
import { createPace } from './lib/six-people-room.mjs';
import { giveUsdc, pricesAsked, simulatedUsdc, usdcHeld } from './lib/six-people-usdc.mjs';

const EARLIER_PAYMENTS = 260;
const OBSERVER_LIMIT_MS = 30 * 60_000;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (text) => console.log('[six-people] ' + text);

export function optionsOf(argv, env = process.env) {
  const { values } = parseArgs({ args: argv, options: { browser: { type: 'boolean', default: false }, 'campaign-a': { type: 'string', default: 'xlm' }, only: { type: 'string' }, 'no-wait': { type: 'boolean', default: false } } });
  if ((env.RIG_MODE ?? 'sim') !== 'sim') throw new Error('the six-person run is on the simulated ledger only (RIG_MODE=sim)');
  const offset = portOffset(env);
  if (offset === 0) throw new Error('RIG_PORT_OFFSET=0 is the demo rig; this run leaves hundreds of payments in its copy and needs one of its own (set RIG_PORT_OFFSET)');
  const campaignA = values['campaign-a'];
  if (!['xlm', 'usdc'].includes(campaignA)) throw new Error('--campaign-a takes xlm or usdc');
  return { offset, by: values.browser ? 'browser' : 'request', campaignA, only: values.only, wait: !values['no-wait'] };
}

/** Why campaign A cannot be paid the way that was asked for, from the server's public settings; or null. */
export function campaignProblem(campaignA, settings) {
  if (campaignA === 'xlm' || settings.studioUsdcFunding === true) return null;
  return 'This copy does not offer to pay an event by converting USDC. Put RIG_STUDIO_USDC_FUNDING=1 in front of the command that starts the run, on a build that has the feature, or run it with --campaign-a xlm.';
}

/** What npm run ledger:check said: its result, its last line and the payments it could credit to no project. */
export function moneyLines({ exitCode, stdout }) {
  const last = stdout.trim().split('\n').at(-1) ?? '';
  const uncredited = /credited to no project: (\d+)/.exec(stdout);
  return { result: exitCode === 0 ? 'passed' : exitCode === 3 ? 'no stable reading (exit 3)' : 'FAILED (exit ' + exitCode + ')', last, uncredited: uncredited ? Number(uncredited[1]) : null };
}

function run(command, args, env) {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.resume();
    child.on('close', (exitCode) => done({ exitCode, stdout }));
  });
}

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

async function main() {
  const { offset, by, campaignA, only, wait } = optionsOf(process.argv.slice(2));
  const steps = stepsOf({ campaignA, only, by });
  const clock = { ...clockEnv(offset), NOVAGIFT_CLOCK_FILE: resolve(ROOT, clockEnv(offset).NOVAGIFT_CLOCK_FILE) };
  const moved = clockProblem(clock, offset);
  if (moved) throw new Error(moved);
  const began = Date.now();
  const id = began.toString(36);
  const commit = git('rev-parse', 'HEAD') + (git('status', '--porcelain') ? '-changed' : '');
  Object.assign(process.env, { RIG_MODE: 'sim', RIG_BOUND_GIFTS: '1', RIG_VERIFIED_NAMES: '1' });
  const rig = await startRig({ mode: 'sim', offset, useTmux: true, noReload: true });
  clockGoesBackAtTheEnd(clock, offset, say);

  const ports = rigPorts(offset);
  const web = loopbackUrl(ports.web);
  const refusal = campaignProblem(campaignA, await (await fetch(web + '/api/qr/settings')).json());
  if (refusal) {
    await rig.stop();
    throw new Error(refusal);
  }
  const horizon = loopbackUrl(ports.sim);
  // The reliability checks' own helpers: real requests, the copy's database to count jobs, and claims from many addresses.
  const lib = await import('../../tests/reliability/lib.mjs');
  const rigNow = () => new Date(Date.now() + readOffset(clock.NOVAGIFT_CLOCK_FILE));
  const record = createRecord(join(ROOT, '.rig', 'six-people', id), { by, commit, rigTime: rigNow });
  forgetEarlierProfiles(dirname(record.dir));
  const waits = [];
  const waited = (why, ms) => {
    waits.push({ stage, for: why, seconds: Math.round(ms / 100) / 10 });
    say('waited ' + Math.round(ms / 1000) + ' s, ' + why);
  };
  let stage = '0';
  const pace = createPace({ waited });
  const server = new Horizon.Server(horizon, { allowHttp: true });
  const usdc = campaignA === 'usdc' ? await simulatedUsdc(horizon) : null;

  const people = Object.fromEntries(PEOPLE.map((name) => [name, { keys: Keypair.random(), email: name.toLowerCase() + '+' + id + '@inbox.test' }]));
  for (const name of ['Maya', 'Jules']) people[name].username = name.toLowerCase() + '_' + id;
  const helper = { keys: Keypair.random() };
  const browsers = by === 'browser' ? createBrowsers({ folder: join(record.dir, 'profiles'), web, people, onStudioRead: () => pace.noteStudioRead() }) : null;

  const world = {
    web, network: lib.PASSPHRASE, people, helper, run: id, pace, record, rigNow, browsers, waited,
    /** What a finding needs: the page as it was, what was waited for, and what the server had refused. Private, like the profiles. */
    async keepFinding(person, error) {
      const page = PEOPLE.includes(person) ? browsers.page(person) : null;
      const refused = browsers.refusals.slice(-20).map(({ at, person: who, answer }) => at + ' ' + who + ' ' + answer);
      writeFileSync(join(record.dir, 'failure.txt'), [new Date().toISOString() + ' ' + person, page?.url() ?? '', stripVTControlCharacters(error.stack ?? String(error)), 'Refused before it:', ...refused].join('\n') + '\n', { mode: 0o600 });
      await page?.screenshot({ path: join(record.dir, 'failure.png'), fullPage: true, timeout: 20_000 }).catch(() => {});
    },
    recipientsFile: ['Maya', 'Lee', 'Ari'].map((name) => ({ name, email: people[name].email, amount: '3' })),
    async creations(count) {
      const asked = Date.now();
      const answered = await takeCreationTurns(resolve(ROOT, '.rig', 'creation-turns-' + ports.web), count);
      const ms = Date.now() - asked;
      if (ms > 1500) waited('a turn to create: the server takes ten new projects and events a minute from one address', ms);
      return answered;
    },
    ledger: {
      balance: lib.balance,
      usdc: (account) => usdcHeld(server, account, usdc),
      submit: async (tx) => (await server.submitTransaction(tx)).hash,
      async pay(from, to, amount) {
        const tx = new TransactionBuilder(await server.loadAccount(from.publicKey()), { fee: '100', networkPassphrase: lib.PASSPHRASE })
          .addOperation(Operation.payment({ destination: to, asset: Asset.native(), amount })).setTimeout(60).build();
        tx.sign(from);
        return (await server.submitTransaction(tx)).hash;
      },
    },
    mail: {
      async waitForPass(to, since, limitMs = 60_000) {
        for (const deadline = Date.now() + limitMs; Date.now() < deadline; await pause(500)) {
          const found = (await lib.messagesTo(to)).filter((message) => Date.parse(message.receivedAt) >= since.getTime() && message.links?.some((link) => /\/claim-pass\/[0-9a-f]{64}/.test(link)));
          if (found.length > 1) throw new Error(found.length + ' emails with a link to collect came, and one was expected');
          if (found.length === 1) return lib.passTokenOf(found[0]);
        }
        return null;
      },
    },
    /** Forward only: every process of the rig then reads the later time. */
    async moveClock(targetMs) {
      const seconds = Math.ceil((targetMs - rigNow().getTime()) / 1000);
      if (seconds <= 0) return;
      const { code, lines } = runClock(['+' + seconds + 's'], clock);
      if (code !== 0) throw new Error("the rig's clock did not move: " + lines.join(' '));
      await pause(1000); // the processes read the file again at most every 250 ms
    },
    payoutsMade: () => lib.db().outbox.count({ where: { type: 'QR_PAYOUT', confirmedAt: { not: null } } }),
    payoutsBooked: () => lib.db().outbox.count({ where: { type: 'QR_PAYOUT' } }),
    /** A busy evening: one event of 260 gifts, each claimed from an address of its own and paid by the rig's one worker. */
    async busyEvening() {
      const ahead = rigNow().getTime() - Date.now();
      const host = await lib.newHost({ from: '127.76.0.1' });
      const event = await lib.makeEvent(host, { pool: EARLIER_PAYMENTS, startsInMs: ahead - 60_000, endsInMs: ahead + 4 * 3_600_000, name: 'Busy evening ' + id });
      for (let at = 0; at < event.codes.length; at += 20) {
        const claims = event.codes.slice(at, at + 20).map((code, i) => lib.claim(code, Keypair.random().publicKey(), { from: '127.77.' + Math.floor((at + i) / 250) + '.' + (((at + i) % 250) + 1) }));
        const refused = (await lib.race(claims)).filter(({ status }) => status !== 200);
        if (refused.length) throw new Error(refused.length + ' of the earlier guests were refused: ' + refused[0].status + ' ' + refused[0].body.error);
      }
      await lib.waitForPayouts([event.projectId], { timeoutMs: 300_000 });
    },
  };

  // The simulator's counter only grows. A reading each second gives the busiest minute; its own figure gives the hour.
  const counter = async () => (await fetch(horizon + '/__sim/requests')).json();
  const samples = [];
  const sampling = setInterval(() => counter().then((read) => samples.push({ at: Date.now(), read })).catch(() => {}), 1000);
  const busiest = (windowMs) => Object.fromEntries([...Object.keys(samples[0]?.read.bySender ?? {}), 'total'].map((name) => [name, rollingPeak(samples.map(({ at, read }) => ({ at, total: name === 'total' ? read.total.requests : read.bySender[name].requests })), windowMs)]));

  const stages = [];
  let failure = null;
  let finished = false;
  const save = () => writeFileSync(join(record.dir, 'stages.json'), JSON.stringify({ run: id, by, campaign_a: campaignA, only: only ?? null, commit, stages, waits, studio_reads_busiest_minute: pace.busiest(), ledger_requests_busiest_minute: busiest(60_000), ledger_requests_busiest_hour: busiest(3_600_000) }, null, 2) + '\n', { mode: 0o600 });
  const leave = (code) => {
    clearInterval(sampling);
    say('The rig is still up, as the run left it. Stop it with: RIG_PORT_OFFSET=' + offset + ' npm run rig:down');
    process.exit(code);
  };
  process.once('SIGINT', () => leave(130));
  process.once('SIGTERM', () => leave(143));

  say('run ' + id + ', build ' + commit.slice(0, 7) + ', ' + (browsers ? 'in six browsers' : 'by request') + ', campaign A paid with ' + (campaignA === 'xlm' ? 'plain XLM' : 'converted USDC') + (only ? ', stage ' + only + ' alone' : ''));
  say('the record: ' + relative(ROOT, record.dir));
  try {
    for (const name of PEOPLE.filter((one) => one !== 'Noor')) await lib.friendbot(people[name].keys.publicKey());
    await lib.friendbot(helper.keys.publicKey());
    if (usdc) await giveUsdc({ server, network: lib.PASSPHRASE, asset: usdc, from: helper.keys, to: people.Sam.keys, amount: '250' });
    const pricesBefore = await pricesAsked(horizon);
    record.cast({ people: Object.fromEntries(PEOPLE.map((name) => [name, { wallet: people[name].keys.publicKey(), email: people[name].email }])), helper: { wallet: helper.keys.publicKey() }, distribution: lib.settings.DISTRIBUTION_ACCOUNT ?? Keypair.fromSecret(lib.settings.DISTRIBUTION_SECRET).publicKey() });

    const byRequest = requestHands(world);
    const hands = browsers ? browserHands(world, byRequest) : byRequest;
    if (browsers) for (const name of PEOPLE) await browsers.start(name);
    const payoutsOpen = async () => {
      const failed = await lib.db().outbox.count({ where: { type: 'QR_PAYOUT', failedAt: { not: null }, confirmedAt: null } });
      if (failed) throw new Error(failed + ' payments have failed on this copy');
      return lib.db().outbox.count({ where: { type: 'QR_PAYOUT', confirmedAt: null, failedAt: null } });
    };
    const latestLedger = async () => (await (await fetch(horizon + '/')).json()).history_latest_ledger;

    for (const name of [...new Set(steps.map((one) => one.stage))]) {
      stage = name;
      const from = Date.now();
      const read = await counter();
      const closing = { stage };
      try {
        for (const step of steps.filter((one) => one.stage === stage)) {
          const act = await record.act(step, (note) => hands[step.does](step, note));
          say(act.stage + '  ' + act.action + ' (' + act.person + '): ' + act.outcome + ' in ' + act.seconds + ' s');
        }
      } catch (error) {
        failure = error;
      }
      const seconds = Math.round((Date.now() - from) / 1000);
      const settled = failure ? null : await record.mark(stage, { payoutsOpen, ledger: latestLedger }).catch((error) => void (failure = error));
      const money = moneyLines(await run('npm', ['run', 'ledger:check', '--', '--json'], { ...process.env }));
      Object.assign(closing, { seconds, mark: settled ?? null, money_check: money, price_requests_so_far: (await pricesAsked(horizon)) - pricesBefore, ledger_requests: countsBetween(read, await counter()), acts: record.table(stage) });
      stages.push(closing);
      save();
      say('stage ' + stage + ': ' + (failure ? 'STOPPED' : 'done') + ' in ' + seconds + ' s; the money check ' + money.result + ', credited to no project: ' + (money.uncredited ?? 'not said') + '; prices asked for since the start: ' + closing.price_requests_so_far + '; ledger requests ' + JSON.stringify(closing.ledger_requests));
      if (failure) throw failure;
      if (wait) {
        say('waiting for the observer: ' + relative(ROOT, join(record.dir, 'observer', stage + '.ok')));
        await record.observed(stage, { limitMs: OBSERVER_LIMIT_MS });
      }
    }
    finished = true;
  } catch (error) {
    save();
    say('STOPPED: ' + error.message);
  }
  await lib.closeDb();
  if (!finished) leave(1);
  clearInterval(sampling);
  save();
  await browsers?.remove();
  say('all stages done in ' + Math.round((Date.now() - began) / 1000) + ' s with the start of the rig; ' + waits.length + ' waits, ' + Math.round(waits.reduce((sum, { seconds }) => sum + seconds, 0)) + ' s');
  say('busiest minute: ' + pace.busiest() + ' Studio reads of the 100 the server allows one address; ledger requests ' + JSON.stringify(busiest(60_000)));
  await rig.stop();
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main().catch((error) => {
    console.error('[six-people] ' + error.message);
    process.exit(2);
  });
}
