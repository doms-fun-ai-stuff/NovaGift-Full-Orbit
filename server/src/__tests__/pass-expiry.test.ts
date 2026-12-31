/**
 * Pass expiry: one sweep for the scheduler and the routes. An ended pass frees
 * its money, hands its ticket back and marks its gift's recipient EXPIRED.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const tx = vi.hoisted(() => ({
  claimPass: { updateMany: vi.fn(), update: vi.fn() },
  recipient: { updateMany: vi.fn() },
  qrCode: { updateMany: vi.fn() },
}));
vi.mock('../db/client.js', () => ({ prisma: { $transaction: vi.fn((fn: any) => fn(tx)) } }));

import { endPass, expirePasses, expireStalePasses } from '../lib/pass-expiry.js';

const at = new Date('2026-12-19T12:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  tx.claimPass.updateMany.mockResolvedValue({ count: 0 });
});

describe('pass expiry', () => {
  it('the scheduler sweep expires every stale pass, then expires their gifts and frees their tickets', async () => {
    tx.claimPass.updateMany.mockResolvedValueOnce({ count: 2 });
    expect(await expireStalePasses(at)).toBe(2);
    expect(tx.claimPass.updateMany).toHaveBeenNthCalledWith(1, {
      where: { status: 'ISSUED', expiresAt: { lt: at } },
      data: { status: 'EXPIRED' },
    });
    expect(tx.recipient.updateMany).toHaveBeenCalledWith({
      where: { status: 'ISSUED', claimPass: { is: { status: 'EXPIRED' } } },
      data: { status: 'EXPIRED' },
    });
    expect(tx.qrCode.updateMany).toHaveBeenCalledWith({
      where: { status: 'RESERVED', claimPass: { is: { status: 'EXPIRED' } } },
      data: { status: 'ACTIVE' },
    });
    expect(tx.claimPass.updateMany).toHaveBeenLastCalledWith({
      where: { status: 'EXPIRED', qrCodeId: { not: null } },
      data: { qrCodeId: null },
    });
  });

  it('a route sweeps only its project, and heals left-behind tickets even when nothing expired now', async () => {
    expect(await expirePasses(tx as any, at, 'proj-1')).toBe(0);
    expect(tx.claimPass.updateMany.mock.calls[0][0].where).toEqual({ projectId: 'proj-1', status: 'ISSUED', expiresAt: { lt: at } });
    expect(tx.recipient.updateMany).not.toHaveBeenCalled();
    expect(tx.qrCode.updateMany).toHaveBeenCalledWith({
      where: { status: 'RESERVED', claimPass: { is: { projectId: 'proj-1', status: 'EXPIRED' } } },
      data: { status: 'ACTIVE' },
    });
  });

  it('a host revoke ends the pass with the same effects', async () => {
    tx.claimPass.updateMany.mockResolvedValueOnce({ count: 1 });
    expect(await endPass(tx as any, 'pass-1', 'proj-1')).toBe(true);
    expect(tx.claimPass.updateMany).toHaveBeenCalledWith({ where: { id: 'pass-1', status: 'ISSUED' }, data: { status: 'EXPIRED' } });
    expect(tx.recipient.updateMany).toHaveBeenCalledWith({
      where: { status: 'ISSUED', claimPass: { is: { projectId: 'proj-1', status: 'EXPIRED' } } },
      data: { status: 'EXPIRED' },
    });
    expect(tx.qrCode.updateMany).toHaveBeenCalled();
  });

  it('leaves a pass that a redeem committed meanwhile untouched (finding 4)', async () => {
    tx.claimPass.updateMany.mockResolvedValueOnce({ count: 0 }); // no longer ISSUED: it was redeemed
    expect(await endPass(tx as any, 'pass-1', 'proj-1')).toBe(false);
    expect(tx.recipient.updateMany).not.toHaveBeenCalled();
    expect(tx.qrCode.updateMany).not.toHaveBeenCalled();
  });
});
