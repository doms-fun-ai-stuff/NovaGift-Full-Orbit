import { Networks } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { SECOND, XLM, refused, usdcAcceptance } from './helpers/usdc-acceptance.js';

// Acceptance check C-26 with USDC, gifts sent: a project whose gifts were sent and whose money was given
// back takes no more funding, though its shortfall is positive again. (The other half, an event that has
// ended, is proven in studio-conversion.test.ts, "an event that ended".)
//
// "Gifts sent" is a state of a direct project only (a Standard project or a front-page gift), and those are
// funded in XLM: the conversion is refused there before it looks at anything. A QR event stays payable
// after its tickets exist, so it has no such state.

describe('C-26 gifts sent, funding from USDC', () => {
  it('C-26: gifts sent: no quote and no conversion, no price asked for and no ledger read, and the page is not shown the choice', async () => {
    const w = usdcAcceptance({ kind: 'STANDARD' });
    const { eventId, projectId } = w.project;
    Object.assign(w.memory.event(eventId), { eventType: 'DIRECT', fundedAtomic: XLM(6), refundedAtomic: XLM(6) });
    w.memory.project(projectId).status = 'ACTIVE';
    w.memory.raw().recipients.push(...['one', 'two'].map((name) => ({ id: 'recipient-' + name, projectId, claimPassId: 'pass-' + name }) as never));
    const funding = await w.funding();
    expect([funding.shortfallAtomic, 'conversion' in funding]).toEqual(['60000000', false]);
    w.reads(); // the balance that GET funding shows; from here on nothing is read

    const quote = await w.quote('quote-key-0001');
    refused(quote, 409, 'not_eligible');
    expect(quote.body.reason).toBe('not_studio_event');

    // Nor for a quote that is there all the same: no request makes one here, so it is written by hand.
    await w.memory.client.studioConversion.create({ data: {
      id: 'cwrittenbyhand0000000001', eventId, ownerWallet: w.owner, state: 'QUOTED', requestHash: 'x', requestAliases: [], acknowledgeConversionId: null,
      network: Networks.TESTNET, issuer: w.f.issuer, revision: 'x', destAtomic: XLM(6), estimatedSourceAtomic: 12_000_000n, sendMaxAtomic: 12_060_000n,
      toleranceBps: 50, networkFeeAtomic: 100n, depositFeeAtomic: 100n, lookSequence: 41n, lookLedger: 1,
      quotedAt: new Date(w.now()), expiresAt: new Date(w.now() + 30 * SECOND), createdAt: new Date(w.now()),
    } as never });
    for (const key of ['window-A-key', 'window-B-key']) {
      const prepared = await w.prepare('cwrittenbyhand0000000001', key);
      refused(prepared, 409, 'not_eligible');
      expect(prepared.body.reason).toBe('not_studio_event');
    }

    // The plain payment is refused for the gifts themselves.
    const deposit = await w.depositPrepare('window-A-key');
    refused(deposit, 409, 'not_eligible');
    expect(deposit.body.reason).toBe('gifts_sent');
    expect([w.reads(), await w.prices(), w.attempts()]).toEqual([[], 0, []]);
  });
});
