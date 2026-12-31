import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { doorStore, gateStatus, loadPending, recoverAttempt, scanTicket, type GateDecision } from '@/api/ticketGate';
import { useDoorController } from './doorController';

// Deterministic ordering checks complement the real-pixel, two-door rehearsal.
// Inputs and replies here are inert fixtures and never leave the process.
vi.mock('@/api/ticketGate', async (original) => ({
  ...await original<typeof import('@/api/ticketGate')>(),
  gateStatus: vi.fn(),
  scanTicket: vi.fn(),
  recoverAttempt: vi.fn(),
}));

const first = 'NGT1' + 'A'.repeat(43);
const second = 'NGT1' + 'B'.repeat(43);
const invalid = 'unrelated QR';
const approved: GateDecision = {
  outcome: 'ADMITTED', name: 'Guest one', gate: 'East', checkedInAt: '2026-12-21T00:00:00.000Z',
};
const checkID: GateDecision = { outcome: 'CONFIRM_IDENTITY', name: 'Guest one', challenge: 'test' };
const pulse = vi.fn();
const scan = vi.mocked(scanTicket);
const recover = vi.mocked(recoverAttempt);

function delayDecision() {
  let resolve!: (reply: GateDecision) => void;
  scan.mockReturnValueOnce(new Promise<GateDecision>(done => { resolve = done; }));
  return (reply: GateDecision) => act(async () => { resolve(reply); });
}

async function ready(identityCheck = false) {
  doorStore.set('session', 'test');
  vi.stubGlobal('navigator', { onLine: true, vibrate: pulse });
  vi.mocked(gateStatus).mockResolvedValue({
    eventId: 'test', name: 'Test', gate: 'East', operator: 'Staff', timeZone: 'UTC',
    open: true, identityCheck, serverTime: new Date().toISOString(),
    startsAt: new Date(Date.now() - 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  recover.mockResolvedValue({ outcome: 'NO_ENTRY' });
  const { result } = renderHook(useDoorController);
  await waitFor(() => expect(result.current.canScan).toBe(true));
  return result;
}

afterEach(() => {
  cleanup();
  doorStore.remove('session');
  doorStore.remove('pending');
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('door camera handoff', () => {
  it('disarms the previous approval immediately and only approves the next confirmed guest', async () => {
    const door = await ready();
    scan.mockResolvedValueOnce(approved);
    await act(async () => door.current.onCode(first));
    expect(door.current.activity).toMatchObject({ k: 'result', view: { tone: 'admit', name: 'Guest one' } });
    expect(door.current.trackChanges()).toBe(true);
    const arrive = delayDecision();
    act(() => {
      door.current.onCode(first);
      door.current.onCode(second);
      door.current.onCode(second);
    });
    expect(door.current.activity).toEqual({ k: 'checking', method: 'QR' });
    expect(scan).toHaveBeenCalledTimes(2);
    expect(pulse).toHaveBeenCalledTimes(1);
    await arrive({ ...approved, name: 'Guest two' });
    expect(door.current.activity).toMatchObject({ k: 'result', view: { tone: 'admit', name: 'Guest two' } });
    expect(pulse).toHaveBeenCalledTimes(2);
  });

  it('a different invalid QR clears green without another request', async () => {
    const door = await ready();
    scan.mockResolvedValueOnce(approved);
    await act(async () => door.current.onCode(first));
    act(() => door.current.onCode(invalid));
    expect(door.current.activity).toMatchObject({ k: 'result', view: { tone: 'deny', title: 'Not a ticket' } });
    expect(scan).toHaveBeenCalledTimes(1);
    expect(pulse).toHaveBeenCalledTimes(1);
  });

  it.each([['valid', second], ['unrelated', invalid]])(
    'a %s QR disqualifies a delayed approval even when the first image returns',
    async (_, changed) => {
      const door = await ready();
      const arrive = delayDecision();
      act(() => {
        door.current.onCode(first);
        door.current.onCode(changed);
        door.current.onCode(first);
      });
      expect(door.current.activity.k).toBe('checking');
      expect(loadPending()).not.toBeNull();
      await arrive(approved);
      expect(door.current.activity).toMatchObject({ k: 'result', view: { tone: 'hold' } });
      expect(door.current.activity).not.toHaveProperty('view.name');
      expect(loadPending()).toBeNull();
      expect(pulse).not.toHaveBeenCalled();
      act(() => door.current.onCode(second));
      expect(scan).toHaveBeenCalledTimes(1);
    },
  );

  it('retires a late identity challenge and never offers it to a different guest', async () => {
    const door = await ready(true);
    const arrive = delayDecision();
    act(() => door.current.onCode(first));
    act(() => door.current.onCode(second));
    await arrive(checkID);
    expect(door.current.activity).toMatchObject({ k: 'result', view: { tone: 'hold' } });
    act(() => door.current.confirmIdentity());
    expect(scan).toHaveBeenCalledTimes(1);
    expect(recover).toHaveBeenCalledTimes(1);
    expect(loadPending()).toBeNull();
    expect(pulse).not.toHaveBeenCalled();
  });

  it('closes an open ID prompt on a new code and refuses a stale confirmation tap', async () => {
    const door = await ready(true);
    scan.mockResolvedValueOnce(checkID);
    await act(async () => door.current.onCode(first));
    const tap = door.current.confirmIdentity;
    expect(door.current.activity.k).toBe('identity');
    act(() => {
      door.current.onCode(second);
      tap();
    });
    expect(door.current.activity).toMatchObject({ k: 'result', view: { tone: 'hold' } });
    expect(scan).toHaveBeenCalledTimes(1);
    expect(recover).toHaveBeenCalledTimes(1);
    expect(pulse).not.toHaveBeenCalled();
  });

  it('accepts an ID check after lowering the QR but blocks a delayed reply over another ticket', async () => {
    const door = await ready(true);
    scan.mockResolvedValueOnce(checkID);
    await act(async () => door.current.onCode(first));
    const arrive = delayDecision();
    act(() => {
      door.current.onCode(null);
      door.current.confirmIdentity();
      door.current.onCode(second);
    });
    expect(scan).toHaveBeenCalledTimes(2);
    expect(door.current.activity.k).toBe('checking');
    await arrive(approved);
    expect(door.current.activity).toMatchObject({ k: 'result', view: { tone: 'hold' } });
    expect(pulse).not.toHaveBeenCalled();
    expect(loadPending()).toBeNull();
  });
});
