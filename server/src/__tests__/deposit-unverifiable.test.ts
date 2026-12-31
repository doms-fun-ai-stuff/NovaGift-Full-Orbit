import { describe, expect, it } from 'vitest';
import { MINUTE, T0, XLM, acceptance } from './helpers/deposit-acceptance.js';

// 502 attempt_unverifiable: a reserved payment is on the ledger, and the deposit rules refuse it. Its
// reservation stands, so it stops every other payment of the wallet too, which is right: but another
// project must not be told that ITS payment could not be matched. The answer then names the project the
// reservation belongs to in otherProjectId, the field funding_in_progress uses for the same case.
// The real routes and the reader the server uses in production, over a simulated ledger.

/** A payment prepared for project p has landed, and p's memo has changed since; other is a second project of the wallet. */
async function unmatched() {
  const w = acceptance();
  const organizer = w.wallet();
  const p = w.project(organizer, { createdAt: new Date(T0 - 60 * MINUTE) });
  const other = w.project(organizer, { createdAt: new Date(T0 - 60 * MINUTE) });
  const first = await w.prepare(p, 'device-1-key', XLM(6));
  w.pay(p, first.body.xdr);
  w.memory.event(p.eventId).depositMemo = 'NG-CHANGED000';
  return { w, p, other };
}

const INSIDE = T0 + 30_000; // the reservation is looked up as one in the way
const PAST = T0 + 126_000; // the look settles it

describe('a reserved payment on the ledger that the deposit rules refuse', () => {
  it.each([['inside its time limit', INSIDE], ['past its time limit', PAST]])('%s, asked for another project of the wallet: the answer names the project it belongs to', async (_when, now) => {
    const { w, p, other } = await unmatched();
    w.time.now = now;
    for (const answer of [await w.prepare(other, 'device-2-key', XLM(6)), await w.check(other)]) {
      expect([answer.status, answer.body.error, answer.body.otherProjectId]).toEqual([502, 'attempt_unverifiable', p.projectId]);
      expect(Object.keys(answer.body).sort()).toEqual(['error', 'message', 'otherProjectId', 'serverTime']);
      expect(answer.body.message).toMatch(/^A payment prepared earlier for another project of this wallet /);
    }
    expect(w.memory.raw().attempts.map((a) => [a.eventId, a.state])).toEqual([[p.eventId, 'PREPARED']]);
  });

  it('asked for its own project: as it was, with no other project named', async () => {
    const { w, p } = await unmatched();
    w.time.now = PAST;
    const prepared = await w.prepare(p, 'device-2-key', XLM(6));
    expect([prepared.status, prepared.body]).toEqual([502, {
      error: 'attempt_unverifiable', serverTime: new Date(PAST).toISOString(),
      message: 'A payment prepared earlier is on the ledger but could not be matched to its project, so no new payment was prepared.',
    }]);
    const checked = await w.check(p);
    expect([checked.status, checked.body]).toEqual([502, {
      error: 'attempt_unverifiable', serverTime: new Date(PAST).toISOString(),
      message: 'A payment prepared earlier is on the ledger but could not be matched to its project.',
    }]);
  });
});
