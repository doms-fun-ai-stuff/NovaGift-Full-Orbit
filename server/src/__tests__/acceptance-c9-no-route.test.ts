import { describe, expect, it } from 'vitest';
import { SECOND, XLM, preparedConversion, refused, usdcAcceptance } from './helpers/usdc-acceptance.js';

// Acceptance check C-9, the server's half: the market offers no route from USDC to the XLM due. The page
// keeps the draft and offers plain XLM; for that the refused quote must leave nothing behind that stands
// in the way of anything.

/** No offer in the simulated market, in either direction. */
const NO_MARKET = { depth: '0' };

describe('C-9 no route from USDC', () => {
  it('C-9: the quote answers 422 no_route and leaves no conversion, no reservation and no change to the draft; plain XLM is then prepared by the first request, and funds the project', async () => {
    const w = usdcAcceptance();
    const draft = structuredClone([w.memory.project(w.project.projectId), w.memory.event(w.project.eventId)]);
    await w.f.control('market', NO_MARKET);

    const quote = await w.quote('quote-key-0001');
    refused(quote, 422, 'no_route');
    expect(quote.body.message).toBe('No direct USDC route is available for this amount.');
    expect([w.states(), w.attempts()]).toEqual([[], []]);
    expect([w.memory.project(w.project.projectId), w.memory.event(w.project.eventId)]).toEqual(draft);
    // The same key is told the same without another price request; a new key is told the same after one.
    refused(await w.quote('quote-key-0001'), 422, 'no_route');
    expect(await w.prices()).toBe(1);
    refused(await w.quote('quote-key-0002'), 422, 'no_route');
    expect([await w.prices(), w.states()]).toEqual([2, []]);
    // What a page reads: nothing of a conversion is open.
    expect((await w.funding()).conversion).toMatchObject({ eligible: true, reason: null, attempt: null });

    const deposit = await w.depositPrepare('window-A-key');
    expect([deposit.status, deposit.body.attempt.kind, deposit.body.attempt.route, deposit.body.attempt.amountAtomic]).toEqual([200, 'DEPOSIT', 'XLM', '60000000']);
    expect(w.submit(deposit.body.xdr).record?.successful).toBe(true);
    expect((await w.check('window-A-key')).body.recorded).toBe(1);
    expect(w.credited()).toEqual([[XLM(6)], XLM(6)]);
  });

  it("C-9: with the paces of production the one thing between the refused quote and the XLM payment is the look's own pace: the quote has just looked, so the payment's look waits what is left of 15 seconds", async () => {
    const w = usdcAcceptance({ paced: true });
    await w.f.control('market', NO_MARKET);
    refused(await w.quote('quote-key-0001'), 422, 'no_route');
    w.wait(4 * SECOND);
    const early = await w.depositPrepare('window-A-key');
    refused(early, 429, 'look_throttled');
    expect([early.body.retryAfterSeconds, early.headers['retry-after']]).toEqual([11, '11']);
    w.wait(early.body.retryAfterSeconds * SECOND);
    const deposit = await w.depositPrepare('window-A-key');
    expect([deposit.status, deposit.body.attempt?.route]).toEqual([200, 'XLM']);
  });

  it('C-9: once there is a route again, a new quote is given and its conversion prepared', async () => {
    const w = usdcAcceptance();
    await w.f.control('market', NO_MARKET);
    refused(await w.quote('quote-key-0001'), 422, 'no_route');
    await w.f.control('market', { depth: '10000' });
    await preparedConversion(w, 'quote-key-0002');
    expect(w.attempts()).toEqual([['CONVERSION', 'PREPARED']]);
  });
});
