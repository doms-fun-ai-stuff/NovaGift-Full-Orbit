import { isDeepStrictEqual } from 'node:util';
import { Networks, StrKey, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { atomic, check, digest, EvidenceError, fmt, parse, reasonOf } from './common.mjs';

const native = 'XLM';
const issued = 'USDC@rig';
const pathType = 'pathPaymentStrictReceive';
export const guest = (ticket) => (ticket === 1 ? 'maya' : 'guest-' + ticket);
const count = (n) => Number.isSafeInteger(n) && n >= 0;
// Horizon's name for an operation result, where it is not the XDR name in snake case. The exporter keeps
// its own table: it reads the simulator's records and does not take the simulator's word for them.
const horizonNames = { over_sendmax: 'over_source_max', offer_cross_self: 'cross_self', already_exist: 'already_exists' };
const guests = (f) =>
  Object.keys(f.identities).filter((name) => name === 'maya' || name.startsWith('guest-'));

export function validateFixture(f, { id, build, offset }) {
  const fields = [
    'case',
    'build',
    'rigOffset',
    'networkPassphrase',
    'identities',
    'tickets',
    'projectId',
    'eventId',
    'memo',
    'opening',
  ];
  check(
    Object.keys(f).every((key) => fields.includes(key)),
    'unknown fixture field'
  );
  check(
    f.case === id &&
      f.rigOffset === offset &&
      typeof f.build === 'string' &&
      /^[0-9a-f]{7,64}$/.test(f.build) &&
      build.startsWith(f.build),
    'case, build or offset mismatch'
  );
  check(f.networkPassphrase === Networks.TESTNET, 'wrong fixture passphrase');
  const keys = Object.values(f.identities);
  check(
    keys.every((k) => typeof k === 'string' && StrKey.isValidEd25519PublicKey(k)) &&
      new Set(keys).size === keys.length &&
      ['host', 'distribution', 'issuer'].every((k) => f.identities[k]),
    'invalid or duplicate identity'
  );
  const aliases = guests(f);
  check(
    aliases.length + 3 === keys.length &&
      aliases.every((alias) => alias === 'maya' || /^guest-([2-9]|[1-9]\d|1\d\d|200)$/.test(alias)),
    'unknown identity alias'
  );
  if (id === 'wallet-only') {
    check(
      [f.projectId, f.eventId, f.memo].every((x) => x === null) && aliases.length === 0,
      'wallet-only cannot have an event'
    );
  } else {
    check(
      [f.projectId, f.eventId, f.memo].every((x) => typeof x === 'string' && x.length > 0),
      'missing project, event or memo'
    );
  }
  const tickets = Object.entries(f.tickets ?? {});
  check(
    tickets.every(
      ([n, id]) =>
        String(Number(n)) === n &&
        aliases.includes(guest(Number(n))) &&
        typeof id === 'string' &&
        id.length > 0
    ) && new Set(tickets.map(([, id]) => id)).size === tickets.length,
    'invalid ticket mapping'
  );
}

function checkIdentity(f, snap) {
  const { state, distribution } = snap;
  check(
    state.networkPassphrase === Networks.TESTNET && f.networkPassphrase === state.networkPassphrase,
    'fixture and ledger passphrase mismatch'
  );
  check(
    f.identities.distribution === distribution &&
      f.identities.issuer === state.usdc.issuer &&
      state.usdc.code === 'USDC' &&
      !Object.values(f.identities).includes(state.usdc.marketMaker),
    'fixture and simulated ledger identity mismatch'
  );
}

/** Every column of the rows whose transaction is on the ledger, as one digest: such a row never changes again (--after). */
function settledRows({ event, jobs, thanks }) {
  const plain = (rows, key) =>
    rows
      .map(({ attempts: _, ...row }) => JSON.stringify(row, (_, v) => (typeof v === 'bigint' ? String(v) : v)))
      .sort((a, b) => (JSON.parse(a)[key] < JSON.parse(b)[key] ? -1 : 1));
  return digest([
    plain(event.deposits, 'txHash'),
    plain(event.conversions.filter((a) => a.ledger), 'ledger'),
    plain(event.depositAttempts.filter((row) => row.ledger), 'txHash'),
    plain(jobs, 'id'),
    plain(thanks?.rows ?? [], 'ticket'),
  ]);
}

export function boundary(f, snap) {
  checkIdentity(f, snap);
  const { state, at, event } = snap;
  const account = (name) => state.accounts[f.identities[name]];
  const xlm = (name) => fmt(atomic(account(name).balance));
  const line = account('host').trustlines?.['USDC:' + f.identities.issuer];
  const host = account('host');
  const reserve = (2n + BigInt(Object.keys(host.trustlines ?? {}).length)) * 5000000n;
  const spendable = atomic(host.balance) - reserve - atomic(host.sellingLiabilities ?? '0');
  return {
    ledger: recordedLedger(state),
    host: { xlm: xlm('host'), usdc: line ? fmt(atomic(line.balance)) : fmt(0n) },
    distribution: { xlm: xlm('distribution') },
    guests: Object.fromEntries(guests(f).map((name) => [name, account(name) ? xlm(name) : null])),
    pathRequests: { ...state.pathRequests },
    pathReset: state.pathReset ?? 0,
    submissions: { ...state.submissions },
    at: at.toISOString(),
    // How far the copy's business clock runs ahead of the machine's.
    offsetMs: snap.offsetMs ?? 0,
    status: event?.project.status ?? null,
    // How many thank-yous the host's bell shows in all, where the build stores those of an event.
    ...(snap.thanks ? { hostThanks: snap.thanks.visible } : {}),
    ...(event
      ? {
          fundedAtomic: String(event.fundedAtomic),
          spendableAtomic: String(spendable),
          settled: settledRows(snap),
          passes: event.project.claimPasses.map((p) => ({
            id: p.id,
            qrCodeId: p.qrCodeId,
            status: p.status,
            expiresAt: p.expiresAt.toISOString(),
          })),
        }
      : {}),
    ...(snap.versions ? { versions: snap.versions } : {}),
  };
}

function reads(open, close, endpoint) {
  const a = open.pathRequests?.[endpoint],
    b = close.pathRequests?.[endpoint];
  check(
    count(a) && count(b) && b >= a && count(open.pathReset) && open.pathReset === close.pathReset,
    'missing or reset path counters'
  );
  return b - a;
}

function assetFields(asset, issuer, prefix = '') {
  if (asset.isNative()) return { [prefix + 'asset_type']: 'native' };
  check(asset.getCode() === 'USDC' && asset.getIssuer() === issuer, 'unknown asset or issuer');
  return {
    [prefix + 'asset_type']: 'credit_alphanum4',
    [prefix + 'asset_code']: 'USDC',
    [prefix + 'asset_issuer']: issuer,
  };
}

function verifyMemo(tx, r, memo) {
  if (memo === null) {
    check(
      tx.memo.type === 'none' &&
        r.memo_type === 'none' &&
        r.memo === undefined &&
        r.memo_bytes === undefined,
      'unexpected memo'
    );
  } else {
    const bytes = Buffer.from(memo);
    check(
      tx.memo.type === 'text' &&
        bytes.equals(Buffer.from(tx.memo.value)) &&
        r.memo_type === 'text' &&
        r.memo === memo &&
        r.memo_bytes === bytes.toString('base64'),
      'wrong event memo'
    );
  }
}

function decode(f, hash, r) {
  const { host, distribution, issuer } = f.identities;
  const tx = TransactionBuilder.fromXDR(r.envelopeXdr, f.networkPassphrase);
  check(
    hash === r.hash &&
      tx.hash().toString('hex') === hash &&
      tx.source === r.sourceAccount &&
      tx.sequence === r.sourceAccountSequence &&
      tx.fee === r.maxFee,
    'transaction body or identity mismatch'
  );
  const closed = BigInt(Math.floor(Date.parse(r.createdAt) / 1000));
  check(
    (tx.timeBounds?.minTime ?? '0') === r.minTime &&
      (tx.timeBounds?.maxTime ?? '0') === r.maxTime &&
      atomic(r.minTime) <= closed &&
      (r.maxTime === '0' || atomic(r.maxTime) >= closed),
    'transaction time bounds mismatch'
  );
  check(tx.operations.length === 1 && r.operations?.length === 1, 'missing or extra operation');
  const [op] = tx.operations;
  const [record] = r.operations;
  const source = tx.source;
  const dest = op.destination;
  check(
    (source === host || source === distribution) && (!op.source || op.source === source),
    'unknown source or fee payer'
  );
  // op.type is the SDK's decoded operation enum, never raw user input.
  check(
    [pathType, 'payment', 'createAccount'].includes(op.type),
    'unclassified operation ' + op.type
  );
  const to = Object.keys(f.identities).find((k) => f.identities[k] === dest);
  check(to && to !== 'issuer', 'unknown destination');
  const result = xdr.TransactionResult.fromXDR(r.resultXdr, 'base64');
  const fee = atomic(r.feeCharged);
  const outcome = result.result();
  check(
    result.feeCharged().toString() === r.feeCharged &&
      fee <= atomic(tx.fee) &&
      outcome.switch().name === (r.successful ? 'txSuccess' : 'txFailed') &&
      outcome.results().length === 1,
    'result or fee mismatch'
  );
  const inner = outcome.results()[0].tr();
  check(inner.switch().name === op.type, 'wrong operation result');
  const value = inner.value();
  // The XDR arm (pathPaymentStrictReceiveOverSendmax) and the name Horizon gives it (op_over_source_max):
  // the server stores a failed deposit under the first and a failed conversion under the second. The exported
  // row names the ledger's own result, so the arm (over-sendmax, as the kit has it).
  const resultName = value.switch().name;
  const snake = resultName
    .slice(op.type.length)
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase();
  const code = horizonNames[snake] ?? snake;
  check(
    resultName.startsWith(op.type) &&
      (code === 'success') === r.successful &&
      record.code === 'op_' + code,
    'operation result mismatch'
  );
  const receipt = {
    tx: 'tx-' + hash,
    feeXlm: fmt(fee),
    from: source === host ? 'host' : 'distribution',
    to,
    operation: op.type,
    result: snake.replaceAll('_', '-'),
  };
  const sameRecord = (fields) =>
    check(
      isDeepStrictEqual(record, { ...fields, code: 'op_' + code, source }),
      'operation fields differ from decoded body'
    );
  if (op.type === pathType) {
    check(
      source === host && dest === host && r.simulated === true && op.path.length === 0,
      'unclassified conversion'
    );
    verifyMemo(tx, r, null);
    const spent = parse(record.source_amount),
      max = parse(op.sendMax),
      out = parse(op.destAmount);
    const input = assetFields(op.sendAsset, issuer, 'source_'),
      output = assetFields(op.destAsset, issuer);
    check(op.sendAsset.isNative() !== op.destAsset.isNative(), 'invalid conversion pair');
    sameRecord({
      type: 'path_payment_strict_receive',
      type_i: 2,
      simulated: true,
      from: source,
      to: dest,
      ...input,
      ...output,
      amount: op.destAmount,
      source_max: op.sendMax,
      source_amount: record.source_amount,
      path: [],
    });
    check(
      out > 0n && max > 0n && (r.successful ? spent > 0n && spent <= max : spent === 0n),
      'invalid settled input'
    );
    let received = 0n;
    if (r.successful) {
      const last = value.success().last();
      received = atomic(last.amount().toString());
      check(
        received === out &&
          StrKey.encodeEd25519PublicKey(last.destination().ed25519()) === host &&
          last.asset().toXDR().equals(op.destAsset.toXDRObject().toXDR()),
        'settled destination, issuer or amount mismatch'
      );
    }
    return {
      kind: 'swapAttempts',
      resultName,
      horizonName: 'op_' + code,
      item: {
        ...receipt,
        assetIn: op.sendAsset.isNative() ? native : issued,
        assetOut: op.destAsset.isNative() ? native : issued,
        memo: null,
        maxIn: fmt(max),
        exactOut: fmt(out),
        spent: fmt(spent),
        received: fmt(received),
      },
    };
  }

  const create = op.type === 'createAccount';
  if (create)
    sameRecord({
      type: 'create_account',
      type_i: 0,
      funder: source,
      account: dest,
      starting_balance: op.startingBalance,
    });
  else {
    check(op.asset.isNative(), 'unknown payment asset or issuer');
    sameRecord({
      type: 'payment',
      type_i: 1,
      from: source,
      to: dest,
      asset_type: 'native',
      amount: op.amount,
    });
  }
  const item = {
    ...receipt,
    asset: native,
    amount: fmt(parse(create ? op.startingBalance : op.amount)),
  };
  if (source === host) {
    check(!create && dest === distribution && f.memo, 'unclassified host payment');
    verifyMemo(tx, r, f.memo);
    return { kind: 'deposits', resultName, item: { ...item, memo: 'event-' + f.case } };
  }
  verifyMemo(tx, r, null);
  if (dest === host && !create) return { kind: 'refunds', resultName, item };
  check(guests(f).includes(to), 'unclassified distribution payment');
  return {
    kind: 'credits',
    resultName,
    item: { ...item, ticket: to === 'maya' ? 1 : Number(to.slice(6)) },
  };
}

// The ledger file lists ledger 1 and every ledger that holds a transaction: an empty ledger moves a
// counter beside the file and adds no header (sim-horizon.mjs). So an interval is covered when every
// header in it has exactly its one transaction and every transaction in it has its header, even when
// the money nets to zero. A boundary is the number of a ledger that holds a transaction, or of an empty
// one after it.
function records(state, start, end) {
  check(count(start) && start > 0 && count(end) && end >= start, 'invalid observation interval');
  const headers = new Map();
  let previous = 0;
  for (const header of state.ledgers) {
    check(count(header?.sequence) && header.sequence > previous, 'ledger headers out of order');
    previous = header.sequence;
    headers.set(header.sequence, header);
  }
  check(headers.has(1), 'missing first ledger');
  const found = new Map();
  for (const [hash, r] of Object.entries(state.transactions)) {
    check(count(r.ledger) && r.ledger > 1, 'invalid transaction ledger');
    check(!found.has(r.ledger), 'duplicate transaction at ledger ' + r.ledger);
    found.set(r.ledger, { hash, r });
  }
  // Over the whole file, not only the interval: a header or a transaction dropped anywhere shows.
  for (const [n, header] of headers) {
    const r = found.get(n)?.r;
    check(
      n === 1
        ? !r && header.operations === 0 && header.successful === 0 && header.failed === 0
        : r &&
            header.operations === 1 &&
            header.successful === (r.successful ? 1 : 0) &&
            header.failed === (r.successful ? 0 : 1) &&
            r.createdAt === header.closedAt &&
            r.operations?.length === 1,
      'ledger ' + n + ' missing or extra transaction or operation'
    );
  }
  for (const n of found.keys())
    check(headers.has(n), 'ledger ' + n + ' missing or extra transaction or operation');
  return [...found.values()]
    .filter(({ r }) => r.ledger > start && r.ledger <= end)
    .sort((a, b) => a.r.ledger - b.r.ledger);
}

/** The newest ledger that holds a transaction (ledger 1 before any): what a checkpoint is numbered by. */
export const recordedLedger = (state) => state.ledgers.at(-1).sequence;

/** Prove there was no transaction after that ledger, even a failed one. */
export function onlyEmptyLedgers(state, start) {
  return records(state, start, Math.max(start, recordedLedger(state))).length === 0;
}

/**
 * Nothing of a case may move after its close: no transaction of its host or guests, none with its event's memo, and
 * none of its own (`hashes`) handed to the ledger once more. The distribution account may go on paying other events.
 */
export function checkNothingLater(f, state, close, hashes) {
  const own = new Set(
    Object.entries(f.identities).flatMap(([name, key]) => (['distribution', 'issuer'].includes(name) ? [] : [key]))
  );
  for (const { r } of records(state, close.ledger, Math.max(close.ledger, recordedLedger(state)))) {
    const parsed = TransactionBuilder.fromXDR(r.envelopeXdr, f.networkPassphrase);
    const tx = parsed.innerTransaction ?? parsed;
    const touched = [r.sourceAccount, tx.source, ...tx.operations.flatMap((op) => [op.source, op.destination])];
    check(
      !touched.some((key) => own.has(key)) && !(f.memo && tx.memo.type === 'text' && String(tx.memo.value) === f.memo),
      'ledger ' + r.ledger + ' holds a transaction of this case after its close'
    );
  }
  for (const hash of hashes)
    check(state.submissions?.[hash] === close.submissions[hash], 'a transaction of this case was sent again after its close');
}

export function observeLedger(f, snap, close) {
  checkIdentity(f, snap);
  const open = f.opening;
  const { state } = snap;
  const row = {
    id: f.case,
    network: 'rig',
    routeReads: reads(open, close, 'strict-receive'),
    guestRouteReads: reads(open, close, 'strict-send'),
    swapAttempts: [],
    deposits: [],
    credits: [],
    refunds: [],
  };
  const entries = [];
  const deltas = Object.fromEntries(guests(f).map((name) => [name, 0n]));
  let hostX = 0n,
    hostU = 0n,
    distX = 0n;
  for (const { hash, r } of records(state, open.ledger, close.ledger)) {
    let decoded;
    try {
      decoded = decode(f, hash, r);
    } catch (error) {
      throw new EvidenceError(
        'ledger ' + r.ledger + ' ' + reasonOf(error, 'undecodable transaction or result')
      );
    }
    const { kind, item } = decoded;
    entries.push({
      hash,
      ledger: r.ledger,
      closedAt: r.createdAt,
      sequence: atomic(r.sourceAccountSequence),
      maxTime: atomic(r.maxTime),
      ...decoded,
    });
    row[kind].push(item);
    if (item.from === 'host') hostX -= parse(item.feeXlm);
    else distX -= parse(item.feeXlm);
    if (kind === 'swapAttempts') {
      const spent = parse(item.spent),
        received = parse(item.received);
      hostX += item.assetIn === issued ? received : -spent;
      hostU += item.assetIn === issued ? -spent : received;
    } else if (r.successful) {
      const amount = parse(item.amount);
      distX += kind === 'deposits' ? amount : -amount;
      if (kind === 'credits') deltas[item.to] += amount;
      else hostX += kind === 'deposits' ? -amount : amount;
    }
  }
  function delta(role, asset, net) {
    const change = parse(close[role][asset]) - parse(open[role][asset]);
    check(change === net, role + ' ' + asset + ' balance contradicts ledger operations');
    return fmt(change);
  }
  row.hostDeltaXlm = delta('host', 'xlm', hostX);
  row.hostDeltaUsdc = delta('host', 'usdc', hostU);
  row.distributionDeltaXlm = delta('distribution', 'xlm', distX);
  for (const [name, amount] of Object.entries(deltas)) {
    const xlm = (v) => (v === null ? 0n : parse(v));
    check(
      xlm(close.guests[name]) - xlm(open.guests[name]) === amount,
      name + ' balance contradicts ledger operations'
    );
    const first = row.credits.find((x) => x.to === name && x.result === 'success');
    if (first)
      check(
        (first.operation === 'createAccount') === (open.guests[name] === null),
        name + ' account creation mismatch'
      );
  }
  // A submission and an application are different observations. Keep one
  // receipt per included hash and prove the count at the two checkpoints.
  const submissions = {};
  const included = new Set(entries.map((e) => e.hash));
  check(open.submissions && close.submissions, 'missing submission counters');
  for (const hash of new Set([
    ...Object.keys(open.submissions),
    ...Object.keys(close.submissions),
  ])) {
    const before = open.submissions[hash] ?? 0;
    const after = close.submissions[hash];
    check(
      /^[a-f0-9]{64}$/.test(hash) &&
        count(before) &&
        count(after) &&
        after >= before &&
        state.submissions?.[hash] >= after,
      'invalid submission counter'
    );
    if (after === before) continue;
    check(included.has(hash), 'submission without a matching ledger receipt in interval');
    submissions['tx-' + hash] = after - before;
  }
  for (const e of entries) {
    e.submissions = submissions[e.item.tx];
    check(e.submissions > 0, 'ledger receipt missing submission count');
  }
  return { row, entries, submissions };
}

export function verifyDepositRecord(f, state, d, end) {
  const r = state.transactions[d.txHash];
  check(
    r && r.ledger === d.ledger && d.ledger <= end && d.source === f.identities.host,
    'missing or mismatched recorded deposit'
  );
  const { kind, item } = decode(f, d.txHash, r);
  check(
    kind === 'deposits' && item.result === 'success' && parse(item.amount) === d.amountAtomic,
    'recorded deposit amount or shape mismatch'
  );
}