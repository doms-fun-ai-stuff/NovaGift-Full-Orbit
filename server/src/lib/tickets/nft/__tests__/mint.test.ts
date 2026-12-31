/**
 * The real advance() against memory in place of the database and a scripted
 * ledger (worker-fixture.ts). Two workers at once, real locks and the unique
 * index are proven on PostgreSQL by scripts/pass-nft/journey.mjs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../../log.js';
import { markLost, markOutOfStep } from '../deployment.js';
import { LedgerUnavailable, MintRefused, type TxLookup } from '../ledger.js';
import { advance } from '../mint.js';
import {
  GUEST,
  ISSUER,
  START,
  VALID_FROM,
  VALID_UNTIL,
  addAttempt,
  addDeployment,
  addRequest,
  addReserved,
  after,
  dispute,
  duringNextCommit,
  duringNextLock,
  duringNextPermission,
  duringNextUpdate,
  ledger,
  limitsOf,
  lookedUp,
  mint,
  nftDb,
  outcomes,
  pass,
  prepare,
  rewritten,
  setUp,
  setWallClock,
  tables,
  takes,
  tearDown,
  world,
  type Row,
} from './worker-fixture.js';

vi.mock('../db.js', async () => ({ nftDb: (await import('./worker-fixture.js')).nftDb }));
/** The door's connections: nothing the worker loads may ask for them. */
vi.mock('../../../../db/client.js', () => {
  throw new Error('the worker loaded the shared database client');
});
vi.mock('../../../../config/env.js', () => ({ env: {} }));
vi.mock('../ledger-sim.js', async () => ({ SimLedger: (await import('./worker-fixture.js')).ScriptedLedger }));

beforeEach(setUp);
afterEach(tearDown);

const NO_TRANSACTION = { txXdr: null, txHash: null, txMaxTime: null };
/** A ledger has closed after the latest valid time, and the node still remembers the whole time before it. */
const EXPIRED = lookedUp('not_found', 500, after(61));
/** The same, from a node whose memory begins after the transaction could first land. */
const FORGOTTEN = lookedUp('not_found', 500, after(61), after(-10));
/** What a send is given when its gate asked at the start. */
const LIMITS = limitsOf(0);

/** Lets the other request of the issuer try, and says whether it got the turn. */
async function isFree(): Promise<boolean> {
  if (!tables.mints.some(({ id }) => id === 'mint-1')) addRequest('mint-1');
  await advance('mint-1');
  return mint().attempts === 1;
}

describe('the last gate before a signature', () => {
  it('sends the reserved bytes once: the network first, then the note, then the send with both limits', async () => {
    addRequest('mint-1');
    const noted: Array<[string, unknown]> = [];
    ledger.ready.mockImplementation(async () => void noted.push(['ready', mint().lastSentAt]));
    ledger.submit.mockImplementation(async () => {
      noted.push(['submit', mint().lastSentAt]);
      return 'accepted';
    });
    await advance('mint-1');
    expect(noted).toEqual([
      ['ready', null],
      ['submit', START],
    ]);
    expect(ledger.submit.mock.calls).toEqual([[mint().txXdr, mint().txHash, LIMITS]]);
    expect(mint()).toMatchObject({ status: 'SUBMITTED', attempts: 1, leaseToken: null });
    expect(outcomes()).toEqual(['sent']);
  });

  const arrivals: Array<[string, () => void]> = [
    ['HOLD', () => dispute('HOLD')],
    ['DENY', () => dispute('DENY')],
    ['the pilot being switched off', () => (tables.pilots = [])],
    ['another organizer', () => (tables.events[0].ownerWallet = 'another-wallet')],
    ['the admission being gone', () => (tables.admissions = [])],
    ['the feature being switched off', () => void vi.stubEnv('PASS_NFT', '0')],
    ['a key that cannot be used any more', () => void vi.stubEnv('PASS_NFT_CHALLENGE_SECRET', 'unused')],
    ['the deployment being retired', () => (tables.deployments[0].state = 'OUT_OF_STEP')],
    ['the settings moving to another contract', () => void vi.stubEnv('PASS_NFT_COLLECTION', 'another-contract')],
    ['other bytes on the request', () => (mint().txXdr = 'other bytes')],
    ['other bytes on the attempt', () => (tables.attempts[0].unsignedXdr = 'other bytes')],
    ['the end of the lease', () => pass(31)],
    ['the last 5 seconds of the lease', () => pass(25)],
  ];
  it.each(arrivals)('signs and sends nothing when %s arrives while it waits for the row', async (_name, arrive) => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    addReserved('mint-1');
    const arrived = vi.fn(arrive);
    // The gate asks for the row next. Everything was still in order when it did.
    ledger.ready.mockImplementation(async () => duringNextLock(arrived));
    await advance('mint-1');
    expect(arrived).toHaveBeenCalledTimes(1);
    expect(ledger.submit).not.toHaveBeenCalled();
    // The reserved transaction stays, and with it the issuer's turn. No send was noted.
    expect(mint()).toMatchObject({ status: 'SUBMITTED', attempts: 1, txHash: 'mint-1-tx-1', lastSentAt: null });
    expect(outcomes()).toEqual(['reserved']);
  });

  it('reads the permissions last: nothing but its one update and the commit comes after them', async () => {
    addReserved('mint-1');
    ledger.ready.mockImplementation(async () => void (world.statements = []));
    let gate: string[] = [];
    ledger.submit.mockImplementation(async () => {
      gate = [...world.statements];
      return 'accepted';
    });
    await advance('mint-1');
    const permissions = ['read admissions', 'read pilots', 'read events', 'read disputes'];
    expect(gate).toEqual(['begin', 'lock mints', 'read mints', ...permissions, 'update mints', 'commit']);
  });

  /** Plans something for the gate itself: its transaction is the first one after the question to the network. */
  const atTheGate = (plan: () => void) => ledger.ready.mockImplementationOnce(async () => plan());
  /** Everything between the start of the permission reads and the send that can take time. */
  const moments: Array<[string, (happens: () => void) => void]> = [
    ['the last permission read', duringNextPermission],
    ['the update', duringNextUpdate],
    ['the commit', duringNextCommit],
  ];

  it.each(moments)('signs and sends nothing when %s takes 3 seconds, and the next pass sends as usual', async (_name, during) => {
    addReserved('mint-1');
    const before = { ...mint() };
    atTheGate(() => during(() => pass(3)));
    await advance('mint-1');
    expect(ledger.submit.mock.calls).toEqual([[before.txXdr, 'mint-1-tx-1', LIMITS]]);
    expect(await ledger.submit.mock.results[0].value).toBe('not_sent');
    expect(world.sent).toEqual([]);
    // Only the note of the gate is left behind. The versions: the lease taken, the note, the lease given back.
    const noted = { lastSentAt: expect.any(Date), version: 3, updatedAt: expect.any(Date) };
    expect(mint()).toEqual({ ...before, ...noted });
    expect(outcomes()).toEqual(['reserved']);

    // Past the usual pause between two sends, which counts from that note.
    pass(6);
    await advance('mint-1');
    expect(ledger.submit.mock.calls[1]).toEqual([before.txXdr, 'mint-1-tx-1', limitsOf(9)]);
    expect(world.sent).toEqual(['mint-1-tx-1']);
    expect(mint()).toMatchObject({ status: 'SUBMITTED', attempts: 1, txHash: 'mint-1-tx-1', lastSentAt: after(9) });
    expect(outcomes()).toEqual(['sent']);
  });

  it.each(moments)('still sends when %s takes 1 second', async (_name, during) => {
    addReserved('mint-1');
    atTheGate(() => during(() => pass(1)));
    await advance('mint-1');
    expect(Date.now()).toBe(after(1).getTime());
    expect(ledger.submit.mock.calls).toEqual([[mint().txXdr, 'mint-1-tx-1', LIMITS]]);
    expect(world.sent).toEqual(['mint-1-tx-1']);
    expect(outcomes()).toEqual(['sent']);
  });

  it('counts all of them together: 3 times 1 second is too much', async () => {
    // A name of its own, here and below: the worker counts the sends a request has missed while the process lives.
    addReserved('all-slow');
    atTheGate(() => moments.forEach(([, during]) => during(() => pass(1))));
    await advance('all-slow');
    expect(ledger.submit).toHaveBeenCalledTimes(1);
    expect(world.sent).toEqual([]);
    expect(outcomes('all-slow')).toEqual(['reserved']);
  });

  it.each(moments)('never signs over a HOLD that is committed while %s takes 3 seconds', async (_name, during) => {
    addReserved('mint-1');
    atTheGate(() =>
      during(() => {
        dispute('HOLD');
        pass(3);
      })
    );
    await advance('mint-1');
    expect(ledger.submit).toHaveBeenCalledTimes(1);
    pass(6);
    await advance('mint-1');
    // The second gate saw it.
    expect(ledger.submit).toHaveBeenCalledTimes(1);
    expect(world.sent).toEqual([]);
    expect(mint()).toMatchObject({ status: 'SUBMITTED', attempts: 1, txHash: 'mint-1-tx-1' });
    expect(outcomes()).toEqual(['reserved']);

    dispute('HONOR');
    await advance('mint-1');
    expect(world.sent).toEqual(['mint-1-tx-1']);
  });

  it("is not fooled by the server's clock being set back during a slow commit", async () => {
    addReserved('set-back');
    atTheGate(() =>
      duringNextCommit(() => {
        pass(3);
        setWallClock(-3_600);
      })
    );
    await advance('set-back');
    expect(ledger.submit.mock.calls).toEqual([[mint('set-back').txXdr, 'set-back-tx-1', LIMITS]]);
    expect(world.sent).toEqual([]);
    expect(outcomes('set-back')).toEqual(['reserved']);
  });

  it.each<[number, string[]]>([
    [0, ['mint-1-tx-1']],
    [1, []],
  ])('never reaches into the last 5 seconds of the lease: half a second before them, with a commit of %i s', async (seconds, sent) => {
    addReserved('mint-1');
    // The gate asks with 5.5 seconds of the lease left.
    atTheGate(() => {
      pass(24.5);
      duringNextCommit(() => pass(seconds));
    });
    await advance('mint-1');
    expect(mint().lastSentAt).toEqual(after(24.5));
    expect(ledger.submit.mock.calls).toEqual([[mint().txXdr, 'mint-1-tx-1', limitsOf(24.5, 0)]]);
    expect(world.sent).toEqual(sent);
  });

  describe('a send that keeps missing the 2 seconds', () => {
    /** One pass, past the pause between two sends, with a gate whose commit takes this long. */
    async function passWith(id: string, seconds: number): Promise<void> {
      pass(6);
      atTheGate(() => duringNextCommit(() => pass(seconds)));
      await advance(id);
    }

    it('writes a line from the second time in a row on: the id, the count and the milliseconds, nothing else', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      addReserved('slow');
      await passWith('slow', 3);
      expect(warn).not.toHaveBeenCalled();
      await passWith('slow', 2.5);
      const second = [{ mintId: 'slow', count: 2, ms: 2_500 }, 'save as NFT was not sent in time'];
      expect(warn.mock.calls).toEqual([second]);
      // Exactly 2 seconds is too late as well.
      await passWith('slow', 2);
      expect(warn.mock.calls).toEqual([second, [{ mintId: 'slow', count: 3, ms: 2_000 }, 'save as NFT was not sent in time']]);
      expect(world.sent).toEqual([]);
    });

    it('starts to count again after a send that was made', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      addReserved('now-and-then');
      await passWith('now-and-then', 3);
      await passWith('now-and-then', 0);
      expect(world.sent).toEqual(['now-and-then-tx-1']);
      await passWith('now-and-then', 3);
      expect(ledger.submit).toHaveBeenCalledTimes(3);
      expect(world.sent).toHaveLength(1);
      expect(warn).not.toHaveBeenCalled();
    });

    it('counts each request for itself, and no send that was not made for another reason', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      addReserved('one');
      addReserved('other');
      await passWith('one', 3);
      await passWith('other', 3);
      // The driver does not know the network any more, and no time has gone by.
      ledger.submit.mockResolvedValueOnce('not_sent');
      await passWith('one', 0);
      expect(ledger.submit).toHaveBeenCalledTimes(3);
      expect(warn).not.toHaveBeenCalled();
      // That one was no send either, so the next miss is still the second in a row.
      await passWith('one', 3);
      expect(warn.mock.calls).toEqual([[{ mintId: 'one', count: 2, ms: 3_000 }, 'save as NFT was not sent in time']]);
    });
  });

  it('is not even tried while the network does not answer', async () => {
    addReserved('mint-1');
    ledger.ready.mockRejectedValue(new LedgerUnavailable('unreachable'));
    await advance('mint-1');
    expect(ledger.submit).not.toHaveBeenCalled();
    expect(mint()).toMatchObject({ status: 'SUBMITTED', txHash: 'mint-1-tx-1', lastSentAt: null, leaseToken: null });
  });

  it.each(['not_sent', 'unknown'] as const)('records nothing about the transaction when the answer is %s', async (answer) => {
    addReserved('mint-1');
    ledger.submit.mockResolvedValue(answer);
    await advance('mint-1');
    expect(ledger.submit).toHaveBeenCalledTimes(1);
    expect(outcomes()).toEqual(['reserved']);
    expect(mint()).toMatchObject({ status: 'SUBMITTED', failure: null, txHash: 'mint-1-tx-1', lastSentAt: START });
  });

  it('a ceiling lowered after the reservation: nothing is signed, the transaction is followed, and then the request is blocked', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    addReserved('mint-1');
    ledger.submit.mockRejectedValue(new MintRefused('fee_over_ceiling'));
    await advance('mint-1');
    // The id and the code, nothing else.
    expect(warn.mock.calls).toEqual([[{ mintId: 'mint-1', failure: 'fee_over_ceiling' }, 'save as NFT was not sent']]);
    expect(mint()).toMatchObject({ status: 'SUBMITTED', failure: null, txHash: 'mint-1-tx-1', leaseToken: null });
    expect(outcomes()).toEqual(['reserved']);

    ledger.lookup.mockResolvedValue(EXPIRED);
    ledger.prepareMint.mockRejectedValue(new MintRefused('fee_over_ceiling'));
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'BLOCKED', failure: 'fee_over_ceiling', attempts: 1, ...NO_TRANSACTION });
    expect(outcomes()).toEqual(['expired_unissued']);
  });
});

describe('a decision of the organizer after the permission was read for a preparation', () => {
  type When = [when: string, plan: (decide: () => void) => void];
  const times: When[] = [
    [
      'during a slow preparation',
      (decide) =>
        ledger.prepareMint.mockImplementationOnce(async (...input) => {
          const prepared = await prepare(...input);
          pass(4);
          decide();
          return prepared;
        }),
    ],
    [
      'while the reservation waits for the row',
      (decide) =>
        ledger.prepareMint.mockImplementationOnce(async (...input) => {
          duringNextLock(decide);
          return prepare(...input);
        }),
    ],
  ];

  function nothingReserved(): void {
    expect(ledger.prepareMint).toHaveBeenCalledTimes(1);
    expect(mint()).toMatchObject({ attempts: 0, lastSentAt: null, leaseToken: null, ...NO_TRANSACTION });
    expect(outcomes()).toEqual([]);
    expect(ledger.submit).not.toHaveBeenCalled();
  }

  it.each(times)('HOLD %s: nothing is reserved, the turn stays free, and it goes on after HONOR', async (_when, plan) => {
    addRequest('mint-1');
    plan(() => dispute('HOLD'));
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'REQUESTED', failure: null });
    nothingReserved();

    // Another request of the same issuer gets the turn, and gives it back once it is saved.
    tables.admissions.push({ id: 'admission-2', eventId: 'event-1', guestId: 'guest-1', keepsake: { version: 1 } });
    addRequest('mint-2', { admissionId: 'admission-2', tokenNumber: 8n });
    await advance('mint-2');
    expect(outcomes('mint-2')).toEqual(['sent']);
    ledger.lookup.mockResolvedValue(lookedUp('success'));
    await advance('mint-2');
    expect(mint('mint-2').status).toBe('SAVED');

    dispute('HONOR');
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'SUBMITTED', attempts: 1 });
    expect(outcomes()).toEqual(['sent']);
  });

  it.each(times)('DENY %s: nothing is reserved, and the request fails as it does before a preparation', async (_when, plan) => {
    addRequest('mint-1');
    plan(() => dispute('DENY'));
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'FAILED', failure: 'admission_denied' });
    nothingReserved();
  });
});

describe('writes of a late worker', () => {
  it.each([
    ['before it asks for the row', () => pass(31)],
    ['while it waits for the row', () => duringNextLock(() => pass(31))],
  ])('are refused when its lease runs out %s, although nobody took over', async (_name, late) => {
    addReserved('mint-1');
    ledger.lookup.mockImplementationOnce(async () => {
      late();
      return lookedUp('success');
    });
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'SUBMITTED', issuedAt: null, issuedTxHash: null });
    expect(outcomes()).toEqual(['reserved']);

    // The next worker takes the expired lease and finishes.
    ledger.lookup.mockResolvedValue(lookedUp('success'));
    await advance('mint-1');
    expect(mint().status).toBe('SAVED');
  });

  it("are refused while another worker's lease is on the request, whatever its version", async () => {
    addReserved('mint-1');
    ledger.lookup.mockImplementationOnce(async () => {
      // While the write waits for the row: an answer that came so late would not even be decided on.
      duringNextLock(() => {
        pass(31);
        Object.assign(mint(), { leaseToken: 'another-worker', leaseUntil: after(60) });
      });
      return lookedUp('success');
    });
    await advance('mint-1');
    expect(mint()).toMatchObject({ issuedAt: null, leaseToken: 'another-worker', leaseUntil: after(60) });
  });

  it('reserve nothing once the deployment is no longer active', async () => {
    addRequest('mint-1');
    ledger.prepareMint.mockImplementationOnce(async (...input) => {
      tables.deployments[0].state = 'OUT_OF_STEP';
      return prepare(...input);
    });
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'REQUESTED', attempts: 0, ...NO_TRANSACTION });
    expect(outcomes()).toEqual([]);
    expect(ledger.submit).not.toHaveBeenCalled();
  });

  it('do not open a new attempt once the deployment is no longer active', async () => {
    addReserved('mint-1');
    ledger.lookup.mockResolvedValue(lookedUp('failed'));
    ledger.isIssued.mockImplementationOnce(async () => {
      tables.deployments[0].state = 'OUT_OF_STEP';
      return { issued: false, ledger: 501 };
    });
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'SUBMITTED', txHash: 'mint-1-tx-1' });
  });

  const misfits: Array<[string, () => void]> = [
    ['no open attempt', () => (tables.attempts[0].outcome = 'failed_on_ledger')],
    ['two attempts', () => tables.attempts.push({ ...tables.attempts[0], id: 'twin' })],
  ];
  const answers = ['success', 'failed'] as const;
  it.each(misfits.flatMap(([name, spoil]) => answers.map((status) => [status, name, spoil] as const)))(
    'are undone as a whole when the outcome "%s" fits %s',
    async (status, _name, spoil) => {
      addReserved('mint-1', { status: 'SUSPENDED' });
      ledger.lookup.mockImplementationOnce(async () => {
        duringNextLock(spoil);
        return lookedUp(status);
      });
      await expect(advance('mint-1')).rejects.toMatchObject({ code: 'nft_attempt_mismatch' });
      expect(mint()).toMatchObject({ status: 'SUSPENDED', issuedAt: null, txHash: 'mint-1-tx-1', leaseToken: null });
      expect(mint().txXdr).not.toBeNull();
    }
  );
});

describe('retiring a deployment whose contract is gone', () => {
  const gone = { exists: false } as const;
  beforeEach(() => {
    addRequest('mint-1');
    ledger.isIssued.mockRejectedValue(new LedgerUnavailable('no_contract'));
  });

  it('marks it, and suspends its requests', async () => {
    ledger.collection.mockResolvedValue(gone);
    await advance('mint-1');
    expect(tables.deployments[0].state).toBe('LOST');
    expect(mint()).toMatchObject({ status: 'SUSPENDED', failure: 'deployment_lost' });
    expect(tables.logs).toMatchObject([{ code: 'DEPLOYMENT_LOST' }]);
  });

  const move = () => void vi.stubEnv('PASS_NFT_COLLECTION', 'another-contract');
  const takeOver = () => void Object.assign(mint(), { leaseToken: 'another-worker' });
  it.each([
    ['its lease ran out before it asked', () => pass(31)],
    ['its lease ran out while it waited', () => duringNextLock(() => pass(31))],
    ['another worker took the request while it waited', () => duringNextLock(takeOver)],
    ['the settings moved to another contract', move],
    ['the settings moved while it waited', () => duringNextLock(move)],
  ])('marks nothing when %s', async (_name, meanwhile) => {
    ledger.collection.mockImplementation(async () => {
      meanwhile();
      return gone;
    });
    await advance('mint-1');
    expect(ledger.collection).toHaveBeenCalled();
    expect(tables.deployments[0].state).toBe('ACTIVE');
    expect(mint()).toMatchObject({ status: 'REQUESTED', failure: null });
    expect(tables.logs).toEqual([]);
  });
});

describe('what the ledger answers', () => {
  it('a rejected submission changes nothing: the request stays pending on the same transaction, which is sent again later', async () => {
    addRequest('mint-1');
    ledger.submit.mockResolvedValue('rejected');
    await advance('mint-1');
    const { txHash, txXdr } = mint();
    expect(mint()).toMatchObject({ status: 'SUBMITTED', failure: null, attempts: 1 });
    expect(outcomes()).toEqual(['rejected_at_submission']);

    pass(1);
    await advance('mint-1');
    expect(ledger.submit).toHaveBeenCalledTimes(1);
    pass(10);
    await advance('mint-1');
    expect(ledger.submit.mock.calls).toEqual([
      [txXdr, txHash, LIMITS],
      [txXdr, txHash, limitsOf(11)],
    ]);
    expect(mint()).toMatchObject({ status: 'SUBMITTED', attempts: 1, txHash });

    // It landed all the same. The refusal was never taken for an outcome.
    ledger.lookup.mockResolvedValue(lookedUp('success'));
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'SAVED', issuedTxHash: txHash });
  });

  it("records the transaction's own ledger and close time, not those of the answer", async () => {
    addReserved('mint-1');
    ledger.lookup.mockResolvedValue({ ...lookedUp('success', 500, after(10)), ledger: 412, closedAt: after(-44) });
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'SAVED', issuedLedger: 412, issuedAt: after(-44), observedLedger: 500 });
  });

  it('closes a third dead transaction and fails the request in one write', async () => {
    addReserved('mint-1', { attempts: 3 });
    ledger.lookup.mockResolvedValue(lookedUp('failed'));
    await advance('mint-1');
    expect(world.writes.map((data) => data.status).filter(Boolean)).toEqual(['FAILED']);
    expect(mint()).toMatchObject({ status: 'FAILED', failure: 'three_attempts', ...NO_TRANSACTION });
    expect(outcomes()).toEqual(['failed_on_ledger', 'failed_on_ledger', 'failed_on_ledger']);
  });

  /** An earlier transaction of the request, closed as expired. */
  function closedBefore(): void {
    addRequest('mint-1', { attempts: 1 });
    addAttempt('mint-1', 1, 'expired_unissued');
  }

  it('reads is_issued again when the contract calls the number issued, and compares the ledgers', async () => {
    closedBefore();
    ledger.prepareMint.mockRejectedValue(new MintRefused('already_issued'));
    const readings = () =>
      ledger.isIssued.mockResolvedValueOnce({ issued: false, ledger: 500 }).mockResolvedValueOnce({ issued: true, ledger: 510 });

    // The earlier transaction was looked up at a ledger before the number was seen as issued: no verdict yet.
    readings();
    ledger.lookup.mockResolvedValue(lookedUp('not_found', 505));
    await advance('mint-1');
    expect(ledger.isIssued).toHaveBeenCalledTimes(2);
    expect(mint()).toMatchObject({ status: 'REQUESTED', failure: null });

    readings();
    ledger.lookup.mockResolvedValue(lookedUp('not_found', 510));
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'BLOCKED', failure: 'issued_without_proof' });
  });

  it('takes the success of an earlier transaction only from an answer no older than the reading of the number', async () => {
    closedBefore();
    ledger.isIssued.mockResolvedValue({ issued: true, ledger: 510 });
    ledger.lookup.mockResolvedValue(lookedUp('success', 505));
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'REQUESTED', issuedAt: null });
    expect(outcomes()).toEqual(['expired_unissued']);

    ledger.lookup.mockResolvedValue(lookedUp('success', 510));
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'SAVED', issuedTxHash: 'mint-1-tx-1' });
    expect(outcomes()).toEqual(['succeeded']);
  });

  it('a fee over the ceiling reserves nothing, sends nothing and blocks the request with a code', async () => {
    addRequest('mint-1');
    ledger.prepareMint.mockRejectedValue(new MintRefused('fee_over_ceiling'));
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'BLOCKED', failure: 'fee_over_ceiling', attempts: 0, ...NO_TRANSACTION });
    expect(outcomes()).toEqual([]);
    expect(ledger.submit).not.toHaveBeenCalled();
    expect(tables.logs).toMatchObject([{ code: 'BLOCKED', detail: { failure: 'fee_over_ceiling' } }]);
  });
});

describe('the time limit of one pass', () => {
  it('is enough for the longest recovery at 4 seconds a request: a forgotten third transaction with an issued number', async () => {
    addReserved('mint-1', { attempts: 3 });
    // A lookup is two requests, one after the other, as with an RPC server.
    ledger.lookup.mockImplementation(async () => {
      await takes(4);
      await takes(4);
      return FORGOTTEN;
    });
    ledger.isIssued.mockImplementation(async () => {
      await takes(4);
      return { issued: true, ledger: 500 };
    });
    await advance('mint-1', Infinity);
    // 8 seconds for the lookup, 4 for the number, 8 for all three transactions side by side: well within 30.
    expect(Date.now()).toBe(after(20).getTime());
    expect(ledger.lookup.mock.calls).toEqual([['mint-1-tx-3'], ['mint-1-tx-1'], ['mint-1-tx-2'], ['mint-1-tx-3']]);
    expect(mint()).toMatchObject({ status: 'BLOCKED', failure: 'issued_history_gone', leaseToken: null, ...NO_TRANSACTION });
    expect(outcomes()).toEqual(['failed_on_ledger', 'failed_on_ledger', 'expired_unseen']);
  });

  it('ends without a decision at 9 seconds a read, still under its own lease, with nothing written and the turn kept', async () => {
    addReserved('old', { attempts: 3, admissionId: 'admission-0' });
    const before = { ...mint('old') };
    ledger.lookup.mockImplementation(async () => {
      await takes(9);
      return FORGOTTEN;
    });
    ledger.isIssued.mockImplementation(async () => {
      await takes(9);
      return { issued: true, ledger: 500 };
    });
    await advance('old', Infinity);
    // After 18 seconds the earlier transactions could not be looked up in time any more, so nobody began to.
    expect(Date.now()).toBe(after(18).getTime());
    expect(ledger.lookup).toHaveBeenCalledTimes(1);
    // Two writes: the lease taken, and the same lease given back by the worker that still held it.
    expect(world.writes).toHaveLength(2);
    expect(mint('old')).toEqual({ ...before, version: 2, updatedAt: after(18) });
    expect(outcomes('old')).toEqual(['failed_on_ledger', 'failed_on_ledger', 'reserved']);
    ledger.isIssued.mockResolvedValue({ issued: false, ledger: 501 });
    expect(await isFree()).toBe(false);

    // The next pass begins again. With faster answers it gets to the end.
    ledger.lookup.mockResolvedValue(FORGOTTEN);
    ledger.isIssued.mockResolvedValue({ issued: true, ledger: 500 });
    await advance('old', Infinity);
    expect(mint('old')).toMatchObject({ status: 'BLOCKED', failure: 'issued_history_gone', ...NO_TRANSACTION });
  });

  it('decides nothing from an answer that came inside the last 5 seconds of the lease', async () => {
    addReserved('old', { status: 'SUSPENDED', failure: 'as-it-was' });
    const before = { ...mint('old') };
    ledger.lookup.mockImplementationOnce(async () => {
      await takes(26);
      return EXPIRED;
    });
    await advance('old', Infinity);
    expect(mint('old')).toEqual({ ...before, version: 2, updatedAt: after(26) });
    expect(outcomes('old')).toEqual(['reserved']);

    ledger.lookup.mockResolvedValue(EXPIRED);
    await advance('old', Infinity);
    expect(outcomes('old')).toEqual(['expired']);
  });

  it('takes each answer for its own transaction, in whatever order they arrive', async () => {
    addReserved('mint-1', { attempts: 3 });
    tables.attempts[0].outcome = 'expired_unseen';
    ledger.isIssued.mockResolvedValue({ issued: true, ledger: 500 });
    ledger.lookup.mockImplementation(async (txHash) => {
      const landed = txHash === 'mint-1-tx-1';
      await takes(landed ? 3 : 1);
      return landed ? lookedUp('success') : FORGOTTEN;
    });
    await advance('mint-1', Infinity);
    expect(mint()).toMatchObject({ status: 'SAVED', issuedTxHash: 'mint-1-tx-1' });
    expect(outcomes()).toEqual(['succeeded', 'failed_on_ledger', 'expired_unseen']);
  });

  it('decides nothing from some of the answers: one that cannot be read leaves everything as it is', async () => {
    addReserved('mint-1', { attempts: 3 });
    tables.attempts[0].outcome = 'expired_unseen';
    ledger.isIssued.mockResolvedValue({ issued: true, ledger: 500 });
    ledger.lookup.mockImplementation(async (txHash) => {
      if (txHash === 'mint-1-tx-2') throw new LedgerUnavailable('unreachable');
      return txHash === 'mint-1-tx-1' ? lookedUp('success') : FORGOTTEN;
    });
    await advance('mint-1', Infinity);
    expect(ledger.lookup).toHaveBeenCalledTimes(4);
    expect(mint()).toMatchObject({ status: 'SUBMITTED', issuedAt: null, failure: null, txHash: 'mint-1-tx-3', leaseToken: null });
    expect(outcomes()).toEqual(['expired_unseen', 'failed_on_ledger', 'reserved']);
  });

  it('decides on what was read, also when the caller had stopped waiting by then', async () => {
    addReserved('mint-1', { issuedTxHash: 'mint-1-tx-1', issuedLedger: 400, issuedAt: after(-100) });
    ledger.ownerOf.mockImplementationOnce(async () => {
      pass(6);
      return { owner: String(mint().destination), ledger: 500 };
    });
    await advance('mint-1', 5_000);
    expect(mint().status).toBe('SAVED');
  });

  it('covers the whole preparation, and slow readings cannot keep a request from being reserved for ever', async () => {
    addRequest('mint-1');
    const issued = await ledger.isIssued(7);
    const collection = await ledger.collection();
    // Every reading as slow as it may be. The very first one also has to find out whether the network is there.
    let known = false;
    ledger.isIssued.mockImplementation(async () => {
      pass(known ? 5 : 10);
      known = true;
      return issued;
    });
    ledger.collection.mockImplementation(async () => {
      pass(9);
      return collection;
    });
    ledger.prepareMint.mockImplementation(async (...input) => {
      pass(5);
      return prepare(...input);
    });

    await advance('mint-1', Infinity);
    expect(ledger.prepareMint).not.toHaveBeenCalled();
    expect(mint()).toMatchObject({ status: 'REQUESTED', attempts: 0, leaseToken: null });

    await advance('mint-1', Infinity);
    expect(mint()).toMatchObject({ status: 'SUBMITTED', attempts: 1 });
    expect(ledger.submit).toHaveBeenCalledTimes(1);
  });
});

describe('a transaction that can never land any more', () => {
  const issued = { issued: true, ledger: 500 };
  /** The first mint of a young ledger: prepared on the very oldest one. */
  const JUST_SEEN = lookedUp('not_found', 500, after(61), VALID_FROM);

  it.each([
    ['the node remembers its whole time', EXPIRED, 'expired', 'issued_without_proof'],
    ['the memory of the node begins exactly when it could first land', JUST_SEEN, 'expired', 'issued_without_proof'],
    ['the memory of the node begins later', FORGOTTEN, 'expired_unseen', 'issued_history_gone'],
  ] as const)('with the number issued, when %s: blocked for a person, never saved', async (_name, answer, outcome, failure) => {
    addReserved('mint-1');
    ledger.isIssued.mockResolvedValue(issued);
    ledger.lookup.mockResolvedValue(answer);
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'BLOCKED', failure, issuedAt: null, savedAt: null, ...NO_TRANSACTION });
    expect(outcomes()).toEqual([outcome]);
    expect(ledger.submit).not.toHaveBeenCalled();
  });

  it('with the number not issued is replaced, also when the node has forgotten its time', async () => {
    addReserved('mint-1');
    ledger.lookup.mockResolvedValue(FORGOTTEN);
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'SUBMITTED', attempts: 2 });
    expect(mint().txHash).not.toBe('mint-1-tx-1');
    expect(outcomes()).toEqual(['expired_unissued', 'sent']);
  });

  // The next three have names of their own: the worker remembers a dead transaction by its hash while the process lives.
  /** One pass that finds the transaction dead at ledger `dead`, and then its number not issued at ledger `read`. */
  async function passAt(id: string, dead: number, read: number): Promise<void> {
    ledger.lookup.mockResolvedValue(lookedUp('not_found', dead, after(61)));
    ledger.isIssued.mockResolvedValue({ issued: false, ledger: read });
    await advance(id);
  }

  it('is replaced only after a reading from a later ledger than the answer that proved it dead', async () => {
    addReserved('patient');
    const kept = () => {
      expect(mint('patient')).toMatchObject({ status: 'SUBMITTED', attempts: 1, txHash: 'patient-tx-1', leaseToken: null });
      expect(outcomes('patient')).toEqual(['reserved']);
      expect(ledger.prepareMint).not.toHaveBeenCalled();
      expect(ledger.submit).not.toHaveBeenCalled();
    };
    // Both answers from one ledger, however often that is asked.
    for (let time = 0; time < 3; time++) await passAt('patient', 500, 500);
    kept();
    // Later than the first proof, but older than what this pass has seen itself.
    await passAt('patient', 510, 505);
    kept();
    // Both from one ledger again, and that one is later than the first proof.
    await passAt('patient', 510, 510);
    expect(mint('patient')).toMatchObject({ status: 'SUBMITTED', attempts: 2 });
    expect(outcomes('patient')).toEqual(['expired_unissued', 'sent']);
  });

  it('is replaced in the same pass when the reading is one ledger later', async () => {
    addReserved('quick');
    await passAt('quick', 500, 501);
    expect(outcomes('quick')).toEqual(['expired_unissued', 'sent']);
  });

  it('ends the request after three attempts by the same rule', async () => {
    addReserved('third', { attempts: 3 });
    await passAt('third', 500, 500);
    expect(mint('third')).toMatchObject({ status: 'SUBMITTED', txHash: 'third-tx-3' });
    await passAt('third', 501, 501);
    expect(mint('third')).toMatchObject({ status: 'FAILED', failure: 'three_attempts', ...NO_TRANSACTION });
    expect(outcomes('third')).toEqual(['failed_on_ledger', 'failed_on_ledger', 'expired_unissued']);
  });
});

describe('one transaction for a request, ever: PASS_NFT_MAX_ATTEMPTS=1', () => {
  beforeEach(() => {
    vi.stubEnv('PASS_NFT_MAX_ATTEMPTS', '1');
  });

  const ENDED = { status: 'FAILED', failure: 'one_attempt', attempts: 1, leaseToken: null, ...NO_TRANSACTION };
  const deaths = [
    ['failed on the ledger', lookedUp('failed'), 'failed_on_ledger'],
    ['expired without issuing its number', EXPIRED, 'expired_unissued'],
    ['expired without issuing it, and the node has forgotten its time', FORGOTTEN, 'expired_unissued'],
  ] as const;

  it.each(deaths)('ends the request in the write that closes it when it %s, and prepares no other', async (_name, answer, outcome) => {
    addReserved('mint-1');
    ledger.lookup.mockResolvedValue(answer);
    await advance('mint-1');
    expect(mint()).toMatchObject(ENDED);
    expect(outcomes()).toEqual([outcome]);
    // Never open again in between: one status was written, in the transaction that closed the attempt.
    expect(world.writes.map((data) => data.status).filter(Boolean)).toEqual(['FAILED']);
    const last = world.statements.slice(world.statements.lastIndexOf('begin'));
    expect(last).toEqual(['begin', 'lock mints', 'read mints', 'update attempts', 'add logs', 'update mints', 'read mints', 'commit']);
    expect(tables.logs).toMatchObject([{ code: 'FAILED', detail: { failure: 'one_attempt' } }]);

    // It is over, whoever looks at it again.
    pass(60);
    await advance('mint-1');
    expect(mint()).toMatchObject(ENDED);
    expect(tables.attempts).toHaveLength(1);
    expect(ledger.prepareMint).not.toHaveBeenCalled();
    expect(ledger.submit).not.toHaveBeenCalled();
  });

  it('only follows the transaction while it is open: looks it up, and sends the same bytes again', async () => {
    addRequest('mint-1');
    await advance('mint-1');
    const { txXdr, txHash } = mint();
    pass(1);
    await advance('mint-1');
    expect(ledger.submit).toHaveBeenCalledTimes(1);
    for (let time = 0; time < 2; time++) {
      pass(10);
      await advance('mint-1');
    }
    expect(ledger.lookup.mock.calls).toEqual([[txHash], [txHash], [txHash]]);
    expect(ledger.submit.mock.calls).toEqual([
      [txXdr, txHash, LIMITS],
      [txXdr, txHash, limitsOf(11)],
      [txXdr, txHash, limitsOf(21)],
    ]);
    expect(ledger.prepareMint).toHaveBeenCalledTimes(1);
    expect(mint()).toMatchObject({ status: 'SUBMITTED', attempts: 1, txHash, txXdr });
    expect(outcomes()).toEqual(['sent']);
  });

  it('holds in reconcile mode as well', async () => {
    vi.stubEnv('PASS_NFT', '0');
    vi.stubEnv('PASS_NFT_RECONCILE', '1');
    addReserved('mint-1');
    ledger.lookup.mockResolvedValue(lookedUp('failed'));
    await advance('mint-1');
    expect(mint()).toMatchObject(ENDED);
    expect(outcomes()).toEqual(['failed_on_ledger']);
  });

  it('ends a request whose transaction was closed while the bound was higher', async () => {
    addRequest('mint-1', { attempts: 1 });
    addAttempt('mint-1', 1, 'expired_unissued');
    await advance('mint-1');
    expect(mint()).toMatchObject(ENDED);
    expect(outcomes()).toEqual(['expired_unissued']);
    expect(ledger.prepareMint).not.toHaveBeenCalled();
    expect(ledger.submit).not.toHaveBeenCalled();
  });

  it('counts what was reserved: a preparation dropped before that is neither stored nor sent, and the next one is the only one', async () => {
    addRequest('mint-1');
    ledger.prepareMint.mockImplementationOnce(async (...input) => {
      const prepared = await prepare(...input);
      dispute('HOLD');
      return prepared;
    });
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'REQUESTED', attempts: 0, ...NO_TRANSACTION });
    expect(outcomes()).toEqual([]);

    dispute('HONOR');
    await advance('mint-1');
    expect(ledger.prepareMint).toHaveBeenCalledTimes(2);
    const { txHash, unsignedXdr } = await ledger.prepareMint.mock.results[1].value;
    expect(tables.attempts).toMatchObject([{ mintId: 'mint-1', number: 1, txHash, unsignedXdr }]);
    expect(ledger.submit.mock.calls).toEqual([[unsignedXdr, txHash, LIMITS]]);
  });
});

describe('an attempt whose record is not whole', () => {
  const says =
    (change: Row) =>
    ({ unsignedXdr }: Row): Row => ({ unsignedXdr: rewritten(unsignedXdr, change) });
  type Damage = [what: string, change: (attempt: Row) => Row];
  const damages: Damage[] = [
    ['the stored hash of another transaction', () => ({ txHash: 'landed-long-ago' })],
    ['bytes that cannot be described', () => ({ unsignedXdr: 'unreadable' })],
    ['bytes for another wallet', says({ to: ISSUER })],
    ['bytes for another number', says({ tokenNumber: 8 })],
    ['bytes for another contract', says({ collection: 'another-contract' })],
    ['bytes of another issuer', says({ source: GUEST })],
    ['another stored latest valid time than its bytes', () => ({ txMaxTime: after(59) })],
    ['bytes without a latest valid time', says({ maxTime: null })],
    ['bytes that are valid at no time', says({ minTime: VALID_UNTIL })],
  ];

  /** A request with such an attempt. Its own copies say the same as the attempt, so only the attempt can show it. */
  function addDamaged(change: Damage[1], fields: Row = {}): Row {
    addReserved('old', { admissionId: 'admission-0', ...fields });
    const [attempt] = tables.attempts;
    Object.assign(attempt, change(attempt));
    const copies = { txXdr: attempt.unsignedXdr, txHash: attempt.txHash, txMaxTime: attempt.txMaxTime };
    Object.assign(mint('old'), copies);
    return copies;
  }

  /** Whatever the ledger would say about the stored hash, and however far its clock moves. */
  const ANSWERS = [lookedUp('success'), lookedUp('failed'), EXPIRED, lookedUp('not_found', 900_000, after(8_640_000))];

  async function establishesNothing(copies: Row, expected: Row): Promise<void> {
    for (const answer of ANSWERS) {
      ledger.lookup.mockResolvedValue(answer);
      await advance('old');
      const untouched = { ...copies, issuedAt: null, issuedTxHash: null, savedAt: null, leaseToken: null };
      expect(mint('old')).toMatchObject({ failure: 'attempt_record_mismatch', ...untouched, ...expected });
    }
    expect(ledger.lookup).not.toHaveBeenCalled();
    expect(ledger.submit).not.toHaveBeenCalled();
    expect(outcomes('old')).toEqual(['reserved']);
    expect(await isFree()).toBe(false);
  }

  it.each(damages)('blocks an open request and keeps the turn: %s', async (_what, change) => {
    const copies = addDamaged(change);
    await establishesNothing(copies, { status: 'BLOCKED' });
    expect(tables.logs).toMatchObject([{ code: 'BLOCKED', detail: { failure: 'attempt_record_mismatch' } }]);
  });

  const over = ['SUSPENDED', 'BLOCKED', 'FAILED'].flatMap((status) => damages.map((damage): [string, ...Damage] => [status, ...damage]));
  it.each(over)('leaves a request %s, with the code for a person, and keeps the turn: %s', async (status, _what, change) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const copies = addDamaged(change, { status, failure: 'as-it-was' });
    await establishesNothing(copies, { status });
    // Said once, with the id and the code only.
    expect(warn.mock.calls).toEqual([[{ mintId: 'old', failure: 'attempt_record_mismatch' }, 'save as NFT needs a person']]);
  });

  it.each([true, false])('counts for closed ones too: no success and no replacement rests on one (issued: %s)', async (issued) => {
    addRequest('mint-1', { attempts: 1 });
    addAttempt('mint-1', 1, 'expired_unissued').txHash = 'landed-long-ago';
    ledger.isIssued.mockResolvedValue({ issued, ledger: 501 });
    ledger.lookup.mockResolvedValue(lookedUp('success', 510));
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'BLOCKED', failure: 'attempt_record_mismatch', issuedAt: null, attempts: 1 });
    expect(outcomes()).toEqual(['expired_unissued']);
    expect(ledger.lookup).not.toHaveBeenCalled();
    expect(ledger.prepareMint).not.toHaveBeenCalled();
  });
});

describe("the issuer's turn", () => {
  /** A request of an earlier contract of the same issuer that is over, while its transaction may still land. */
  function oldRequest(status: string): void {
    addDeployment('deployment-0', { collection: 'an-earlier-contract', state: 'OUT_OF_STEP' });
    addReserved('old', { status, deploymentId: 'deployment-0', admissionId: 'admission-0', failure: 'as-it-was' });
  }

  type End = [how: string, answer: TxLookup, outcome: string, fields: Row];
  const ends: End[] = [
    ['failed on the ledger', lookedUp('failed'), 'failed_on_ledger', NO_TRANSACTION],
    ['can never land any more', EXPIRED, 'expired', NO_TRANSACTION],
    ['can never land any more, though the node has forgotten its time', FORGOTTEN, 'expired_unseen', NO_TRANSACTION],
    ['landed', lookedUp('success'), 'succeeded', { issuedTxHash: 'old-tx-1', issuedLedger: 400, issuedAt: after(-100) }],
  ];
  const cases = ['SUSPENDED', 'BLOCKED', 'FAILED'].flatMap((status) => ends.map((end): [string, ...End] => [status, ...end]));

  it.each(cases)('is kept by a %s request until its transaction %s', async (status, _how, answer, outcome, fields) => {
    oldRequest(status);

    // The ledger does not know it yet and has not closed a ledger after its latest valid time.
    ledger.lookup.mockResolvedValue(lookedUp('not_found', 500, VALID_UNTIL));
    await advance('old');
    expect(await isFree()).toBe(false);
    expect(mint('old')).toMatchObject({ status, txHash: 'old-tx-1', issuedAt: null });
    expect(mint()).toMatchObject({ status: 'REQUESTED', attempts: 0, ...NO_TRANSACTION });
    expect(ledger.submit).not.toHaveBeenCalled();

    ledger.lookup.mockResolvedValue(answer);
    await advance('old');
    expect(mint('old')).toMatchObject({ status, failure: 'as-it-was', leaseToken: null, ...fields });
    expect(outcomes('old')).toEqual([outcome]);
    expect(ledger.submit).not.toHaveBeenCalled();

    expect(await isFree()).toBe(true);
    expect(ledger.submit.mock.calls).toEqual([[mint().txXdr, mint().txHash, LIMITS]]);
  });

  const copies: Array<[string, Row]> = [
    ['a shortened latest valid time', { txMaxTime: after(1) }],
    ['no latest valid time', { txMaxTime: null }],
    ['other bytes', { txXdr: 'other bytes' }],
    ['the hash of another transaction', { txHash: 'never-reserved' }],
    ['nothing of its transaction left', NO_TRANSACTION],
  ];
  it.each(copies)('is kept by a request with %s, until the attempt itself says that it cannot land', async (_name, change) => {
    addReserved('old', { admissionId: 'admission-0', ...change });
    // Long after the shortened time, and before the one in the attempt's own bytes.
    ledger.lookup.mockResolvedValue(lookedUp('not_found', 500, after(30)));
    await advance('old');
    expect(mint('old')).toMatchObject({ status: 'BLOCKED', failure: 'stored_tx_mismatch', ...change });
    await advance('old');
    expect(ledger.lookup.mock.calls).toEqual([['old-tx-1']]);
    expect(outcomes('old')).toEqual(['reserved']);
    expect(await isFree()).toBe(false);
    expect(ledger.submit).not.toHaveBeenCalled();

    ledger.lookup.mockResolvedValue(EXPIRED);
    await advance('old');
    expect(mint('old')).toMatchObject({ status: 'BLOCKED', failure: 'stored_tx_mismatch', ...NO_TRANSACTION });
    expect(outcomes('old')).toEqual(['expired']);
    expect(await isFree()).toBe(true);
  });

  it('is given back by a success the attempt leads to, also when the request has lost every copy', async () => {
    addReserved('old', { admissionId: 'admission-0', status: 'BLOCKED', ...NO_TRANSACTION });
    ledger.lookup.mockResolvedValue(lookedUp('success'));
    await advance('old');
    expect(mint('old')).toMatchObject({ status: 'BLOCKED', issuedTxHash: 'old-tx-1', issuedLedger: 400 });
    expect(outcomes('old')).toEqual(['succeeded']);
    expect(await isFree()).toBe(true);
  });

  it.each([
    ['out of step', () => nftDb().$transaction((tx) => markOutOfStep('deployment-1', tx)), 'out_of_step'],
    ['lost', () => markLost('deployment-1'), 'deployment_lost'],
  ] as const)('is not given back when the deployment is marked %s', async (_name, mark, failure) => {
    addReserved('mint-1');
    expect(await mark()).toBe(true);
    expect(mint()).toMatchObject({ status: 'SUSPENDED', failure, txHash: 'mint-1-tx-1', txMaxTime: VALID_UNTIL });
    expect(mint().txXdr).not.toBeNull();

    ledger.lookup.mockResolvedValue(EXPIRED);
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'SUSPENDED', failure, ...NO_TRANSACTION });
    expect(outcomes()).toEqual(['expired']);
  });

  it('is not given back when the stored bytes turn out to be another mint', async () => {
    addReserved('mint-1', { destination: 'ANOTHER-WALLET' });
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'BLOCKED', failure: 'attempt_record_mismatch', txHash: 'mint-1-tx-1' });
    expect(ledger.submit).not.toHaveBeenCalled();
  });
});

describe('an open request of a contract the settings no longer name', () => {
  const SUSPENDED = { status: 'SUSPENDED', failure: 'deployment_not_configured', leaseToken: null };
  beforeEach(() => addDeployment('deployment-0', { collection: 'an-earlier-contract' }));

  function onlyRead(): void {
    expect(ledger.isIssued).not.toHaveBeenCalled();
    expect(ledger.prepareMint).not.toHaveBeenCalled();
    expect(ledger.submit).not.toHaveBeenCalled();
    // The driver is made for that contract and its issuer, and gets no key.
    expect(world.drivers.length).toBeGreaterThan(0);
    for (const config of world.drivers) {
      expect(config).toMatchObject({ canSign: false, collection: 'an-earlier-contract', issuer: ISSUER });
      expect([config.issuerSecret, config.challengeSecret]).toEqual([undefined, undefined]);
    }
  }

  const ends: Array<[string, TxLookup, string, Row]> = [
    ['failed', lookedUp('failed'), 'failed_on_ledger', NO_TRANSACTION],
    ['can never land any more', EXPIRED, 'expired', NO_TRANSACTION],
    ['can never land any more, though the node has forgotten its time', FORGOTTEN, 'expired_unseen', NO_TRANSACTION],
    ['landed', lookedUp('success'), 'succeeded', { issuedTxHash: 'old-tx-1', issuedLedger: 400 }],
  ];
  it.each(ends)('is suspended once its transaction %s, by reading only', async (_how, answer, outcome, fields) => {
    addReserved('old', { deploymentId: 'deployment-0' });
    ledger.lookup.mockResolvedValue(lookedUp('not_found', 500, VALID_UNTIL));
    await advance('old');
    expect(mint('old')).toMatchObject({ status: 'SUBMITTED', failure: null, txHash: 'old-tx-1' });

    ledger.lookup.mockResolvedValue(answer);
    await advance('old');
    expect(mint('old')).toMatchObject({ ...SUSPENDED, ...fields });
    expect(outcomes('old')).toEqual([outcome]);
    onlyRead();
  });

  it('is suspended at once when nothing was reserved', async () => {
    addRequest('old', { deploymentId: 'deployment-0' });
    await advance('old');
    expect(mint('old')).toMatchObject(SUSPENDED);
    expect(ledger.lookup).not.toHaveBeenCalled();
    onlyRead();
  });

  async function isLeftAlone(id: string): Promise<void> {
    ledger.lookup.mockResolvedValue(EXPIRED);
    await advance(id);
    expect(mint(id)).toMatchObject({ status: 'SUBMITTED', failure: null, txHash: `${id}-tx-1` });
    expect(ledger.lookup).not.toHaveBeenCalled();
    expect(ledger.submit).not.toHaveBeenCalled();
  }

  // The kind of a saved deployment counts only when it is exactly one of the three words.
  it.each<[string, Row]>([
    ['another network', { networkPassphrase: 'Another network' }],
    ['another kind of ledger', { ledger: 'local' }],
    ['a kind in other letters', { ledger: 'Simulated' }],
    ['a kind with a blank after it', { ledger: 'simulated ' }],
    ['a list that holds the kind', { ledger: ['simulated'] }],
  ])('is left alone on %s', async (_name, elsewhere) => {
    addDeployment('deployment-9', elsewhere);
    addReserved('elsewhere', { deploymentId: 'deployment-9' });
    await isLeftAlone('elsewhere');
  });

  it('is left alone when only its base URI in the settings differs', async () => {
    addReserved('mint-1');
    vi.stubEnv('PASS_NFT_BASE_URI', 'https://novapass.invalid/a-mistake/');
    await isLeftAlone('mint-1');
  });
});

describe('reconcile mode: the feature off, PASS_NFT_RECONCILE=1', () => {
  beforeEach(() => {
    vi.stubEnv('PASS_NFT', '0');
    vi.stubEnv('PASS_NFT_RECONCILE', '1');
  });

  it('records what became of a transaction sent before', async () => {
    addReserved('mint-1');
    ledger.lookup.mockResolvedValue(lookedUp('success'));
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'SAVED', issuedTxHash: 'mint-1-tx-1', issuedLedger: 400 });
  });

  it('sends nothing, although the transaction could still land', async () => {
    addReserved('mint-1');
    await advance('mint-1');
    expect(ledger.lookup).toHaveBeenCalledTimes(1);
    expect(ledger.submit).not.toHaveBeenCalled();
    expect(mint()).toMatchObject({ status: 'SUBMITTED', lastSentAt: null, txHash: 'mint-1-tx-1' });
  });

  it('closes a dead transaction and prepares no new one', async () => {
    addReserved('mint-1');
    ledger.lookup.mockResolvedValue(lookedUp('failed'));
    await advance('mint-1');
    expect(mint()).toMatchObject({ status: 'REQUESTED', attempts: 1, ...NO_TRANSACTION });
    expect(ledger.prepareMint).not.toHaveBeenCalled();
    expect(ledger.submit).not.toHaveBeenCalled();
  });

  it('reads nothing at all without that setting', async () => {
    vi.stubEnv('PASS_NFT_RECONCILE', '0');
    addReserved('mint-1');
    await advance('mint-1');
    expect(ledger.lookup).not.toHaveBeenCalled();
    expect(mint().version).toBe(0);
  });
});
