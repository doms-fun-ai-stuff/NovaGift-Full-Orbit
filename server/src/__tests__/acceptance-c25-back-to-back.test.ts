import { describe, it } from 'vitest';
import type { Operation } from '@stellar/stellar-sdk';
import { acceptance, distribution } from './helpers/deposit-acceptance.js';
import { fundBackToBack, type FundedProject } from './helpers/back-to-back-scenario.js';

// Acceptance check C-25, the funding half, on the in-memory database: the real routes, with every
// Horizon read made as in production (see helpers/deposit-acceptance.ts). The scenario itself is in
// helpers/back-to-back-scenario.ts and runs unchanged on PostgreSQL in the .db.test.ts beside this file.

describe('C-25 projects funded back to back on one ledger and one database', () => {
  it("C-25: after 250 payouts, projects fund once each under their own memo with no reset between them; no figure of one appears in another's funding answer; one project's reading position never hides another's payment", async () => {
    const w = acceptance();
    /** The server's clock follows the ledger: "now" is just after its newest close. */
    const tick = () => { w.time.now = w.ledger.chain.closedAtMs + 1_000; };
    const full = (p: FundedProject) => ({ ...p, createdAt: w.memory.project(p.projectId).createdAt as Date });
    await fundBackToBack({
      wallet: w.wallet,
      project: async (owner, fields) => w.project(owner, { ...fields, createdAt: new Date(w.ledger.chain.closedAtMs + 1_000) }),
      payouts: (count) => w.payouts(count),
      distributionTransactions: () => w.ledger.chain.txs.filter((tx) => tx.involved.includes(distribution.publicKey())).length,
      payByHand: (p, stroops) => w.payByHand(full(p), stroops),
      pay: (p, xdr) => w.pay(full(p), xdr),
      amountOf: (xdr) => (w.decode(xdr).operations[0] as Operation.Payment).amount,
      prepare: (p, key, expectedDueAtomic) => { tick(); return w.prepare(full(p), key, expectedDueAtomic); },
      check: (p) => { tick(); return w.check(full(p)); },
      deposits: async (p) => w.memory.deposits(p.eventId).map((row) => ({ txHash: row.txHash, amountAtomic: row.amountAtomic })),
      reservations: async (p) => w.memory.attempts(p.eventId).map((row) => row.state),
      position: async (p) => w.memory.cursor(p.eventId),
    });
  }, 60_000);
});
