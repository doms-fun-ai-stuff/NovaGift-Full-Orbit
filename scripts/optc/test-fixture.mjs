// Synthetic, socket-free exercise of the real simulator. Only the selected
// database columns are stand-ins. Nothing here is an acceptance-run export.
import {
  Account,
  Asset,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { conversionFixture } from '../rig/lib/conversion-fixture.mjs';
import { captureOpening, caseResult, checkpoint } from './export-evidence.mjs';
import { guest } from './ledger.mjs';
import { fmt, parse } from './common.mjs';
import { walletProof } from './rig.mjs';

export const build = 'abc1234def';
const offset = 719;
// hostThanks: how many thank-yous the host has at the opening, or null for a build that stores none.
// The pages' record (browser.json) is made up from the same ledger and rows, so that it agrees with them as an honest
// runner's would. A test that wants it to say something else changes it in s.pages(record).
const PROJECT = '/api/qr/projects/<id>';
const asks = (method, path, status, error = null) => ({ method, path: PROJECT + path, status, error });
const QUOTE = ['POST', '/funding/conversions/quote', 422];
const REQUESTS = {
  'blocked-issuer': [asks(...QUOTE, 'wrong_issuer')],
  'blocked-fee': [asks(...QUOTE, 'insufficient_fee_balance')],
  'no-route': [asks(...QUOTE, 'no_route')],
  'account-changed': [asks('GET', '', 403, 'forbidden')],
  resume: [asks('GET', '/funding', 200)],
  expired: [asks('GET', '/funding', 200)],
  active: [asks('POST', '/activate', 200)],
};
const SPOT_EXPIRED = [asks('GET', '', 200), asks('GET', '/claim-passes', 200)];
const short = (value, keep) => value.slice(0, keep) + '…' + value.slice(-keep);

export async function scenario({ id = 'maya', pool = 2, prior = '0', existing = 0, hostThanks = 0 } = {}) {
  const sim = conversionFixture();
  const { host, distribution, ledger, issuer, asset } = sim;
  await sim.control('path-requests');
  const ctx = { build, offset, id };
  const identities = { host: host.publicKey(), distribution: distribution.publicKey(), issuer };
  const tickets = {};
  const codes = [];
  for (let n = 1; n <= pool; n++) {
    identities[guest(n)] = Keypair.random().publicKey();
    tickets[n] = 'internal-' + n;
    codes.push({ id: tickets[n], status: 'ACTIVE', claimTxHash: null, claimPass: null });
    if (n <= existing)
      ledger.state.accounts[identities[guest(n)]] = {
        balance: '50000000',
        sequence: '1',
        trustlines: {},
      };
  }
  const raw = {
    case: id,
    build,
    rigOffset: offset,
    identities,
    tickets,
    networkPassphrase: ledger.state.networkPassphrase,
    projectId: 'project',
    eventId: 'event',
    memo: 'NG-ABCDEFGHIJ',
  };
  const project = {
    claimPasses: [],
    ownerWallet: identities.host,
    kind: 'QR_EVENT',
    assetCode: 'XLM',
    status: 'DRAFT',
  };
  const event = {
    id: raw.eventId,
    projectId: raw.projectId,
    depositMemo: raw.memo,
    project,
    codes,
    conversions: [],
    quoteReplies: [],
    deposits: [],
    fundedAtomic: 0n,
    amountAtomic: parse('3'),
    paidAtomic: 0n,
    spentAtomic: 0n,
    refundedAtomic: 0n,
    poolSize: pool,
    redeemed: 0,
    /** Every row, the linked ones and the plain deposits, as one read of the table gives them. */
    get depositAttempts() {
      return [...this.conversions.flatMap((a) => a.attempts), ...plain];
    },
  };
  const jobs = [];
  const plain = []; // the app's deposits that name no conversion
  const moves = []; // of the copy's business clock
  const sent = new Set(); // transactions the organizer's page sent
  const declined = []; // [kind, row] of each request declined in the wallet's window
  const offsetNow = () => moves.at(-1)?.offsetMs ?? 0;
  // Something always happens after what came before it, also within one millisecond.
  let last = 0;
  const now = () => {
    for (let i = 0; Date.now() <= last && i < 1e6; i++); // a mocked clock stands still: go on without it
    return (last = Math.max(Date.now(), last + 1));
  };
  const snap = {
    run: 'rig-' + Keypair.random().publicKey(),
    state: ledger.state,
    // The newest ledger of all: an empty close moves it and writes nothing into the state.
    get latest() {
      return { sequence: ledger.latest.sequence, closedAt: ledger.latest.closedAt };
    },
    distribution: identities.distribution,
    // What the copy's settings say a conversion may cost above its quote, and how long a quote lives (the server's defaults).
    policy: { toleranceBps: 50, quoteSeconds: 30 },
    event,
    jobs,
    /** The business time. Setting it moves the copy's clock, which the runner writes down. */
    get at() {
      last = Math.max(Date.now(), last);
      return new Date(last + offsetNow());
    },
    set at(value) {
      const t = now();
      moves.push({ t, offsetMs: +value - t });
    },
    get offsetMs() {
      return offsetNow();
    },
    // What replies.mjs reads of the guests' thank-yous: rows with their alerts, and all the host's bell can show.
    thanks: hostThanks === null ? null : { rows: [], visible: hostThanks },
  };
  const trace = [];
  const requested = new Map(); // milestone -> what the page asked of the server before it
  /** requests: what the page asked of the server, when it is not what an honest page asks before such a step. */
  const mark = (name, { requests } = {}) => {
    const milestone = { name, t: now(), seen: 'api' };
    trace.push(milestone);
    const spot = name === 'expired' && trace.some((m) => m.name === 'saved');
    requested.set(milestone, structuredClone(requests ?? (spot ? SPOT_EXPIRED : REQUESTS[name]) ?? []));
    const kind = { 'declined-swap': 'CONVERSION', 'declined-deposit': 'DEPOSIT' }[name];
    const row = kind && event.depositAttempts.findLast((r) => r.kind === kind && r.state === 'PREPARED');
    if (row) declined.push([kind, row]);
  };
  const buildTransaction = (signer, op, memo, extra, maxTime) => {
    const key = signer.publicKey();
    const b = new TransactionBuilder(new Account(key, ledger.account(key).sequence), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    }).addOperation(op);
    if (memo) b.addMemo(Memo.text(memo));
    if (extra) b.addOperation(extra);
    return (maxTime ? b.setTimebounds(0, maxTime) : b.setTimeout(30)).build();
  };
  const submit = (signer, op, memo, extra, maxTime) => {
    const tx = buildTransaction(signer, op, memo, extra, maxTime);
    tx.sign(signer);
    return ledger.submit(tx.toXDR()).record;
  };
  const payment = (destination, amount) =>
    Operation.payment({ destination, asset: Asset.native(), amount });
  // A row of EventDepositAttempt as rig.mjs selects it, from a built transaction or from a ledger record.
  const row = (kind, state, amountAtomic, tx) => ({
    kind,
    route: 'USDC',
    conversionId: 'conversion',
    state,
    eventId: raw.eventId,
    ownerWallet: identities.host,
    network: Networks.TESTNET,
    txHash: tx.hash,
    sequence: BigInt(tx.sequence),
    amountAtomic,
    feeAtomic: BigInt(tx.fee),
    validUntil: new Date(Number(tx.maxTime) * 1000),
    resultCode: null,
    feeChargedAtomic: null,
    ledger: null,
    resolvedAt: state === 'PREPARED' ? null : new Date(),
  });
  const built = (tx) => ({
    hash: tx.hash().toString('hex'),
    sequence: tx.sequence,
    fee: tx.fee,
    maxTime: tx.timeBounds.maxTime,
  });
  const landed = (r) => ({
    hash: r.hash,
    sequence: r.sourceAccountSequence,
    fee: r.maxFee,
    maxTime: r.maxTime,
  });
  /** The linked deposit row the server would hold for a payment that is on the ledger (the trigger's VERIFIED, or FAILED). */
  function depositRow(a, r, state = r.successful ? 'VERIFIED' : 'FAILED') {
    const amount = parse(r.operations[0].amount);
    const settled = Object.assign(row('DEPOSIT', state, amount, landed(r)), { ledger: r.ledger });
    if (state === 'FAILED')
      Object.assign(settled, {
        feeChargedAtomic: BigInt(r.feeCharged),
        resultCode: 'payment' + r.operations[0].code.slice(3).replace(/(^|_)([a-z])/g, (_, _b, c) => c.toUpperCase()),
      });
    a.attempts.push(settled);
    return settled;
  }
  function deposit(amount = '6', setup = false) {
    const r = submit(host, payment(identities.distribution, amount), raw.memo);
    if (!r.successful) throw new Error('test deposit rejected');
    if (!setup) sent.add(r.hash);
    event.fundedAtomic += parse(amount);
    event.deposits.push({
      txHash: r.hash,
      amountAtomic: parse(amount),
      ledger: r.ledger,
      createdAt: new Date(),
      source: identities.host,
    });
    // As the server links it: a deposit funds from the project's latest CONVERTED conversion, which the
    // recording of the deposit then completes.
    const a = event.conversions.at(-1);
    if (a?.state === 'CONVERTED') {
      // The very transaction that was released (a retry of the same approval) settles its own row.
      const live = a.attempts.find((x) => x.kind === 'DEPOSIT' && x.txHash === r.hash);
      if (live) Object.assign(live, { state: 'VERIFIED', ledger: r.ledger, resolvedAt: new Date() });
      else depositRow(a, r);
      Object.assign(a, { state: 'COMPLETE', resolvedAt: new Date() });
    } else if (!setup)
      plain.push(
        Object.assign(row('DEPOSIT', 'VERIFIED', parse(amount), landed(r)), {
          route: 'XLM',
          conversionId: null,
          ledger: r.ledger,
        })
      );
    if (!setup) mark('deposit');
    return r;
  }
  if (prior !== '0') deposit(prior, true);
  const f = captureOpening(raw, snap);
  let active;
  function activate() {
    project.status = 'ACTIVE';
    mark('active');
    active = checkpoint(f, snap);
  }
  async function quote(amount = '6') {
    const q = await sim.request(
      '/paths/strict-receive?source_assets=' +
        encodeURIComponent(asset.toString()) +
        '&destination_asset_type=native&destination_amount=' +
        amount
    );
    const [price] = (await q.json())._embedded.records;
    if (!price) {
      event.quoteReplies.push({ errorCode: 'no_route' });
      mark('no-route');
      return;
    }
    const estimate = parse(price.source_amount);
    const quotedAt = snap.at;
    const a = {
      state: 'QUOTED',
      ownerWallet: identities.host,
      network: Networks.TESTNET,
      issuer,
      ledger: null,
      actualSourceAtomic: null,
      feeChargedAtomic: null,
      failureCode: null,
      resolvedAt: null,
      destAtomic: parse(amount),
      estimatedSourceAtomic: estimate,
      networkFeeAtomic: 100n,
      depositFeeAtomic: 100n,
      toleranceBps: 50,
      quotedAt,
      expiresAt: new Date(+quotedAt + 30000),
      sendMaxAtomic: (estimate * 10050n + 9999n) / 10000n,
      attempts: [],
    };
    event.conversions.push(a);
    mark('quote');
    return a;
  }
  const swapOperation = (a) =>
    Operation.pathPaymentStrictReceive({
      source: identities.host,
      destination: identities.host,
      sendAsset: asset,
      sendMax: fmt(a.sendMaxAtomic),
      destAsset: Asset.native(),
      destAmount: fmt(a.destAtomic),
      path: [],
    });
  const maxTime = (a) => Math.floor(+a.expiresAt / 1000) - 1;
  function prepareSwap(a) {
    const tx = buildTransaction(host, swapOperation(a), null, null, maxTime(a));
    a.attempts.push(row('CONVERSION', 'PREPARED', a.destAtomic, built(tx)));
    a.state = 'PREPARED';
  }
  function prepareDeposit(a) {
    const tx = buildTransaction(
      host,
      payment(identities.distribution, fmt(a.destAtomic)),
      raw.memo
    );
    const released = row('DEPOSIT', 'PREPARED', a.destAtomic, built(tx));
    a.attempts.push(released);
    return released;
  }
  async function swap({ amount = '6', execution, prepared } = {}) {
    const a = prepared ?? (await quote(amount));
    if (execution)
      await sim.control('market', { strictReceiveRate: { usdc: execution, xlm: amount } });
    const before = BigInt(ledger.account(identities.host).trustlines[sim.key].balance);
    const r = submit(host, swapOperation(a), null, null, maxTime(a));
    sent.add(r.hash);
    mark('swap');
    const after = BigInt(ledger.account(identities.host).trustlines[sim.key].balance);
    // Horizon's name for a failure (op_over_source_max), on the conversion and on its row.
    const failureCode = r.successful ? null : r.operations[0].code;
    Object.assign(a, {
      state: r.successful ? 'CONVERTED' : 'FAILED',
      actualSourceAtomic: r.successful ? before - after : null,
      ledger: r.ledger,
      feeChargedAtomic: BigInt(r.feeCharged),
      failureCode,
      resolvedAt: new Date(),
    });
    const own = a.attempts.find((x) => x.kind === 'CONVERSION') ?? row('CONVERSION', 'PREPARED', a.destAtomic, landed(r));
    if (!a.attempts.includes(own)) a.attempts.push(own);
    Object.assign(own, {
      state: r.successful ? 'VERIFIED' : 'FAILED',
      ledger: r.ledger,
      feeChargedAtomic: BigInt(r.feeCharged),
      resultCode: failureCode,
      resolvedAt: new Date(),
    });
    return r;
  }
  function save(n = 2) {
    codes[n - 1].status = 'RESERVED';
    codes[n - 1].claimPass = {
      id: 'pass-' + n,
      qrCodeId: tickets[n],
      projectId: event.projectId,
      status: 'ISSUED',
      expiresAt: new Date(snap.at.valueOf() + 5000),
      reservedAmount: '3',
      claimTxHash: null,
      walletAddress: null,
    };
    project.claimPasses.push(codes[n - 1].claimPass);
    active = checkpoint(f, snap);
    mark('saved');
  }
  function payout(n) {
    const code = n ? codes[n - 1] : null;
    const pass = code?.claimPass;
    const recipient = n ? identities[guest(n)] : identities.host;
    const op = ledger.account(recipient)
      ? payment(recipient, '3')
      : Operation.createAccount({ destination: recipient, startingBalance: '3' });
    const submittedAt = new Date(now());
    const r = submit(distribution, op);
    if (!r.successful) throw new Error('test payout rejected');
    const payload = {
      eventId: event.id,
      projectId: event.projectId,
      sponsorType: pass ? 'CLAIM_PASS' : n ? 'QR_EVENT' : 'REFUND',
      claimId: pass?.id ?? code?.id ?? event.id,
      recipient,
      assetCode: 'XLM',
      amount: fmt(event.amountAtomic),
      amountAtomic: String(event.amountAtomic),
      requestedAsset: 'XLM',
      deliveredAsset: 'XLM',
      deliveredAmountAtomic: String(event.amountAtomic),
    };
    const confirmedAt = new Date(+submittedAt + 1000);
    jobs.push({
      id: 'job-' + jobs.length,
      dedupeKey: n ? 'qr_payout:' + payload.claimId : 'refund:' + event.id + ':' + jobs.length,
      txHash: r.hash,
      submittedAt,
      confirmedAt,
      processedAt: confirmedAt,
      failedAt: null,
      lastError: null,
      payload,
    });
    if (n) {
      Object.assign(code, { status: 'USED', claimTxHash: r.hash });
      if (pass) {
        payload.codeId = code.id;
        Object.assign(pass, { status: 'REDEEMED', walletAddress: recipient, claimTxHash: r.hash });
      }
      event.redeemed++;
      event.paidAtomic += event.amountAtomic;
      event.spentAtomic += event.amountAtomic;
    } else event.refundedAtomic += event.amountAtomic;
    return r;
  }
  /** The thank-you of guest n, as the server saves it once that guest's payment is confirmed. */
  function thank(n = 1) {
    const payment = jobs.find((j) => (j.payload.codeId ?? j.payload.claimId) === tickets[n]);
    const row = {
      ticket: tickets[n],
      payout: payment.id,
      alert: 'alert-' + n,
      at: new Date(+payment.confirmedAt + 500),
      type: 'THANK_YOU',
      wallet: identities.host,
      read: false,
      readAt: null,
    };
    snap.thanks.rows.push(row);
    snap.thanks.visible++;
    mark('replied');
    return row;
  }
  /** The host opens the alert of a thank-you. */
  function openThanks(row) {
    Object.assign(row, { read: true, readAt: new Date(+row.at + 1000) });
    mark('read');
  }
  /** What an honest runner writes of the pages, for the ledger and the rows as they are now. */
  function pages() {
    const rows = event.depositAttempts;
    const count = (hash) => ledger.state.submissions[hash];
    const handed = Object.fromEntries(
      [...new Set([...sent, ...rows.filter((r) => count(r.txHash)).map((r) => r.txHash)])].map((hash) => [hash, count(hash)])
    );
    const window = (answer) => (row) => {
      const conversion = row.kind === 'CONVERSION';
      const a = conversion && event.conversions.find((c) => c.attempts.includes(row));
      return {
        kind: conversion ? 'conversion' : 'payment',
        answer,
        tx: row.txHash,
        amountXlm: fmt(row.amountAtomic),
        maxUsdc: a ? fmt(a.sendMaxAtomic) : null,
        feeXlm: fmt(row.feeAtomic),
        from: identities.host,
        to: conversion ? null : identities.distribution,
        memo: conversion ? null : raw.memo,
      };
    };
    const wallet = [
      ...declined.map(([, row]) => window('declined')(row)),
      ...rows.filter((r) => handed[r.txHash]).map(window('approved')),
    ];
    const kinds = (kind) => wallet.filter((w) => w.kind === kind).length;
    const landedRecords = Object.values(ledger.state.transactions).filter(
      (r) => r.successful && r.operations.length && r.ledger > f.opening.ledger
    );
    const name = (key) => Object.keys(identities).find((n) => identities[n] === key);
    const receipts = [];
    for (const r of landedRecords) {
      const [op] = r.operations;
      const a = event.conversions.find((c) => c.attempts.some((x) => x.kind === 'CONVERSION' && x.txHash === r.hash));
      if (a?.actualSourceAtomic)
        receipts.push({ page: 'host', of: 'conversion', tx: r.hash, amountXlm: fmt(a.destAtomic), spentUsdc: fmt(a.actualSourceAtomic), feeXlm: fmt(a.feeChargedAtomic), to: null });
      const job = jobs.find((j) => j.txHash === r.hash);
      if (job && job.payload.sponsorType !== 'REFUND')
        receipts.push({ page: name(job.payload.recipient), of: 'gift', tx: r.hash, amountXlm: op.amount ?? op.startingBalance ?? fmt(event.amountAtomic), spentUsdc: null, feeXlm: null, to: short(job.payload.recipient, 4) });
      if (sent.has(r.hash) && event.deposits.some((d) => d.txHash === r.hash))
        receipts.push({ page: 'host', of: 'deposit', tx: r.hash, amountXlm: op.amount, spentUsdc: null, feeXlm: null, to: null });
    }
    // Each request in the window, and what was sent after it, belongs to the step it led to.
    const steps = trace.map((m) => ({ name: m.name, requests: requested.get(m) ?? [], asked: 0, handed: 0 }));
    for (const w of wallet) {
      const name = (w.answer === 'declined' ? 'declined-' : '') + (w.kind === 'conversion' ? 'swap' : 'deposit');
      (steps.find((x) => x.name === name) ?? steps[0]).asked += 1;
    }
    let toSend = Object.values(handed).reduce((sum, n) => sum + n, 0);
    for (const step of steps) if (['swap', 'deposit'].includes(step.name) && toSend) toSend -= step.handed = 1;
    if (toSend) steps.at(-1).handed += toSend;
    const refund = jobs.findLast((j) => j.payload.sponsorType === 'REFUND');
    const held = project.claimPasses.filter((p) => p.status === 'ISSUED' && p.expiresAt >= snap.at).length;
    const reserved = event.spentAtomic - event.paidAtomic + BigInt(held) * event.amountAtomic;
    const free = event.fundedAtomic - event.refundedAtomic;
    const required = BigInt(event.poolSize) * event.amountAtomic;
    return {
      schema: 1,
      event: { gifts: pool, giftXlm: '3' },
      clock: moves.map((move) => ({ ...move })),
      quotes: event.conversions.map((a) => ({
        receiveXlm: fmt(a.destAtomic),
        estimateUsdc: fmt(a.estimatedSourceAtomic),
        maxUsdc: fmt(a.sendMaxAtomic),
        feeXlm: fmt(a.networkFeeAtomic),
        depositFeeXlm: fmt(a.depositFeeAtomic),
      })),
      wallet,
      asked: { conversions: kinds('conversion'), payments: kinds('payment'), other: 0 },
      handed,
      receipts,
      eventPage: {
        deposits: event.deposits.map((d) => ({ amountXlm: fmt(d.amountAtomic), ledger: d.ledger, tx: short(d.txHash, 6) })),
        payouts: jobs.map((j) => ({
          kind: { QR_EVENT: 'Ticket', CLAIM_PASS: 'Saved spot', REFUND: 'Refund to you' }[j.payload.sponsorType],
          status: j.confirmedAt ? 'confirmed' : 'queued',
          amountXlm: fmt(BigInt(j.payload.amountAtomic)),
          to: short(j.payload.recipient, 4),
          tx: j.txHash ? short(j.txHash, 6) : null,
        })),
        refund: refund ? { status: 'confirmed', amountXlm: fmt(BigInt(refund.payload.amountAtomic)) } : null,
        budget: {
          fundedXlm: fmt(event.fundedAtomic),
          paidXlm: fmt(event.paidAtomic),
          reservedXlm: fmt(reserved),
          availableXlm: fmt((free < required ? free : required) - event.paidAtomic - reserved),
          refundedXlm: fmt(event.refundedAtomic),
        },
      },
      thanks: {
        sent: (snap.thanks?.rows ?? []).map((r) => ({
          by: guest(Number(Object.keys(tickets).find((n) => tickets[n] === r.ticket) ?? 1)),
          t: +r.at - 100,
          until: +r.at + 100,
          status: 200,
          created: true,
        })),
        opened: (snap.thanks?.rows ?? [])
          .filter((r) => r.readAt)
          .map((r) => ({ alert: r.alert, t: +r.readAt - 100, until: +r.readAt + 100, status: 200 })),
        markedAllRead: 0,
      },
      network: steps,
    };
  }
  const written = new Map(); // closing checkpoint -> the pages' record: it is written once, before the close
  let alter = (record) => record;
  /**
   * The case's result. `saved` is its closing checkpoint: the pages' record is then the one written before it.
   * checks: the case's own checkpoints ({ active, declined, browser }) when a test needs others.
   */
  const result = (saved, checks) => {
    const browser = saved ? written.get(saved.fingerprint) : alter(pages());
    const made = caseResult(f, trace, snap, ctx, { active, saved, browser, ...checks });
    written.set(made.fingerprint, browser);
    return made;
  };
  return {
    ...sim,
    ctx,
    f,
    event,
    snap,
    trace,
    mark,
    submit,
    payment,
    deposit,
    activate,
    quote,
    prepareSwap,
    prepareDeposit,
    depositRow,
    swap,
    save,
    payout,
    thank,
    openThanks,
    result,
    /** Changes what the pages' record says, from here on. */
    pages: (change) => {
      alter = (record) => (change(record), record);
    },
    browser: () => alter(pages()),
    row: () => result().row,
    close: () => {
      project.status = 'ENDED';
      mark('closed');
    },
  };
}

export async function walletScenario() {
  const sim = conversionFixture();
  await sim.control('path-requests');
  const db = {
    QrEvent: [{ id: 'existing', version: '1' }],
    EventDepositCursor: [{ eventId: 'existing', version: '1' }],
    EventThankYou: [{ id: 'ticket', version: '1' }], // delete it for a build without the table
  };
  const rig = {
    base: sim.base,
    offset,
    request: sim.request,
    sample: async () => ({
      state: structuredClone(sim.ledger.state),
      at: new Date(),
      offsetMs: 0,
      run: 'rig-wallet',
      distribution: sim.distribution.publicKey(),
      versions: await walletProof({
        $queryRawUnsafe: async (sql) =>
          sql.includes('to_regclass')
            ? [{ present: 'EventThankYou' in db }]
            : db[/FROM "(\w+)"/.exec(sql)[1]] ?? [],
      }),
    }),
  };
  const sink = {
    trace: [],
    open(f) {
      this.fixture = f;
    },
    mark(m) {
      this.trace.push(m);
    },
    close(result) {
      this.result = result;
    },
  };
  return { ...sim, rig, sink, db };
}