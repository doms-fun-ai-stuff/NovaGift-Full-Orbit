import { describe, it, expect, vi, afterEach } from 'vitest';
import { readDatabase } from '../../../scripts/rig/ledger-check.mjs';
import { reconcileLedger } from '../../../scripts/rig/ledger-reconcile.mjs';
import { loadFunding, summarizeFunding } from '../lib/funding.ts';

// Exercise the real adapters and reconciler with synthetic rows and decoded operations only.
const probe = it.runIf(process.env.RUN_BACKEND_PROBES === '1');
const unit = 10_000_000n;
const at = new Date('2030-01-01T12:00:00Z');
const check = (input) => reconcileLedger(input, { summarizeFunding, networkPassphrase: 'offline' });
const flags = (report, level) => report.checks.filter((c) => c.status === level).map((c) => c.id);
const movement = (hash, source, destination, amount) => ({
  hash, source, successful: true, memo: 'one', feeAccount: source, feeCharged: 0n,
  ops: [{ type: 'payment', source, destination, native: true, amount }],
});
function fixture() {
  // 10 funded = 3 paid + 2 live holds + 1 queued payout + 2 available + 1 excess + 1 returned.
  const event = {
    id: 'e', projectId: 'p', name: 'Sim', ownerWallet: 'A', depositMemo: 'one', poolSize: 1,
    amountAtomic: 8n * unit, fundedAtomic: 10n * unit, paidAtomic: 3n * unit, spentAtomic: 4n * unit,
    refundedAtomic: unit, passHeldAtomic: 2n * unit,
    deposits: [{ txHash: 'in', source: 'A', amountAtomic: 10n * unit, ledger: 1, createdAt: at }],
  };
  const jobs = [
    { id: 'j1', eventId: 'e', sponsorType: 'GIFT', recipient: 'B', claimKey: 'b', amountAtomic: 3n * unit, txHash: 'out', confirmed: true },
    { id: 'j2', eventId: 'e', sponsorType: 'GIFT', recipient: 'C', claimKey: 'c', amountAtomic: unit, txHash: null, confirmed: false },
    { id: 'j3', eventId: 'e', sponsorType: 'REFUND', recipient: 'A', claimKey: 'e', amountAtomic: unit, txHash: 'ret', confirmed: true },
  ];
  return {
    events: [event], jobs, distribution: 'D', balance: 6n * unit,
    claims: ['b', 'c'].map((key) => ({ eventId: 'e', key, kind: 'claimed emailed gift' })),
    transactions: [
      movement('in', 'A', 'D', 10n * unit), movement('out', 'D', 'B', 3n * unit), movement('ret', 'D', 'A', unit),
    ],
  };
}
afterEach(() => { vi.unstubAllEnvs(); });

describe('money disagreements', () => {
  it('accounts for all six states at once, including a queued gift', () => {
    const report = check(fixture());
    expect(report.checks.every((c) => c.status === 'PASS')).toBe(true);
    expect(report.events[0].sheet).toMatchObject({
      funded: 10n * unit, reserved: 3n * unit, paid: 3n * unit, available: 2n * unit, excess: unit, refunded: unit,
    });
  });

  it.each([
    ['funded', (s) => { s.events[0].fundedAtomic++; }],
    ['deposit', (s) => { s.transactions[0].memo = 'two'; }],
    ['paid', (s) => { s.events[0].paidAtomic--; }],
    ['payout', (s) => { s.transactions[1].ops[0].destination = 'X'; }],
    ['delivered', (s) => { s.jobs[0].deliveredAsset = 'USDC'; }],
    ['refunds', (s) => { s.events[0].refundedAtomic--; }],
    ['spending', (s) => { s.events[0].spentAtomic++; }],
    ['payout-job', (s) => { s.jobs[1].claimKey = 'b'; }],
    ['identity', (s) => { s.events[0].passHeldAtomic = 5n * unit; }],
    ['balance', (s) => { s.balance--; }],
    ['outflow', (s) => { s.transactions.push(movement('x', 'D', 'X', unit)); s.balance -= unit; }],
  ])('detects %s disagreement', (name, change) => {
    const input = fixture();
    change(input);
    expect(flags(check(input), 'FAIL')).toContain(name);
  });

  it('makes unrecorded deposits, landed but pending jobs and failed refunds warnings even with matching balance', () => {
    const s = fixture();
    s.transactions.push(movement('new', 'A', 'D', 2n * unit), movement('q', 'D', 'C', unit));
    s.jobs[1].txHash = 'q';
    s.transactions.splice(2, 1); // no refund landed
    Object.assign(s.jobs[2], { confirmed: false, failed: true, txHash: null });
    s.balance += 2n * unit;
    const result = check(s);
    expect(result.ok).toBe(true);
    expect(flags(result, 'WARN').sort()).toEqual(['in-flight', 'refunds', 'unrecorded']);
    expect(result.account.difference).toBe(0n);
  });

  it('shows how misclassifying a hold or changing the required amount can preserve all totals', () => {
    const s = fixture();
    s.events[0].passHeldAtomic -= unit;
    const first = check(s);
    expect(first.events[0].sheet).toMatchObject({ reserved: 2n * unit, available: 3n * unit });
    s.events[0].amountAtomic -= unit;
    const second = check(s);
    expect(second.events[0].sheet).toMatchObject({ available: 2n * unit, excess: 2n * unit });
    expect([first, second].every((r) => r.checks.every((c) => c.status === 'PASS'))).toBe(true);
  });

  probe('L1 the ledger and API both hold a pass at the exact expiry instant', async () => {
    vi.stubEnv('DISTRIBUTION_SECRET', '');
    const { events: [event] } = fixture();
    const held = ({ where }) => {
      const limit = where.expiresAt;
      const live = limit.gte ? at >= limit.gte : at > limit.gt;
      return { projectId: 'p', _sum: { reservedAmount: live ? { toFixed: () => '2' } : null } };
    };
    const empty = async () => [];
    const db = {
      qrEvent: { findMany: async () => [{ ...event, project: { name: 'Sim', ownerWallet: 'A' } }], findUnique: async () => event },
      qrCode: { findMany: empty }, outbox: { findMany: empty },
      claimPass: { findMany: empty, aggregate: held, groupBy: async (args) => [held(args)] },
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(at);
      const api = await loadFunding(db, 'e');
      const { events } = await readDatabase(db, at);
      const sheet = check({ ...fixture(), events }).events[0].sheet;
      expect([BigInt(api.reservedAtomic), sheet.reserved]).toEqual([3n * unit, 3n * unit]);
    } finally { vi.useRealTimers(); }
  });

  probe('L2 flags a refund whose job and ledger agree on a wallet other than the owner', () => {
    const s = fixture();
    s.jobs[2].recipient = s.transactions[2].ops[0].destination = 'X';
    expect(check(s).ok).toBe(false);
  });

  probe('L3 detects equal and opposite recipient swaps even if each job matches its transfer', async () => {
    const s = fixture();
    const [event] = s.events;
    // Two distinct passes whose destinations are reversed in the jobs and actual transfers.
    const passes = ['B', 'C'].map((walletAddress) => ({
      id: walletAddress.toLowerCase(), projectId: 'p', walletAddress, recipient: { id: walletAddress },
    }));
    s.jobs[0].recipient = s.transactions[1].ops[0].destination = 'C';
    Object.assign(s.jobs[1], { recipient: 'B', confirmed: true, txHash: 'q' });
    s.transactions.push(movement('q', 'D', 'B', unit));
    event.paidAtomic += unit;
    s.balance -= unit;
    const db = {
      qrEvent: { findMany: async () => [{ ...event, eventType: 'DIRECT', project: { name: 'Sim', ownerWallet: 'A' } }] },
      qrCode: { findMany: async () => [] },
      claimPass: { findMany: async () => passes, groupBy: async () => [] },
      outbox: { findMany: async () => s.jobs.map(({ id, claimKey, txHash, ...job }) => ({
        id, txHash, confirmedAt: at, failedAt: null, payload: { ...job, claimId: claimKey, amountAtomic: String(job.amountAtomic) },
      })) },
    };
    const report = check({ ...s, ...await readDatabase(db, at) });
    expect(report.account.difference).toBe(0n);
    expect(report.ok).toBe(false);
  });

  probe('L5 every redeemed pass requires a ledger and payout job even when no event maps to its project', () => {
    const s = fixture();
    s.claims.push({ eventId: null, key: 'lost', kind: 'redeemed pass' });
    expect(check(s).ok).toBe(false);
  });
});
