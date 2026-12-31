/** The real sweep, its lane and advance() against memory in place of the database and a scripted ledger. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { logger } from '../../../log.js';
import { LedgerUnavailable } from '../ledger.js';
import { nftSlot } from '../limit.js';
import { startNftSweep, sweepOnce } from '../sweep.js';
import {
  addDeployment,
  addRequest,
  addReserved,
  after,
  ledger,
  lookedUp,
  mint,
  outcomes,
  pass,
  setUp,
  takes,
  tearDown,
} from './worker-fixture.js';

vi.mock('../db.js', async () => ({ nftDb: (await import('./worker-fixture.js')).nftDb }));
vi.mock('../../../../config/env.js', () => ({ env: {} }));
vi.mock('../ledger-sim.js', async () => ({ SimLedger: (await import('./worker-fixture.js')).ScriptedLedger }));

beforeEach(setUp);
afterEach(tearDown);

describe('the sweep', () => {
  it('gives every waiting request its turn, also when the first ones wait for ever', async () => {
    for (let number = 1; number <= 7; number++) {
      // Not the pilot's admission: nothing may be signed, so each of them only waits.
      const createdAt = after(number - 100);
      addRequest(`mint-${number}`, { admissionId: `other-${number}`, tokenNumber: BigInt(number), createdAt, updatedAt: createdAt });
    }
    const lookedAt = () => ledger.isIssued.mock.calls.map(([number]) => number);
    await sweepOnce();
    expect(lookedAt()).toEqual([1, 2, 3, 4, 5]);
    pass(10);
    await sweepOnce();
    expect(lookedAt()).toEqual([1, 2, 3, 4, 5, 6, 7, 1, 2, 3]);
  });

  it('resolves every transaction nobody knows the end of, of any contract on the same ledger and network', async () => {
    addDeployment('deployment-0', { collection: 'an-earlier-contract', state: 'OUT_OF_STEP' });
    addDeployment('deployment-2', { collection: 'the-contract-before' });
    addDeployment('deployment-9', { networkPassphrase: 'Another network' });
    addReserved('blocked', { status: 'BLOCKED', deploymentId: 'deployment-0' });
    addReserved('suspended', { status: 'SUSPENDED' });
    // None should exist. If one does, it must not hold the issuer's turn for ever.
    addReserved('failed', { status: 'FAILED', failure: 'three_attempts' });
    // The request has lost its copies: only the attempt still says that something may land.
    addReserved('stripped', { status: 'BLOCKED', txXdr: null, txHash: null, txMaxTime: null });
    // Still open, and of a contract the settings no longer name.
    addReserved('open', { deploymentId: 'deployment-2' });
    addReserved('elsewhere', { status: 'SUSPENDED', deploymentId: 'deployment-9' });
    addRequest('over', { status: 'SUSPENDED' });
    ledger.lookup.mockResolvedValue(lookedUp('not_found', 500, after(61)));

    await sweepOnce();
    const resolved = ['blocked', 'suspended', 'failed', 'stripped', 'open'];
    expect(ledger.lookup.mock.calls).toEqual(resolved.map((id) => [`${id}-tx-1`]));
    for (const id of resolved) {
      expect(mint(id)).toMatchObject({ txXdr: null, txHash: null, txMaxTime: null, leaseToken: null });
      expect(outcomes(id)).toEqual(['expired']);
    }
    expect(resolved.map((id) => mint(id).status)).toEqual(['BLOCKED', 'SUSPENDED', 'FAILED', 'BLOCKED', 'SUSPENDED']);
    expect(mint('open').failure).toBe('deployment_not_configured');
    expect(mint('elsewhere')).toMatchObject({ txHash: 'elsewhere-tx-1', version: 0 });
    expect(mint('over').version).toBe(0);
    expect(ledger.prepareMint).not.toHaveBeenCalled();
    expect(ledger.submit).not.toHaveBeenCalled();
  });

  it('gives a request its whole lease: a reading that starts after 15 seconds and still ends in time is made', async () => {
    addReserved('mint-1');
    // Both as slow as they may be.
    ledger.lookup.mockImplementation(async () => {
      await takes(10);
      return lookedUp('not_found', 500, after(61));
    });
    ledger.isIssued.mockImplementation(async () => {
      await takes(5);
      return { issued: false, ledger: 501 };
    });
    // The dead transaction is closed after 15 seconds, and then the contract is read for the next one.
    ledger.collection.mockRejectedValue(new LedgerUnavailable('unreachable'));
    await sweepOnce();
    expect(Date.now()).toBe(after(15).getTime());
    expect(outcomes('mint-1')).toEqual(['expired_unissued']);
    expect(mint()).toMatchObject({ status: 'REQUESTED', txHash: null, leaseToken: null });
    expect(ledger.collection).toHaveBeenCalledTimes(1);
  });

  it('runs while every place of the guests is taken and their queue is full', async () => {
    addReserved('mint-1');
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const guests = Array.from({ length: 8 }, () => nftSlot(() => gate));
    await sweepOnce();
    expect(ledger.lookup).toHaveBeenCalledTimes(1);
    open();
    await Promise.all(guests);
  });

  it('is one pass at a time: another one finds it at work and does nothing', async () => {
    addReserved('mint-1');
    addReserved('mint-2');
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    let duringTheFirst = 0;
    ledger.lookup.mockImplementationOnce(async () => {
      await sweepOnce();
      duringTheFirst = ledger.lookup.mock.calls.length;
      return lookedUp('not_found');
    });
    await sweepOnce();
    expect(duringTheFirst).toBe(1);
    // The first pass went on to the second request, and the lane is free again.
    expect(ledger.lookup.mock.calls).toEqual([['mint-1-tx-1'], ['mint-2-tx-1']]);
    await sweepOnce();
    expect(ledger.lookup).toHaveBeenCalledTimes(4);
    expect(error).not.toHaveBeenCalled();
  });

  // The two cases of startNftSweep stay last and in this order: it starts once per process.
  it('does not start with the feature and reconciling both off', async () => {
    vi.stubEnv('PASS_NFT', '0');
    addReserved('mint-1');
    startNftSweep();
    await sleep(20);
    expect(ledger.lookup).not.toHaveBeenCalled();
  });

  it('starts in reconcile mode, and records without sending', async () => {
    vi.stubEnv('PASS_NFT', '0');
    vi.stubEnv('PASS_NFT_RECONCILE', '1');
    addReserved('mint-1');
    ledger.lookup.mockResolvedValue(lookedUp('success'));
    startNftSweep();
    await sleep(50);
    expect(mint().status).toBe('SAVED');
    expect(ledger.submit).not.toHaveBeenCalled();
  });
});
