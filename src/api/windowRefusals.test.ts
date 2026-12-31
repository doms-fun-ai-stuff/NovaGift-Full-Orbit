import { describe, it, expect, afterEach, vi } from 'vitest';
import { mockApi } from '@/test/apiMocks';
import { claimTicket, redeemPass, saveMySpot } from './guest.api';

const GUEST = 'GAGDBQADRAQIMTQNAKTFBFCJ7PD2F4ELRBTACGN5BRHB4EWQDKGHQ2BS';
const RAW_UTC = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** The server's window refusals still bake a raw UTC instant into their text and give no instant field. */
describe('window refusals never show a raw UTC timestamp (Docker review)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a ticket claim before the event opens', async () => {
    mockApi({ 'POST /api/qr/claim': { status: 400, body: { error: 'event_inactive', message: 'Event has not started yet. Opens at 2026-12-20T18:00:00.000Z' } } });
    const error = await claimTicket('TICKET1', GUEST).catch((e: Error) => e);
    expect(String((error as Error).message)).not.toMatch(RAW_UTC);
    expect((error as Error).message).toBe('This event is not open for claims right now.');
  });

  it('Save My Spot after the event ended', async () => {
    mockApi({ 'POST /api/qr/passes/issue': { status: 400, body: { error: 'window_closed', message: 'Save My Spot is no longer available. Event ended at 2026-12-19T22:42:00.000Z' } } });
    const error = await saveMySpot({ projectId: 'proj_1', code: 'TICKET1', email: 'a@example.test' }).catch((e: Error) => e);
    expect((error as Error).message).not.toMatch(RAW_UTC);
    expect((error as Error).message).toBe('Save My Spot is only available while the event is running.');
  });

  it('redeeming a gift link outside its window, in words about the gift (not Save My Spot)', async () => {
    mockApi({ 'POST /api/qr/passes/tok/redeem': { status: 400, body: { error: 'window_closed', message: 'Redemption period has ended.' } } });
    const error = await redeemPass('tok', GUEST).catch((e: Error) => e);
    expect((error as Error).message).not.toMatch(RAW_UTC);
    expect((error as Error).message).toBe('This gift cannot be collected at this time; the gift page shows when it can be. Nothing was claimed.');
  });
});
