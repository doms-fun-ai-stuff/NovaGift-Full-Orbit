import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, Operation, Asset } from '@stellar/stellar-sdk';
import { ROOT } from '../rig/lib/config.mjs';
import { composeEnv } from '../rig/lib/envfile.mjs';
import { checkSettings, checkSimulator, readEvent, stableSample } from './rig.mjs';
import { fmt, parse, reasonOf } from './common.mjs';
import { captureOpening, caseResult, collectRun } from './export-evidence.mjs';
import { boundary } from './ledger.mjs';
import { conversionRow, depositRows } from './preparations.mjs';
import { scenario, build } from './test-fixture.mjs';

test('an empty close during a checkpoint leaves the ledger file as it was; a renewed reservation of ledger numbers asks for a fresh reading, other changes still fail', async () => {
  const s = await scenario();
  const read = () => Buffer.from(JSON.stringify(s.ledger.state));
  let calls = 0;
  const sample = async () => {
    calls++;
    return {
      health: await (await s.request('/health')).json(),
      assets: await s.control('assets'),
      counts: await s.control('path-requests'),
      reading: calls,
    };
  };
  // An empty ledger closes while the database is read: nothing in the file moved, the first reading stands.
  const idle = await stableSample(read, async () => {
    s.ledger.closeIdle();
    return sample();
  });
  assert.equal(idle.reading, 1);
  assert.equal(idle.state.ledgers.at(-1).sequence, 1);
  assert.equal(s.snap.latest.sequence, 2);
  // The simulator reserved the next ledger numbers for its empty closes: only that moved, so read again.
  calls = 0;
  const renewed = await stableSample(read, async () => {
    if (calls === 0) s.ledger.state.servedThrough = 17282;
    return sample();
  });
  assert.equal(renewed.reading, 2);
  for (const change of [
    () => {
      s.ledger.state.pathRequests['strict-receive']++;
    },
    () => {
      s.ledger.account(s.f.identities.host).balance = '1';
    },
    () => {
      s.ledger.state.ledgers.at(-1).operations = 1;
    },
    () => {
      s.ledger.state.ledgers.push({ ...s.ledger.state.ledgers.at(-1), sequence: 9 });
    },
  ]) {
    await assert.rejects(
      stableSample(read, async () => {
        s.ledger.state.servedThrough = (s.ledger.state.servedThrough ?? 0) + 1;
        change();
        return sample();
      }),
      /ledger/
    );
  }
});

test('a runner opening crossing only empty ledgers remains usable, never across activity or a header without its transaction', async () => {
  const s = await scenario();
  const { ledger, host, distribution } = s.f.opening;
  // The runner names the newest ledger it saw, empty ones included; a checkpoint is numbered by the newest
  // ledger that holds a transaction.
  const runner = (at) => ({ ...s.f, opening: { ledger: at, host, distribution } });
  s.ledger.closeIdle();
  s.ledger.closeIdle();
  assert.equal(s.snap.latest.sequence, ledger + 2);
  for (const at of [ledger, ledger + 1, ledger + 2])
    assert.equal(captureOpening(runner(at), s.snap).opening.ledger, ledger);
  s.ledger.state.ledgers.push({ ...s.ledger.state.ledgers.at(-1), sequence: ledger + 1 });
  assert.throws(() => captureOpening(runner(ledger), s.snap), /ledger/);
  s.ledger.state.ledgers.pop();
  s.ledger.state.transactions.unreported = { ledger: ledger + 1 };
  assert.throws(() => captureOpening(runner(ledger), s.snap), /ledger/);
  // Activity the runner did not see: a transaction after the ledger its opening names.
  delete s.ledger.state.transactions.unreported;
  s.submit(s.distribution, s.payment(s.f.identities.host, '1'));
  s.submit(s.host, s.payment(s.f.identities.distribution, '1'), s.f.memo);
  assert.throws(() => captureOpening(runner(ledger), s.snap), /opening/);
});

test('exact decimal and signed sub-unit amounts, range and keyboard errors', () => {
  assert.equal(fmt(-1n), '-0.0000001');
  assert.equal(fmt(parse('922337203685.4775807')), '922337203685.4775807');
  for (const text of ['1e3', '1,2', ' 1.2', '01.2', '1.20000000', '-0', '922337203685.4775808', 1])
    assert.throws(() => parse(text));
});

test('offset, launcher, sim role, passphrase, issuer and attached ledger must all agree', async () => {
  const s = await scenario();
  const { offset } = s.ctx;
  const env = composeEnv('sim', offset);
  const run = { mode: 'sim', offset, root: ROOT };
  checkSettings(env, offset, run);
  for (const key of [
    'HORIZON_URL',
    'DATABASE_URL',
    'SIM_ASSETS_URL',
    'RIG_MODE',
    'NETWORK_PASSPHRASE',
    'RIG_PUBLIC_ORIGIN',
  ])
    assert.throws(() => checkSettings({ ...env, [key]: 'different' }, offset, run));
  assert.throws(() => checkSettings(env, offset + 1, run));
  const health = await (await s.request('/health')).json();
  const assets = await s.control('assets');
  const counts = await s.control('path-requests');
  const verify = (h) => checkSimulator(s.ledger.state, h, assets, counts);
  verify(health);
  for (const key of ['role', 'networkPassphrase', 'usdcIssuer', 'ledger'])
    assert.throws(() => verify({ ...health, [key]: 'different' }));
  s.f.networkPassphrase = 'different';
  s.mark('blocked-issuer');
  assert.throws(s.row, /passphrase/);
});

test('partial funding, actual input at execution, delayed recovery of both approvals and a fresh guest', async () => {
  const s = await scenario({ prior: '2' });
  await s.swap({ amount: '4', execution: '0.801' });
  s.mark('checking-swap');
  s.mark('ready');
  s.deposit('4');
  s.mark('checking-deposit');
  s.mark('funded');
  s.activate();
  s.payout(1);
  s.mark('paid');
  const row = s.row();
  assert.equal(row.network, 'rig');
  assert.equal(row.swapAttempts[0].spent, '0.8010000');
  assert.equal(row.swapAttempts[0].maxIn, '0.8040000');
  assert.equal(row.deposits.length, 1);
  assert.equal(row.deposits[0].amount, '4.0000000');
  assert.equal(row.credits[0].operation, 'createAccount');
  assert.equal(row.credits[0].ticket, 1);
  assert.equal(row.fundedXlm, '6.0000000');
  assert.equal(row.uncommittedXlm, '3.0000000');
  assert.equal(row.hostDeltaXlm, '-0.0000200');
  assert.equal(row.hostDeltaUsdc, '-0.8010000');
  assert.equal(row.distributionDeltaXlm, '0.9999900');
  assert.equal(row.activationCount, 1);
  assert.deepEqual([row.replies, row.notifications, row.unread], [0, 0, 0]);
  assert.ok(!Object.values(s.f.identities).some((k) => JSON.stringify(row).includes(k)));
  assert.equal(s.row().deposits[0].tx, row.deposits[0].tx);
  s.mark('replied');
  assert.throws(s.row, /replied/);
});

test('gross principal before opening never becomes a new submission', async () => {
  const s = await scenario({ prior: '6', id: 'already-funded' });
  s.mark('funded');
  s.ledger.closeIdle();
  const row = s.row();
  assert.equal(row.fundedXlm, '6.0000000');
  assert.equal(row.deposits.length, 0);
  assert.equal(row.hostDeltaXlm, '0.0000000');
  s.event.deposits[0].ledger++;
  assert.throws(s.row, /deposit/);
});

test('a dropped operation, whole transaction or header is detected even with the final balances intact', async () => {
  for (const remove of ['operation', 'transaction', 'header']) {
    const s = await scenario();
    const r = s.deposit();
    s.mark('funded');
    if (remove === 'operation') r.operations.length = 0;
    if (remove === 'transaction') delete s.ledger.state.transactions[r.hash];
    if (remove === 'header') s.ledger.state.ledgers.pop();
    assert.throws(s.row, /ledger|interval|balance/);
  }
});

test('cap substituted for observed debit fails independently in ledger and database', async () => {
  const s = await scenario();
  const r = await s.swap({ execution: '1.201' });
  s.mark('ready');
  const op = r.operations[0];
  const observed = op.source_amount;
  assert.notEqual(observed, op.source_max);
  op.source_amount = op.source_max;
  assert.throws(s.row, /usdc balance/);
  op.source_amount = observed;
  s.event.conversions[0].actualSourceAtomic = parse(op.source_max);
  assert.throws(s.row, /actual spend/);
  s.event.conversions[0].actualSourceAtomic = parse(observed);
  assert.equal(s.row().swapAttempts[0].spent, observed);
});

test('different destination, unrelated source, memo, issuer and unsupported operations cannot be hidden', async () => {
  const unknown = Keypair.random().publicKey();
  for (const kind of ['destination', 'source', 'memo', 'issuer', 'trust', 'multi']) {
    const s = await scenario();
    const { host, distribution } = s.f.identities;
    s.mark('deposit');
    if (kind === 'destination')
      s.submit(
        s.distribution,
        Operation.createAccount({ destination: unknown, startingBalance: '3' })
      );
    if (kind === 'source') s.submit(s.host, s.payment(host, '1'), s.f.memo).sourceAccount = unknown;
    if (kind === 'memo') s.submit(s.host, s.payment(distribution, '6'), 'other');
    if (kind === 'issuer')
      s.submit(
        s.host,
        Operation.pathPaymentStrictReceive({
          sendAsset: new Asset('USDC', unknown),
          destAsset: Asset.native(),
          destAmount: '6',
          sendMax: '1.206',
          destination: host,
        })
      );
    if (kind === 'trust') s.submit(s.host, Operation.changeTrust({ asset: s.asset }));
    if (kind === 'multi')
      s.submit(s.host, s.payment(distribution, '2'), s.f.memo, s.payment(distribution, '4'));
    assert.throws(
      s.row,
      (e) =>
        e.message.includes('ledger 2') &&
        !e.message.includes(unknown) &&
        (kind !== 'destination' || e.message.includes('unknown destination'))
    );
  }
});

test('an included failure retains the actual fee and receives nothing', async () => {
  const s = await scenario({ id: 'over-cap' });
  const r = await s.swap({ execution: '1.2060001' });
  s.mark('over-cap');
  const row = s.row();
  const [swap] = row.swapAttempts;
  assert.equal(swap.result, 'over-sendmax'); // the ledger's own name, as the kit has it; the server stores Horizon's
  assert.equal(s.event.conversions[0].failureCode, 'op_over_source_max');
  assert.equal(swap.exactOut, '6.0000000');
  assert.deepEqual(
    [swap.feeXlm, swap.received, swap.spent, row.hostDeltaXlm],
    ['0.0000100', '0.0000000', '0.0000000', '-0.0000100']
  );
  r.feeCharged = '0';
  assert.throws(s.row, /fee/);
});

test('two tabs converting twice stay two attempts, a missing or repeated submission in the trace fails', async () => {
  const s = await scenario();
  await s.swap();
  s.mark('ready');
  await s.swap();
  s.mark('ready');
  const row = s.row();
  assert.equal(row.swapAttempts.length, 2);
  assert.notEqual(row.swapAttempts[0].tx, row.swapAttempts[1].tx);
  assert.equal(row.routeReads, 2);
  s.mark('swap');
  assert.throws(s.row, /swap milestone/);
  s.trace.length = 3;
  assert.throws(s.row, /unreported ledger/);
});

test('endpoint counters include refused requests with no ledger close and exclude other intervals', async () => {
  const s = await scenario();
  await s.request('/paths/strict-receive');
  await s.request('/paths/strict-send');
  s.f.opening = boundary(s.f, s.snap);
  await s.control('market', { depth: '0' });
  await s.quote();
  await s.request('/paths/strict-send');
  const saved = s.result();
  assert.equal(saved.row.routeReads, 1);
  assert.equal(saved.row.guestRouteReads, 1);
  assert.equal(saved.closing.ledger, s.f.opening.ledger);
  await s.request('/paths/strict-receive');
  assert.equal(s.result(saved).row.routeReads, 1);
  await s.control('path-requests', { reset: true });
  assert.throws(s.row, /reset path counters/);
});

test('a declined signature, resume on refresh and abandoning halfway cannot credit an event', async () => {
  const s = await scenario();
  await s.swap();
  s.mark('ready');
  s.mark('declined-deposit');
  assert.throws(s.row, /declined-deposit/);
  s.trace.pop();
  s.prepareDeposit(s.event.conversions[0]);
  s.mark('declined-deposit');
  s.mark('resume');
  const row = s.row();
  assert.equal(row.fundedXlm, '0.0000000');
  assert.equal(row.hostDeltaXlm, '5.9999900');
  s.mark('funded');
  assert.throws(s.row, /funded/);
  s.trace.pop();
  // On the ledger, and the server has not looked yet: the conversion and its row are still PREPARED.
  s.event.conversions[0].state = 'PREPARED';
  s.event.conversions[0].ledger = null;
  Object.assign(conversionRow(s.event.conversions[0]), { state: 'PREPARED', ledger: null, feeChargedAtomic: null });
  assert.throws(s.row, /ready/);
});

test('quote expiry, account change and first refusal require a persisted quote', async () => {
  for (const name of ['expired', 'account-changed', 'declined-swap']) {
    const s = await scenario();
    const a = await s.quote();
    s.mark(name);
    if (name === 'declined-swap') {
      assert.throws(s.row, /declined-swap/);
      s.trace.pop();
      s.prepareSwap(a);
      s.mark(name);
    }
    if (name === 'expired') {
      assert.throws(s.row, /expired/);
      s.trace.pop();
      s.snap.at = new Date(a.expiresAt.valueOf() + 1);
      s.mark(name);
    }
    assert.equal(s.row().swapAttempts.length, 0);
    s.event.conversions.length = 0;
    assert.throws(s.row, /quote/);
  }
});

test('active, saved, closed, redemption and expiry are distinct persisted states', async () => {
  for (const end of ['hold', 'return', 'expire']) {
    const s = await scenario({ existing: 1, id: end });
    s.deposit();
    s.mark('funded');
    s.activate();
    s.payout(1);
    s.mark('paid');
    s.save();
    s.close();
    if (end === 'return') {
      s.payout(2);
      s.mark('paid');
    }
    if (end === 'expire') {
      s.mark('expired');
      assert.throws(s.row, /expired/);
      s.trace.pop();
      s.snap.at = new Date(s.snap.at.valueOf() + 6000);
      s.mark('expired');
      s.payout();
      s.mark('refunded');
    }
    const saved = s.result();
    const { row } = saved;
    assert.equal(row.credits[0].operation, 'payment');
    assert.equal(row.credits.length, end === 'return' ? 2 : 1);
    assert.equal(row.refunds.length, end === 'expire' ? 1 : 0);
    assert.equal(row.reservedXlm, end === 'hold' ? '3.0000000' : '0.0000000');
    assert.equal(row.uncommittedXlm, '0.0000000');
    assert.equal(row.activationCount, 1);
    assert.throws(() => s.result(undefined, { active: undefined }), /ACTIVE/);
    s.snap.at = new Date(0);
    assert.equal(s.result(saved).row.reservedXlm, row.reservedXlm);
    s.event.project.status = 'ACTIVE';
    assert.throws(s.row, /closed/);
  }
});

test('wrong ticket mapping, missing payout record, redirected job and discrepant guest balance fail', async () => {
  const s = await scenario();
  s.deposit();
  s.mark('funded');
  s.activate();
  s.payout(1);
  s.mark('paid');
  const [job] = s.snap.jobs;
  s.snap.jobs.length = 0;
  assert.throws(s.row, /payout/);
  s.snap.jobs.push(job);
  const { maya } = s.f.identities;
  job.payload.recipient = s.f.identities['guest-2'];
  assert.throws(s.row, /destination/);
  job.payload.recipient = maya;
  s.ledger.account(maya).balance = '1';
  assert.throws(s.row, /maya balance/);
  s.ledger.account(maya).balance = '30000000';
  [s.f.tickets[1], s.f.tickets[2]] = [s.f.tickets[2], s.f.tickets[1]];
  assert.throws(s.row, /wrong guest/);
});

test('over 200 ledger entries, all guest deltas and a single collective milestone', async () => {
  const s = await scenario({ id: 'crowd', pool: 200 });
  await s.swap({ amount: '600' });
  s.mark('ready');
  s.deposit('600');
  s.mark('funded');
  s.activate();
  for (let n = 200; n >= 1; n--) s.payout(n);
  s.mark('all-paid');
  const row = s.row();
  assert.equal(row.credits.length, 200);
  assert.equal(row.credits[0].to, 'guest-200');
  assert.equal(row.credits[199].to, 'maya');
  assert.equal(row.distributionDeltaXlm, '-0.0020000');
  assert.equal(row.hostDeltaUsdc, '-120.0000000');
});

test('partial reports segregate gaps and blockers and suppress underlying errors', async () => {
  const s = await scenario({ id: 'direct' });
  s.deposit();
  s.mark('funded');
  s.activate();
  const { observed, blocked } = await collectRun(build, (id) => {
    if (id === 'direct') return s.result();
    if (id === 'leave') return { blocked: 'runner-interrupted' };
    if (id === 'maya') throw new Error('untrusted input');
  });
  assert.equal(observed.origin, 'isolated-rig');
  assert.equal(observed.cases.length, 1);
  assert.equal(blocked.length, 19);
  assert.equal(blocked.filter((x) => x.status === 'blocked').length, 2);
  assert.ok(!JSON.stringify(blocked).includes('untrusted'));
  assert.equal(reasonOf(new SyntaxError('untrusted input')), 'invalid or unavailable evidence');
});

test('edited checkpoints, invalid milestones and time reversal fail', async () => {
  const s = await scenario();
  s.deposit();
  s.mark('funded');
  const saved = s.result();
  saved.closing.pathRequests['strict-receive']++;
  assert.throws(() => s.result(saved), /changed/);
  s.trace[1].t = 0;
  assert.throws(s.row, /out-of-order/);
  s.trace[1].t = 200;
  s.trace[1].expected = '6';
  assert.throws(s.row, /milestone/);
});

test('expiry sweep releases the ticket and removes qrCodeId, including after a previous case closed', async () => {
  for (const early of [false, true]) {
    const s = await scenario({ id: early ? 'expire' : 'hold' });
    s.deposit();
    s.mark('funded');
    s.activate();
    s.payout(1);
    s.mark('paid');
    s.save();
    s.close();
    const closed = early ? undefined : s.result();
    const ticket = s.event.codes[1];
    const pass = ticket.claimPass;
    s.snap.at = new Date(pass.expiresAt.valueOf() + 1);
    // pass-expiry.ts releases the code and unbinds it from the persisted pass.
    pass.status = 'EXPIRED';
    pass.qrCodeId = null;
    ticket.claimPass = null;
    ticket.status = 'ACTIVE';
    if (early) {
      s.mark('expired');
      s.payout();
      s.mark('refunded');
    }
    const { row } = s.result(closed);
    assert.equal(row.reservedXlm, early ? '0.0000000' : '3.0000000');
    assert.equal(row.refunds.length, early ? 1 : 0);
    s.event.project.claimPasses.length = 0;
    assert.throws(() => s.result(closed), /pass|saved/);
  }
});

test('a blocked-fee claim contradicts a wallet with spendable XLM', async () => {
  const s = await scenario({ id: 'fee-floor' });
  s.mark('blocked-fee');
  assert.throws(s.row, /blocked-fee/);
  s.ledger.account(s.f.identities.host).sellingLiabilities = '985000000';
  s.f.opening = boundary(s.f, s.snap);
  assert.throws(s.row, /blocked-fee/);
  s.event.quoteReplies.push({ errorCode: 'insufficient_fee_balance' });
  assert.equal(s.row().routeReads, 0);
});

test('unrecognized fields cannot substitute evidence or enter a rewritten fixture', async () => {
  const s = await scenario();
  s.mark('blocked-issuer');
  s.f.expected = { routeReads: 99 };
  assert.throws(s.row, /fixture field/);
});

test('a post-funding pending screen conflicts with an already verified receipt', async () => {
  const s = await scenario();
  await s.swap();
  s.mark('ready');
  s.deposit();
  s.mark('funded');
  s.mark('checking-deposit');
  assert.throws(s.row, /checking-deposit/);
});

test('a pending job cannot point at an unknown wallet even before it lands', async () => {
  const s = await scenario();
  s.deposit();
  s.mark('funded');
  s.activate();
  s.event.codes[0].status = 'USED';
  s.event.spentAtomic = s.event.amountAtomic;
  s.event.redeemed++;
  const payload = {
    claimId: s.event.codes[0].id,
    projectId: s.f.projectId,
    eventId: s.f.eventId,
    amount: '3',
    amountAtomic: String(s.event.amountAtomic),
    assetCode: 'XLM',
    sponsorType: 'QR_EVENT',
    recipient: Keypair.random().publicKey(),
  };
  s.snap.jobs.push({
    dedupeKey: 'qr_payout:' + payload.claimId,
    payload,
    txHash: null,
    submittedAt: null,
    confirmedAt: null,
    processedAt: null,
    failedAt: null,
    lastError: null,
  });
  assert.throws(s.row, /guest/);
  payload.recipient = s.f.identities.maya;
  const row = s.row();
  assert.equal(row.credits.length, 0);
  assert.equal(row.reservedXlm, '3.0000000');
});

test('a submitted deposit without verified server credit is a payment only', async () => {
  const s = await scenario();
  s.submit(s.host, s.payment(s.f.identities.distribution, '6'), s.f.memo);
  s.mark('deposit');
  assert.equal(s.row().deposits.length, 1);
  assert.equal(s.row().fundedXlm, '0.0000000');
  s.mark('funded');
  assert.throws(s.row, /funded/);
});

test('read-only event selections exist on the installed client and exclude private fields', async () => {
  const { Prisma } = await import('@prisma/client');
  const schema = Prisma.dmmf.datamodel.models;
  const s = await scenario();
  function verify(model, select) {
    const fields = schema.find((m) => m.name === model).fields;
    for (const [key, request] of Object.entries(select)) {
      const field = fields.find((f) => f.name === key);
      assert.ok(field, model + '.' + key);
      assert.ok(
        ![
          'message',
          'tokenHash',
          'code',
          'assignedContact',
          'txXdr',
          'email',
          'metadata',
          'unsignedXdr',
          'keyHash',
          'requestHash',
          'requestAliases',
        ].includes(key),
        model + '.' + key
      );
      if (field.kind === 'object') verify(field.type, request.select);
    }
  }
  const db = {
    qrEvent: {
      findUnique: async ({ select }) => {
        verify('QrEvent', select);
        for (const field of ['estimatedSourceAtomic', 'toleranceBps', 'networkFeeAtomic', 'expiresAt'])
          assert.equal(select.conversions.select[field], true, field);
        // The conversion's transaction and its deposits are read from its rows of EventDepositAttempt.
        const rows = select.conversions.select.attempts.select;
        for (const field of [
          'kind',
          'state',
          'txHash',
          'sequence',
          'validUntil',
          'amountAtomic',
          'feeAtomic',
          'resultCode',
          'feeChargedAtomic',
          'ledger',
        ])
          assert.equal(rows[field], true, field);
        return s.event;
      },
    },
    outbox: {
      findMany: async ({ where, select }) => {
        verify('Outbox', select);
        assert.equal(where.type, 'QR_PAYOUT');
        return [];
      },
    },
    $queryRawUnsafe: async () => [{ present: false }],
  };
  const view = await readEvent(db, s.f);
  assert.equal(view.thanks, null); // no table: not observed, never 0
});

test('an included failed native payment costs exactly the fee and contributes no principal', async () => {
  const s = await scenario();
  const r = s.submit(s.host, s.payment(s.f.identities.distribution, '101'), s.f.memo);
  assert.equal(r.successful, false);
  s.mark('deposit');
  const row = s.row();
  assert.equal(row.deposits[0].result, 'underfunded');
  assert.deepEqual(
    [row.deposits[0].feeXlm, row.hostDeltaXlm, row.fundedXlm, row.distributionDeltaXlm],
    ['0.0000100', '-0.0000100', '0.0000000', '0.0000000']
  );
  s.mark('funded');
  assert.throws(s.row, /funded/);
});

test('submission evidence distinguishes two requests from one payment and one fee', async () => {
  const s = await scenario();
  const r = s.deposit();
  s.ledger.submit(r.envelopeXdr);
  s.mark('deposit');
  const result = s.result();
  assert.equal(result.row.deposits.length, 1);
  assert.equal(result.row.hostDeltaXlm, '-6.0000100');
  assert.equal(result.provenance.submissions['tx-' + r.hash], 2);
  s.trace.pop();
  assert.throws(s.row, /submission/);
});

test('path reset cannot disappear behind the same number of subsequent reads', async () => {
  const s = await scenario();
  await s.control('path-requests', { reset: true });
  await s.quote();
  assert.throws(s.row, /reset path counters/);
});

test('screen-only evidence is identified and an unsupported API claim is refused', async () => {
  const s = await scenario({ id: 'wrong-issuer' });
  s.mark('blocked-issuer');
  assert.throws(s.row, /blocked-issuer/);
  s.trace[0].seen = 'screen';
  assert.deepEqual(s.result().provenance.screenOnly, ['blocked-issuer']);
});

test('observed, blocked and provenance exclude actual envelopes, signatures, seeds and raw errors', async () => {
  const s = await scenario({ id: 'direct' });
  const r = s.deposit();
  const forbidden = [r.envelopeXdr, ...r.signatures, s.host.secret()];
  assert.equal(forbidden.length, 3);
  const out = await collectRun(build, (id) => {
    if (id === 'direct') return s.result();
    if (id === 'maya') throw new Error(forbidden.join(' '));
  });
  assert.ok(out.provenance?.cases?.length === 1);
  for (const data of [out.observed, out.blocked, out.provenance]) {
    const text = JSON.stringify(data);
    assert.ok(!forbidden.some((v) => text.includes(v)));
    assert.ok(!/xdr|signature|secret|seed|envelope/i.test(text));
  }
});

test('export and reverse wallet both require a positive offset and a matching local checkout', async () => {
  const s = await scenario();
  const { offset } = s.ctx;
  const run = { mode: 'sim', offset, root: '/unrelated' };
  assert.throws(() => checkSettings(composeEnv('sim', offset), offset, run));
  assert.throws(() => checkSettings(composeEnv('sim', 0), 0, { ...run, offset: 0 }));
});

test('a failed distribution payment spends only the distribution fee, never a guest credit', async () => {
  const s = await scenario({ existing: 1 });
  s.deposit();
  s.mark('funded');
  s.activate();
  const r = s.submit(s.distribution, s.payment(s.f.identities.maya, '150'));
  assert.equal(r.successful, false);
  const row = s.row();
  assert.equal(row.credits[0].result, 'underfunded');
  assert.deepEqual(
    [row.credits[0].feeXlm, row.distributionDeltaXlm, row.uncommittedXlm],
    ['0.0000100', '5.9999900', '6.0000000']
  );
  s.mark('paid');
  assert.throws(s.row, /paid/);
});

test('a bare swap milestone cannot replace a missing server preparation', async () => {
  const s = await scenario();
  await s.swap();
  s.event.conversions.length = 0;
  s.trace.shift();
  assert.throws(s.row, /preparation/);
});

test('a diagnostic containing private ledger bytes cannot become a blocker reason', async () => {
  const { EvidenceError } = await import('./common.mjs');
  const s = await scenario();
  const r = s.deposit();
  const privateValues = [s.host.secret(), r.envelopeXdr, ...r.signatures];
  const out = await collectRun(build, (id) => {
    if (id === 'maya') throw new EvidenceError(privateValues.join(' '));
  });
  assert.equal(
    privateValues.some((value) => JSON.stringify(out).includes(value)),
    false
  );
});

test('fractional elapsed timestamps are ordered without rounding', async () => {
  const s = await scenario();
  s.deposit();
  s.mark('funded');
  const [{ t }] = s.trace;
  s.trace[0].t = t + 0.1;
  s.trace[1].t = t + 0.2;
  assert.deepEqual(s.row().trace, ['deposit', 'funded']);
  s.trace[1].t = t + 0.05;
  assert.throws(s.row, /out-of-order/);
});

test('a genuine declined swap still exports after the ledger closes and reconciliation expires it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const s = await scenario({ id: 'decline' });
  const a = await s.quote();
  s.prepareSwap(a);
  s.mark('declined-swap');
  const saved = s.result();
  t.mock.timers.tick(31000);
  // No transaction after it: an empty ledger that closed after the time limit is the proof.
  s.ledger.closeIdle();
  s.snap.at = new Date();
  for (const row of [a, conversionRow(a)]) Object.assign(row, { state: 'EXPIRED', resolvedAt: new Date() });
  assert.deepEqual(s.row().trace, ['quote', 'declined-swap']);
  assert.equal(s.result(saved).row.swapAttempts.length, 0);
  conversionRow(a).sequence++;
  assert.throws(s.row, /identity|sequence/);
});

test('a declined deposit stays provable from its linked EXPIRED row after expiry freed the slot and a fresh payment succeeded', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const s = await scenario({ id: 'leave' });
  await s.swap();
  s.mark('ready');
  const [a] = s.event.conversions;
  const released = s.prepareDeposit(a);
  s.mark('declined-deposit');
  s.mark('resume');
  t.mock.timers.tick(31000);
  s.ledger.closeIdle();
  s.snap.at = new Date();
  // The reservation's proof called it over: its row, still linked to the conversion, is EXPIRED.
  Object.assign(released, { state: 'EXPIRED', resolvedAt: new Date() });
  assert.equal(s.row().deposits.length, 0);
  const payment = s.deposit();
  s.mark('funded');
  assert.notEqual(payment.hash, released.txHash);
  assert.deepEqual(depositRows(a).map((d) => d.state), ['EXPIRED', 'VERIFIED']);
  assert.equal(s.row().deposits.length, 1);
  const rows = a.attempts;
  a.attempts = rows.filter((d) => d !== released);
  assert.throws(s.row, /declined-deposit/);
  a.attempts = rows;
  released.sequence = 44n;
  assert.throws(s.row, /identity|sequence/);
  released.sequence = depositRows(a)[1].sequence;
  assert.equal(s.row().deposits.length, 1);
  // A row called EXPIRED whose transaction is on the ledger was applied, whatever the row says.
  depositRows(a)[1].state = 'EXPIRED';
  assert.throws(s.row, /applied|expired/);
});

for (const [field, change] of [
  ['estimate', (a) => (a.estimatedSourceAtomic += 1n)],
  ['network fee', (a) => (a.networkFeeAtomic += 1n)],
  ['tolerance', (a) => (a.toleranceBps += 1)],
  ['conversion sequence', (a) => (conversionRow(a).sequence += 1n)],
  ['conversion time limit', (a) => (conversionRow(a).validUntil = new Date(+conversionRow(a).validUntil + 1000))],
  ['conversion fee', (a) => (conversionRow(a).feeAtomic += 1n)],
  ['conversion amount', (a) => (conversionRow(a).amountAtomic += 1n)],
  ['deposit sequence', (a) => (depositRows(a)[0].sequence += 1n)],
  ['deposit time limit', (a) => (depositRows(a)[0].validUntil = new Date(+depositRows(a)[0].validUntil - 1000))],
  ['deposit fee', (a) => (depositRows(a)[0].feeAtomic += 1n)],
  ['deposit amount', (a) => (depositRows(a)[0].amountAtomic += 1n)],
  ['deposit owner', (a) => (depositRows(a)[0].ownerWallet = s2())],
]) {
  test('completed evidence rejects a changed ' + field, async () => {
    const s = await scenario();
    await s.swap({ execution: '1.201' });
    s.mark('ready');
    s.deposit();
    s.mark('funded');
    assert.equal(s.row().fundedXlm, '6.0000000');
    const [a] = s.event.conversions;
    change(a);
    assert.throws(s.row, /estimate|fee|terms|sequence|validity|identity|contradicts|belong|setting/);
  });
}
const s2 = () => Keypair.random().publicKey();

test('a ledger summary time inconsistent with the decoded transaction is refused', async () => {
  const s = await scenario();
  const r = await s.swap();
  s.mark('ready');
  r.maxTime = String(Number(r.maxTime) + 1);
  assert.throws(s.row, /time|identity/);
});

test('a failed payment after conversion requires exactly one matching fee history entry', async () => {
  const s = await scenario();
  await s.swap();
  s.mark('ready');
  const r = s.submit(s.host, s.payment(s.f.identities.distribution, '106'), s.f.memo);
  assert.equal(r.successful, false);
  s.mark('deposit');
  assert.throws(s.row, /failed deposit/);
  // The server's record of it: a linked DEPOSIT row, FAILED, with the fee charged and the result's name.
  const [a] = s.event.conversions;
  const failure = s.depositRow(a, r);
  assert.deepEqual([failure.state, failure.resultCode, failure.feeChargedAtomic], ['FAILED', 'paymentUnderfunded', 100n]);
  assert.equal(s.row().hostDeltaXlm, '5.9999800');
  failure.feeChargedAtomic = 99n;
  assert.throws(s.row, /failed deposit/);
  failure.feeChargedAtomic = 100n;
  failure.resultCode = 'paymentMalformed';
  assert.throws(s.row, /failed deposit/);
  failure.resultCode = 'paymentUnderfunded';
  a.attempts.push({ ...failure });
  assert.throws(s.row, /failed deposit|duplicate/);
});

test('a successful swap requires ready before the next deposit, including a later swap', async () => {
  for (const another of [false, true]) {
    const s = await scenario();
    if (another) {
      await s.swap();
      s.mark('ready');
    }
    await s.swap();
    s.deposit();
    s.mark('funded');
    assert.throws(s.row, /ready/);
    s.mark('ready');
    assert.throws(s.row, /ready/);
  }
});

for (const kind of ['swap', 'deposit']) {
  test(
    'same-hash ' + kind + ' retry needs a live decline checkpoint before later approval',
    async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      const s = await scenario();
      if (kind === 'swap') {
        s.prepareSwap(await s.quote());
      } else {
        await s.swap();
        s.mark('ready');
        s.prepareDeposit(s.event.conversions[0]);
      }
      s.mark('declined-' + kind);
      const exporter = await import('./export-evidence.mjs');
      const declined = JSON.parse(
        JSON.stringify(exporter.declineCheckpoint(s.f, s.trace, s.snap, s.ctx))
      );
      if (kind === 'deposit') {
        const a = s.event.conversions[0];
        const rows = a.attempts;
        a.attempts = rows.filter((x) => x.kind !== 'DEPOSIT');
        assert.throws(
          () =>
            s.result(undefined, { declined: { ...declined, txHash: null } }),
          /decline/
        );
        a.attempts = rows;
      }
      if (kind === 'swap') {
        await s.swap({ prepared: s.event.conversions[0] });
        s.mark('ready');
      } else {
        s.mark('resume');
        s.deposit();
        s.mark('funded');
      }
      assert.throws(s.row, /declined-/);
      const replay = (proof) =>
        s.result(undefined, { declined: proof });
      const result = replay(declined);
      assert.equal(result.row.swapAttempts.length, 1);
      assert.equal(result.row.deposits.length, kind === 'deposit' ? 1 : 0);
      assert.throws(() => replay({ ...declined, identity: 'another' }), /decline/);
      assert.throws(() => replay({ ...declined, closing: result.closing }), /decline/);
      assert.throws(() => replay({ ...declined, txHash: '0'.repeat(64) }), /decline/);
      s.trace[0].seen = 'screen';
      assert.throws(() => replay(declined), /decline/);
    }
  );
}

// The original run's third review of the prototype (Serious 7) changed completed evidence in memory and the
// exporter accepted it. Each of the four records below is one of those, on this base's rows; every one is
// refused. (The USDC contract, section 14.)
async function completed() {
  const s = await scenario();
  await s.swap({ execution: '1.201' });
  s.mark('ready');
  s.deposit();
  s.mark('funded');
  assert.equal(s.row().fundedXlm, '6.0000000');
  const [a] = s.event.conversions;
  assert.deepEqual([a.state, depositRows(a).map((d) => d.state)], ['COMPLETE', ['VERIFIED']]);
  return { s, a };
}

test('inconsistent evidence 1: a conversion called COMPLETE without a linked VERIFIED deposit row is refused', async () => {
  // The row is there and its payment is on the ledger and credited, but the row does not say VERIFIED.
  for (const state of ['PREPARED', 'EXPIRED', 'FAILED']) {
    const { s, a } = await completed();
    depositRows(a)[0].state = state;
    assert.throws(s.row, /COMPLETE without a linked VERIFIED deposit|expired deposit was applied|failed deposit/, state);
  }
  const { s, a } = await completed();
  depositRows(a)[0].state = 'PREPARED';
  assert.throws(s.row, /COMPLETE without a linked VERIFIED deposit/);
  // And with no linked row at all.
  a.attempts = a.attempts.filter((row) => row.kind !== 'DEPOSIT');
  assert.throws(s.row, /COMPLETE without a linked VERIFIED deposit/);
});

test('inconsistent evidence 2: a linked VERIFIED deposit while the conversion says CONVERTED (or CLOSED) is refused', async () => {
  for (const state of ['CONVERTED', 'CLOSED']) {
    const { s, a } = await completed();
    a.state = state;
    assert.throws(s.row, /linked VERIFIED deposit while its conversion is not COMPLETE/, state);
  }
  // A VERIFIED row must also be a payment the project was credited with.
  const { s, a } = await completed();
  s.event.deposits.length = 0;
  s.event.fundedAtomic = 0n;
  assert.throws(s.row, /VERIFIED deposit row without the project's credit|funded/);
});

test('inconsistent evidence 3: a quote expiry earlier than its transaction\'s time limit is refused', async () => {
  const { s, a } = await completed();
  const own = conversionRow(a);
  // The reviewer's record: the quote ends 50 ms after it was made, its transaction stays valid for seconds more.
  const expiresAt = a.expiresAt;
  a.expiresAt = new Date(+a.quotedAt + 50);
  assert.ok(a.expiresAt > a.quotedAt && own.validUntil > a.expiresAt);
  assert.throws(s.row, /quote expires before its transaction's time limit/);
  // Exactly at the limit is too early as well: the limit's whole second counts on the ledger.
  a.expiresAt = new Date(+own.validUntil);
  assert.throws(s.row, /quote expires before its transaction's time limit/);
  // Later than the limit, but the quote did not live as long as the copy's quotes do.
  a.expiresAt = new Date(+own.validUntil + 1);
  assert.throws(s.row, /did not live as long as this copy's setting says/);
  a.expiresAt = expiresAt;
  assert.equal(s.row().fundedXlm, '6.0000000');
});

test('inconsistent evidence 4: an estimate and a tolerance changed together under the same signed maximum are refused', async () => {
  const { s, a } = await completed();
  // The reviewer's record: both recorded numbers moved, the maximum that was signed stayed.
  const cap = (estimate, bps) => (estimate * (10000n + BigInt(bps)) + 9999n) / 10000n;
  const recorded = { estimate: a.estimatedSourceAtomic, bps: a.toleranceBps };
  a.estimatedSourceAtomic = a.sendMaxAtomic;
  a.toleranceBps = 0;
  assert.equal(cap(a.estimatedSourceAtomic, a.toleranceBps), a.sendMaxAtomic);
  assert.throws(s.row, /tolerance is not this copy's setting/);
  // The copy's tolerance is the measure: with it, the maximum fixes the estimate.
  a.toleranceBps = recorded.bps;
  assert.throws(s.row, /estimate, fee or quote terms/);
  a.estimatedSourceAtomic = recorded.estimate;
  assert.equal(s.row().fundedXlm, '6.0000000');
  // Without the copy's setting nothing can be measured, so nothing is exported.
  s.snap.policy = null;
  assert.throws(s.row, /conversion policy/);
});

test('a deposit is exported with what it funded from: its conversion, or nothing the app released', async () => {
  const { s, a } = await completed();
  const [deposit] = s.row().deposits;
  assert.deepEqual(s.result().provenance.fundedFrom, { [deposit.tx]: 'tx-' + conversionRow(a).txHash });
  // A payment made outside the app after a conversion funds the project as well; no row links it, the
  // conversion stays as it was, and the export says so instead of passing it for the second approval.
  const outside = await scenario();
  await outside.swap();
  outside.mark('ready');
  const r = outside.submit(outside.host, outside.payment(outside.f.identities.distribution, '6'), outside.f.memo);
  outside.event.deposits.push({ txHash: r.hash, amountAtomic: parse('6'), ledger: r.ledger, createdAt: new Date(), source: outside.f.identities.host });
  outside.event.fundedAtomic += parse('6');
  outside.mark('deposit');
  outside.mark('funded');
  assert.equal(outside.event.conversions[0].state, 'CONVERTED');
  assert.deepEqual(outside.result().provenance.fundedFrom, { ['tx-' + r.hash]: 'no conversion' });
});

test('the copy\'s conversion policy is read from its settings, and only while USDC funding is on', async () => {
  const { policyOf } = await import('./rig.mjs');
  assert.equal(typeof policyOf, 'function');
  assert.deepEqual(policyOf({ STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_TOLERANCE_BPS: '50', STUDIO_USDC_QUOTE_SECONDS: '30' }), { toleranceBps: 50, quoteSeconds: 30 });
  assert.deepEqual(policyOf({ STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_TOLERANCE_BPS: '0', STUDIO_USDC_QUOTE_SECONDS: '90' }), { toleranceBps: 0, quoteSeconds: 90 });
  assert.equal(policyOf({ STUDIO_USDC_FUNDING: 'false' }), null);
  assert.equal(policyOf({}), null);
  for (const bad of ['', '-1', '10001', '5.5', 'abc']) assert.throws(() => policyOf({ STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_TOLERANCE_BPS: bad, STUDIO_USDC_QUOTE_SECONDS: '30' }), /settings/);
  for (const bad of [undefined, '', '0', '-1', '30.5']) assert.throws(() => policyOf({ STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_TOLERANCE_BPS: '50', STUDIO_USDC_QUOTE_SECONDS: bad }), /settings/);
});
