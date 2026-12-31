#!/usr/bin/env node
// Works out every figure of docs/evidence/volume-2026-12-30.md anew from runs.json, one line for each guest and run, and
// compares it with the page. It asks no network and needs nothing installed.
//
//   node docs/evidence/crowd-2026-12-30/check.mjs        (from anywhere in the repository)
//
// Before that it checks the record itself: every guest either paid once or refused, no transaction twice, and the money
// of the events equal to the gifts of the guests who were paid and what went back to the hosts. In the run of 1,000,
// which was ended by hand, a guest may also have a saved spot, and what is still held is counted too.
// Exit 1 when anything is missing or differs, and it says what.
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PAGE = fileURLToPath(new URL('../volume-2026-12-30.md', import.meta.url));
export const RECORD = fileURLToPath(new URL('runs.json', import.meta.url));

const count = (list, test) => list.filter(test).length;
const most = (list) => Math.max(...list);
const sum = (list) => list.reduce((all, one) => all + one, 0);
const middle = (list) => {
  const sorted = [...list].sort((a, b) => a - b), half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};
const thousands = (number) => String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export function time(ms) {
  if (ms < 1000) return `${(ms / 1000).toFixed(2)} s`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}
const xlm = (stroops) => `${thousands(stroops / 10_000_000n)}.${String(stroops % 10_000_000n).padStart(7, '0')}`;
const moment = (iso) => {
  const at = new Date(iso), day = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(at);
  return `${day}, ${iso.slice(11, 16)} UTC`;
};

/** The figures of one run, and what is wrong with its record. */
export function figuresOf(run) {
  const wrong = [], must = (right, what) => right || wrong.push(`the record of the run ${run.name}: ${what}`);
  const guests = run.eachGuest.map((row) => Object.fromEntries(run.columns.map((name, at) => [name, row[at]])));
  const paid = guests.filter(({ outcome }) => outcome === 'paid'), refused = guests.filter(({ outcome }) => outcome.startsWith('refused ('));
  const why = (reason) => refused.filter(({ outcome }) => outcome === `refused (${reason})`);
  const over = why('project_inactive'), spot = why('pass_expired'), noLine = why('usdc_trustline_required');
  must(guests.length === run.guests && new Set(guests.map(({ guest }) => guest)).size === run.guests, 'not every guest once');
  const saved = run.endedByHand ? guests.filter(({ outcome }) => outcome === 'saved a spot') : []; // their gift is held for them
  must(paid.length + refused.length + saved.length === run.guests, 'a guest neither paid nor refused');
  must(over.length + spot.length + noLine.length === refused.length, 'a refusal for another reason');
  must(paid.every((one) => /^[0-9a-f]{16}$/.test(one.transaction) && ['XLM', 'USDC'].includes(one.paidIn) && (one.pressedMs !== null || (run.endedByHand && one.shownMs === null)) && one.pressedMs <= one.reservedMs && one.reservedMs <= one.paidMs), 'a paid guest without a transaction or a time');
  must([...refused, ...saved].every(({ transaction, paidMs, reservedMs }) => transaction === null && paidMs === null && reservedMs === null), 'a refused guest with a payment');
  must(new Set(paid.map(({ transaction }) => transaction)).size === paid.length, 'one transaction for two guests');
  const giftsOf = (list) => list.reduce((all, { event }) => all + BigInt(run.giftStroopsByEvent[event - 1]), 0n), gifts = giftsOf(paid);
  const [funded, toGuests, back, held] = ['fundedStroops', 'paidStroops', 'refundedStroops', 'stillHeldStroops'].map((name) => BigInt(run[name]));
  must(gifts === toGuests, 'the gifts of the paid guests are not what was paid');
  must(run.refundsStroops.reduce((all, one) => all + BigInt(one), 0n) === back, 'the refunds are not what went back');
  must(funded === toGuests + back + held && (run.endedByHand || held === 0n), 'the money of the events does not add up');
  must(giftsOf(saved) === BigInt(run.forSavedSpotsStroops ?? 0) && giftsOf(saved) <= held, 'the money held for saved spots is not their gifts');
  const shown = paid.filter(({ shownMs }) => shownMs !== null);
  must(run.endedByHand || shown.length === paid.length, 'a page that never showed its payment');
  must(guests.every((one) => (one.toldToWait > 0) === (one.waitedMs > 0) && one.heldAtTheDoorMs <= one.waitedMs), 'a wait without a word, or a word without a wait');
  const yes = shown.map((one) => one.reservedMs - one.pressedMs), slow = shown.filter((one) => one.reservedMs - one.pressedMs > 1000);
  const line = paid.map((one) => one.paidMs - one.reservedMs), page = shown.map((one) => Math.max(0, one.shownMs - one.paidMs));
  const told = guests.filter(({ toldToWait }) => toldToWait > 0), door = guests.filter(({ heldAtTheDoorMs }) => heldAtTheDoorMs > 0);
  return {
    run, guests, paid, refused, over, spot, noLine, told, door, slow, saved, shown, held, wrong,
    inTime: over.filter(({ late, meantToPressMs }) => !late && meantToPressMs <= run.eventEndedAfterMs),
    xlm: count(paid, ({ paidIn }) => paidIn === 'XLM'), usdc: count(paid, ({ paidIn }) => paidIn === 'USDC'),
    yes: [middle(yes), most(yes)], line: [middle(line), most(line)], page: [middle(page), most(page)], lastPaid: most(paid.map(({ paidMs }) => paidMs)),
    funded, toGuests, back,
  };
}

const nobody = (number, text) => (number ? text : 'nobody');
const pair = ([usual, longest]) => `${time(usual)} / ${time(longest)}`;

/** The rows of a table, one column for each run. */
function rowsOf(runs) {
  const row = (name, cell) => `| ${[name, ...runs.map(cell)].join(' | ')} |`;
  return [
    row('The app, by its revision', (f) => `\`${f.run.appCommit}\``),
    row('Doors opened', (f) => moment(f.run.startedUtc)),
    row('**Paid once each**', (f) => `${f.paid.length} (${f.xlm} in XLM, ${f.usdc} in USDC)`),
    row('**Told to wait by a limit**', (f) => nobody(f.told.length, `${f.told.length} guests, ${thousands(sum(f.told.map(({ toldToWait }) => toldToWait)))} times`)),
    row('Held up while opening the ticket', (f) => nobody(f.door.length, `${f.door.length} guests, the longest ${time(most(f.door.map(({ heldAtTheDoorMs }) => heldAtTheDoorMs)))}`)),
    row('**In time, and still without a gift because the event was over**', (f) => String(f.inTime.length)),
    row('Reserved within 30 seconds after the doors opened', (f) => `${count(f.paid, ({ reservedMs }) => reservedMs <= 30_000)} of ${f.paid.length}`),
    row('Pressed to reserved', (f) => pair(f.yes)),
    row('Reserved to paid', (f) => pair(f.line)),
    row('Paid to visible on the page', (f) => pair(f.page)),
    row('Doors opened to the last payment', (f) => time(f.lastPaid)),
    row('Refused: event over / wallet cannot hold USDC / saved spot released or run out', (f) => `${f.over.length} / ${f.noLine.length} / ${f.spot.length}`),
    row('XLM paid in = to guests + back to hosts', (f) => `${xlm(f.funded)} = ${xlm(f.toGuests)} + ${xlm(f.back)}`),
    row('Money check, points passed', (f) => `${f.run.moneyCheck.passed} of ${f.run.moneyCheck.passed + f.run.moneyCheck.other}, difference ${f.run.moneyCheck.differenceStroops}`),
  ];
}

/** The larger crowd, once, ended by hand: a table of its own, and what the page says about it. */
function largerFacts(f, { run }, wrong) {
  for (const name of ['networkAddresses', 'seed', 'ledgerDelayMs', 'generalLimitPerMinute', 'browserPages']) if (f.run[name] !== run[name]) wrong.push(`the larger crowd had another ${name}`);
  if (!f.run.endedByHand || f.told.length) wrong.push('the larger crowd ended by itself, or somebody was told to wait');
  const guests = thousands(f.run.guests), hidden = f.guests.filter(({ usdcHidden }) => usdcHidden), took = count(hidden, ({ paidIn }) => paidIn === 'XLM'), halfHour = 30 * 60_000;
  const long = f.paid.filter((one) => one.paidMs - one.reservedMs > halfHour), unseen = f.paid.filter(({ shownMs }) => shownMs === null);
  if (hidden.some((one) => one.paidIn !== 'XLM' && one.outcome !== 'refused (project_inactive)')) wrong.push('a guest who was offered only XLM ended in another way');
  if (unseen.some((one) => !long.includes(one))) wrong.push('a page that had not stopped looking did not show its payment');
  const row = (name, text) => `| ${name} | ${text} |`;
  const same = rowsOf([f]).filter((line) => !/^\| (Held up|\*\*In time|XLM paid in|Pressed to|Paid to visible)/.test(line));
  return [
    `| | ${guests} guests |`, ...same,
    row('Waited longer than 30 minutes for the payment', `${long.length} of ${f.paid.length}`),
    row(`Pressed to reserved (${f.shown.length} guests)`, pair(f.yes)),
    row(`Paid to visible on the page (${f.shown.length} guests)`, pair(f.page)),
    row('Wanted USDC, could hold it, and was offered only XLM', `${hidden.length} guests`),
    row('Saved a spot and had not come for the gift', `${f.saved.length} guests`),
    row('XLM paid in = to guests + back to a host + still held', `${xlm(f.funded)} = ${xlm(f.toGuests)} + ${xlm(f.back)} + ${xlm(f.held)}`),
    `Later that night ${guests} guests came`,
    `Nobody was told to wait, and the last of ${f.paid.length} guests was paid after ${Math.round(f.lastPaid / 60_000)} minutes.`,
    'A ticket page looks for its payment for 30 minutes, then',
    `the ${f.saved.length} saved spots did not run out`,
    `${hidden.length} guests who wanted USDC and could hold it were offered only XLM: ${took} took it, and for ${hidden.length - took} the event was over.`,
  ];
}

/** Everything the page has to say, word for word: the rows of its tables and the sentences with a figure in them. */
export function factsOf(record) {
  const [before, after] = ['before', 'after'].map((name) => figuresOf(record.runs.find((run) => run.name === name)));
  const both = [before, after], { run } = after, wrong = both.flatMap((one) => one.wrong);
  for (const [name, text] of [['guests', 'guests'], ['networkAddresses', 'addresses'], ['seed', 'plan'], ['ledgerDelayMs', 'ledger'], ['generalLimitPerMinute', 'limit'], ['browserPages', 'pages in a browser']])
    if (before.run[name] !== run[name]) wrong.push(`the two runs differ in their ${text}`);
  before.guests.forEach((one, at) => ['guest', 'kind', 'event', 'late', 'meantToPressMs'].every((name) => one[name] === after.guests[at]?.[name]) || wrong.push(`guest ${one.guest} had another plan in the second run`));
  const lost = count(after.slow, ({ kind }) => kind === 'lost-answer'), changed = count(after.slow, ({ kind }) => kind === 'no-line');
  if (lost + changed !== after.slow.length) wrong.push('somebody else waited more than a second for the yes');
  const [one] = after.inTime;
  if (after.inTime.length !== 1 || one.kind !== 'spot-release') wrong.push('the guests in time who got nothing are not the one of the page');
  if (after.over.some((guest) => guest !== one && !guest.late) || after.spot.some(({ kind }) => kind !== 'spot-expire') || after.noLine.some(({ kind }) => kind !== 'no-line')) wrong.push('a guest without a gift for another reason than the page says');
  if (before.inTime.some(({ toldToWait }) => !toldToWait)) wrong.push('a guest of the first run was in time and not held up by a limit');
  if (after.paid.some(({ reservedMs }) => reservedMs > 30_000)) wrong.push('a yes of the second run came after half a minute');
  if (after.told.length) wrong.push('somebody was told to wait in the second run');
  const larger = record.runs.find((one) => one.name === 'larger'), crowd = larger && figuresOf(larger);
  if (crowd) wrong.push(...crowd.wrong);
  const minutes = Math.round(after.lastPaid / 60_000), planned = after.over.length - after.inTime.length;
  return {
    wrong,
    facts: [
      '| | Before | After |',
      ...rowsOf(both),
      `# ${run.guests} guests behind one address, before and after a change, 30 December 2026`,
      `On 29 December ${before.inTime.length} of ${run.guests} simulated guests had come in time and still got no gift`,
      `This time nobody was told to wait, and the last of ${after.paid.length} guests was paid after ${minutes} minutes.`,
      `the same ${run.guests} guests (seed ${run.seed}) at ${run.giftStroopsByEvent.length} events`,
      `all behind ${run.networkAddresses === 1 ? 'one network address' : `${run.networkAddresses} addresses`}, a ledger of ${run.ledgerDelayMs / 1000} seconds for each payment and the limit of a public server, ${run.generalLimitPerMinute} general requests a minute for one address`,
      `One event is ended on purpose ${Math.round(run.eventEndedAfterMs / 1000)} seconds after the doors open.`,
      `${after.slow.length} of the ${after.paid.length} waited more than a second for their yes: ${lost} because the test lost the answer to their first press on purpose, and ${changed} because they first asked for USDC with a wallet that cannot hold it and took XLM after a pause that belongs to their plan.`,
      `[about ${Math.round(after.paid.length / (after.lastPaid / 60_000))} a minute](volume-2026-12-29.md#everyone-at-once)`,
      `Now all ${after.paid.length} have their yes within half a minute and stand in that line together.`,
      `Of the ${after.refused.length} guests without a gift, ${after.spot.length} had let a saved spot run out, for which the test clock was moved two days on, and ${after.noLine.length} insisted on USDC with a wallet that cannot hold it.`,
      `The other ${after.over.length} were refused because their event was over: ${count(after.over, ({ pressedMs }) => pressedMs !== null)} when they pressed for the gift, ${count(after.over, ({ pressedMs, kind }) => pressedMs === null && kind.startsWith('spot-'))} when they wanted to save a spot. ${planned} of them were planned to come late.`,
      `All are planned to press within ${Math.ceil(Math.max(...after.guests.map(({ meantToPressMs }) => meantToPressMs)) / 1000)} seconds.`,
      `The last one (guest ${one?.guest} in the record) had come in time and saved a spot, gave it back on purpose, and pressed again ${time((one?.pressedMs ?? 0) - run.eventEndedAfterMs)} after the end.`,
      `the hosts pressed ${run.hostPresses?.presses} times from the same address while the guests came: none was told to wait, the slowest answer took ${time(run.hostPresses?.slowestMs ?? 0)}.`,
      `each of the ${before.inTime.length} had been told to wait by one of the old ones.`,
      `${run.browserPages} guests used the real pages in a browser`,
      ...(crowd ? largerFacts(crowd, after, wrong) : []),
    ],
  };
}

export function problemsOf(page, record) {
  const { facts, wrong } = factsOf(record), problems = [...wrong];
  for (const fact of facts) if (page.split(fact).length !== 2) problems.push(`the page should say once: ${fact}`);
  const rows = page.split('\n').filter((line) => line.startsWith('|') && !/^\|( --- \|)+$/.test(line));
  for (const line of rows) if (!facts.includes(line)) problems.push(`the record does not say: ${line}`);
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const record = JSON.parse(readFileSync(RECORD, 'utf8')), problems = problemsOf(readFileSync(PAGE, 'utf8'), record);
  if (process.argv.includes('--facts')) console.log(factsOf(record).facts.join('\n'));
  for (const problem of problems) console.log(`DIFFERS: ${problem}`);
  console.log(problems.length ? 'FAILED' : `PASSED: ${factsOf(record).facts.length} rows and sentences agree with the record of ${record.runs.length} runs.`);
  process.exitCode = problems.length ? 1 : 0;
}
