import { describe, expect, it } from 'vitest';
import { MINUTE, T0, XLM, acceptance } from './helpers/deposit-acceptance.js';

// The network fee of a payment built for the organizer is bounded, as the payout worker bounds its own:
// more than 10,000 stroops for the one operation is never built, and nothing is reserved for it. The fee
// comes from Horizon's fee_stats, so without a bound one wrong or hostile answer could price a payment at
// up to 429 XLM. An answer that is not a number is not a high fee: it is an answer that could not be read.
// The real routes and the reader the server uses in production, over a simulated ledger.

function world(baseFee: string) {
  const w = acceptance();
  const organizer = w.wallet();
  const p = w.project(organizer, { createdAt: new Date(T0 - 60 * MINUTE) });
  w.ledger.chain.baseFee = baseFee;
  return { w, p };
}

describe('the network fee of a prepared payment', () => {
  it('10,000 stroops for the operation is still paid', async () => {
    const { w, p } = world('10000');
    const answer = await w.prepare(p, 'device-1-key', XLM(6));
    expect([answer.status, answer.body.deposit?.networkFeeAtomic]).toEqual([200, '10000']);
    expect(w.decode(answer.body.xdr).fee).toBe('10000');
  });

  it.each(['10001', '4294967295'])('%s is not: 503 network_fee_high, with the server\'s time, nothing built and nothing reserved', async (fee) => {
    const { w, p } = world(fee);
    const answer = await w.prepare(p, 'device-1-key', XLM(6));
    expect([answer.status, answer.body]).toEqual([503, {
      error: 'network_fee_high', serverTime: new Date(T0).toISOString(),
      message: 'The Stellar network asks for an unusually high fee right now, so no payment was prepared. Try again later.',
    }]);
    expect(w.memory.attempts(p.eventId)).toEqual([]);
    // Later, at an ordinary fee, the same window is given its payment.
    w.ledger.chain.baseFee = '100';
    expect((await w.prepare(p, 'device-1-key', XLM(6))).status).toBe(200);
  });

  it.each(['high', '', '-1', '1e9', '100.5'])('an answer that is not a number (%j) is no answer from the network, not a high fee', async (fee) => {
    const { w, p } = world(fee);
    const answer = await w.prepare(p, 'device-1-key', XLM(6));
    expect([answer.status, answer.body.error]).toEqual([502, 'horizon_unavailable']);
    expect(w.memory.attempts(p.eventId)).toEqual([]);
  });

  it('a payment that is already prepared is still released to its window: it was built at its own fee, and none is read', async () => {
    const { w, p } = world('100');
    const first = await w.prepare(p, 'device-1-key', XLM(6));
    w.ledger.chain.baseFee = '10001';
    const again = await w.prepare(p, 'device-1-key', XLM(6));
    expect([again.status, again.body.xdr]).toEqual([200, first.body.xdr]);
  });
});
