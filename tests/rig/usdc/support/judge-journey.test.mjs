// node --import tsx --test tests/rig/usdc/support/judge-journey.test.mjs   (npm run test:usdc:support)
// The judge's journey without a browser and without a rig: the pictures it names, the numbers it expects of the ledger, the
// record it writes, and the copy it is played on. The journey itself is tests/rig/support/judge-journey.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { RIG_DIR, ROOT } from '../../../../scripts/rig/lib/config.mjs';
import { STEPS, TESTNET_RUN } from '../../../../scripts/rehearsal/lib/judge-plan.mjs';
import { HALTED, endJourney, endRun, halt, haltedWord, stopCommand } from '../../judge-testnet/halt.mjs';
import { STARTED, markStarted, notAllowed, notReady, owedProblem } from '../../judge-testnet/ready.mjs';
import { PICTURE_NAME, textProblems } from '../../support/capture-folder.mjs';
import { POOL_QUOTE_USDC, onTestnet, simulated } from '../../support/judge-variant.ts';
import { dropPageSnapshots } from '../../support/page-snapshots.mjs';
import { SENT, linesOnDisk, readLines } from '../../support/sent-lines.mjs';
import { judgeCopyProblem } from './judge-copy.mjs';
import { deliveredRow } from './screens.mjs';

const source = readFileSync(new URL('../../support/judge-journey.ts', import.meta.url), 'utf8');
const [clicks, onTheSwapPage] = source.split('async function swapBothWays(');

test('the pictures are numbered in the order they are taken, each number once, and their captions may be kept', () => {
  const shots = (part) => [...part.matchAll(/\bshot\((\w+), '([^']+)', '((?:[^'\\]|\\.)*)'/g)].map(([, page, name, caption]) => ({ page, name, caption }));
  const [taken, swapped] = [shots(clicks), shots(onTheSwapPage)];
  for (const { name, caption } of [...taken, ...swapped]) {
    assert.match(name, PICTURE_NAME);
    assert.deepEqual(textProblems(caption), [], name);
  }
  const numbers = (list) => list.map(({ name }) => Number(name.slice(0, 2)));
  assert.deepEqual(numbers(taken), [...numbers(taken)].sort((a, b) => a - b), 'in the order of the journey');
  assert.deepEqual(numbers(swapped), [3, 4, 5, 6], 'the four that only Testnet has');
  assert.deepEqual([...numbers(taken), ...numbers(swapped)].sort((a, b) => a - b), Array.from({ length: 31 }, (_, i) => i + 1));
  for (const page of ['page', 'phone', 'other']) assert.ok(taken.some((shot) => shot.page === page), `${page} is pictured`);
});

test('every test id and every sentence that the journey looks for is in the pages of this build', () => {
  const pages = readdirSync(join(ROOT, 'src'), { recursive: true }).map(String).filter((name) => /\.tsx?$/.test(name) && !/\.test\.|\.d\.ts$/.test(name));
  const read = (name) => readFileSync(join(ROOT, 'src', name), 'utf8');
  const app = pages.map(read).join('\n');
  const wizard = readFileSync(new URL('../../support/wizard.ts', import.meta.url), 'utf8').split('export async function fillEventWizard')[1];
  const ids = new Set([...(source + wizard).matchAll(/(?:getByTestId\('|usdcRow\(page, '|data-testid=")([a-z0-9-]+)/g)].map(([, id]) => id));
  assert.ok(ids.size > 50, `${ids.size} test ids`);
  const made = { 'funding-source-usdc': 'data-testid={`funding-source-${value.toLowerCase()}`}' }; // put together in the page
  const gone = [...ids].filter((id) => !(made[id] ? app.includes(made[id]) : new RegExp(`['"]${id}['"]`).test(app)));
  assert.deepEqual(gone, []);
  for (const [file, ...sentences] of [
    ['components/studio/FundingWallet.tsx', 'no USDC line for the USDC NovaGift accepts'],
    ['api/funding.api.ts', "'Not funded'", "'Funded'"],
    ['components/studio/ActivateEventButton.tsx', 'Event active: guests can claim'],
    ['components/studio/RefundPanel.tsx', 'Take back {formatXlm(amount)}', 'aria-label="Take back unspent funds?"', 'Refund of {formatXlm(latest.amountAtomic)}: ', "`confirmed${where ? ` on ${where}` : ''}`"],
    ['lib/ledgerName.ts', "simulated: 'the local simulation'", "testnet: 'Stellar'"],
    ['components/studio/depositWords.ts', "`Deposit of ${formatXlm(amountAtomic)} verified${where ? ` on ${where}` : ''}.`"],
    ['components/studio/UsdcConversionPanel.tsx', "Paid from USDC: you spent {formatAsset(payment.actualSourceAtomic, 'USDC')}", 'for {formatXlm(payment.destAtomic)}, and deposited {formatXlm(payment.deposit.amountAtomic)} for this event.', '<span>Conversion {', '<span>Deposit {'],
    ['components/studio/PayoutsList.tsx', "label: 'Confirmed'", "QR: 'Ticket'", "REFUND: 'Refund to you'", '{formatXlm(p.amountAtomic)} to <span'],
    ['lib/payoutDelivery.ts', "`delivered ${formatAsset(delivered.atomic, 'USDC')}`", "`${formatXlm(payout.amountAtomic)} delivered as ${formatAsset(delivered.atomic, 'USDC')}`"],
    ['components/guest/ReceiveAssetChooser.tsx', "about {formatAsset(choice.estimateAtomic, 'USDC')}, at least {formatAsset(choice.minReceiveAtomic, 'USDC')}"],
    ['components/guest/WalletAddressStep.tsx', "'Use my connected wallet'"],
    ['components/guest/PayoutReceipt.tsx', 'View on Stellar Expert'],
    ['components/swap/SwapPanel.tsx', 'Balance: {balanceText(', 'Guaranteed minimum {formatAsset(minimum, to.code)} (1% slippage allowed)', 'Swapped {formatAsset(result.amountIn, result.from.code)} for', '`at least ${', 'Your balances above now include this swap.'],
    ['components/layout/Sidebar.tsx', '<strong>Studio Projects</strong>'],
    ['config/nav.ts', 'label: "Swap"'],
  ]) {
    for (const sentence of sentences) assert.ok(read(file).includes(sentence), `${file}: ${sentence}`);
  }
  assert.match(source, /'no USDC line for the USDC NovaGift accepts'/);
  assert.match(source, /refundLine\('confirmed', .+, variant\.ledger\);/, 'and the refund is held to the ledger that this run is on');
  assert.match(source, /depositReceipt\(.+, variant\.ledger\);/, 'and so is the deposit');
});

test('the quote is held to the simulation\'s own rate, or to its pool when the direct route is hidden, and on Testnet to no price', () => {
  const [xlm, usdc, due] = [1_000_000n, 250_000n, 6n].map((whole) => whole * 10_000_000n);
  const [above, below] = [usdc * due * 10_000n, (xlm - due) * 9_970n];
  assert.equal(BigInt(Math.round(POOL_QUOTE_USDC * 1e7)), (above + below - 1n) / below);
  assert.ok(Math.abs(POOL_QUOTE_USDC - 6 * 0.25) > 0.0001, 'the two can be told apart at the four decimals that the journey looks at');
  assert.equal(simulated(async () => {}).quotedUsdc, undefined);
  assert.equal(simulated(async () => {}, POOL_QUOTE_USDC).quotedUsdc, POOL_QUOTE_USDC);
  assert.ok(!('quotedUsdc' in onTestnet));
  assert.match(source, /if \(usdcPerXlm !== null\) expect\(Number\(terms\.estimateUsdc\), .+\)\.toBeCloseTo\(variant\.quotedUsdc \?\? 6 \* usdcPerXlm, 4\);/);
});

test('both variants count exactly the transactions that the plan lists', () => {
  const byTheBrowsers = ({ transactions }) => transactions.organizer + transactions.guest;
  assert.equal(byTheBrowsers(simulated(async () => {})), STEPS.sim.length);
  assert.equal(byTheBrowsers(onTestnet), STEPS.testnet.length);
  assert.equal(byTheBrowsers(onTestnet) + onTestnet.transactions.novagift, TESTNET_RUN.transactions);
  assert.equal(onTestnet.grant, null, 'nothing on Testnet hands out USDC');
});

test('nothing in the journey reloads, reads an answer of the API or signs, except the one reload at its end and one after a failed faucet', () => {
  assert.equal(source.match(/\.reload\(/g).length, 2);
  const [, organizers] = /accountMade\('organizer', journey\.organizer, async \(\) => \{([^]*?)\n  \}\);/.exec(source);
  assert.match(organizers, /page\.reload\(\)/, 'one of them only when the faucet failed');
  assert.match(source, /if \(this\.plan\.faucetFailedOnce\(role\) && !loaded\) \{\n\s*loaded = true;/, 'and then once');
  assert.equal(source.match(/\.goto\(/g).length, 2, 'the address the start command prints; a ticket is opened with gotoClaim');
  // The second is a narrow window beside the journey, never on Testnet and never while a film is taken.
  const [, narrowly] = /\n  if \(variant\.grant && !process\.env\.RIG_CAPTURE_DIR\) \{\n([^]*?)\n  \}\n/.exec(source);
  assert.match(narrowly, /await narrow\.goto\(page\.url\(\)\);[^]*await narrow\.close\(\);/);
  assert.doesNotMatch(source, /Keypair|\.sign\(|submitTransaction|page\.request|\/api\//);
  assert.doesNotMatch(source, /console\.|links\[\d\]\}/, 'nothing is printed, and no link is written into a text');
});

test('every press that makes somebody pay asks the plan first, so a stopped run asks nobody for money, NovaGift included', () => {
  // The browsers' own transactions and, last, the two that NovaGift's server pays: no guard in front of a browser sees those.
  const paying = ['swap-add-trustline', 'usdc-convert', 'usdc-fund-event', 'receive-usdc-open-line', 'claim-confirm', 'refund-confirm'];
  const pressed = [...source.matchAll(/journey\.pay\((\w+)\.getByTestId\('([^']+)'\)/g)].map(([, , id]) => id);
  assert.deepEqual([...pressed].sort(), [...paying].sort());
  for (const id of paying) assert.doesNotMatch(source, new RegExp(`getByTestId\\('${id}'\\)\\.(click|press|dispatchEvent)`), id);
  const [, pay] = /async pay\(([^]*?)\n  \}/.exec(source);
  // The Swap page's one button, pressed at one place for both ways, after the page's own promise was compared with the run's number.
  assert.match(source, /const press = page\.getByTestId\('swap-submit'\);/);
  assert.equal(source.match(/journey\.pay\(press, /g).length, 1);
  assert.equal(source.match(/swap-submit/g).length, 1);
  assert.equal(source.match(/await swapOnce\(/g).length, 2);
  const [, once] = source.split('async function swapOnce(');
  assert.ok(once.indexOf('toStroops(needed)') > 0 && once.indexOf('toStroops(needed)') < once.indexOf('journey.pay(press'));
  assert.match(pay, /click\(\{ trial: true[^]*this\.plan\.goOn\(what\);\n\s*await button\.click\(/, 'the plan is asked right before the press, when the wait for the button is over');
});

test('a payout in the list says what arrived as USDC, and every amount the organizer reads there is compared with the ledger', () => {
  // Word for word as the page said it on 28 December, after its white space was made plain.
  assert.deepEqual(deliveredRow('confirmed', '3 XLM to GDB7…3TK5 · Ticket · delivered 0.75 USDC Confirmed 8148fd…0b7909'), { kind: 'Ticket', status: 'confirmed', amountXlm: '3', to: 'GDB7…3TK5', tx: '8148fd…0b7909', deliveredUsdc: '0.75' });
  assert.deepEqual(deliveredRow('confirmed', '3 XLM to GAZU…AJ5D · Refund to you Confirmed 37ab54…5b3fb1'), { kind: 'Refund to you', status: 'confirmed', amountXlm: '3', to: 'GAZU…AJ5D', tx: '37ab54…5b3fb1', deliveredUsdc: null });
  for (const other of ['delivered 0,75 USDC', 'paid in XLM instead of USDC', 'delivered 0.75 EURC']) assert.throws(() => deliveredRow('confirmed', `3 XLM to GDB7…3TK5 · Ticket · ${other} Confirmed 8148fd…0b7909`), /payout in the list/, other);
  // The notice of the deposit, the row as it comes, and both rows after the reload.
  assert.match(clicks, /exact\(deposited\.amountXlm\)[^\n]*\.toBe\(deposit\.got!\.amount\)/);
  assert.equal(clicks.match(/journey\.payoutSaid\(/g).length, 2);
  assert.match(clicks, /asItIs\('Ticket', gift\)/);
  assert.match(clicks, /asItIs\('Refund to you', back\)/);
});

test('a record in the form the journey writes may be kept: hashes and addresses are public, and a bare hash is named one', () => {
  const [organizer, guest1, novagift, usdcIssuer] = Array.from({ length: 4 }, () => Keypair.random().publicKey());
  const hash = '0123456789abcdef'.repeat(4);
  const at = '2026-12-28T22:57:20.283Z';
  const usdc = `USDC:${usdcIssuer}`;
  const outcome = {
    schema: 1, journey: 'One judge', ledger: simulated(async () => {}).mark, build: 'ba3f6706', startedAt: at, finishedAt: at, result: 'passed', problems: [],
    accounts: { organizer, guest1, novagift, usdcIssuer },
    whatThePagesSaid: [
      { step: 'B', who: 'organizer', what: "the event's memo", at, text: 'NG-ABCDEFGH23' },
      { step: 'B', who: 'organizer', what: 'the conversion: transaction', at, hash },
      { step: 'C', who: 'guest 1', what: 'the invitation in the inbox of this copy', at, text: 'to guest-1-mjq2x4ab@inbox.test, "Volunteer Night: your ticket"' },
      { step: 'B', who: 'organizer', what: 'the deposit', at, text: `Deposit of 6 XLM verified on the local simulation. Transaction ${hash} (no public explorer page)` },
    ],
    whatTheLedgerSays: {
      afterLedger: 12,
      transactions: [{ what: 'the conversion', hash, ledger: 13, at, account: organizer, operation: 'path_payment_strict_receive', to: organizer, gave: { amount: '1.5000000', asset: usdc }, got: { amount: '6.0000000', asset: 'XLM' }, memo: null, feeXlm: '0.0000100', explorer: `https://stellar.expert/explorer/testnet/tx/${hash}` }],
      beforeAndAfter: { organizer: { before: { xlm: '10000.0000000', usdc: '250.0000000' }, after: null } },
      balances: { 'organizer, at the start': { xlm: '10000.0000000', usdc: '250.0000000' } },
    },
    whatTheGuardLetThrough: { planned: ['convert'], sent: [{ step: 'convert', role: 'organizer', account: organizer, hash, at, does: 'converts USDC into exactly 6 XLM', mostUsdcAtomic: '15075000', feeBidStroops: '100', answers: [200] }], sentAgain: [], faucet: [{ role: 'organizer', account: organizer, asked: 1, answers: [true] }], faucetTurnedAway: [], given: { swapXlm: '100', swapBackUsdc: '5', leastUsdc: '18.5000000', leastXlmBack: '28.0000000', mostUsdc: '12' }, stopped: null },
  };
  assert.deepEqual(textProblems(JSON.stringify(outcome, null, 2)), []);
  outcome.whatThePagesSaid[1] = { text: hash };
  assert.equal(textProblems(JSON.stringify(outcome)).length, 1, 'under another name the same 64 letters could be a raw key');
});

test('the first walk of the README is played by the judge\'s command alone, before the journey, on the copy as it was started', () => {
  const runner = fileURLToPath(new URL('../run.mjs', import.meta.url));
  const code = readFileSync(runner, 'utf8');
  assert.match(code, /const played = name === JUDGE \? \[FIRST_WALK, name\] : \[name\];/);
  assert.match(code, /\)\) \|\| code;/, 'a walk that failed is not forgotten when the journey passes');
  // By itself it is no journey of the suite, whose copies are started with other switches. --claim: nothing would be started.
  const alone = spawnSync(process.execPath, [runner, '--claim', 'first-walk'], { encoding: 'utf8', env: { ...process.env, RIG_PORT_OFFSET: '2990', RIG_CAPTURE_DIR: '' } });
  assert.equal(alone.status, 2, alone.stderr);
  assert.match(alone.stderr, /no such spec: first-walk/);
  assert.ok(existsSync(new URL('../first-walk.spec.ts', import.meta.url)));
});

test('the runner starts the judge\'s copy with the start command alone, and keeps pictures of that journey only', () => {
  const runner = fileURLToPath(new URL('../run.mjs', import.meta.url));
  const code = readFileSync(runner, 'utf8');
  assert.match(code, /npm\(env, 'demo', '--', '--tmux', '--no-reload'\)/);
  assert.match(code, /if \(name === JUDGE\) for \(const one of \['RIG_STUDIO_USDC_FUNDING', 'RIG_DEV_WALLET_PROMPT', 'STUDIO_USDC_QUOTE_SECONDS'\]\) delete env\[one\];/);
  // --claim: nothing would be started even if the refusal were gone.
  const run = (folder, ...specs) => spawnSync(process.execPath, [runner, '--claim', ...specs], { encoding: 'utf8', env: { ...process.env, RIG_PORT_OFFSET: '2990', RIG_CAPTURE_DIR: folder } });
  const fresh = join(tmpdir(), 'ng-capture-never-made');
  for (const [folder, specs, says] of [
    [fresh, ['two-tabs'], /is for judge-journey alone/],
    [fresh, [], /is for judge-journey alone/],
    [join(fileURLToPath(new URL('../../../../docs', import.meta.url)), 'capture'), ['judge-journey'], /is inside the repository/],
  ]) {
    const { status, stderr } = run(folder, ...specs);
    assert.equal(status, 2);
    assert.match(stderr, says);
    assert.match(stderr, /Nothing was stopped, wiped or started/);
  }
});

test('the journey is played only on a copy that offers what npm run demo gives', async () => {
  const good = { settings: { network: 'simulated', studioUsdcFunding: true, usdcPayouts: true }, health: { role: 'sim-horizon', simulatedFriendbotUsdc: '250' }, prompt: 'false' };
  const problem = ({ settings, health, prompt } = {}) => {
    const answers = { 'http://127.0.0.1:1/api/qr/settings': settings === undefined ? good.settings : settings, 'http://127.0.0.1:2/health': health === undefined ? good.health : health };
    const read = async (url) => (answers[url] ? { ok: true, json: async () => answers[url] } : { ok: false });
    return judgeCopyProblem({ web: 'http://127.0.0.1:1', horizon: 'http://127.0.0.1:2', prompt: prompt ?? good.prompt, read });
  };
  assert.equal(await problem(), null);
  assert.equal(await problem({ prompt: 'not set' }), null);
  assert.match(await problem({ settings: null }), /does not answer/);
  assert.match(await problem({ settings: { ...good.settings, network: 'testnet' } }), /not the local simulation/);
  assert.match(await problem({ health: null }), /not the local simulation/);
  assert.match(await problem({ settings: { ...good.settings, studioUsdcFunding: false } }), /paying an event from USDC/);
  assert.match(await problem({ settings: { ...good.settings, usdcPayouts: false } }), /guests USDC/);
  assert.match(await problem({ health: { role: 'sim-horizon' } }), /no simulated 250 USDC/);
  assert.match(await problem({ prompt: 'true' }), /window is on/);
  assert.match(await problem({ prompt: 'no answer' }), /window is unknown/);
  assert.match(await judgeCopyProblem({ web: 'http://127.0.0.1:1', horizon: 'http://127.0.0.1:2', prompt: 'false', read: async () => { throw new Error('refused'); } }), /does not answer/);
});

test('on Stellar Testnet the journey starts only when it was asked for by name, once, and never beside the live session', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-judge-'));
  try {
    const started = join(dir, 'made', 'started.json');
    const session = join(dir, 'live-session.json');
    const sent = join(dir, 'sent.jsonl');
    const halted = join(dir, 'halted.json');
    const asked = { env: { RIG_JUDGE_TESTNET: '1', RIG_CAPTURE_DIR: join(dir, 'run') }, started, session, sent, halted };
    for (const env of [{}, { RIG_JUDGE_TESTNET: '' }, { RIG_JUDGE_TESTNET: 'true' }, { RIG_JUDGE_TESTNET: '0' }]) {
      assert.match(notAllowed({ ...asked, env }), /only with RIG_JUDGE_TESTNET=1/);
    }
    assert.equal(notAllowed(asked), null);
    for (const value of ['1', '0', '']) assert.match(notAllowed({ ...asked, env: { ...asked.env, RIG_JUDGE_FAUCET_FAILS: value } }), /RIG_JUDGE_FAUCET_FAILS makes a faucet look broken/);
    writeFileSync(session, '{}');
    assert.match(notAllowed(asked), /live session is open/);
    rmSync(session);
    writeFileSync(sent, '');
    assert.match(notAllowed(asked), /says what an earlier run sent, and nothing is written over it/);
    rmSync(sent);
    writeFileSync(halted, '{}');
    assert.match(notAllowed(asked), /says that this copy was stopped, and which payments it still owes\. Decide about those first/);
    rmSync(halted);
    markStarted(started);
    assert.match(notAllowed(asked), /was started from this folder at 20\d\d-.*, and it is one run/);
    assert.throws(() => markStarted(started), /EEXIST/, 'of two starts at the same moment one is refused');
    writeFileSync(started, 'not JSON');
    assert.match(notAllowed(asked), /was started from this folder before/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('on Stellar Testnet it starts only with a new folder for its evidence, and on this folder\'s own copy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-judge-evidence-'));
  try {
    const says = (change) => notAllowed({ env: { RIG_JUDGE_TESTNET: '1', RIG_CAPTURE_DIR: join(dir, 'run'), ...change }, started: join(dir, 'started.json'), session: join(dir, 'live-session.json'), sent: join(dir, 'sent.jsonl'), halted: join(dir, 'halted.json') });
    assert.equal(says(), null);
    for (const none of [undefined, '']) assert.match(says({ RIG_CAPTURE_DIR: none }), /RIG_CAPTURE_DIR has to name a new folder/);
    assert.match(says({ RIG_CAPTURE_DIR: join(ROOT, 'docs', 'run') }), /RIG_CAPTURE_DIR is inside the repository/);
    assert.match(says({ RIG_CAPTURE_DIR: join(RIG_DIR, 'run') }), /RIG_CAPTURE_DIR is inside \.rig/);
    mkdirSync(join(dir, 'used'), { mode: 0o700 });
    writeFileSync(join(dir, 'used', 'index.json'), '{}');
    assert.match(says({ RIG_CAPTURE_DIR: join(dir, 'used') }), /RIG_CAPTURE_DIR is not empty/);
    for (const name of ['RIG_WEB_URL', 'RIG_MAIL_URL', 'RIG_HORIZON_URL']) assert.match(says({ [name]: 'http://127.0.0.1:1' }), new RegExp(`^${name} is set`));
    assert.equal(existsSync(join(dir, 'run')), false, 'asking makes nothing');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // However the spec is started, it asks this before it does anything else.
  const spec = readFileSync(new URL('../../judge-testnet/judge-journey.spec.ts', import.meta.url), 'utf8');
  assert.match(spec, /async \(\{ browser, ownSnapshots \}\) => \{\n\s*ownSnapshots\.add\(test\.info\(\)\.outputDir\);\n\s*const refused = notAllowed\(\);\n\s*if \(refused\) throw/);
  // Then the copy, then the read-only look, then what the copy owes and holds; only then the note that it was started,
  // and only then a browser. Whatever refuses before the note has cost nothing. That what the copy still owes, and what moved its
  // payout account since the look, refuse the start is tested where they are made (owedProblem below, movedProblem in step0.test).
  const order = ['notAllowed()', "RIG_JUDGE_RUNNER !== '1'", 'await notReady(rig)', 'step0Problem({ distribution: distributionOf(rig) })', 'if (unseen) throw', 'step0Numbers()', '(await owedProblem()) ?? movedProblem(look, ', 'if (against) throw', 'markStarted()', 'await judgeJourney(browser, rig, onTestnet, look)'].map((step) => spec.indexOf(step));
  assert.ok(order.every((place) => place > 0), String(order));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  const runner = readFileSync(new URL('../../judge-testnet/run.mjs', import.meta.url), 'utf8');
  assert.match(runner, /const refused = notAllowed\(\) \?\? unseen\(\);/, 'and the runner says the same before a browser is opened');
  // Without a look at this very account the journey itself does not begin.
  const [without, begins] = ["if (rig.mode === 'testnet' && look?.distribution.account !== novagift) throw", 'guardByPlan(plan);'].map((part) => source.indexOf(part));
  assert.ok(without > 0 && begins > without);
});

test('the note of the one start lies where no run empties it, for its owner alone, and the refusal names the place', () => {
  assert.equal(relative(RIG_DIR, STARTED), 'judge-testnet-started.json', 'beside the live session, which is as final');
  const dir = mkdtempSync(join(tmpdir(), 'ng-judge-note-'));
  try {
    const started = join(dir, 'made', 'started.json');
    markStarted(started);
    assert.deepEqual([statSync(started).mode & 0o777, statSync(join(dir, 'made')).mode & 0o777], [0o600, 0o700], 'npm run doctor refuses a .rig that others can read');
    assert.match(notAllowed({ env: { RIG_JUDGE_TESTNET: '1' }, started, session: join(dir, 'none') }), new RegExp(`remove ${relative(ROOT, started).replaceAll('.', '\\.')} first`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the page snapshots that Playwright writes are removed at every depth, and nothing else, and no link is followed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-snapshots-'));
  try {
    const own = join(dir, 'own');
    for (const folder of ['', 'a', 'a/b']) {
      mkdirSync(join(own, folder), { recursive: true });
      for (const file of ['error-context.md', 'outcome.json']) writeFileSync(join(own, folder, file), 'x');
    }
    mkdirSync(join(dir, 'other'));
    writeFileSync(join(dir, 'other', 'error-context.md'), 'x');
    symlinkSync(join(dir, 'other'), join(own, 'link'));
    assert.equal(dropPageSnapshots(own), 3);
    assert.deepEqual(readdirSync(own, { recursive: true }).filter((name) => name.endsWith('.json')).length, 3);
    assert.ok(existsSync(join(dir, 'other', 'error-context.md')));
    assert.equal(dropPageSnapshots(join(dir, 'never made')), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const user of ['../run.mjs', '../../judge-testnet/run.mjs', '../../judge-testnet/judge-journey.spec.ts']) {
    const code = readFileSync(new URL(user, import.meta.url), 'utf8');
    assert.match(code, /import \{ dropPageSnapshots \} from '[./]+support\/page-snapshots\.mjs'/, user);
    assert.doesNotMatch(code.replace(/^\s*(\/\/|\*).*$/gm, ''), /'error-context\.md'/, `${user} has no walk of its own`);
  }
});

test('both runners name the build in the record, and take the raw films of a journey they were told to stop away with them', () => {
  for (const [user, films] of [['../run.mjs', /const dropFilms = \(\) => \(process\.env\.RIG_CAPTURE_DIR \? dropUnfinished\(process\.env\.RIG_CAPTURE_DIR\) : 0\);/], ['../../judge-testnet/run.mjs', /const dropFilms = \(\) => dropUnfinished\(folder\);/]]) {
    const code = readFileSync(new URL(user, import.meta.url), 'utf8');
    assert.match(code, films, user);
    const [, onSignal] = /process\.once\(signal, \(\) => \{([^]*?)\n  \}\);/.exec(code);
    assert.match(onSignal, /dropFilms\(\)[^]*process\.exit\(130\)/, user);
    assert.ok(code.indexOf('dropFilms()', code.indexOf('await runJourney(')) > 0, `${user}: also when the journey's own process was killed`);
    assert.match(code, /process\.env\.USDC_BUILD \?\? \(spawnSync\('git', \['rev-parse', '--short', 'HEAD'\], \{ cwd: ROOT, encoding: 'utf8' \}\)\.stdout\.trim\(\) \|\| 'unknown'\)/, user);
    assert.match(code, /USDC_BUILD: build/, user);
  }
});

test('on Stellar Testnet it is played only on this machine\'s own copy, which offers USDC both ways and forwards no mail', async () => {
  const rig = { mode: 'testnet', horizon: 'https://horizon-testnet.stellar.org', web: 'http://127.0.0.1:1', mailSink: 'http://127.0.0.1:2' };
  const settings = { network: 'testnet', studioUsdcFunding: true, usdcPayouts: true };
  const inbox = { role: 'mail-sink', relay: { enabled: false } };
  const problem = (change = {}) => {
    const answers = { 'http://127.0.0.1:1/api/qr/settings': 'settings' in change ? change.settings : settings, 'http://127.0.0.1:2/health': 'inbox' in change ? change.inbox : inbox };
    return notReady({ ...rig, ...change.rig }, async (url) => ({ ok: Boolean(answers[url]), json: async () => answers[url] }));
  };
  assert.equal(await problem(), null);
  assert.match(await problem({ rig: { mode: 'sim' } }), /not a Testnet copy/);
  assert.match(await problem({ rig: { horizon: 'https://horizon.stellar.org' } }), /not a Testnet copy/);
  assert.match(await problem({ rig: { web: 'https://gift.example' } }), /open to other machines/);
  assert.match(await problem({ settings: null }), /no copy answers/);
  assert.match(await problem({ settings: { ...settings, network: 'simulated' } }), /not on Stellar Testnet/);
  assert.match(await problem({ settings: { ...settings, studioUsdcFunding: false } }), /paying an event from USDC/);
  assert.match(await problem({ settings: { ...settings, usdcPayouts: false } }), /guests USDC/);
  assert.match(await problem({ inbox: null }), /inbox does not answer/);
  assert.match(await problem({ inbox: { role: 'mail-sink', relay: { enabled: true } } }), /forwards mail/);
});

test('without the setting neither the Testnet runner nor a bare run of the browser tests gets as far as a browser', () => {
  const runner = fileURLToPath(new URL('../../judge-testnet/run.mjs', import.meta.url));
  const { RIG_JUDGE_TESTNET: _asked, RIG_CAPTURE_DIR: _folder, ...env } = process.env;
  const before = existsSync(STARTED);
  const { status, stderr } = spawnSync(process.execPath, [runner], { encoding: 'utf8', env });
  assert.equal(status, 2);
  assert.match(stderr, /not started: .*RIG_JUDGE_TESTNET=1.*Nothing was sent/);
  assert.equal(existsSync(STARTED), before, 'and nothing says that it was started');
  // --list opens no browser: it only says which tests a run would have.
  const list = (more) => spawnSync(process.execPath, [join(ROOT, 'node_modules/@playwright/test/cli.js'), 'test', '--config', 'playwright.rig.config.ts', '--list', '--reporter', 'list'], { cwd: ROOT, encoding: 'utf8', env: { ...env, ...more } }).stdout;
  assert.match(list({}), /volunteer-night\.spec\.ts/);
  assert.doesNotMatch(list({}), /judge/);
  assert.doesNotMatch(list({ RIG_OPTC_SPECS: '1' }), /judge-testnet/, 'the runner of the USDC journeys does not see it either');
  assert.match(list({ RIG_JUDGE_TESTNET: '1' }), /judge-testnet\/judge-journey\.spec\.ts/);
});

test('what may leave is on the disk first: a new file for its owner alone, whole lines, and never another run\'s', () => {
  assert.equal(relative(RIG_DIR, SENT), 'judge-testnet-sent.jsonl', 'beside the note that the journey was started');
  const dir = mkdtempSync(join(tmpdir(), 'ng-judge-sent-'));
  try {
    const path = join(dir, 'made', 'sent.jsonl');
    const note = linesOnDisk(path);
    assert.deepEqual([statSync(path).mode & 0o777, statSync(join(dir, 'made')).mode & 0o777], [0o600, 0o700]);
    note({ what: 'send', step: 'line', hash: 'ab'.repeat(32), at: '2026-12-28T22:57:20.283Z' });
    note({ what: 'answered', status: 200, at: '2026-12-28T22:57:21.283Z' });
    assert.deepEqual(readLines(path).map(({ what }) => what), ['send', 'answered']);
    assert.throws(() => linesOnDisk(path), /EEXIST/);
    // A kill in the middle of a line: what it was about had not left.
    writeFileSync(path, '{"what":"sen', { flag: 'a' });
    assert.equal(readLines(path).length, 2);
    rmSync(join(dir, 'made'), { recursive: true });
    assert.throws(() => note({ what: 'send' }), /ENOENT/, 'and what cannot be written down is said: the plan then lets nothing leave');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the halt: nothing more leaves a browser, the copy is stopped, and what it still owes is said and written down', async () => {
  assert.equal(relative(RIG_DIR, HALTED), 'judge-testnet-halted.json');
  const dir = mkdtempSync(join(tmpdir(), 'ng-judge-halt-'));
  try {
    const path = join(dir, 'made', 'halted.json');
    const to = Keypair.random().publicKey();
    const refund = { what: 'refund', amount: '3', asset: 'XLM', to, hash: null, state: 'not signed' };
    const run = async (over = {}) => {
      rmSync(path, { force: true });
      const [did, said] = [[], []];
      const stopped = await halt('the journey did not pass', {
        offset: 0, path, now: () => new Date(0), print: (line) => said.push(line),
        stop: async (mode, offset) => { did.push(['stop', mode, offset, haltedWord(path)]); return true; },
        read: async (mode) => { did.push(['read', mode]); return []; },
        ...over,
      });
      return { did, stopped, said: said.join('\n'), kept: JSON.parse(readFileSync(path, 'utf8')) };
    };
    const quiet = await run();
    // The word for the browsers is there before the copy is stopped, and the worker is stopped before the database is read.
    assert.deepEqual([quiet.did, quiet.stopped], [[['stop', 'testnet', 0, 'the runner was told to stop'], ['read', 'testnet']], true]);
    assert.match(quiet.said, /its worker pays nothing more[^]*holds no payment that is still to be made/);
    assert.deepEqual(quiet.kept, { schema: 1, at: '1970-01-01T00:00:00.000Z', why: 'the journey did not pass', stopped: true, owed: [] });
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const owing = await run({ read: async () => [refund] });
    assert.match(owing.said, /still holds 1 payment\(s\)\. They are made when the copy is started again, so do not start it/);
    assert.ok(owing.said.includes(`refund of 3 XLM to ${to}: not signed`));
    assert.deepEqual(owing.kept.owed, [refund]);
    // The command names the copy: at an offset the plain one would stop another copy, and this one would go on paying.
    for (const [offset, command] of [[0, /folder: npm run rig:down -- --mode testnet$/m], [8600, /folder: RIG_PORT_OFFSET=8600 npm run rig:down -- --mode testnet$/m]]) {
      for (const stop of [async () => false, async () => { throw new Error('no such file'); }]) {
        const loud = await run({ stop, offset });
        assert.deepEqual([loud.stopped, loud.kept.stopped], [false, false]);
        assert.match(loud.said, /COULD NOT BE STOPPED, AND ITS WORKER MAY STILL PAY/);
        assert.match(loud.said, command);
      }
    }
    assert.equal(stopCommand('sim', 3000), 'RIG_PORT_OFFSET=3000 npm run rig:down -- --mode sim');
    const blind = await run({ read: async () => { throw new Error('postgresql://user:password@127.0.0.1'); } });
    assert.match(blind.said, /is NOT known/);
    assert.doesNotMatch(blind.said + JSON.stringify(blind.kept), /password/);
    assert.equal(blind.kept.owed, null);
    assert.equal(haltedWord(join(dir, 'none.json')), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the process with the browsers is ended as by Ctrl+C, and for certain when that does not help', async () => {
  const started = async (script) => {
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise((done) => child.stdout.once('data', done));
    return child;
  };
  const willing = await started("process.on('SIGINT', () => process.exit(7)); console.log('ready'); setInterval(() => {}, 1000);");
  await endJourney(willing, { waitMs: 5_000 });
  assert.deepEqual([willing.exitCode, willing.signalCode], [7, null]);
  const deaf = await started("process.on('SIGINT', () => {}); console.log('ready'); setInterval(() => {}, 1000);");
  await endJourney(deaf, { waitMs: 200 });
  assert.deepEqual([deaf.exitCode, deaf.signalCode], [null, 'SIGKILL']);
  await endJourney(deaf); // over already
  await endJourney(null); // never begun
  // Told to stop: the copy and the browsers at once, when the journey had begun; also when it began in that very moment.
  const told = async (...begun) => {
    const did = [];
    let ends = null;
    const over = endRun({ why: 'x', begun: () => begun.shift(), stop: async (why) => { did.push(`stop ${why}`); }, end: () => { did.push('browsers'); return new Promise((done) => { ends = done; }); } });
    const atOnce = [...did];
    ends();
    await over;
    return [atOnce, did];
  };
  assert.deepEqual(await told(true, true), [['stop x', 'browsers'], ['stop x', 'browsers']]);
  assert.deepEqual(await told(false, true), [['browsers'], ['browsers', 'stop x']], 'the note was written as the signal came');
  assert.deepEqual(await told(false, false), [['browsers'], ['browsers']], 'nothing had begun: the copy stays');
  // The drill of both on a running copy is a rehearsal, not a unit test.
  const code = readFileSync(new URL('../../judge-testnet/run.mjs', import.meta.url), 'utf8');
  assert.match(code, /if \(code !== 0 && existsSync\(STARTED\)\) await halt\('the journey did not pass'\);/);
  assert.match(code, /endRun\(\{ why: [^]*begun: \(\) => existsSync\(STARTED\), end: \(\) => endJourney\(journey\) \}\)/);
});

test('what an earlier event left unpaid keeps the journey from starting, and so does a database that does not say', async () => {
  assert.equal(await owedProblem(async () => []), null);
  assert.match(await owedProblem(async () => [{ what: 'gift' }, { what: 'refund' }]), /still holds 2 payment\(s\) of an earlier event, which would be paid on top of this journey/);
  const silent = await owedProblem(async () => { throw new Error('postgresql://user:password@127.0.0.1'); });
  assert.match(silent, /did not say whether it still holds payments/);
  assert.doesNotMatch(silent, /password/);
});

test('the browsers of the Testnet journey know five names, this machine\'s two and the three of the run, and ask no proxy; every other run is as before', () => {
  const args = (env) => {
    const { RIG_JUDGE_TESTNET: _asked, ...rest } = process.env;
    const { stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', "const { default: config } = await import('./playwright.rig.config.ts'); console.log(JSON.stringify((config.default ?? config).use.launchOptions.args));"], { cwd: ROOT, encoding: 'utf8', env: { ...rest, ...env } });
    assert.ok(stdout, stderr);
    return JSON.parse(stdout);
  };
  assert.deepEqual(args({}), ['--enable-unsafe-swiftshader']);
  assert.deepEqual(args({ RIG_JUDGE_TESTNET: '1' }), [
    '--enable-unsafe-swiftshader',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE horizon-testnet.stellar.org, EXCLUDE friendbot.stellar.org, EXCLUDE soroban-testnet.stellar.org',
    '--no-proxy-server',
  ]);
});
