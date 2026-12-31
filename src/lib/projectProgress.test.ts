import { describe, it, expect } from 'vitest';
import { paidGifts, qrProgress, standardProgress } from './projectProgress';

// Three tickets of 3 XLM. The rule is shared by the projects list and the project page.
const base = { generated: 3, claimed: 0, paid: 0, savedSpots: 0 };

describe('qrProgress (projects list and project page)', () => {
  it('counts a claimed gift as pending until its payout is confirmed', () => {
    expect(qrProgress({ ...base, claimed: 1, paid: 0, windowStatus: 'active' })).toEqual({ opened: 0, pending: 3, expired: 0 });
    expect(qrProgress({ ...base, claimed: 1, paid: 1, windowStatus: 'active' })).toEqual({ opened: 1, pending: 2, expired: 0 });
  });

  it('after the end, inside the grace period: nothing has expired yet and a saved spot is pending', () => {
    expect(qrProgress({ ...base, claimed: 1, paid: 1, savedSpots: 1, windowStatus: 'grace' })).toEqual({ opened: 1, pending: 2, expired: 0 });
  });

  it('after the grace period: unclaimed tickets expire, but a ticket held by a valid saved spot stays pending', () => {
    expect(qrProgress({ ...base, claimed: 1, paid: 1, savedSpots: 1, windowStatus: 'redemption-only' })).toEqual({ opened: 1, pending: 1, expired: 1 });
  });

  it('an event the host ended: unclaimed tickets expire, a valid saved spot and an unconfirmed payout stay pending', () => {
    expect(qrProgress({ ...base, claimed: 1, paid: 0, savedSpots: 1, windowStatus: 'ended' })).toEqual({ opened: 0, pending: 2, expired: 1 });
  });

  it('uses only the server\'s window status: the browser\'s clock plays no part', () => {
    // The same counts give the same answer whatever the time is here; only windowStatus changes it.
    expect(qrProgress({ ...base, windowStatus: 'active' })).toEqual({ opened: 0, pending: 3, expired: 0 });
    expect(qrProgress({ ...base, windowStatus: 'redemption-only' })).toEqual({ opened: 0, pending: 0, expired: 3 });
    expect(qrProgress({ ...base, windowStatus: undefined })).toEqual({ opened: 0, pending: 3, expired: 0 });
  });
});

describe('paidGifts', () => {
  it('divides the confirmed total by the per-gift amount, and falls back to claims without totals', () => {
    expect(paidGifts('60000000', '30000000', 3)).toBe(2);
    expect(paidGifts('0', '30000000', 3)).toBe(0);
    expect(paidGifts(undefined, '30000000', 3)).toBe(3);
    expect(paidGifts('60000000', '0', 3)).toBe(3);
  });
});

// Walk 3.8: three tickets more than gifts read "3 expired" after the event, although no gift was left for them.
describe('qrProgress counts gifts, not the tickets beyond them', () => {
  const event = { generated: 5, gifts: 2, claimed: 1, paid: 1, savedSpots: 0 };

  it('while it is open and after it', () => {
    expect(qrProgress({ ...event, windowStatus: 'active' })).toEqual({ opened: 1, pending: 1, expired: 0 });
    expect(qrProgress({ ...event, windowStatus: 'ended' })).toEqual({ opened: 1, pending: 0, expired: 1 });
    expect(qrProgress({ ...event, claimed: 2, paid: 2, windowStatus: 'ended' })).toEqual({ opened: 2, pending: 0, expired: 0 });
  });

  it('fewer tickets than gifts: the tickets, as before', () => {
    expect(qrProgress({ ...event, gifts: 9, windowStatus: 'ended' })).toEqual({ opened: 1, pending: 0, expired: 4 });
  });
});

describe('standardProgress', () => {
  it('opened means a confirmed payout; expired gifts are never pending', () => {
    expect(standardProgress({ recipients: 3, paid: 1, expired: 1 })).toEqual({ opened: 1, pending: 1, expired: 1 });
    expect(standardProgress({ recipients: 2, paid: 0, expired: 0 })).toEqual({ opened: 0, pending: 2, expired: 0 });
  });
});

describe('opened + pending + expired is always the number of gifts, whatever the counts say', () => {
  const sum = (p: { opened: number; pending: number; expired: number }) => p.opened + p.pending + p.expired;
  const nonNegative = (p: { opened: number; pending: number; expired: number }) => p.opened >= 0 && p.pending >= 0 && p.expired >= 0;

  it('QR events: every mix of counts read at different moments, in every window state', () => {
    const windows = ['upcoming', 'active', 'grace', 'redemption-only', 'ended', null, undefined];
    let checked = 0;
    for (let generated = 0; generated <= 4; generated++)
      for (let claimed = 0; claimed <= 6; claimed++)
        for (let paid = 0; paid <= 6; paid++)
          for (let savedSpots = 0; savedSpots <= 5; savedSpots++)
            for (const windowStatus of windows) {
              const p = qrProgress({ generated, claimed, paid, savedSpots, windowStatus });
              expect(sum(p), JSON.stringify({ generated, claimed, paid, savedSpots, windowStatus })).toBe(generated);
              expect(nonNegative(p)).toBe(true);
              checked++;
            }
    expect(checked).toBe(5 * 7 * 7 * 6 * 7);
  });

  it('QR events: the reviewers\' case, one ticket with a stale claim count and a fresh payout, is one opened gift', () => {
    expect(qrProgress({ generated: 1, claimed: 0, paid: 1, savedSpots: 0, windowStatus: 'redemption-only' })).toEqual({ opened: 1, pending: 0, expired: 0 });
  });

  it('QR events and Standard projects: negative, fractional or missing counts count as none', () => {
    expect(sum(qrProgress({ generated: 3, claimed: -1, paid: Number.NaN, savedSpots: 1.5, windowStatus: 'ended' }))).toBe(3);
    expect(sum(standardProgress({ recipients: 2, paid: -4, expired: Number.POSITIVE_INFINITY }))).toBe(2);
  });

  it('Standard projects: every mix of paid and expired counts', () => {
    for (let recipients = 0; recipients <= 5; recipients++)
      for (let paid = 0; paid <= 7; paid++)
        for (let expired = 0; expired <= 7; expired++) {
          const p = standardProgress({ recipients, paid, expired });
          expect(sum(p), JSON.stringify({ recipients, paid, expired })).toBe(recipients);
          expect(nonNegative(p)).toBe(true);
        }
  });
});
