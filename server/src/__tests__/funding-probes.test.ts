import { createHash, randomBytes } from 'node:crypto';
import { Keypair, Memo, Transaction } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { amount, app, caller, clock, db, deadline, fixture, network, owner, payment } from './helpers/funding-sim.js';
import { sendEmail } from '../lib/email.js';
import { expireStalePasses } from '../lib/pass-expiry.js';
import { renderClaimReminderEmail, renderGiftEmail } from '../lib/studio-emails.js';
import { runClaimPassReminders } from '../jobs/claimpass-reminders.js';

const probe = it.runIf(process.env.RUN_BACKEND_PROBES === '1');

describe('interrupted deposits', () => {
  probe('D1 pre-payment funding check should not offer the full amount again after a visible payment', async () => {
    const f = fixture();
    f.pay(); // tab A closes without posting the hash
    expect(f.deposits.length).toBe(0);
    const view = await f.funding(); // tab B has no local state
    expect(view.deposit?.amountDueAtomic === '0' || view.needsDepositReview === true).toBe(true);
  });

  it('finds both independent payments, deduplicates a replay and reserves only excess while the gift is live', async () => {
    const f = fixture();
    const first = f.pay();
    const second = f.pay();
    const posted = await f.post('deposits', { txHash: second }).expect(200);
    expect([posted.body.alreadyRecorded, posted.body.funding.fundedAtomic]).toEqual([false, '50000000']);
    f.project.status = 'ACTIVE';
    f.state.pass = 'ISSUED';
    const scan = await f.post('deposits/scan').expect(200);
    expect(scan.body).toMatchObject({ found: 2, recorded: 1, refused: 0, complete: true });
    expect(scan.body.funding).toMatchObject({ fundedAtomic: '100000000', reservedAtomic: '50000000', excessAtomic: '50000000' });
    expect((await f.post('deposits', { txHash: first.toUpperCase() })).body.alreadyRecorded).toBe(true);
    expect(f.deposits.length).toBe(2);
    expect((await f.post('deposits/scan')).status).toBe(429);
    const queued = await f.post('refund').expect(200);
    expect([queued.body.refundAtomic, queued.body.payout.status]).toEqual(['50000000', 'queued']);
    expect(queued.body.funding).toMatchObject({ reservedAtomic: '50000000', refundedAtomic: '50000000', excessAtomic: '0' });
    expect((await f.post('refund')).body.error).toBe('nothing_to_refund');
    expect(f.jobs.length).toBe(1);
    expect(f.jobs[0].payload.recipient === owner).toBe(true);
    // The same click later can cover newly released money.
    clock.mockReturnValue(new Date(deadline.getTime() + 1));
    expect((await f.post('refund')).body.refundAtomic).toBe('50000000');
    expect(f.jobs.length).toBe(2);
    expect(f.event.refundedAtomic).toBe(f.event.fundedAtomic);
  });

  it('returns all ten before a gift is sent, including the intended five', async () => {
    const f = fixture();
    f.pay();
    f.pay();
    await f.post('deposits/scan').expect(200);
    const refund = await f.post('refund').expect(200);
    expect(refund.body.refundAtomic).toBe('100000000');
    expect(refund.body.funding.shortfallAtomic).toBe('50000000');
  });

  it('flags a full recent page as incomplete and still accepts an older hash', async () => {
    const f = fixture();
    const hash = f.pay();
    const noise = payment(500, 'other');
    f.history.unshift(...Array.from({ length: 200 }, () => noise));
    const scan = await f.post('deposits/scan').expect(200);
    expect(scan.body).toMatchObject({ found: 0, recorded: 0, complete: false });
    expect((await f.post('deposits', { txHash: hash })).body.funding.fundedAtomic).toBe('50000000');
  });

  it('refuses wrong sender, wrong field, malformed hash and a lookup that has not settled', async () => {
    const f = fixture();
    const wrong = payment(300, f.event.depositMemo, Keypair.random().publicKey());
    f.history.push(wrong);
    for (const body of [{ hash: wrong.hash }, { txHash: 'typo' }]) await f.post('deposits', body).expect(400);
    await f.post('deposits', { txHash: randomBytes(32).toString('hex') }).expect(404);
    await f.post('deposits', { txHash: wrong.hash }).expect(422);
    const scan = await f.post('deposits/scan').expect(200);
    expect(scan.body).toMatchObject({ found: 1, refused: 1, recorded: 0 });
    expect(f.event.fundedAtomic).toBe(0n);
  });

  it('blocks deletion after a visible payment, an incomplete read or a rate limit', async () => {
    for (const reason of ['funded', 'deposits_unverified', 'horizon_unavailable']) {
      const f = fixture();
      if (reason === 'funded') f.pay();
      if (reason === 'deposits_unverified') f.history.push(...Array(200).fill(payment(700, 'other')));
      if (reason === 'horizon_unavailable') f.state.historyStatus = 429;
      const res = await f.remove();
      expect(res.body.reason ?? res.body.error).toBe(reason);
      expect(f.state.deleted).toBe(false);
    }
  });

  it.each(['missing', 'malformed'])('D2 keeps a paid draft when history is %s', async (fault) => {
    const f = fixture();
    f.pay();
    if (fault === 'missing') f.state.historyStatus = 404;
    else f.state.malformed = true;
    const result = await f.remove();
    expect([result.status, f.state.deleted]).toEqual([502, false]);
    expect(result.body).toEqual({ error: 'horizon_unavailable', message: expect.stringContaining('not deleted') });
    expect(f.deposits).toHaveLength(0);
    await f.post('deposits/scan').expect(429); // The retry shares the delete check's cooldown.
    f.state.historyStatus = 200;
    f.state.malformed = false;
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16_000);
    try {
      const retry = await f.remove().expect(409);
      expect([retry.body.reason, f.state.deleted, f.deposits.length]).toEqual(['funded', false, 1]);
    } finally {
      later.mockRestore();
    }
  });

  it.each(['object', 'null entry', 'date', 'success', 'memo', 'memo type', 'unreadable envelope'])(
    'D2 an incomplete history field (%s) never hides a payment during deletion', async (fault) => {
      const f = fixture();
      f.pay();
      const [paid] = f.history;
      const records = {
        object: {}, 'null entry': [null], date: [{ ...paid, created_at: 'unknown' }],
        success: [{ ...paid, successful: undefined }], memo: [{ ...paid, memo: undefined }],
        'memo type': [{ ...paid, memo_type: null }],
        'unreadable envelope': [{ ...paid, memo_type: undefined, envelope_xdr: undefined }],
      }[fault];
      f.fetcher.mockResolvedValueOnce(Response.json({ _embedded: { records } }));
      const result = await f.remove();
      if (fault === 'memo') {
        expect([result.status, result.body.reason, f.state.deleted, f.deposits.length, f.event.fundedAtomic])
          .toEqual([409, 'funded', false, 1, amount]);
      } else {
        expect([result.status, result.body.error, f.state.deleted, f.deposits.length, f.event.fundedAtomic])
          .toEqual([502, 'horizon_unavailable', false, 0, 0n]);
      }
    },
  );

  it('D2 still verifies a readable envelope when the memo fields are omitted', async () => {
    const f = fixture();
    f.pay();
    const paid = { ...f.history[0], memo: undefined, memo_type: undefined };
    f.fetcher.mockResolvedValueOnce(Response.json({ _embedded: { records: [paid] } }));
    const result = await f.remove();
    expect([result.status, result.body.reason, f.state.deleted, f.deposits.length]).toEqual([409, 'funded', false, 1]);
  });

  it('D2 permits an empty memo search with legitimate non-text memos', async () => {
    const f = fixture();
    const records = [Memo.none(), Memo.id('42'), Memo.hash('11'.repeat(32)), Memo.return('22'.repeat(32))]
      .map((memo, i) => payment(999 + i, memo)).reverse();
    expect(records.map(r => new Transaction(r.envelope_xdr, network).memo.type))
      .toEqual(['return', 'hash', 'id', 'none']);
    f.fetcher.mockResolvedValueOnce(Response.json({ _embedded: { records } }));
    await f.remove().expect(200);
    expect(f.state.deleted).toBe(true);
  });

  it('D2 deletes a clean draft only after a valid empty page', async () => {
    const f = fixture();
    await f.remove().expect(200);
    expect(f.state.deleted).toBe(true);
    expect(f.fetcher).toHaveBeenCalledOnce();
  });

  probe('D3 preserves a way to attribute a payment that lands just after the delete scan', async () => {
    const f = fixture();
    const read = f.fetcher.getMockImplementation()!;
    f.fetcher.mockImplementationOnce(async (url) => {
      const snapshot = await read(url);
      f.pay();
      return snapshot;
    });
    const deletion = await f.remove();
    const record = await f.post('deposits', { txHash: f.history[0].hash });
    expect([deletion.status, record.status, f.deposits.length]).toEqual([409, 200, 1]);
  });
});

describe('lifecycle and money', () => {
  it('B1 a delayed activation cannot reopen an ended event', async () => {
    const f = fixture();
    f.project.kind = 'QR_EVENT';
    f.event.eventType = 'POOL';
    await f.post('deposits', { txHash: f.pay() }).expect(200);
    // Hold activation at its pass aggregate. The other tab can commit End first.
    f.aggregate.mockImplementationOnce(async () => {
      await f.post('end').expect(200);
      expect(f.project.status).toBe('ENDED');
      return { _sum: { reservedAmount: null } };
    });
    const activated = await f.post('activate');
    expect([activated.status, f.project.status]).toEqual([409, 'ENDED']);
    expect(activated.body.error).toBe('project_ended');
    expect((await f.post('activate')).body.error).toBe('project_ended');
  });

  it('B1 returns the active project to both tabs and a retry after losing the response', async () => {
    const f = fixture();
    f.project.kind = 'QR_EVENT';
    f.event.eventType = 'POOL';
    await f.post('deposits', { txHash: f.pay() }).expect(200);
    expect(f.aggregate).toHaveBeenCalledOnce(); // The deposit response includes funding too.
    f.aggregate.mockClear();
    f.aggregate.mockImplementationOnce(async () => {
      const other = await f.post('activate').expect(200);
      expect(other.body.project.status).toBe('ACTIVE');
      return { _sum: { reservedAmount: null } };
    });
    for (let i = 0; i < 2; i++) {
      const activated = await f.post('activate').expect(200);
      expect(activated.body.project.status).toBe('ACTIVE');
    }
    expect(f.aggregate).toHaveBeenCalledTimes(2);
    await f.post('end').expect(200);
    await f.post('activate').expect(409);
    expect(f.project.status).toBe('ENDED');
  });

  it('B1 does not write over another eligible state if it changed during the read', async () => {
    const f = fixture();
    f.project.kind = 'QR_EVENT';
    f.event.eventType = 'POOL';
    await f.post('deposits', { txHash: f.pay() }).expect(200);
    f.aggregate.mockImplementationOnce(async () => {
      f.project.status = 'FUNDED';
      return { _sum: { reservedAmount: null } };
    });
    const changed = await f.post('activate');
    expect([changed.status, f.project.status]).toEqual([409, 'FUNDED']);
    await f.post('activate').expect(200);
    expect(f.project.status).toBe('ACTIVE');
  });

  it('honours the inclusive deadline, then releases even an unswept pass until manual return', async () => {
    const f = fixture();
    await f.post('deposits', { txHash: f.pay() }).expect(200);
    f.project.status = 'ACTIVE';
    f.state.pass = 'ISSUED';
    expect((await f.funding()).reservedAtomic).toBe('50000000');
    expect((await f.post('refund')).body.error).toBe('nothing_to_refund');
    for (const ms of [1, 365 * 86_400_000]) {
      clock.mockReturnValue(new Date(deadline.getTime() + ms));
      expect(await f.funding()).toMatchObject({ availableAtomic: '50000000', refundedAtomic: '0', reservedAtomic: '0' });
      expect(f.jobs.length).toBe(0);
    }
    caller.wallet = Keypair.random().publicKey();
    await f.post('refund').expect(403);
    caller.role = 'admin';
    await f.post('refund', { recipient: caller.wallet }).expect(200);
    expect(f.jobs.length).toBe(1);
    expect(f.jobs[0].payload.recipient === owner).toBe(true);
  });

  it('rejects a resend and project deletion after redemption', async () => {
    const f = fixture();
    f.project.status = 'ACTIVE';
    f.state.pass = 'REDEEMED';
    const res = await f.post('claim-passes/one/resend');
    expect([res.status, res.body.error]).toEqual([400, 'pass_redeemed']);
    const blocked = await f.remove();
    expect([blocked.status, blocked.body.reason, f.state.deleted]).toEqual([409, 'not_draft', false]);
  });

  it.each(['gift', 'reminder', 'open'])('E1 %s wording does not imply automatic wallet return', (kind) => {
    const params = { claimUrl: 'https://example.invalid', amount: '5', assetCode: 'XLM', expiresAt: deadline };
    const mail = kind === 'gift'
      ? renderGiftEmail({ ...params, projectName: 'Rehearsal' })
      : renderClaimReminderEmail({ ...params, eventName: 'Rehearsal', kind: kind === 'open' ? 'open' : 'last_day', passKind: 'GIFT' });
    // Assert booleans only. Never print an email on failure.
    expect([mail.text, mail.html].map((part) => /returns to the sender/i.test(part))).toEqual([false, false]);
    for (const part of [mail.text, mail.html]) {
      expect(part.includes('If you do not collect it by Monday, April 1, 2030 at 12:00 PM UTC, this link stops working and the sender can take the gift back. This link is personal: anyone who has it can collect your gift, so please do not forward it.')).toBe(true);
    }
  });

  probe('E2 a failed project refresh followed by a sweep cannot leave an issued recipient on an expired pass', async () => {
    const f = fixture();
    f.state.pass = 'ISSUED';
    let recipient = 'ISSUED';
    const at = new Date(deadline.getTime() + 1);
    clock.mockReturnValue(at);
    const update = vi.fn().mockRejectedValueOnce(new Error('interrupted')).mockImplementation(async () => {
      recipient = 'EXPIRED';
      return { count: 1 };
    });
    Object.assign(db, {
      claimPass: {
        updateMany: async ({ where }: { where: { status: string } }) => {
          if (where.status !== 'ISSUED' || f.state.pass !== 'ISSUED') return { count: 0 };
          f.state.pass = 'EXPIRED';
          return { count: 1 };
        },
      },
      recipient: { updateMany: update },
      $transaction: async (run: (client: unknown) => Promise<unknown>) => {
        const before = f.state.pass;
        try { return await run(db); } catch (error) { f.state.pass = before; throw error; }
      },
    });
    await request(app).get('/api/qr/projects/' + f.project.id).expect(500);
    expect(update).toHaveBeenCalledOnce();
    await expireStalePasses(at);
    expect([f.state.pass, recipient]).toEqual(['EXPIRED', 'EXPIRED']);
  });

  probe('L4 a hold becoming a commitment between reads is never shown as available', async () => {
    const f = fixture();
    await f.post('deposits', { txHash: f.pay() }).expect(200);
    f.state.pass = 'ISSUED';
    const before = await f.funding();
    f.aggregate.mockImplementationOnce(async () => {
      f.state.pass = 'REDEEMED';
      f.event.spentAtomic = amount;
      return { _sum: { reservedAmount: null } };
    });
    const during = await f.funding();
    const after = await f.funding();
    expect([before, during, after].map((view) => view.availableAtomic)).toEqual(['0', '0', '0']);
  });

  it('D4 a stale Take back confirmation cannot queue a larger refund than the sender saw', async () => {
    const f = fixture();
    await f.post('deposits', { txHash: f.pay() }).expect(200);
    const shown = await f.funding();
    const approved = BigInt(shown.availableAtomic) + BigInt(shown.excessAtomic);
    expect(approved).toBe(amount);
    // A second browser records another payment while the confirmation dialog is open.
    await f.post('deposits', { txHash: f.pay() }).expect(200);
    const response = await f.post('refund', { expectedRefundAtomic: approved.toString() });
    expect([response.status, f.event.refundedAtomic, f.jobs.length]).toEqual([409, 0n, 0]);
    expect(response.body).toEqual({
      error: 'refund_amount_changed', currentRefundAtomic: '100000000',
      message: 'The amount available to take back has changed. Review it and confirm again.',
    });
    const review = { expectedRefundAtomic: response.body.currentRefundAtomic };
    await f.post('refund', review).expect(200); // the response is lost
    const again = await f.post('refund', review).expect(409);
    expect(again.body).toMatchObject({ error: 'refund_amount_changed', currentRefundAtomic: '0' });
    expect([f.event.refundedAtomic, f.jobs.length]).toEqual([2n * amount, 1]);
  });

  it('D4 includes a hold released while the request waits for the lock', async () => {
    const f = fixture();
    f.event.fundedAtomic = 2n * amount;
    f.state.pass = 'ISSUED';
    expect((await f.funding()).excessAtomic).toBe('50000000');
    Object.assign(db, { $queryRaw: async () => {
      clock.mockReturnValue(new Date(deadline.getTime() + 1));
      return [{ ...f.event }];
    } });
    const response = await f.post('refund', { expectedRefundAtomic: amount.toString() });
    expect([response.status, response.body.currentRefundAtomic, f.event.refundedAtomic, f.jobs.length])
      .toEqual([409, '100000000', 0n, 0]);
  });

  it('D4 uses the locked amount when another tab spent money after the project read', async () => {
    const f = fixture();
    f.event.fundedAtomic = 2n * amount;
    Object.assign(db, { $queryRaw: async () => {
      f.event.spentAtomic = amount;
      return [{ ...f.event }];
    } });
    const response = await f.post('refund', { expectedRefundAtomic: '100000000' });
    expect([response.status, response.body.currentRefundAtomic, f.event.refundedAtomic, f.jobs.length])
      .toEqual([409, '50000000', 0n, 0]);
  });

  it('D4 compares even one stroop beyond safe Number precision and allows an exact retry', async () => {
    const f = fixture();
    f.event.fundedAtomic = 9007199254740993n;
    const changed = await f.post('refund', { expectedRefundAtomic: '9007199254740992' }).expect(409);
    expect(changed.body.currentRefundAtomic).toBe('9007199254740993');
    expect([f.event.refundedAtomic, f.jobs.length]).toEqual([0n, 0]);
    const result = await f.post('refund', { expectedRefundAtomic: '9007199254740993' }).expect(200);
    expect(result.body.refundAtomic).toBe('9007199254740993');
    expect(f.jobs).toHaveLength(1);
  });

  it.each([null, 50000000, '', ' 50000000', '05', '1.5', '5e7', '-1', ['50000000']])(
    'D4 rejects malformed reviewed stroops %j before reserving', async (value) => {
      const f = fixture();
      f.event.fundedAtomic = amount;
      const result = await f.post('refund', { expectedRefundAtomic: value });
      expect([result.status, f.event.refundedAtomic, f.jobs.length]).toEqual([400, 0n, 0]);
    },
  );

  it('D4 a legacy request keeps its pre-lock cutoff when a spot expires during the wait', async () => {
    const f = fixture();
    f.event.fundedAtomic = 2n * amount;
    f.state.pass = 'ISSUED';
    Object.assign(db, { $queryRaw: async () => {
      clock.mockReturnValue(new Date(deadline.getTime() + 1));
      return [{ ...f.event }];
    } });
    await f.post('refund').expect(200);
    expect([f.event.refundedAtomic, f.jobs.length]).toEqual([amount, 1]);
  });

  it('D4 a legacy request still refunds available plus excess to the owner alone', async () => {
    const f = fixture();
    f.event.fundedAtomic = 2n * amount;
    await f.post('refund', { recipient: Keypair.random().publicKey() }).expect(200);
    expect(f.jobs[0].payload).toMatchObject({ recipient: owner, amountAtomic: '100000000' });
  });
});


describe('resending a saved spot after an event reschedule', () => {
  const digest = (token: string) => createHash('sha256').update(token).digest('hex');
  const statusOf = (token: string) => request(app).get('/api/qr/passes/' + token);

  async function spot(shiftedBy = 86_400_000, onWrite?: () => void) {
    const f = fixture();
    f.project.kind = 'QR_EVENT';
    f.event.eventType = 'POOL';
    const closing = new Date(deadline.getTime() + shiftedBy);
    Object.assign(f.event, {
      startAt: new Date(deadline.getTime() - 2 * 86_400_000), endAt: new Date(deadline.getTime() - 86_400_000), redemptionEndsAt: closing,
      redemptionMode: 'AFTER_EVENT', graceMinutes: 0,
    });
    await f.post('deposits', { txHash: f.pay() }).expect(200);
    f.project.status = 'ENDED';
    f.state.pass = 'ISSUED';
    const email = 'guest@example.invalid';
    const old = randomBytes(32).toString('hex');
    let tokenHash = digest(old);
    let rotations = 0;
    const readPass = async () => ({
      id: 'one', status: f.state.pass, projectId: f.project.id, project: f.client.project.findUnique(),
      issuedAt: new Date(deadline.getTime() - 2 * 86_400_000), expiresAt: f.state.expiresAt, email, reservedAmount: '5',
    });
    const read = vi.fn(async ({ where }: { where: { tokenHash?: string } }) =>
      'tokenHash' in where && where.tokenHash !== tokenHash ? null : readPass());
    Object.assign(f.client, { claimPassToken: { findUnique: async () => null } });
    Object.assign(f.client.claimPass, {
      findUnique: read,
      updateMany: async ({ data, where }: {
        data: { tokenHash?: string; expiresAt?: Date }; where: { status: string; expiresAt: { gte: Date } };
      }) => {
        // No sweep is due at the start of these requests. Evaluate the real rotation predicate.
        if (!data.tokenHash || where.status !== f.state.pass || f.state.expiresAt < where.expiresAt.gte) return { count: 0 };
        onWrite?.();
        rotations++;
        tokenHash = data.tokenHash;
        if (data.expiresAt) f.state.expiresAt = data.expiresAt;
        return { count: 1 };
      },
    });
    vi.mocked(sendEmail).mockClear();
    const resend = () => f.post('claim-passes/one/resend');
    return { ...f, old, read, readPass, resend, closing, rotations: () => rotations };
  }

  it('R2 a resend keeps the old link if the window cannot open in time', async () => {
    const f = await spot();
    clock.mockReturnValue(new Date(deadline.getTime() - 120_000));
    Object.assign(f.event, { startAt: new Date(deadline.getTime() - 3600_000),
      endAt: new Date(deadline.getTime() - 60_000), graceMinutes: 2 });
    const res = await f.resend();
    expect([res.status, res.body.error, f.rotations(), vi.mocked(sendEmail).mock.calls.length])
      .toEqual([400, 'window_closed', 0, 0]);
    expect(res.body.message).toContain('contact the host');
    expect(f.state.expiresAt).toEqual(deadline);
  });

  it('R2 a moved start in during-event mode does not promise collection now', async () => {
    const f = await spot();
    clock.mockReturnValue(new Date(deadline.getTime() - 3600_000));
    Object.assign(f.event, { startAt: new Date(deadline.getTime() - 1800_000),
      endAt: new Date(deadline.getTime() - 60_000), redemptionMode: 'DURING_EVENT_AND_AFTER' });
    await f.resend().expect(200);
    const mail = vi.mocked(sendEmail).mock.calls[0][0];
    for (const part of [mail.text, mail.html]) expect(part?.includes('collect it now')).toBe(false);
  });

  it('a resend crossing expiry cannot revive a refunded hold', async () => {
    const f = await spot();
    expect((await f.funding()).reservedAtomic).toBe('50000000');
    let refunded: string | undefined;
    f.read.mockImplementationOnce(async () => {
      const snapshot = await f.readPass();
      clock.mockReturnValue(new Date(deadline.getTime() + 1));
      const refund = await f.post('refund');
      refunded = refund.body.refundAtomic;
      return snapshot;
    });
    const response = await f.resend();
    const after = await f.funding();
    expect([refunded, f.jobs.length, after.fundedAtomic, after.refundedAtomic, after.paidAtomic])
      .toEqual(['50000000', 1, '50000000', '50000000', '0']);
    expect([after.reservedAtomic, f.state.expiresAt, response.status, response.body.error, f.rotations()])
      .toEqual(['0', deadline, 400, 'pass_expired', 0]);
    expect(vi.mocked(sendEmail).mock.calls.length).toBe(0);
  });

  it('a resend does not mail a dead link after waiting on the pass write', async () => {
    const f = await spot(86_400_000, () => clock.mockReturnValue(new Date(deadline.getTime() + 1)));
    const response = await f.resend();
    expect([response.status, response.body.error, vi.mocked(sendEmail).mock.calls.length]).toEqual([400, 'pass_expired', 0]);
    expect((await f.funding()).reservedAtomic).toBe('0');
  });

  it('a resend at the inclusive deadline rotates only the link', async () => {
    const f = await spot();
    const response = await f.resend().expect(200);
    expect([f.rotations(), response.body.expiresAt, f.state.expiresAt]).toEqual([1, deadline.toISOString(), deadline]);
    expect(vi.mocked(sendEmail).mock.calls.length).toBe(1);
    expect((await f.funding()).reservedAtomic).toBe('50000000');
    clock.mockReturnValue(new Date(deadline.getTime() + 1));
    expect((await f.funding()).reservedAtomic).toBe('0');
  });

  it.each([-60_000, 60_000])('R3 returning to an issued spot after a resend shows the same deadline (shift %i)', async shift => {
    const f = await spot(shift);
    clock.mockReturnValue(new Date(deadline.getTime() - 120_000));
    await statusOf(f.old).expect(200);
    const resent = await f.resend().expect(200);
    const mail = vi.mocked(sendEmail).mock.calls[0][0];
    const token = mail.text?.match(/claim-pass\/([0-9a-f]{64})/)?.[1];
    expect(!!token && mail.html?.includes('/claim-pass/' + token)).toBe(true);
    const status = await statusOf(token!).expect(200);
    const typo = token!.slice(0, -1) + (token!.endsWith('a') ? 'b' : 'a');
    for (const invalid of [typo, f.old]) expect((await statusOf(invalid).expect(404)).body.error).toBe('pass_not_found');
    const effective = shift < 0 ? f.closing : deadline;
    expect([status.body.canRedeem, status.body.expiresAt, resent.body.expiresAt])
      .toEqual([true, effective.toISOString(), effective.toISOString()]);
    expect([f.state.expiresAt, (await f.funding()).reservedAtomic]).toEqual([deadline, '50000000']);
  });

  it.each(['collect', 'wait'])('R3 the emailed reminder follows the re-extended event window (%s)', async action => {
    const f = await spot(-60_000);
    Object.assign(f.event, { remindersEnabled: true });
    const at = new Date(deadline.getTime() - 120_000);
    clock.mockReturnValue(at);
    const create = vi.fn();
    let usedAt: Date | null = null;
    Object.assign(f.client.claimPass, {
      findMany: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([await f.readPass()]),
      findFirst: f.readPass,
    });
    Object.assign(f.client.qrEvent, { updateMany: vi.fn() });
    Object.assign(f.client, { claimPassToken: {
      create,
      findUnique: async ({ where }: { where: { tokenHash: string } }) => {
        const saved = create.mock.calls[0][0].data;
        return where.tokenHash === saved.tokenHash ? { ...saved, id: 'reminder', usedAt, claimPass: await f.readPass() } : null;
      },
      updateMany: async ({ data }: { data: { usedAt: Date } }) => {
        if (usedAt || data.usedAt > create.mock.calls[0][0].data.expiresAt) return { count: 0 };
        usedAt = data.usedAt;
        return { count: 1 };
      },
    } });
    const mail = vi.spyOn(f.client.outbox, 'create');
    expect(await runClaimPassReminders(at)).toEqual({ open: 0, lastDay: 1 });
    const payload = mail.mock.calls[0][0].data.payload as unknown as { data: { text: string } };
    const token = payload.data.text.match(/claim-pass\/([0-9a-f]{64})/)?.[1];
    expect(!!token && digest(token) === create.mock.calls[0][0].data.tokenHash).toBe(true);
    expect((await statusOf(token!).expect(200)).body.expiresAt).toBe(f.closing.toISOString());
    const extended = new Date(deadline.getTime() - 30_000);
    Object.assign(f.event, { redemptionEndsAt: extended });
    expect((await statusOf(token!).expect(200)).body.expiresAt).toBe(extended.toISOString());
    clock.mockReturnValue(extended);
    expect((await statusOf(token!).expect(200)).body.canRedeem).toBe(true);
    const wallet = Keypair.random().publicKey();
    const redeem = () => request(app).post('/api/qr/passes/' + token + '/redeem').send({ wallet });
    if (action === 'collect') {
      Object.assign(f.client.claimPass, {
        updateMany: async ({ data }: { data: { status: string } }) => {
          f.state.pass = data.status;
          return { count: 1 };
        },
      });
      const debit = vi.spyOn(f.client.qrEvent, 'update');
      expect((await redeem().expect(200)).body.success).toBe(true);
      expect((await redeem().expect(400)).body.error).toBe('token_used');
      expect([usedAt, f.state.pass, f.jobs.length]).toEqual([extended, 'REDEEMED', 2]);
      expect(f.jobs[1].payload).toMatchObject({ sponsorType: 'CLAIM_PASS', amountAtomic: String(amount), recipient: wallet });
      expect(debit).toHaveBeenCalledOnce();
      expect(debit).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ spentAtomic: { increment: amount } }),
      }));
      return;
    }
    clock.mockReturnValue(new Date(extended.getTime() + 1));
    expect((await statusOf(token!).expect(200)).body.canRedeem).toBe(false);
    const closed = await redeem();
    expect([closed.status, closed.body.error, f.state.pass, f.jobs.length]).toEqual([400, 'window_closed', 'ISSUED', 1]);
    clock.mockReturnValue(new Date(deadline.getTime() + 1));
    expect((await statusOf(token!).expect(400)).body.error).toBe('token_expired');
  });

  it('a resend still observes a shortened event window', async () => {
    const f = await spot(-60_000);
    clock.mockReturnValue(f.closing);
    expect((await f.resend().expect(200)).body.expiresAt).toBe(f.closing.toISOString());
    clock.mockReturnValue(new Date(f.closing.getTime() + 1));
    expect((await f.resend().expect(400)).body.error).toBe('pass_expired');
    expect(f.rotations()).toBe(1);
  });
});

describe('R2 refund cap independent of a damaged target', () => {
  it.each(['issued', 'booked'])('stale first preparation cannot turn an existing gift obligation into refundable excess (%s)', async status => {
    const f = fixture();
    f.event.amountAtomic = 30_000_000n;
    f.event.fundedAtomic = amount;
    if (status === 'issued') f.state.pass = 'ISSUED';
    else f.event.spentAtomic = amount;
    const view = await f.funding();
    const reviewed = await f.post('refund', { expectedRefundAtomic: '20000000' });
    const legacy = await f.post('refund');
    expect([reviewed.status, reviewed.body.currentRefundAtomic, legacy.body.error, f.jobs.length, f.event.refundedAtomic])
      .toEqual([409, '0', 'nothing_to_refund', 0, 0n]);
    expect([view.availableAtomic, view.excessAtomic]).toEqual(['0', '0']);
  });

  it('deducts prior returns, commitments and live holds even when there is some genuine excess', async () => {
    const f = fixture();
    Object.assign(f.event, { amountAtomic: 30_000_000n, fundedAtomic: 100_000_000n, refundedAtomic: 10_000_000n, spentAtomic: 20_000_000n });
    f.state.pass = 'ISSUED';
    const view = await f.funding();
    const result = await f.post('refund');
    expect([view.excessAtomic, result.body.refundAtomic, f.event.refundedAtomic]).toEqual(['20000000', '20000000', 30_000_000n]);
    expect((await f.post('refund')).body.error).toBe('nothing_to_refund');
  });
});
