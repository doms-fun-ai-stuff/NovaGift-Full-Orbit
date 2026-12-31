#!/usr/bin/env node
// The figures of one crowd run, worked out from the records in its folder and from nothing else, so that they can be
// worked out again at any time without a rig:
//   node tests/rig/usdc/crowd/figures.mjs <folder of a run>
// It writes tickets.csv, requests-by-minute.csv and figures.json into that folder. README.md, beside this file and
// beside the records, says what every file and column is.
//
// "Settled" is counted from the simulated ledger's own transactions. What the database says is compared with it and
// never takes its place: a queued payment is not a delivered one.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const STROOPS = 10_000_000n;
/** Stroops as an amount with seven decimals. */
export function fixed7(stroops) {
  const value = BigInt(stroops);
  const size = value < 0n ? -value : value;
  return (value < 0n ? '-' : '') + size / STROOPS + '.' + String(size % STROOPS).padStart(7, '0');
}
export function toStroops(amount) {
  const [, minus, whole, decimals = ''] = /^(-?)(\d+)(?:\.(\d{1,7}))?$/.exec(String(amount));
  const size = BigInt(whole) * STROOPS + BigInt(decimals.padEnd(7, '0'));
  return minus ? -size : size;
}

// ---------------------------------------------------------------- tables

const cell = (value) => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
};
export const toCsv = (columns, rows) => [columns, ...rows.map((row) => columns.map((name) => row[name]))].map((line) => line.map(cell).join(',')).join('\n') + '\n';
/** Rows of a table written by toCsv; an empty cell is ''. */
export function fromCsv(text) {
  const lines = [];
  let line = [''];
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') line[line.length - 1] += c;
      else if (text[i + 1] === '"') line[line.length - 1] += text[(i += 1)];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') line.push('');
    else if (c === '\n') {
      lines.push(line);
      line = [''];
    } else line[line.length - 1] += c;
  }
  const [columns = [], ...rows] = lines;
  return rows.map((row) => Object.fromEntries(columns.map((name, i) => [name, row[i] ?? ''])));
}

// ---------------------------------------------------------------- times

const ms = (iso) => (iso ? Date.parse(iso) : null);
const iso = (time) => (time === null || time === undefined ? '' : new Date(time).toISOString());
const seconds = (duration) => Math.round(duration / 10) / 100;
const least = (times) => times.reduce((a, b) => Math.min(a, b), Infinity);
const most = (times) => times.reduce((a, b) => Math.max(a, b), -Infinity);
/** In seconds, by nearest rank: of 200 values the median is the 100th, the 95th percentile the 190th, slowest the 200th. */
export function quantiles(durations) {
  const sorted = [...durations].sort((a, b) => a - b);
  const at = (share) => (sorted.length ? seconds(sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)]) : null);
  return { of: sorted.length, median: at(0.5), p95: at(0.95), slowest: at(1) };
}
/** The most times that fall into one second of the clock. */
export function busiestSecond(times) {
  const seen = new Map();
  for (const time of times) seen.set(Math.floor(time / 1000), (seen.get(Math.floor(time / 1000)) ?? 0) + 1);
  return seen.size ? most([...seen.values()]) : 0;
}
const countBy = (rows, key) => rows.reduce((all, row) => ({ ...all, [key(row)]: (all[key(row)] ?? 0) + 1 }), {});

// ---------------------------------------------------------------- the ledger

/** Every payment the account made in a successful transaction after the opening ledger, one for each operation. */
export function paymentsBy(account, transactions, openingLedger) {
  return transactions
    .filter((tx) => tx.successful && tx.source === account && tx.ledger > openingLedger)
    .flatMap((tx) => tx.operations.map((op) => ({ hash: tx.hash, ledger: tx.ledger, at: tx.closedAt, type: op.type, to: op.to, xlm: op.xlm })));
}
const feesOf = (account, transactions, openingLedger) => {
  const own = transactions.filter((tx) => tx.source === account && tx.ledger > openingLedger);
  return { transactions: own.length, failed: own.filter((tx) => !tx.successful).length, stroops: own.reduce((sum, tx) => sum + BigInt(tx.feeStroops), 0n) };
};

// ---------------------------------------------------------------- one line for each ticket

export const TICKET_COLUMNS = [
  'ticket', 'wallet', 'wallet_existed', 'opened_at', 'ready_at', 'asked_at', 'presses', 'request_sent_at', 'request_answered_at', 'answer_on_screen_at', 'answer', 'told_to_wait',
  'accepted_at', 'submitted_at', 'times_submitted', 'payments_on_ledger', 'settled_at', 'settled_ledger', 'settled_xlm', 'transaction', 'confirmed_in_database_at', 'confirmed_on_screen_at', 'outcome', 'problem',
];

export function ticketsOf({ run, guests, database, transactions, submissions }) {
  const payments = paymentsBy(run.accounts.distribution, transactions, run.openingLedger);
  return guests.map((guest) => {
    const inDatabase = database.tickets.find((ticket) => ticket.id === guest.ticket_id);
    const jobs = database.payouts.filter((payout) => payout.ticketId === guest.ticket_id);
    const paid = payments.filter((payment) => payment.to === guest.address);
    const accepted = inDatabase?.claimedAt ?? '';
    const handed = jobs.reduce((sum, job) => sum + (job.txHash ? (submissions[job.txHash] ?? 0) : 0), 0);
    return {
      ticket: guest.ticket, wallet: guest.wallet, wallet_existed: guest.wallet_existed, opened_at: guest.opened_at, ready_at: guest.ready_at, asked_at: guest.asked_at, presses: guest.presses,
      request_sent_at: guest.request_sent_at, request_answered_at: guest.request_answered_at, answer_on_screen_at: guest.answer_on_screen_at, answer: guest.answer, told_to_wait: guest.told_to_wait,
      accepted_at: accepted, submitted_at: jobs[0]?.submittedAt ?? '', times_submitted: handed, payments_on_ledger: paid.length, settled_at: paid[0]?.at ?? '', settled_ledger: paid[0]?.ledger ?? '',
      settled_xlm: paid[0]?.xlm ?? '', transaction: paid[0]?.hash ?? '', confirmed_in_database_at: jobs[0]?.confirmedAt ?? '', confirmed_on_screen_at: guest.confirmed_on_screen_at,
      outcome: paid.length ? 'settled' : accepted ? 'accepted, not paid' : guest.answer && guest.answer !== '200' ? 'refused' : guest.presses > 0 ? 'no answer' : 'did not ask',
      problem: guest.problem,
    };
  });
}

// ---------------------------------------------------------------- requests by minute

const LEDGER_SENDERS = ['api', 'worker', 'scheduler', 'browser', 'other'];
export const MINUTE_COLUMNS = ['minute', 'app_from_guests', 'app_from_other_browsers', 'app_from_the_runner', 'app_refused_429', 'app_busiest_second', ...LEDGER_SENDERS.map((name) => 'ledger_from_' + name), 'ledger_payments_submitted'];

/** The counter's readings are running totals: a minute's count is its last reading less the last one before it. */
export function minutesOf(appRequests, ledgerSamples) {
  const minutes = new Map();
  const row = (time) => {
    const minute = new Date(Math.floor(time / 60_000) * 60_000).toISOString().slice(0, 16) + 'Z';
    if (!minutes.has(minute)) minutes.set(minute, { minute, ...Object.fromEntries(MINUTE_COLUMNS.slice(1).map((name) => [name, 0])), arrivals: [] });
    return minutes.get(minute);
  };
  for (const request of appRequests) {
    const at = ms(request.arrived_at);
    const here = row(at);
    here[{ guest: 'app_from_guests', runner: 'app_from_the_runner' }[request.from] ?? 'app_from_other_browsers'] += 1;
    if (request.status === '429') here.app_refused_429 += 1;
    here.arrivals.push(at);
  }
  let before = null;
  for (const sample of ledgerSamples) {
    // The counter was set to zero between two readings: the later one counts from there.
    const from = before && Number(sample.total) >= Number(before.total) ? before : null;
    const here = row(ms(sample.at));
    for (const name of LEDGER_SENDERS) here['ledger_from_' + name] += Number(sample[name]) - Number(from?.[name] ?? 0);
    here.ledger_payments_submitted += Number(sample.worker_submit) - Number(from?.worker_submit ?? 0);
    before = sample;
  }
  return [...minutes.values()].sort((a, b) => (a.minute < b.minute ? -1 : 1)).map(({ arrivals, ...rest }) => ({ ...rest, app_busiest_second: busiestSecond(arrivals) }));
}

// ---------------------------------------------------------------- the figures

/** The most accepted claims that waited for their payment at one moment, and how long the last of them took to clear. */
function backlogOf(tickets) {
  const events = tickets.filter((t) => t.accepted_at).flatMap((t) => [[ms(t.accepted_at), 1], ...(t.confirmed_in_database_at ? [[ms(t.confirmed_in_database_at), -1]] : [])]);
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  let largest = 0;
  for (const [, step] of events) largest = Math.max(largest, (now += step));
  const lastAccepted = most(events.filter(([, step]) => step === 1).map(([at]) => at));
  const lastConfirmed = most(events.filter(([, step]) => step === -1).map(([at]) => at));
  return { largest, leftAtTheEnd: now, clearedAfterLastAcceptance: now === 0 && events.length ? seconds(Math.max(0, lastConfirmed - lastAccepted)) : null };
}

export function figuresOf(records) {
  const { run, guests, database, transactions, submissions, balances, appRequests, ledgerSamples, guestRequests, machine } = records;
  const { host, distribution } = run.accounts;
  const tickets = ticketsOf(records);
  const payments = paymentsBy(distribution, transactions, run.openingLedger);
  const addresses = new Set(guests.map((guest) => guest.address));
  const gift = toStroops(run.giftXlm);
  const toGuests = (address) => payments.filter((payment) => payment.to === address);
  const settled = tickets.filter((t) => t.payments_on_ledger > 0);
  const confirmedInDatabase = database.payouts.filter((payout) => payout.confirmedAt);
  const from = least(guests.flatMap((g) => (g.opened_at ? [ms(g.opened_at)] : [])));
  const firstPress = least(guests.flatMap((g) => (g.asked_at ? [ms(g.asked_at)] : [])));
  const lastPress = most(guests.flatMap((g) => (g.asked_at ? [ms(g.asked_at)] : [])));
  const lastPaid = most(tickets.flatMap((t) => (t.confirmed_in_database_at ? [ms(t.confirmed_in_database_at)] : [])));
  const lastScreen = most(tickets.flatMap((t) => (t.confirmed_on_screen_at ? [ms(t.confirmed_on_screen_at)] : [])));
  const to = Math.max(lastPaid, lastScreen);
  const span = (start, end) => tickets.flatMap((t) => (t[start] && t[end] ? [ms(t[end]) - ms(t[start])] : []));

  const crowd = appRequests.filter((r) => ms(r.arrived_at) >= from && ms(r.arrived_at) <= to);
  const claiming = crowd.filter((r) => ms(r.arrived_at) >= firstPress);
  const arrivals = (rows) => rows.map((r) => ms(r.arrived_at));
  const counter = run.ledgerCounter.crowd;
  const byApp = (pick) => ['api', 'worker', 'scheduler'].reduce((sum, name) => sum + pick(counter.bySender[name]), 0);
  const limited = guestRequests.filter((r) => r.status === '429');

  const balance = (alias) => balances.find((b) => b.account === alias);
  const change = (alias, asset = 'xlm') => {
    const row = balance(alias);
    return toStroops(row?.[asset + '_after'] || '0') - toStroops(row?.[asset + '_before'] || '0');
  };
  const guestChanges = guests.map((guest) => change(guest.wallet));
  const hostOps = transactions.filter((tx) => tx.successful && tx.source === host && tx.ledger > run.openingLedger).flatMap((tx) => tx.operations);
  const deposits = hostOps.filter((op) => op.type === 'payment' && op.to === distribution);
  const conversions = hostOps.filter((op) => op.type === 'path_payment_strict_receive');
  const hostFees = feesOf(host, transactions, run.openingLedger);
  const paidFees = feesOf(distribution, transactions, run.openingLedger);
  const sum = (values) => values.reduce((total, value) => total + value, 0n);
  const accounts = change('host') + change('distribution') + change('market') + sum(guestChanges);

  return {
    run: run.run, commit: run.commit, guestsExpected: run.guests, finished: run.finished === true,
    guests: {
      arrived: guests.filter((g) => g.ready_at).length,
      asked: guests.filter((g) => Number(g.presses) > 0).length,
      claimsAccepted: tickets.filter((t) => t.accepted_at).length,
      paymentsSubmitted: tickets.filter((t) => t.times_submitted > 0).length,
      paymentsSettledOnLedger: settled.length,
      deferred: guests.filter((g) => g.told_to_wait).length,
      pressedAgain: guests.filter((g) => Number(g.presses) > 1).length,
      confirmedMoreThan30SecondsAfterAcceptance: tickets.filter((t) => t.accepted_at && t.confirmed_in_database_at && ms(t.confirmed_in_database_at) - ms(t.accepted_at) > 30_000).length,
      paymentsTriedAgain: database.payouts.filter((p) => p.attempts > 0 || p.rebuilds > 0 || (submissions[p.txHash] ?? 0) > 1).length,
      refused: tickets.filter((t) => t.outcome === 'refused').length,
      couldNotFinish: guests.filter((g) => g.problem).length,
      acceptedButNotPaid: tickets.filter((t) => t.outcome === 'accepted, not paid').length,
      paidToAWrongWallet: payments.filter((p) => !addresses.has(p.to)).length,
      paidAWrongAmount: payments.filter((p) => p.xlm === '' || toStroops(p.xlm) !== gift).length,
      paidTwice: guests.filter((g) => toGuests(g.address).length > 1).length,
      paymentsOnLedger: payments.length,
    },
    comparedWithTheDatabase: {
      ticketsUsed: database.tickets.filter((t) => t.status === 'USED').length,
      payoutsConfirmed: confirmedInDatabase.length,
      payoutsWaiting: database.payouts.filter((p) => !p.confirmedAt && !p.failedAt).length,
      payoutsFailed: database.payouts.filter((p) => p.failedAt && !p.confirmedAt).length,
      sameTransactions: JSON.stringify(confirmedInDatabase.map((p) => p.txHash).sort()) === JSON.stringify(payments.map((p) => p.hash).sort()),
    },
    seconds: {
      pageOpenedUntilReady: quantiles(span('opened_at', 'ready_at')),
      pressUntilAnswerOnScreen: quantiles(span('asked_at', 'answer_on_screen_at')),
      claimRequest: quantiles(span('request_sent_at', 'request_answered_at')),
      acceptedUntilConfirmed: quantiles(span('accepted_at', 'confirmed_in_database_at')),
      pressUntilPaymentConfirmed: quantiles(span('asked_at', 'confirmed_in_database_at')),
      pressUntilConfirmedOnScreen: quantiles(span('asked_at', 'confirmed_on_screen_at')),
      firstPressUntilLastPress: seconds(lastPress - firstPress),
      firstPressUntilLastPaymentConfirmed: Number.isFinite(lastPaid) ? seconds(lastPaid - firstPress) : null,
      firstPressUntilLastScreenConfirmed: Number.isFinite(lastScreen) ? seconds(lastScreen - firstPress) : null,
      firstPageOpenedUntilLastPaymentConfirmed: Number.isFinite(lastPaid) ? seconds(lastPaid - from) : null,
      organizerFunding: run.fundingSeconds,
    },
    backlog: backlogOf(tickets),
    requests: {
      app: {
        whileTheCrowdWasThere: { all: crowd.length, from: countBy(crowd, (r) => r.from), busiestSecond: busiestSecond(arrivals(crowd)) },
        fromTheFirstPress: { all: claiming.length, from: countBy(claiming, (r) => r.from), busiestSecond: busiestSecond(arrivals(claiming)) },
        answers: countBy(crowd, (r) => r.status),
        guestsByKind: countBy(guestRequests, (r) => r.kind),
        refusedByALimit: crowd.filter((r) => r.status === '429').length,
        limitsMet: countBy(limited, (r) => r.limit || r.message || 'unnamed'),
        underTheGeneralLimit: { requests: guestRequests.filter((r) => r.limit === run.generalLimitPolicy).length, mostInOneMinute: mostInAMinute(guestRequests.filter((r) => r.limit === run.generalLimitPolicy).map((r) => ms(r.sent_at))) },
      },
      ledger: {
        fromTheApp: byApp((s) => s.requests),
        bySender: Object.fromEntries(['api', 'worker', 'scheduler'].map((name) => [name, { requests: counter.bySender[name].requests, busiestSecond: counter.bySender[name].peakSecond }])),
        fromOthers: counter.bySender.browser.requests + counter.bySender.other.requests,
        busiestSecond: counter.total.peakSecond,
        workerByKind: Object.fromEntries(Object.entries(counter.bySender.worker.byKind).filter(([, n]) => n > 0)),
        apiByKind: Object.fromEntries(Object.entries(counter.bySender.api.byKind).filter(([, n]) => n > 0)),
        busiestSecondOfPaymentsSettled: busiestSecond(payments.map((p) => ms(p.at))),
      },
    },
    money: {
      principal: fixed7(sum(deposits.map((op) => toStroops(op.xlm)))),
      deposits: deposits.length,
      paidToGuests: fixed7(sum(payments.map((p) => toStroops(p.xlm || '0')))),
      host: { before: balance('host')?.xlm_before, after: balance('host')?.xlm_after, change: fixed7(change('host')), fees: fixed7(hostFees.stroops), transactions: hostFees.transactions, failed: hostFees.failed },
      hostUsdc: { before: balance('host')?.usdc_before, after: balance('host')?.usdc_after, change: fixed7(change('host', 'usdc')) },
      payingAccount: { before: balance('distribution')?.xlm_before, after: balance('distribution')?.xlm_after, change: fixed7(change('distribution')), fees: fixed7(paidFees.stroops), transactions: paidFees.transactions, failed: paidFees.failed },
      guests: { change: fixed7(sum(guestChanges)), gainedExactlyOneGift: guestChanges.filter((c) => c === gift).length, fees: fixed7(sum(guests.map((g) => feesOf(g.address, transactions, run.openingLedger).stroops))) },
      // Host, paying account, guests and the market together lost the network fees and nothing else.
      unaccounted: fixed7(accounts + hostFees.stroops + paidFees.stroops),
      database: database.event,
    },
    usdc: { conversions: conversions.length, usdcSpent: fixed7(sum(conversions.map((op) => toStroops(op.usdcSpent || '0')))), priceRequestsByTheHost: run.priceRequests.host, priceRequestsForGuests: run.priceRequests.guests },
    usedTicketsAgain: run.usedTicketsAgain,
    missingPaymentLook: run.missingPaymentLook ?? null,
    machine: machineOf(run, machine),
  };
}

/** The most of these times within any 60 seconds. */
export function mostInAMinute(times) {
  const sorted = [...times].sort((a, b) => a - b);
  let largest = 0;
  for (let first = 0, last = 0; last < sorted.length; last += 1) {
    while (sorted[last] - sorted[first] >= 60_000) first += 1;
    largest = Math.max(largest, last - first + 1);
  }
  return largest;
}

function machineOf(run, samples) {
  if (!samples.length) return null;
  const numbers = (name) => samples.map((s) => Number(s[name]));
  return { cores: run.cores, loadAtStart: Number(samples[0].load_1_minute), highestLoad: most(numbers('load_1_minute')), mostTimeWait: most(numbers('time_wait')), leastMemoryFreeGb: least(numbers('memory_free_gb')), otherRigs: run.otherRigs ?? null };
}

/** What a run must have for everything to be in order; each thing that is not, in words. A limit that was met is a figure, not listed here. */
export function problemsOf(f) {
  const n = f.guestsExpected;
  const route = f.run.split('-')[0];
  const want = [
    [f.finished, true, 'the run went through to its end'],
    [f.guests.arrived, n, 'guests arrived'],
    [f.guests.claimsAccepted, n, 'claims accepted'],
    [f.guests.paymentsSubmitted, n, 'payments submitted'],
    [f.guests.paymentsSettledOnLedger, n, 'guests paid, by the ledger'],
    [f.guests.paymentsOnLedger, n, 'payments of the paying account on the ledger'],
    [f.guests.paidToAWrongWallet, 0, 'payments to a wrong wallet'],
    [f.guests.paidAWrongAmount, 0, 'payments of a wrong amount'],
    [f.guests.paidTwice, 0, 'guests paid twice'],
    [f.guests.couldNotFinish, 0, 'guests who could not finish'],
    [f.comparedWithTheDatabase.payoutsConfirmed, n, 'payouts confirmed in the database'],
    [f.comparedWithTheDatabase.payoutsFailed, 0, 'payouts failed in the database'],
    [f.comparedWithTheDatabase.sameTransactions, true, 'the database names the same transactions as the ledger'],
    [f.money.guests.gainedExactlyOneGift, n, 'guests who hold exactly one gift more'],
    [f.money.deposits, 1, 'deposits'],
    [f.money.unaccounted, '0.0000000', 'XLM that no transaction and no fee explains'],
    [f.usdc.conversions, route === 'usdc' ? 1 : 0, 'conversions'],
    [f.usdc.priceRequestsByTheHost, route === 'usdc' ? 1 : 0, 'price requests by the host'],
    [f.usdc.priceRequestsForGuests, 0, 'price requests for guests'],
    [f.usedTicketsAgain?.filter((t) => t.refused).length, Math.min(5, n), 'used tickets refused when presented again'],
    [f.usedTicketsAgain?.filter((t) => t.moneyMoved).length, 0, 'used tickets that moved money when presented again'],
    [f.missingPaymentLook?.server?.status, 200, 'the answer to Look for a missing payment'],
    [f.missingPaymentLook?.server?.recorded, 0, 'payments that look recorded although none was missing'],
  ];
  return want.filter(([is, should]) => is !== should).map(([is, should, what]) => what + ': ' + is + ', should be ' + should);
}

// ---------------------------------------------------------------- a run's folder

export function readRecords(folder) {
  const text = (name) => readFileSync(join(folder, name), 'utf8');
  const json = (name) => JSON.parse(text(name));
  const table = (name) => (existsSync(join(folder, name)) ? fromCsv(text(name)) : []);
  return {
    run: json('run.json'), guests: table('guests.csv'), database: json('database.json'), transactions: json('transactions.json'), submissions: json('submissions.json'), balances: table('balances.csv'),
    appRequests: table('app-requests.csv'), ledgerSamples: table('ledger-requests.csv'), guestRequests: table('guest-requests.csv'), machine: table('machine.csv'),
  };
}

export function writeFigures(folder) {
  const records = readRecords(folder);
  const figures = figuresOf(records);
  const result = { ...figures, problems: problemsOf(figures) };
  const save = (name, body) => writeFileSync(join(folder, name), body, { mode: 0o600 });
  save('tickets.csv', toCsv(TICKET_COLUMNS, ticketsOf(records)));
  save('requests-by-minute.csv', toCsv(MINUTE_COLUMNS, minutesOf(records.appRequests, records.ledgerSamples)));
  save('figures.json', JSON.stringify(result, null, 2) + '\n');
  return result;
}
export { iso };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2];
  if (!folder) {
    console.error('usage: node tests/rig/usdc/crowd/figures.mjs <folder of a run>');
    process.exit(2);
  }
  const result = writeFigures(resolve(folder));
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.problems.length ? 1 : 0);
}
