// What the pages of a case showed and sent (browser.json, written by the runner while it plays), against what the
// ledger and the database say. The exporter cannot see a page, so this is the runner's word. It is only worth
// something because every figure in it has to be the ledger's: a receipt without its whole hash, another amount,
// another fee, a transaction sent once more, a refund before its time or a step without its request is refused.
import { atomic, check, fmt, parse } from './common.mjs';
import { guest } from './ledger.mjs';

// Two clocks of one machine: the browser's own times of a request, and those the server stored for it.
const SLACK_MS = 1000;
const HASH = /^[0-9a-f]{64}$/;
const whole = (n) => Number.isSafeInteger(n) && n >= 0;
const cut = (text, keep) => text.slice(0, keep) + '…' + text.slice(-keep);
const PAYOUT = { QR_EVENT: 'Ticket', CLAIM_PASS: 'Saved spot', REFUND: 'Refund to you' };

/** Exactly these fields, no more and no fewer: nothing unnamed can pass unread. */
function fields(value, names, what) {
  check(
    value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).sort().join() === [...names].sort().join(),
    'browser record: ' + what + ' is incomplete or has other fields'
  );
  return value;
}
function each(value, names, what) {
  check(Array.isArray(value), 'browser record: ' + what + ' is missing');
  return value.map((item) => fields(item, names, what));
}
const figure = (value, what) => {
  check(typeof value === 'string' && value !== '', what + ' is missing on the page');
  return parse(value);
};

/** The machine's time turned into the copy's business time, by the moves the runner made and the last one the exporter read. */
export function businessClock(checkpoints, moves) {
  // Each checkpoint is the exporter's own reading of both clocks, so a move cannot be dated to before or after its time.
  const real = ({ at, offsetMs }) => Date.parse(at) - offsetMs;
  const [opening, closing] = [checkpoints[0], checkpoints.at(-1)];
  let offsetMs = opening.offsetMs,
    t = real(opening);
  const steps = each(moves, ['t', 'offsetMs'], 'a move of the clock').map((move) => {
    check(
      whole(move.t) && move.t > t && move.t <= real(closing) && Number.isSafeInteger(move.offsetMs),
      'browser record: the moves of the clock are out of order, or outside the case'
    );
    ({ t, offsetMs } = move);
    return move;
  });
  const offsetAt = (time) => steps.findLast((move) => move.t <= time)?.offsetMs ?? opening.offsetMs;
  check(
    checkpoints.every((point) => offsetAt(real(point)) === point.offsetMs),
    "the recorded clock is not the copy's at a checkpoint of this case"
  );
  return (time) => time + offsetAt(time);
}

/** The event is the one that was typed in, not only one the money fits. */
function checkEvent(typed, event) {
  fields(typed, ['gifts', 'giftXlm'], 'the event as typed');
  check(
    whole(typed.gifts) &&
      event.poolSize === typed.gifts &&
      event.codes.length === typed.gifts &&
      event.amountAtomic === figure(typed.giftXlm, 'the amount of a gift'),
    'the event is not the one that was typed in'
  );
}

/** Every quote on a page is a quote of the server, figure for figure, and every one of the server was on a page. */
function checkQuotes(quotes, event) {
  const shown = each(quotes, ['receiveXlm', 'estimateUsdc', 'maxUsdc', 'feeXlm', 'depositFeeXlm'], 'a quote');
  const seen = new Set();
  for (const q of shown) {
    const a = event.conversions.find(
      (c) =>
        !seen.has(c) &&
        c.destAtomic === figure(q.receiveXlm, 'what a quote gives') &&
        c.estimatedSourceAtomic === figure(q.estimateUsdc, 'the estimate of a quote') &&
        c.sendMaxAtomic === figure(q.maxUsdc, 'the maximum of a quote') &&
        c.networkFeeAtomic === figure(q.feeXlm, 'the fee of a quote') &&
        c.depositFeeAtomic === figure(q.depositFeeXlm, 'the later fee of a quote')
    );
    check(a, 'a quote on the page is not the one the server made');
    seen.add(a);
  }
  check(seen.size === event.conversions.length, 'a quote of the server was not read from a page');
}

/** What the wallet's window said about each transaction, and how often each was sent. */
function checkApprovals(f, record, { entries, db }) {
  const { handed, asked } = record;
  const windows = each(
    record.wallet,
    ['kind', 'answer', 'tx', 'amountXlm', 'maxUsdc', 'feeXlm', 'from', 'to', 'memo'],
    "a request in the wallet's window"
  );
  fields(asked, ['conversions', 'payments', 'other'], 'the count of requests');
  const kinds = (kind) => windows.filter((w) => w.kind === kind).length;
  check(
    asked.other === 0 && asked.conversions === kinds('conversion') && asked.payments === kinds('payment'),
    "a request in the wallet's window was not read"
  );
  check(
    handed && typeof handed === 'object' && Object.entries(handed).every(([tx, n]) => HASH.test(tx) && whole(n) && n > 0),
    'browser record: the submissions are incomplete'
  );
  const rows = new Map(db.event.depositAttempts.map((row) => [row.txHash, row]));
  for (const a of db.event.conversions) for (const row of a.attempts) rows.set(row.txHash, row);
  for (const w of windows) {
    check(
      HASH.test(w.tx) && ['conversion', 'payment'].includes(w.kind) && ['approved', 'declined'].includes(w.answer),
      "a request in the wallet's window is not told apart"
    );
    const conversion = w.kind === 'conversion';
    const row = rows.get(w.tx);
    check(row && (row.kind === 'CONVERSION') === conversion, "the wallet's window was about a transaction the app never released");
    const a = conversion && db.event.conversions.find((c) => c.attempts.includes(row));
    // The rows' own terms are proven against the transaction's hash (preparations.mjs), so these are the signed ones.
    check(
      figure(w.amountXlm, "the amount in the wallet's window") === row.amountAtomic &&
        figure(w.feeXlm, "the fee in the wallet's window") === row.feeAtomic &&
        (conversion
          ? figure(w.maxUsdc, "the maximum in the wallet's window") === a.sendMaxAtomic && w.to === null && w.memo === null
          : w.maxUsdc === null && w.to === f.identities.distribution && w.memo === f.memo) &&
        w.from === f.identities.host,
      "the wallet's window does not say what was signed"
    );
  }
  const approved = new Set(windows.filter((w) => w.answer === 'approved').map((w) => w.tx));
  for (const w of windows)
    check(w.answer === 'approved' || !handed[w.tx] || approved.has(w.tx), 'a declined transaction was sent');
  // What the app released and nobody was asked about is unexplained; what still waits at the end was declined last.
  for (const [tx, row] of rows) {
    const last = windows.findLast((w) => w.tx === tx);
    check(last, "the app released a transaction that no window of the wallet asked about");
    check(row.state !== 'PREPARED' || last.answer === 'declined', 'a transaction that was approved still waits at the end');
  }
  for (const tx of Object.keys(handed)) check(approved.has(tx), 'a transaction was sent without an approval');
  for (const tx of approved) check(handed[tx], 'an approved transaction was never sent');
  // Every submission has its cause: a press on Approve for the organizer's, the payout worker for the others.
  for (const e of entries) {
    const own = e.item.from === 'host';
    check(
      own
        ? db.released.has(e.hash) || handed[e.hash]
          ? e.submissions === handed[e.hash]
          : true
        : e.submissions === 1,
      'ledger ' + e.ledger + ' transaction was sent ' + (own ? 'another number of times than the page sent it' : 'more than once')
    );
    check(
      !own || !handed[e.hash] || db.released.has(e.hash),
      'ledger ' + e.ledger + ' payment of the page has no reservation'
    );
  }
  for (const tx of Object.keys(handed))
    check(entries.some((e) => e.hash === tx), 'a transaction the page sent is not on the ledger');
  return {
    approved: approved.size,
    declined: windows.length - windows.filter((w) => w.answer === 'approved').length,
    // Paid to the event from outside the app: no reservation, and no page of this case sent it.
    outside: entries.filter((e) => e.item.from === 'host' && !db.released.has(e.hash) && !handed[e.hash]).map((e) => e.item.tx),
  };
}

/** Every receipt, by its whole hash, and every payment with its receipt. */
function checkReceipts(f, receipts, entries, deposits) {
  const byHash = new Map(entries.map((e) => [e.hash, e]));
  const shown = new Set();
  for (const r of each(receipts, ['page', 'of', 'tx', 'amountXlm', 'spentUsdc', 'feeXlm', 'to'], 'a receipt')) {
    const where = 'the receipt of a ' + r.of + ' on the page of ' + r.page;
    check(
      ['conversion', 'deposit', 'gift'].includes(r.of) &&
        (r.of === 'gift' ? r.page !== 'host' && Object.hasOwn(f.identities, r.page) : r.page === 'host'),
      'browser record: a receipt of nobody'
    );
    check(typeof r.tx === 'string' && HASH.test(r.tx), where + ' has no complete transaction hash');
    const e = byHash.get(r.tx);
    check(
      e?.item.result === 'success' &&
        e.kind === { conversion: 'swapAttempts', deposit: 'deposits', gift: 'credits' }[r.of],
      where + ' names no such transaction on the ledger'
    );
    const { item } = e;
    // Two genuine notices of a verified deposit name its hash and no amount: it is then looked up by that hash.
    const amount = r.of === 'deposit' && r.amountXlm === null ? parse(item.amount) : figure(r.amountXlm, 'the amount of ' + where);
    check(r.of !== 'deposit' || deposits.has(e.hash), where + " is not among the event's verified deposits");
    check(
      r.of === 'conversion'
        ? amount === parse(item.received) &&
            figure(r.spentUsdc, 'what was spent on ' + where) === parse(item.spent) &&
            figure(r.feeXlm, 'the fee of ' + where) === parse(item.feeXlm) &&
            r.to === null
        : amount === parse(item.amount) &&
            r.spentUsdc === null &&
            r.feeXlm === null &&
            (r.of === 'deposit' ? r.to === null : r.page === item.to && r.to === cut(f.identities[item.to], 4)),
      where + ' says something else than the ledger'
    );
    shown.add(r.tx);
  }
  for (const e of entries) {
    if (e.item.result !== 'success' || !['swapAttempts', 'credits'].includes(e.kind)) continue;
    check(shown.has(e.hash), 'ledger ' + e.ledger + ' has no receipt on a page');
  }
  return {
    receipts: shown.size,
    // Counted for the event, and named on its page by a shortened hash only (the list below).
    shortHashOnly: entries
      .filter((e) => e.kind === 'deposits' && deposits.has(e.hash) && !shown.has(e.hash))
      .map((e) => e.item.tx),
  };
}

/** The event's page at the end: its deposits, its payouts, its refund and its five figures. Null only when another account looks. */
function checkEventPage(page, { row, db, jobs, entries }) {
  if (page === null) {
    check(
      row.trace.includes('account-changed') && !db.event.deposits.length && !jobs.length,
      "the event's page was not read at the end"
    );
    return 'not on screen at the end';
  }
  fields(page, ['deposits', 'payouts', 'refund', 'budget'], "the event's page");
  const once = (list, what) => {
    const left = [...list];
    return (fits) => {
      const at = left.findIndex(fits);
      check(at >= 0, "the event's page lists " + what + ' the records do not have');
      left.splice(at, 1);
      return left;
    };
  };
  const deposit = once(db.event.deposits, 'a deposit');
  for (const d of each(page.deposits, ['amountXlm', 'ledger', 'tx'], 'a listed deposit'))
    deposit((r) => figure(d.amountXlm, 'a listed deposit') === r.amountAtomic && d.ledger === r.ledger && d.tx === cut(r.txHash, 6));
  const payout = once(jobs, 'a payout');
  for (const p of each(page.payouts, ['kind', 'status', 'amountXlm', 'to', 'tx'], 'a listed payout'))
    payout(
      (j) =>
        p.kind === PAYOUT[j.payload.sponsorType] &&
        p.status === (j.confirmedAt ? 'confirmed' : 'queued') &&
        figure(p.amountXlm, 'a listed payout') === atomic(j.payload.amountAtomic) &&
        p.to === cut(j.payload.recipient, 4) &&
        p.tx === (j.txHash ? cut(j.txHash, 6) : null)
    );
  check(
    page.deposits.length === db.event.deposits.length && page.payouts.length === jobs.length,
    "a deposit or a payout is missing on the event's page"
  );
  const refunds = entries.filter((e) => e.kind === 'refunds');
  if (page.refund === null) check(!refunds.length, "the refund is missing on the event's page");
  else {
    fields(page.refund, ['status', 'amountXlm'], 'the refund');
    check(
      refunds.length &&
        page.refund.status === 'confirmed' &&
        figure(page.refund.amountXlm, 'the refund') === parse(refunds.at(-1).item.amount),
      "the refund on the event's page is not the ledger's"
    );
  }
  const { event } = db;
  const want = {
    fundedXlm: event.fundedAtomic,
    paidXlm: event.paidAtomic,
    reservedXlm: db.reserved,
    availableXlm: db.available,
    refundedXlm: event.refundedAtomic,
  };
  fields(page.budget, Object.keys(want), 'the gift budget');
  for (const [name, value] of Object.entries(want))
    check(figure(page.budget[name], 'the gift budget') === value, "the gift budget on the event's page is not the records': " + name);
  return { deposits: page.deposits.length, payouts: page.payouts.length, budget: page.budget };
}

/** Money goes back to the organizer only when no saved ticket could claim it any more: at the moment the refund was sent. */
function checkRefundTimes(event, jobs, business) {
  for (const job of jobs.filter((j) => j.payload.sponsorType === 'CLAIM_PASS' && j.submittedAt)) {
    const pass = event.project.claimPasses.find((p) => p.id === job.payload.claimId);
    check(pass && business(+job.submittedAt) <= +pass.expiresAt, 'a saved ticket was collected after its time');
  }
  const amount = (job) => atomic(job.payload.amountAtomic);
  const refunds = jobs.filter((j) => j.payload.sponsorType === 'REFUND' && j.confirmedAt);
  const given = jobs.filter((j) => j.payload.sponsorType !== 'REFUND').reduce((sum, j) => sum + amount(j), 0n);
  let left = event.fundedAtomic - given;
  for (const job of refunds.sort((a, b) => a.submittedAt - b.submittedAt)) {
    const at = business(+job.submittedAt);
    const held = event.project.claimPasses
      .filter((p) => p.status !== 'REDEEMED' && +p.expiresAt >= at)
      .reduce((sum, p) => sum + parse(typeof p.reservedAmount === 'string' ? p.reservedAmount : p.reservedAmount.toFixed(7)), 0n);
    check(amount(job) <= left - held, 'the refund was sent before the saved ticket it takes back had run out');
    left -= amount(job);
  }
}

/** The guest's own page sent the thank-you, and the host opened that very message. Marking all as read opens nothing. */
function checkReplies(f, thanks, said) {
  fields(said, ['sent', 'opened', 'markedAllRead'], 'the thank-yous');
  const sent = each(said.sent, ['by', 't', 'until', 'status', 'created'], 'a thank-you that was sent');
  const opened = each(said.opened, ['alert', 't', 'until', 'status'], 'a message that was opened');
  check(
    whole(said.markedAllRead) &&
      sent.every((s) => whole(s.t) && whole(s.until) && (s.status === null || whole(s.status)) && typeof s.created === 'boolean') &&
      opened.every((o) => whole(o.t) && whole(o.until) && (o.status === null || whole(o.status))),
    'browser record: a thank-you has no time or answer'
  );
  check(
    sent.every((s) => /^(maya|guest-\d+)$/.test(s.by) && Object.hasOwn(f.identities, s.by) && (!s.created || s.status === 200)),
    'browser record: a thank-you was sent by nobody of this case, or saved without an answer'
  );
  if (!thanks) {
    check(!sent.length && !opened.length, 'a page sent or opened a thank-you this build does not store');
    return undefined;
  }
  const during = (at, call) => call.t <= call.until && +at >= call.t - SLACK_MS && +at <= call.until + SLACK_MS;
  const saved = sent.filter((s) => s.status === 200 && s.created === true);
  check(saved.length === thanks.length, 'the thank-yous stored are not the ones the pages sent');
  for (const r of thanks) {
    const by = saved.filter((s) => s.by === guest(r.ticket));
    check(by.length === 1 && during(r.at, by[0]), "a thank-you was not sent by its own guest's page at that time");
    const readings = opened.filter((o) => o.alert === r.alert && o.status === 200);
    if (r.readAt) {
      check(said.markedAllRead === 0, 'all messages were marked as read, so none counts as opened');
      check(
        readings.length > 0 && readings[0].t >= by[0].t && during(r.readAt, readings[0]),
        'a thank-you is read that the host never opened, or opened before it was sent'
      );
    } else check(!readings.length, 'a thank-you the host opened is stored as unread');
  }
  check(
    opened.every((o) => o.status !== 200 || thanks.some((r) => r.alert === o.alert)),
    "the host opened a message that is no thank-you of this event"
  );
  return {
    sentByTheGuestsPage: sent.map((s) => s.by + ' ' + s.status + (s.created ? ', saved' : ', not saved again')),
    openedByTheHost: opened.length,
  };
}

const QUOTE = 'POST /api/qr/projects/<id>/funding/conversions/quote';
const FUNDING = 'GET /api/qr/projects/<id>/funding';
const PROJECT = 'GET /api/qr/projects/<id>';
const PASSES = 'GET /api/qr/projects/<id>/claim-passes';
const READ_ALL = 'POST /api/notifications/mark-all-read';
const ACTIVATE = 'POST /api/qr/projects/<id>/activate';
const answered = (step, line, status, error) =>
  step.requests.some(
    (r) => r.method + ' ' + r.path === line && r.status === status && (error === undefined || r.error === error)
  );
const refusedQuote = (code) => (step) => step.requests.some((r) => r.method + ' ' + r.path === QUOTE && r.status >= 400 && r.error === code);
const unsent = (kind) => (step, windows) => step.handed === 0 && windows.some((w) => w.kind === kind && w.answer === 'declined');
// The steps a page can show without the server or the ledger having changed: what the network showed with them.
const NETWORK = {
  'blocked-issuer': [refusedQuote('wrong_issuer'), 'no request for a quote was refused for its issuer'],
  'blocked-fee': [refusedQuote('insufficient_fee_balance'), 'no request for a quote was refused for the fees'],
  'no-route': [refusedQuote('no_route'), 'no request for a quote was answered with no route'],
  'account-changed': [
    (step) => step.handed === 0 && step.asked === 0 && answered(step, PROJECT, 403),
    'the server did not refuse the event to the other account, or its wallet was asked',
  ],
  'declined-swap': [unsent('conversion'), 'no request was declined, or something was sent'],
  'declined-deposit': [unsent('payment'), 'no request was declined, or something was sent'],
  resume: [(step) => step.handed === 0 && answered(step, FUNDING, 200), "the page did not read the event's funding again"],
  // A quote runs out in the event's funding; a saved ticket in its project and its list of saved tickets.
  expired: [
    (step, _, saved) =>
      step.handed === 0 && (saved ? answered(step, PROJECT, 200) && answered(step, PASSES, 200) : answered(step, FUNDING, 200)),
    'the page did not read again what ran out',
  ],
};

/** What the organizer's pages asked of the server between the steps, for the steps that rest on a page. */
function checkNetwork(network, milestones, { wallet, handed, thanks }, { screenOnly, activationCount, outside }) {
  const steps = each(network, ['name', 'requests', 'asked', 'handed'], 'the requests of a step');
  check(
    steps.length === milestones.length && steps.every((step, i) => step.name === milestones[i].name),
    'browser record: the requests do not follow the milestones'
  );
  const total = (name) => steps.reduce((sum, step) => sum + step[name], 0);
  check(steps.every((step) => whole(step.asked) && whole(step.handed)), 'browser record: the counts of a step are incomplete');
  const activations = steps.flatMap((step) => step.requests ?? []).filter((r) => r.method + ' ' + r.path === ACTIVATE && r.status === 200);
  check(activations.length === activationCount, 'the event was not activated as often as the page asked for it');
  const told = {};
  let saved = false,
    submitted = 0,
    sent = 0;
  for (const step of steps) {
    saved ||= step.name === 'saved';
    // Step by step: each submission of the organizer's page is a step of its own (a payment from outside has none).
    submitted += ['swap', 'deposit'].includes(step.name) ? 1 : 0;
    sent += step.handed;
    check(outside.length || sent === submitted, step.name + ': the page sent another number of transactions by then than the trace says');
    for (const r of each(step.requests, ['method', 'path', 'status', 'error'], 'a request'))
      check(
        /^[A-Z]+$/.test(r.method) &&
          /^\/api\/[\w/<>-]*$/.test(r.path) &&
          (r.status === null || whole(r.status)) &&
          (r.error === null || (/^\w{1,40}$/.test(r.error) && !(r.status >= 200 && r.status < 400))),
        'browser record: a request is not in its short form'
      );
    const [holds, otherwise] = NETWORK[step.name] ?? [];
    if (holds) check(holds(step, wallet, saved), step.name + ': ' + otherwise);
    if (!holds && !screenOnly.includes(step.name)) continue;
    const lines = {};
    for (const r of step.requests) {
      const line = [r.method, r.path, r.status ?? 'no answer', r.error].filter((x) => x !== null).join(' ');
      lines[line] = (lines[line] ?? 0) + 1;
    }
    (told[step.name] ??= []).push({
      requests: step.requests.length ? lines : 'none',
      askedTheWallet: step.asked,
      sentToTheLedger: step.handed,
    });
  }
  check(
    total('asked') === wallet.length && total('handed') === Object.values(handed).reduce((sum, n) => sum + n, 0),
    'browser record: the counts of the steps are not those of the case'
  );
  const readAll = steps.flatMap((step) => step.requests).filter((r) => r.method + ' ' + r.path === READ_ALL).length;
  check(readAll <= thanks.markedAllRead, 'the page marked all messages as read, and the record does not count it');
  return told;
}

const PARTS = ['schema', 'event', 'clock', 'quotes', 'wallet', 'asked', 'handed', 'receipts', 'eventPage', 'thanks', 'network'];

export function checkBrowser(f, record, { row, entries, db, close, jobs, milestones, screenOnly, business }) {
  check(record, 'missing browser record');
  fields(record, PARTS, 'the record');
  check(record.schema === 1, 'browser record: unknown version');
  checkEvent(record.event, db.event);
  checkQuotes(record.quotes, db.event);
  const approvals = checkApprovals(f, record, { entries, db });
  const receipts = checkReceipts(f, record.receipts, entries, db.deposits);
  const eventPage = checkEventPage(record.eventPage, { row, db, jobs, entries });
  checkRefundTimes(db.event, jobs, business);
  const replies = checkReplies(f, db.thanks, record.thanks);
  const network = checkNetwork(record.network, milestones, record, { screenOnly, activationCount: row.activationCount, outside: approvals.outside });
  check(row.id === f.case, 'case identity mismatch');
  return {
    says: "the runner's record of the pages; every figure compared with the ledger and the database",
    quotes: record.quotes.length,
    ...approvals,
    ...receipts,
    eventPage,
    ...(replies ? { replies } : {}),
    network,
    clockMovedMs: close.offsetMs - f.opening.offsetMs,
    typed: record.event.gifts + ' gifts of ' + fmt(parse(record.event.giftXlm)) + ' XLM',
  };
}
