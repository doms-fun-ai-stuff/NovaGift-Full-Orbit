import { isDeepStrictEqual } from 'node:util';
import { checkConversions, conversionRow, depositRows } from './preparations.mjs';
import { BASE_FEE } from '@stellar/stellar-sdk';
import { businessClock, checkBrowser } from './browser.mjs';
import { atomic, check, digest, fmt, parse } from './common.mjs';
import { boundary, guest, observeLedger, verifyDepositRecord, validateFixture } from './ledger.mjs';
import { checkThanks, NOT_OBSERVED, THANKS_TABLE, thanksCounts, thanksProvenance } from './replies.mjs';

const decimalToStroops = (value) => parse(typeof value === 'string' ? value : value.toFixed(7));

const names = new Set(
  'quote swap checking-swap ready declined-swap deposit checking-deposit declined-deposit resume funded active paid all-paid replied read saved closed expired refunded no-route blocked-issuer blocked-fee account-changed over-cap'.split(
    ' '
  )
);

// The step that stands for each refusal the server stores with a quote's key.
const REFUSALS = {
  no_route: 'no-route',
  wrong_issuer: 'blocked-issuer',
  insufficient_fee_balance: 'blocked-fee',
};

const timeOf = (m) => (typeof m.t === 'string' ? Date.parse(m.t) : m.t);

export function traceOf(milestones) {
  let previous = -Infinity;
  check(Array.isArray(milestones) && milestones.length, 'missing milestones');
  return milestones.map((m, i) => {
    const t = timeOf(m);
    check(
      Number.isFinite(t) &&
        t >= 0 &&
        t <= Number.MAX_SAFE_INTEGER &&
        t >= previous &&
        names.has(m.name) &&
        ['api', 'screen'].includes(m.seen) &&
        Object.keys(m).every((key) => ['t', 'name', 'seen'].includes(key)),
      'invalid or out-of-order milestone ' + (i + 1)
    );
    previous = t;
    return m.name;
  });
}

function checkJobs(f, event, jobs, entries) {
  const payouts = entries.filter(
    (e) => e.item.result === 'success' && ['credits', 'refunds'].includes(e.kind)
  );
  const codes = new Map(event.codes.map((c) => [c.id, c]));
  const ticketNumbers = new Map(Object.entries(f.tickets ?? {}).map(([n, id]) => [id, Number(n)]));
  for (const id of ticketNumbers.keys()) check(codes.has(id), 'unknown internal ticket id');
  const used = event.codes.filter((c) => c.status === 'USED');
  const claimed = new Set();
  let paid = 0n,
    spent = 0n,
    refunded = 0n;
  for (const job of jobs) {
    const p = job.payload;
    check(
      p.eventId === f.eventId &&
        p.projectId === f.projectId &&
        p.assetCode === 'XLM' &&
        ['REFUND', 'QR_EVENT', 'CLAIM_PASS'].includes(p.sponsorType),
      'unexpected payout job'
    );
    const amount = atomic(p.amountAtomic);
    const refund = p.sponsorType === 'REFUND';
    // The same amount is written twice in a job, and the worker pays by one of them.
    check(parse(p.amount) === amount, 'payout job names two different amounts');
    check(
      job.dedupeKey?.startsWith(refund ? 'refund:' + f.eventId + ':' : 'qr_payout:') &&
        (refund || job.dedupeKey === 'qr_payout:' + p.claimId),
      'payout job has the key of another claim'
    );
    // Gifts are paid in XLM on these copies: nothing of a conversion for the guest may be on the job.
    check(
      (p.requestedAsset ?? 'XLM') === 'XLM' &&
        !p.minReceiveAtomic &&
        !p.usdcTries &&
        !p.fallbackReason,
      'payout job asks for another asset or records a conversion'
    );
    const matches = payouts.filter((e) => e.hash === job.txHash);
    const entry = matches[0];
    check(
      !job.failedAt && matches.length === (job.confirmedAt ? 1 : 0),
      'payout status contradicts ledger'
    );
    if (entry) {
      check(
        entry.kind === (refund ? 'refunds' : 'credits') &&
          amount === parse(entry.item.amount) &&
          f.identities[entry.item.to] === p.recipient &&
          p.deliveredAsset === 'XLM' &&
          atomic(p.deliveredAmountAtomic) === amount,
        'ledger ' + entry.ledger + ' payout destination or amount mismatch'
      );
      // Signed and stored, then in a ledger (whose time is a whole second), then confirmed, with no error left.
      const closed = Date.parse(entry.closedAt);
      check(
        +job.submittedAt > 0 &&
          Math.floor(+job.submittedAt / 1000) * 1000 <= closed &&
          closed <= +job.confirmedAt &&
          +job.submittedAt <= +job.confirmedAt &&
          +job.processedAt >= +job.submittedAt &&
          !job.lastError,
        'ledger ' + entry.ledger + ' payout times or error contradict its confirmation'
      );
    } else
      check(
        !job.processedAt && p.deliveredAsset === undefined && p.deliveredAmountAtomic === undefined,
        'payout job says it was delivered, and no payment is on the ledger'
      );
    if (refund) {
      check(
        p.claimId === f.eventId && p.recipient === f.identities.host,
        'unknown refund recipient or event'
      );
      refunded += amount;
      continue;
    }
    const scan = p.sponsorType === 'QR_EVENT';
    const code = codes.get(scan ? p.claimId : p.codeId);
    check(
      code?.status === 'USED' && !claimed.has(code.id) && amount === event.amountAtomic,
      'invalid or repeated payout ticket'
    );
    const ticket = ticketNumbers.get(code.id);
    check(ticket && p.recipient === f.identities[guest(ticket)], 'wrong guest for ticket');
    claimed.add(code.id);
    const pass = event.project.claimPasses.find((p) => p.qrCodeId === code.id);
    check(
      scan
        ? !pass || pass.status !== 'REDEEMED'
        : pass?.status === 'REDEEMED' &&
            pass.id === p.claimId &&
            pass.walletAddress === p.recipient &&
            pass.claimTxHash === code.claimTxHash,
      'pass or guest mismatch'
    );
    check(code.claimTxHash === (entry?.hash ?? null), 'ticket receipt mismatch');
    if (entry) {
      check(entry.item.ticket === ticket, 'ledger ' + entry.ledger + ' wrong guest for ticket');
      paid += amount;
    }
    spent += amount;
  }
  for (const e of payouts)
    check(
      jobs.filter((j) => j.txHash === e.hash).length === 1,
      'ledger ' + e.ledger + ' missing or duplicate payout job'
    );
  check(
    used.length === claimed.size &&
      event.redeemed === used.length &&
      paid === event.paidAtomic &&
      spent === event.spentAtomic &&
      refunded === event.refundedAtomic,
    'payout jobs contradict funding ledger'
  );
}

// The server writes a settled reservation by the machine's clock in one place and by the copy's business clock in another
// (server/src/lib/clock.ts), so a time may stand on either of the clocks this case had.
const SLACK_MS = 2000; // a ledger's time is a whole second

/** No stored time lies before what it follows from, or after the reading itself. */
function checkTimes(f, event, jobs, close, snap, moves) {
  const { transactions } = snap.state;
  const opened = Date.parse(f.opening.at) - f.opening.offsetMs;
  const now = +snap.at - (snap.offsetMs ?? 0);
  const clocks = [0, f.opening.offsetMs, close.offsetMs, snap.offsetMs ?? 0, ...moves.map((move) => move.offsetMs)];
  const within = (time, from = opened, onClocks = clocks, to = now) =>
    onClocks.some((offset) => +time - offset >= from - SLACK_MS && +time - offset <= to + SLACK_MS);
  const closedAt = (hash) => (transactions[hash] ? Date.parse(transactions[hash].createdAt) : opened);
  const settled = (row, hash, what) =>
    check(!row.resolvedAt || within(row.resolvedAt, closedAt(hash)), what + ' was settled before its ledger or after this reading');
  for (const a of event.conversions) {
    const own = conversionRow(a);
    check(
      within(a.quotedAt, opened, clocks, transactions[own?.txHash] ? closedAt(own.txHash) : now),
      'a quote is older than this case, or newer than its conversion or this reading'
    );
    // Without a transaction a quote ends when its time is over, or when another quote or a deposit took its place.
    // At the close or by now: a runner sets the copy's clock back once its case is closed.
    const over = +a.expiresAt <= Math.max(Date.parse(close.at), +snap.at);
    const replaced =
      event.conversions.length > 1 || event.depositAttempts.length > 0 || event.deposits.some((d) => closedAt(d.txHash) > opened);
    check(a.state !== 'EXPIRED' || own || over || replaced, 'a quote is called expired before its time');
    // A conversion is complete with the deposit that funds from it, so not before that deposit's ledger.
    const last = a.state === 'COMPLETE' ? depositRows(a).find((row) => row.state === 'VERIFIED') : own;
    settled(a, last?.txHash, 'a conversion');
  }
  for (const row of event.depositAttempts) settled(row, row.txHash, 'a reservation');
  for (const d of event.deposits)
    check(within(d.createdAt, closedAt(d.txHash), [0]), 'a deposit was counted before its ledger or after this reading');
  for (const job of jobs)
    check(
      ['submittedAt', 'confirmedAt', 'processedAt'].every((name) => !job[name] || within(job[name], opened, [0])),
      'a payout job has a time from before this case or after this reading'
    );
}

/** A ticket is used by a payout (checkJobs), held by a saved spot, or free. Only a used one, or a collected spot, has a payment. */
function checkTickets(event) {
  const holds = new Set(event.project.claimPasses.filter((p) => p.status === 'ISSUED').map((p) => p.qrCodeId));
  check(
    event.codes.every((c) => c.status === 'USED' || (!c.claimTxHash && c.status === (holds.has(c.id) ? 'RESERVED' : 'ACTIVE'))),
    'a ticket is held by no saved spot, or has a payment though nobody used it'
  );
  check(
    event.project.claimPasses.every((p) => p.status === 'REDEEMED' || (!p.claimTxHash && !p.walletAddress)),
    'a saved spot names a guest or a payment though nobody collected it'
  );
}

function eventState(f, snap, close, entries, active, moves) {
  const { event, jobs } = snap;
  check(
    event.id === f.eventId &&
      event.projectId === f.projectId &&
      event.project.ownerWallet === f.identities.host &&
      event.depositMemo === f.memo &&
      event.project.status === close.status,
    'event changed or fixture mismatch'
  );
  const at = new Date(close.at);
  check(Number.isFinite(at.valueOf()), 'missing business time');
  const persisted = event.project.claimPasses;
  check(close.passes.length === persisted.length, 'saved pass count changed');
  const passes = close.passes.map((observed) => {
    const pass = persisted.find((p) => p.id === observed.id);
    const live = active?.passes.find((p) => p.id === observed.id);
    // A later case can advance the clock and sweep a formerly live hold.
    // Its original status and ticket link came from the closing DB read.
    const swept = pass?.status === 'EXPIRED' && pass.qrCodeId === null;
    check(
      pass &&
        pass.projectId === f.projectId &&
        pass.expiresAt.toISOString() === observed.expiresAt &&
        decimalToStroops(pass.reservedAmount) === event.amountAtomic &&
        ((pass.status === observed.status && pass.qrCodeId === observed.qrCodeId) ||
          (swept && observed.status === 'ISSUED')),
      'saved pass contradicts database'
    );
    const ticket = observed.qrCodeId ?? live?.qrCodeId;
    check(
      ticket &&
        Object.values(f.tickets ?? {}).includes(ticket) &&
        (!live || (live.qrCodeId === ticket && live.expiresAt === observed.expiresAt)),
      'unmapped saved ticket'
    );
    // As long as the spot is held, its ticket is, too: nobody else can collect it.
    check(
      pass.status !== 'ISSUED' || event.codes.find((c) => c.id === ticket)?.status === 'RESERVED',
      'held ticket is not reserved'
    );
    return { ...pass, status: observed.status };
  });
  const held = passes.filter((p) => p.status === 'ISSUED' && p.expiresAt >= at);
  // Independent of the application's funding summary. Verify gross from
  // deposits and spending from payout jobs before partitioning principal.
  const required = BigInt(event.poolSize) * event.amountAtomic;
  const liveHolds = held.reduce((n, p) => n + decimalToStroops(p.reservedAmount), 0n);
  const reserved = event.spentAtomic - event.paidAtomic + liveHolds;
  const remaining = event.fundedAtomic - event.refundedAtomic;
  const available = (remaining < required ? remaining : required) - event.paidAtomic - reserved;
  check(reserved >= 0n && available >= 0n, 'overcommitted event principal');
  const deposits = new Map();
  let prior = 0n,
    gross = 0n;
  for (const d of event.deposits) {
    check(!deposits.has(d.txHash), 'duplicate deposit identity');
    verifyDepositRecord(f, snap.state, d, close.ledger);
    deposits.set(d.txHash, d);
    if (d.ledger <= f.opening.ledger) prior += d.amountAtomic;
    gross += d.amountAtomic;
  }
  check(
    gross === event.fundedAtomic && prior === atomic(f.opening.fundedAtomic),
    'verified principal disagrees with deposits or opening'
  );
  const preparations = checkConversions(f, event, entries, snap.state, snap.latest, snap.policy);
  checkJobs(f, event, jobs, entries);
  checkTickets(event);
  const thanks = checkThanks(f, snap, entries);
  checkTimes(f, event, jobs, close, snap, moves);
  check(f.opening.status === 'DRAFT', 'case did not start in draft');
  // What the network keeps back of the host's account is the same at both ends, so the opening's two figures agree.
  check(
    parse(f.opening.host.xlm) - BigInt(f.opening.spendableAtomic) === parse(close.host.xlm) - BigInt(close.spendableAtomic),
    "the host's balance and what can be spent of it disagree at the opening"
  );
  if (active)
    check(
      active.status === 'ACTIVE' &&
        active.ledger >= f.opening.ledger &&
        active.ledger <= close.ledger &&
        ['ACTIVE', 'ENDED'].includes(close.status),
      'contradictory activation checkpoint'
    );
  check(close.status !== 'ENDED' || active, 'missing live ACTIVE checkpoint before close');
  const activationCount = Number(close.status === 'ACTIVE' || !!active);
  return {
    fields: {
      activationCount,
      ...thanksCounts(thanks),
      fundedXlm: fmt(gross),
      reservedXlm: fmt(reserved),
      uncommittedXlm: fmt(available),
    },
    at,
    thanks,
    jobs,
    passes,
    reserved,
    available,
    ...preparations,
    deposits,
    prior,
    required,
    event,
    active,
    feeBlocked: BigInt(f.opening.spendableAtomic) < 2n * BigInt(BASE_FEE),
  };
}

export function checkWalletProof(before, after) {
  check(
    before &&
      after &&
      before.QrEvent &&
      before.EventDeposit &&
      before.EventDepositAttempt &&
      before.EventDepositCursor &&
      before.StudioConversion &&
      before.Envelope &&
      before.SwapReceipt &&
      isDeepStrictEqual(before, after),
    'event, gift, deposit or related database records changed'
  );
}

function walletState(f, close) {
  checkWalletProof(f.opening.versions, close.versions);
  // No event is in scope. Zero principal follows from the before/after
  // equality proof, independent of any existing events on this copy. So do
  // the thank-yous and alerts: no row of either was added, changed or removed.
  const thanks = close.versions[THANKS_TABLE] && close.versions.Notification ? [] : null;
  return {
    thanks,
    fields: {
      activationCount: 0,
      ...thanksCounts(thanks),
      fundedXlm: fmt(0n),
      reservedXlm: fmt(0n),
      uncommittedXlm: fmt(0n),
    },
  };
}

// Consume submissions and payments in ledger order. A repeated click must
// not silently consume an earlier receipt twice. Intermediate screens can
// only corroborate a persisted preparation, never prove financial success.
function crossCheck(row, entries, db, milestones, declined, business) {
  // Included failures have fees but cannot support a paid/refunded milestone.
  entries = entries.filter(
    (e) => !['credits', 'refunds'].includes(e.kind) || e.item.result === 'success'
  );
  const screenOnly = new Set();
  const refusal = (code) => db.event?.quoteReplies?.some((r) => r.errorCode === code);
  let repetitions = 0;
  let previous;

  const { event, attempts, passes, active, thanks } = db;
  const credited = new Set(); // payments to guests the trace has come to
  const replied = new Set();
  const opened = new Set();
  // The oldest thank-you this step can mean: of a guest already paid by then, and not used by an earlier step.
  const thank = (name, used, fits) => {
    check(thanks, name + ' ' + NOT_OBSERVED);
    const row = thanks.find((r) => !used.has(r) && fits(r));
    if (row) used.add(row);
    return !!row;
  };
  let i = 0,
    lastSwap,
    lastDeposit,
    ready = false,
    needsReady = false,
    activated = false,
    closed = false,
    verified = false;
  let funded = db.prior,
    saved = 0,
    paid = 0;
  const next = (kind, name) => {
    if (repetitions) {
      check(previous.kind === kind, 'missing repeated submission milestone');
      repetitions--;
      return previous;
    }
    const e = entries[i++];
    check(e?.kind === kind, name + ' milestone lacks matching ledger operation in order');
    previous = e;
    if (kind === 'swapAttempts' || kind === 'deposits') repetitions = e.submissions - 1;
    return e;
  };
  const counted = new Set();
  for (const [index, name] of row.trace.entries()) {
    const onScreen = milestones[index].seen === 'screen';
    const shownAt = business(timeOf(milestones[index]));
    if (
      [
        'checking-swap',
        'checking-deposit',
        'declined-deposit',
        'declined-swap',
        'account-changed',
        'resume',
      ].includes(name)
    )
      screenOnly.add(name);
    let ok = false;
    switch (name) {
      case 'quote':
        ok = row.routeReads > 0 && (!event || event.conversions.length > 0);
        break;
      case 'swap':
        lastSwap = next('swapAttempts', name);
        if (lastSwap.item.result === 'success') needsReady = true;
        ready = false;
        ok = true;
        break;
      case 'checking-swap':
        ok = lastSwap && !ready && attempts?.has(lastSwap.hash);
        break;
      case 'ready':
        ok =
          lastSwap?.item.result === 'success' &&
          !ready &&
          (!event ||
            ['CONVERTED', 'COMPLETE', 'CLOSED'].includes(attempts.get(lastSwap.hash)?.state));
        ready = true;
        needsReady = false;
        break;
      case 'over-cap':
        ok =
          lastSwap?.item.result === 'over-sendmax' &&
          attempts?.get(lastSwap.hash)?.state === 'FAILED';
        break;
      case 'deposit':
        check(!needsReady, 'deposit before ready milestone');
        lastDeposit = next('deposits', name);
        verified = false;
        if (db.deposits?.has(lastDeposit.hash) && !counted.has(lastDeposit.hash)) {
          funded += parse(lastDeposit.item.amount);
          counted.add(lastDeposit.hash);
        }
        ok = !!event;
        break;
      case 'checking-deposit':
        // The deposit being checked is one a conversion funds through: a row linked to it.
        ok = !verified && lastDeposit && db.linked?.has(lastDeposit.hash);
        break;
      case 'funded':
        ok = event && db.required > 0n && funded >= db.required;
        verified = true;
        break;
      case 'active':
        ok =
          !activated &&
          row.activationCount === 1 &&
          funded >= db.required &&
          (!active || !lastDeposit || active.ledger >= lastDeposit.ledger);
        activated = true;
        break;
      case 'paid':
        credited.add(next('credits', name).hash);
        paid++;
        // Once the event has ended, a gift is collected with a saved spot only.
        ok = activated && (!closed || db.jobs.some((j) => j.txHash === previous.hash && j.payload.sponsorType === 'CLAIM_PASS'));
        break;
      case 'all-paid':
        while (entries[i]?.kind === 'credits') {
          credited.add(entries[i++].hash);
          paid++;
        }
        ok = activated && paid === event.poolSize && paid === event.redeemed;
        break;
      case 'saved':
        ok = activated && !closed && ++saved <= passes.length;
        break;
      case 'closed':
        ok = activated && !closed && event?.project.status === 'ENDED';
        closed = true;
        break;
      case 'expired':
        // Whatever the state says, the time must have passed when the page said so: a quote is EXPIRED for other reasons as well.
        ok = saved
          ? passes.some((p) => p.status !== 'REDEEMED' && +p.expiresAt < shownAt)
          : event?.conversions.some((a) => ['QUOTED', 'EXPIRED'].includes(a.state) && +a.expiresAt <= shownAt);
        break;
      case 'refunded':
        next('refunds', name);
        ok = closed;
        break;
      case 'declined-deposit':
        ok =
          ready &&
          !lastDeposit &&
          (declined?.index === index
            ? declined.conversionHash === lastSwap.hash
            : db.unusedDeposits?.has(lastSwap.hash));
        break;
      case 'resume':
        ok =
          ready &&
          !lastDeposit &&
          ['CONVERTED', 'COMPLETE', 'CLOSED'].includes(attempts?.get(lastSwap.hash)?.state);
        break;
      case 'declined-swap':
        ok = !lastSwap && (declined?.index === index || db.unusedSwaps?.size > 0);
        break;
      case 'account-changed':
        ok =
          !lastSwap &&
          event?.conversions.some((a) => ['QUOTED', 'PREPARED', 'EXPIRED'].includes(a.state));
        break;
      case 'no-route':
        ok =
          row.routeReads > 0 && event?.conversions.length === 0 && !lastSwap && refusal('no_route');
        break;
      case 'blocked-issuer':
      case 'blocked-fee': {
        const recorded = refusal(
          name === 'blocked-fee' ? 'insufficient_fee_balance' : 'wrong_issuer'
        );
        if (!recorded && onScreen) screenOnly.add(name);
        ok =
          (recorded || onScreen) &&
          row.routeReads === 0 &&
          event?.conversions.length === 0 &&
          !lastSwap &&
          (name !== 'blocked-fee' || db.feeBlocked);
        break;
      }
      case 'replied':
        ok = thank(name, replied, (r) => credited.has(r.hash));
        break;
      case 'read':
        ok = thank(name, opened, (r) => replied.has(r) && r.readAt);
        break;
    }
    check(ok, name + ' contradicts ledger or persisted state');
  }
  check(!repetitions, 'missing repeated submission milestone');
  check(
    (event?.quoteReplies ?? []).every((r) => row.trace.includes(REFUSALS[r.errorCode])),
    'the server stored a refusal the trace does not mention'
  );
  check(i === entries.length, 'unreported ledger ' + entries[i]?.ledger + ' operation');
  check(
    !thanks || (replied.size === thanks.length && opened.size === thanks.filter((r) => r.readAt).length),
    'a thank-you or its reading is absent from the trace'
  );
  check(
    Number(activated) === row.activationCount && closed === (event?.project.status === 'ENDED'),
    'activation or closure absent from trace'
  );
  return [...screenOnly];
}

/** What a case shows under names that say nothing by themselves: enough to see that two cases share none of it. */
function identityOf(f, snap) {
  const alias = (kind, value) => (value ? digest([kind, value]).slice(0, 24) : null);
  check(typeof snap.run === 'string' && snap.run, 'the copy did not name its ledger and database');
  return {
    run: alias('run', snap.run),
    event: alias('event', f.eventId),
    project: alias('project', f.projectId),
    tickets: (snap.event?.codes ?? []).map((code) => alias('ticket', code.id)), // every one, also those nobody uses here
  };
}

/**
 * `browser` is what the pages showed and sent (browser.mjs). Every case with an event needs it at its close.
 * A checkpoint in the middle of a case passes null: the pages are not finished then.
 */
export function normalize(f, milestones, snap, context, { closing, active, declined, browser } = {}) {
  validateFixture(f, context);
  const close = closing ?? boundary(f, snap);
  const trace = traceOf(milestones);
  if (trace.includes('closed')) check(close.status === 'ENDED', 'closed contradicts project state');
  const { row, entries, submissions } = observeLedger(f, snap, close);
  const db =
    f.case === 'wallet-only' ? walletState(f, close) : eventState(f, snap, close, entries, active, browser?.clock ?? []);
  Object.assign(row, db.fields, { trace });
  // The copy's business time of any moment of the case, by the moves of its clock that the runner wrote down.
  const business =
    f.case === 'wallet-only' || !browser
      ? (time) => time + close.offsetMs
      : businessClock([f.opening, active, declined?.closing, close].filter(Boolean), browser.clock);
  const real = (point) => Date.parse(point.at) - point.offsetMs;
  check(
    milestones.every((m) => timeOf(m) >= real(f.opening) - SLACK_MS && timeOf(m) <= real(close) + SLACK_MS),
    'a milestone lies before the opening or after the close'
  );
  const screenOnly = crossCheck(row, entries, db, milestones, declined, business);
  const pages =
    f.case === 'wallet-only' || browser === null
      ? null
      : checkBrowser(f, browser, { row, entries, db, close, jobs: snap.jobs, milestones, screenOnly, business });
  const provenance = {
    id: row.id,
    identity: identityOf(f, snap),
    ...(db.event
      ? { gifts: { tickets: db.event.poolSize, each: fmt(db.event.amountAtomic) } }
      : {}),
    submissions,
    // Paid and verified while the case was set up, before the opening: no deposit of the row, and still used by this case.
    setupDeposits: [...(db.deposits?.values() ?? [])].filter((d) => d.ledger <= f.opening.ledger).map((d) => 'tx-' + d.txHash),
    screenOnly,
    ...(pages ? { pages } : {}),
    ...(declined ? { declineLedger: declined.closing.ledger } : {}),
    // What each credited deposit funded from: the conversion its reservation is linked to, or no conversion
    // (a plain payment, or one made outside the app). A payment after a conversion is not its second
    // approval unless a row says so.
    ...(db.deposits
      ? {
          fundedFrom: Object.fromEntries(
            entries
              .filter((e) => e.kind === 'deposits' && db.deposits.has(e.hash))
              .map((e) => [
                e.item.tx,
                db.linked.has(e.hash) ? 'tx-' + db.linked.get(e.hash) : 'no conversion',
              ])
          ),
        }
      : {}),
    activationCount: 'observed status transition, not API calls',
    ...thanksProvenance(db.thanks),
    routeReads: 'endpoint counters only, caller unknown',
  };
  return { row, provenance };
}