import { Account, Asset, Keypair, Memo, MemoText, Operation, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { amount, distribution, fixture, network, payment } from './helpers/funding-sim.js';

// The text summary is for display. The optional memo_bytes encodes the original memo, including invalid UTF-8.
function incomingText(bytes: Buffer, summary: string, withBytes = true) {
  const from = Keypair.random();
  const tx = new TransactionBuilder(new Account(from.publicKey(), '200'), { fee: '100', networkPassphrase: network })
    .addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '1' }))
    .addMemo(new Memo(MemoText, bytes)).setTimeout(60).build();
  tx.sign(from);
  const hash = tx.hash().toString('hex');
  return {
    hash, id: hash, successful: true, ledger: 201, created_at: new Date().toISOString(),
    source_account: from.publicKey(), source_account_sequence: tx.sequence, envelope_xdr: tx.toXDR(),
    memo_type: 'text', memo: summary, ...(withBytes ? { memo_bytes: bytes.toString('base64') } : {}),
  };
}

describe('R2 signed memo bytes', () => {
  const samples = [
    ['NUL', Buffer.from('A\0B'), true],
    ['invalid UTF-8 run', Buffer.from([65, 255, 255, 66]), true],
    ['no memo_bytes', Buffer.from('A\0B'), false],
  ] as const;
  it.each(samples)('a stranger with %s cannot block recovery', async (_case, bytes, withBytes) => {
    const f = fixture();
    const hash = f.pay(); // The host closed the first tab before posting the hash.
    const foreign = incomingText(bytes, 'A\uFFFDB', withBytes);
    f.history.unshift(foreign);
    const result = await f.post('deposits/scan');
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ found: 1, recorded: 1, refused: 0, complete: true });
    expect((await f.funding()).fundedAtomic).toBe(amount.toString());
    expect((await f.post('deposits', { txHash: hash }).expect(200)).body.alreadyRecorded).toBe(true);
    expect([f.deposits.length, f.event.fundedAtomic]).toEqual([1, amount]);
  });

  it.each(samples)('a stranger with %s cannot block clean draft deletion', async (_case, bytes, withBytes) => {
    const clean = fixture();
    clean.history.push(incomingText(bytes, 'A\uFFFDB', withBytes));
    await clean.remove().expect(200);
    expect([clean.state.deleted, clean.deposits.length]).toEqual([true, 0]);
  });

  it('a scrubbed summary cannot supply a matching memo', async () => {
    const f = fixture();
    f.history.push(incomingText(Buffer.from('other'), f.event.depositMemo));
    const result = await f.post('deposits/scan').expect(200);
    expect(result.body).toMatchObject({ found: 0, refused: 0, recorded: 0, complete: true });
    expect(f.event.fundedAtomic).toBe(0n);
  });

  it('a delayed scan and a second tab posting the hash credit one deposit', async () => {
    const f = fixture();
    const hash = f.pay();
    f.history.unshift(incomingText(Buffer.from([65, 0, 66]), 'A\uFFFDB'));
    const read = f.fetcher.getMockImplementation()!;
    let started!: () => void, release!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    f.fetcher.mockImplementationOnce(async url => {
      const snapshot = await read(url);
      started();
      await resume;
      return snapshot;
    });
    const scanning = f.post('deposits/scan').then(r => r);
    await reading;
    try {
      await f.post('deposits/scan').expect(429);
      await f.post('deposits', { hash }).expect(400);
      await f.post('deposits', { txHash: hash.toUpperCase() }).expect(200);
      expect((await f.funding()).shortfallAtomic).toBe('0');
    } finally {
      release();
    }
    const result = await scanning;
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ found: 1, recorded: 0, refused: 0, complete: true });
    expect([f.deposits.length, f.event.fundedAtomic]).toEqual([1, amount]);
  });

  it('compares original bytes even when different byte strings have identical decoded text', async () => {
    const f = fixture();
    f.pay();
    const foreign = incomingText(Buffer.from([255]), '\uFFFD');
    foreign.memo_bytes = Buffer.from([254]).toString('base64');
    f.history.unshift(foreign);
    const result = await f.remove();
    expect([result.status, result.body.error, f.state.deleted, f.deposits.length, f.event.fundedAtomic])
      .toEqual([502, 'horizon_unavailable', false, 0, 0n]);
  });
});

describe('draft history evidence', () => {
  it.each(['scan', 'delete'])('R3 a readable swapped envelope cannot hide a paid draft during %s', async route => {
    const f = fixture();
    const hash = f.pay();
    const original = f.history[0].envelope_xdr;
    f.history[0].envelope_xdr = payment(98, 'different').envelope_xdr;
    const result = route === 'scan' ? await f.post('deposits/scan') : await f.remove();
    expect([result.status, result.body.error, f.state.deleted, f.deposits.length, f.event.fundedAtomic])
      .toEqual([502, 'horizon_unavailable', false, 0, 0n]);
    f.history[0].envelope_xdr = original;
    expect((await f.post('deposits/scan').expect(429)).body.error).toBe('scan_throttled');
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16_000);
    try {
      expect((await f.post('deposits/scan').expect(200)).body).toMatchObject({ found: 1, recorded: 1, complete: true });
    } finally {
      later.mockRestore();
    }
    expect((await f.post('deposits', { txHash: hash }).expect(200)).body.alreadyRecorded).toBe(true);
    expect([f.deposits.length, f.event.fundedAtomic, f.state.deleted]).toEqual([1, amount, false]);
  });

  it.each(['inner', 'outer', 'unrelated'])('R3 checks the %s hash of a fee bump before any scan writes', async alias => {
    const f = fixture();
    f.pay();
    const row = payment(98, 'different');
    const sponsor = Keypair.random();
    const tx = new Transaction(row.envelope_xdr, network);
    const bump = TransactionBuilder.buildFeeBumpTransaction(sponsor, '200', tx, network);
    bump.sign(sponsor);
    row.envelope_xdr = bump.toXDR();
    if (alias === 'outer') row.hash = bump.hash().toString('hex');
    if (alias === 'unrelated') row.hash = 'a'.repeat(64);
    f.history.push({ ...row, created_at: f.history[0].created_at });
    const result = await f.post('deposits/scan');
    if (alias === 'unrelated') {
      expect([result.status, result.body.error, f.deposits.length, f.event.fundedAtomic])
        .toEqual([502, 'horizon_unavailable', 0, 0n]);
    } else {
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ found: 1, recorded: 1, refused: 0, complete: true });
      expect(f.event.fundedAtomic).toBe(amount);
    }
  });

  it.each(['', 'invalid'])('R2 missing or unusable distribution settings protect an issued memo (%s)', async setting => {
    const f = fixture();
    f.pay();
    vi.stubEnv('DISTRIBUTION_SECRET', setting);
    const scan = await f.post('deposits/scan').expect(503);
    const deletion = await f.remove();
    expect([deletion.status, deletion.body.error, f.state.deleted, f.fetcher.mock.calls.length])
      .toEqual([503, 'distribution_not_configured', false, 0]);
    expect(deletion.body).toEqual(scan.body);
    vi.stubEnv('DISTRIBUTION_SECRET', distribution.secret());
    expect((await f.remove().expect(409)).body.reason).toBe('funded');
  });

  it('R2 a draft without an issued memo is still deletable without a distribution account', async () => {
    const f = fixture();
    Object.assign(f.event, { depositMemo: null });
    vi.stubEnv('DISTRIBUTION_SECRET', '');
    await f.remove().expect(200);
    expect(f.state.deleted).toBe(true);
  });

  it('R2 a memo first issued between the precheck and the delete lock still requires a scan', async () => {
    const f = fixture();
    const read = f.client.project.findUnique;
    const stale = read()!;
    Object.assign(stale.qrEvent, { depositMemo: null });
    vi.spyOn(f.client.project, 'findUnique').mockReturnValueOnce(stale).mockReturnValueOnce(stale);
    f.pay();
    const result = await f.remove();
    expect([result.status, result.body.reason, f.state.deleted]).toEqual([409, 'deposits_unverified', false]);
  });

  it.each(['text', 'id', 'none', 'bytes', 'missing type', 'envelope', 'hash value'])(
    'R2 memo disagreement (%s) protects the draft and verifies both payments', async fault => {
      for (const route of ['scan', 'delete']) {
        const f = fixture();
        f.pay();
        const other = fault === 'hash value' ? payment(98, Memo.hash('11'.repeat(32))) : payment(98, f.event.depositMemo);
        const change = {
          text: { memo: 'different' }, id: { memo_type: 'id', memo: '3' }, none: { memo_type: 'none', memo: undefined },
          bytes: { memo_bytes: Buffer.from('other').toString('base64') }, 'missing type': { memo_type: undefined, memo: 'wrong' },
          envelope: { envelope_xdr: 'unreadable', memo: 'unrelated' }, 'hash value': { memo: Buffer.alloc(32).toString('base64') },
        }[fault];
        const records = [f.history[0], { ...other, ...change, created_at: f.history[0].created_at }];
        f.fetcher.mockResolvedValueOnce(Response.json({ _embedded: { records } }));
        const r = route === 'scan' ? await f.post('deposits/scan') : await f.remove();
        if (fault === 'text' || fault === 'missing type') {
          if (route === 'scan') {
            expect(r.status).toBe(200);
            expect(r.body).toMatchObject({ found: 2, recorded: 2, refused: 0, complete: true });
          } else {
            expect([r.status, r.body.reason]).toEqual([409, 'funded']);
          }
          expect([f.state.deleted, f.deposits.length, f.event.fundedAtomic]).toEqual([false, 2, 2n * amount]);
        } else {
          expect([r.status, r.body.error, f.state.deleted, f.deposits.length, f.event.fundedAtomic])
            .toEqual([502, 'horizon_unavailable', false, 0, 0n]);
        }
      }
    });

  it('R2 a contradictory summary alone cannot hide the only payment during deletion', async () => {
    const f = fixture();
    f.pay();
    f.history[0].memo = 'other';
    const result = await f.remove();
    expect([result.status, result.body.reason, f.state.deleted, f.deposits.length, f.event.fundedAtomic])
      .toEqual([409, 'funded', false, 1, amount]);
    expect((await f.funding()).shortfallAtomic).toBe('0');
  });

  it('R2 an out-of-order full history page does not establish completeness', async () => {
    const f = fixture();
    const recent = payment(101, 'other');
    const old = { ...recent, created_at: new Date(Date.now() - 86400000).toISOString() };
    f.history.push(recent, old, ...Array(198).fill(recent));
    const result = await f.remove();
    expect([result.status, f.state.deleted]).toEqual([502, false]);
  });
});
