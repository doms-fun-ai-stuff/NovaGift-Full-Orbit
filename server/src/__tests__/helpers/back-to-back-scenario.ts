/**
 * Acceptance check C-25, the funding half, as one scenario run on two worlds: the in-memory database
 * (acceptance-c25-back-to-back.test.ts) and PostgreSQL (acceptance-c25-back-to-back.db.test.ts).
 * Projects are funded one after another on one ledger and one database, with no reset between them.
 * This module mocks nothing: each test supplies the world.
 */
import { expect } from 'vitest';
import type { Keypair } from '@stellar/stellar-sdk';
import type request from 'supertest';

export interface FundedProject {
  projectId: string;
  eventId: string;
  memo: string;
  owner: Keypair;
}

export interface BackToBackWorld {
  /** A wallet holding enough XLM. */
  wallet(): Keypair;
  /** A draft of poolSize gifts of amountAtomic each, created now. */
  project(owner: Keypair, fields: { poolSize: number; amountAtomic: bigint }): Promise<FundedProject>;
  /** The payout worker pays this many gifts from the distribution account. */
  payouts(count: number): void;
  /** How many transactions the distribution account has on the ledger. */
  distributionTransactions(): number;
  /** The owner pays the project by hand, outside the reservation, and nobody reports the hash. */
  payByHand(p: FundedProject, stroops: bigint): { hash: string; token: bigint };
  /** The owner signs a prepared payment and the network applies it. */
  pay(p: FundedProject, xdr: string): { hash: string; ledger: number };
  /** The amount of the one payment in a prepared transaction, as the ledger would read it. */
  amountOf(xdr: string): string;
  /** POST .../deposits/prepare, at a moment just after the newest ledger. */
  prepare(p: FundedProject, key: string, expectedDueAtomic: bigint): request.Test;
  /** POST .../deposits/reconcile ("Check again"). */
  check(p: FundedProject): request.Test;
  deposits(p: FundedProject): Promise<Array<{ txHash: string; amountAtomic: bigint }>>;
  /** The states of the project's reservations, oldest first. */
  reservations(p: FundedProject): Promise<string[]>;
  /** How far the owner's history has been read for this project (its stored position). */
  position(p: FundedProject): Promise<string | undefined>;
}

const XLM = (n: number) => BigInt(n) * 10_000_000n;

/** Every amount in a funding answer, the account-wide float block apart. */
function figures(funding: Record<string, unknown>): string[] {
  const found: string[] = [];
  const walk = (value: unknown, key: string) => {
    if (Array.isArray(value)) value.forEach((item) => walk(item, key));
    else if (value !== null && typeof value === 'object') Object.entries(value).forEach(([name, inner]) => walk(inner, name));
    else if (key.endsWith('Atomic')) found.push(String(value));
  };
  walk({ ...funding, float: null }, '');
  return found;
}

export async function fundBackToBack(world: BackToBackWorld): Promise<void> {
  // A busy account first: 260 payouts already on the ledger.
  world.payouts(260);
  expect(world.distributionTransactions()).toBeGreaterThanOrEqual(250);

  // One organizer with three drafts, and another organizer with a fourth. Every amount is different.
  const organizer = world.wallet();
  const a = await world.project(organizer, { poolSize: 2, amountAtomic: XLM(3) }); // 6 XLM
  const b = await world.project(organizer, { poolSize: 3, amountAtomic: XLM(3) }); // 9 XLM
  const c = await world.project(organizer, { poolSize: 1, amountAtomic: XLM(4) }); // 4 XLM
  const d = await world.project(world.wallet(), { poolSize: 1, amountAtomic: XLM(5) }); // 5 XLM
  expect(new Set([a.memo, b.memo, c.memo, d.memo]).size).toBe(4);

  // The organizer pays 2 XLM towards B by hand before anything was ever read for B.
  const early = world.payByHand(b, XLM(2));

  // A is funded first. Reading for A passes B's early payment: A's position now stands after it.
  const forA = await world.prepare(a, 'device-key', XLM(6));
  expect([forA.status, world.amountOf(forA.body.xdr), forA.body.deposit.memo]).toEqual([200, '6.0000000', a.memo]);
  expect(BigInt((await world.position(a)) as string)).toBeGreaterThanOrEqual(early.token);
  expect(await world.position(b)).toBeUndefined();
  expect(await world.deposits(a)).toEqual([]); // B's payment is not A's
  const paidA = world.pay(a, forA.body.xdr);
  world.payouts(10);

  // B next, with nothing in between. The wallet's reservation for A stands in the way (its hash was never
  // reported and its time limit has not passed), so its hash is looked up: A's payment is found and
  // recorded for A, and the request goes on as an ordinary prepare for B. A's position does not hide
  // B's early payment: B's own reading finds it, so the amount due is worked out again, and no
  // transaction is offered for the old amount. Only B's own deposit is counted as recorded.
  const staleB = await world.prepare(b, 'device-key', XLM(9));
  expect([staleB.status, staleB.body.error, staleB.body.recorded]).toEqual([409, 'funding_changed', 1]);
  expect(staleB.body.funding).toMatchObject({ eventId: b.eventId, fundedAtomic: '20000000', shortfallAtomic: '70000000' });
  expect(Object.keys(staleB.body)).not.toContain('xdr');
  expect(await world.deposits(b)).toEqual([{ txHash: early.hash, amountAtomic: XLM(2) }]);
  expect(await world.deposits(a)).toEqual([{ txHash: paidA.hash, amountAtomic: XLM(6) }]);
  expect(await world.reservations(a)).toEqual(['VERIFIED']);
  const forB = await world.prepare(b, 'device-key', XLM(7));
  expect([forB.status, world.amountOf(forB.body.xdr), forB.body.deposit.memo]).toEqual([200, '7.0000000', b.memo]);
  const paidB = world.pay(b, forB.body.xdr);
  world.payouts(10);

  // Then C (the same lookup finds B's payment and records it for B), and the other organizer's D.
  const forC = await world.prepare(c, 'device-key', XLM(4));
  expect([forC.status, world.amountOf(forC.body.xdr), forC.body.deposit.memo]).toEqual([200, '4.0000000', c.memo]);
  expect(await world.reservations(b)).toEqual(['VERIFIED']);
  expect(await world.deposits(c)).toEqual([]); // B's payment is not C's
  const paidC = world.pay(c, forC.body.xdr);
  const forD = await world.prepare(d, 'device-key', XLM(5));
  expect([forD.status, world.amountOf(forD.body.xdr), forD.body.deposit.memo]).toEqual([200, '5.0000000', d.memo]);
  const paidD = world.pay(d, forD.body.xdr);
  world.payouts(10);

  // "Check again" on each. Each project is funded once, under its own memo, by its own payments.
  const projects = [
    { name: 'A', p: a, required: XLM(6), deposits: [{ txHash: paidA.hash, amountAtomic: XLM(6) }] },
    { name: 'B', p: b, required: XLM(9), deposits: [{ txHash: early.hash, amountAtomic: XLM(2) }, { txHash: paidB.hash, amountAtomic: XLM(7) }] },
    { name: 'C', p: c, required: XLM(4), deposits: [{ txHash: paidC.hash, amountAtomic: XLM(4) }] },
    { name: 'D', p: d, required: XLM(5), deposits: [{ txHash: paidD.hash, amountAtomic: XLM(5) }] },
  ];
  const answers = [];
  for (const { p } of projects) answers.push(await world.check(p));
  // What each check recorded for its own project. A's and B's payments were settled by the next project's
  // prepare. C's was still unresolved: the organizer's first check (asked for A) settles the wallet's
  // reservation and credits C, which is not counted as A's. D's own check finds D's payment.
  expect(answers.map((answer) => [answer.status, answer.body.recorded, answer.body.attempt, answer.body.otherProjectId]))
    .toEqual([[200, 0, null, null], [200, 0, null, null], [200, 0, null, null], [200, 1, null, null]]);

  for (const [index, { name, p, required, deposits }] of projects.entries()) {
    const funding = answers[index].body.funding;
    expect([name, funding.eventId, funding.requiredAtomic, funding.fundedAtomic, funding.shortfallAtomic, funding.isFullyFunded])
      .toEqual([name, p.eventId, required.toString(), required.toString(), '0', true]);
    expect([name, funding.deposit.memo]).toEqual([name, p.memo]);
    expect([name, funding.deposits.map((row: { txHash: string }) => row.txHash)]).toEqual([name, deposits.map((row) => row.txHash)]);
    expect([name, await world.deposits(p)]).toEqual([name, deposits]);
    expect([name, await world.reservations(p)]).toEqual([name, ['VERIFIED']]);

    // No figure of another project appears in this project's funding answer: not its memo, its ledger
    // row, a hash of its payments, nor any of its amounts. (The float block is not a project's: it is
    // the distribution account's own summary, the same whichever project asks; it is looked at below.)
    const own = JSON.stringify({ ...funding, float: null });
    const amounts = figures(funding);
    for (const other of projects.filter((candidate) => candidate.p !== p)) {
      expect([name, other.name, own.includes(other.p.memo), own.includes(other.p.eventId), own.includes(other.p.projectId)])
        .toEqual([name, other.name, false, false, false]);
      for (const row of other.deposits) {
        expect([name, other.name, own.includes(row.txHash), amounts.includes(row.amountAtomic.toString())]).toEqual([name, other.name, false, false]);
      }
      expect([name, other.name, amounts.includes(other.required.toString())]).toEqual([name, other.name, false]);
    }
  }
  // Asking again changes nothing: every project stays funded once.
  const floats = [];
  for (const { name, p, deposits } of projects) {
    const again = await world.check(p);
    expect([name, again.status, again.body.recorded, again.body.funding.fundedAtomic]).toEqual([name, 200, 0, deposits.reduce((sum, row) => sum + row.amountAtomic, 0n).toString()]);
    expect([name, (await world.deposits(p)).length]).toEqual([name, deposits.length]);
    floats.push(again.body.funding.float as { liabilitiesAtomic: string } | null);
  }
  // The float block, where the server could read the account, is one account-wide summary: the same
  // whichever project asks, and its liabilities are what the account owes to all projects together
  // (24 XLM here), not any one project's figure.
  expect(new Set(floats.map((float) => JSON.stringify(float))).size).toBe(1);
  if (floats[0] !== null) expect(floats[0].liabilitiesAtomic).toBe(XLM(6 + 9 + 4 + 5).toString());
}
