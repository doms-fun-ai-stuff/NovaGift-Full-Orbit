import { describe, it, expect } from 'vitest';
import {
  canRedeemClaimPass,
  collectableFrom,
  effectiveRedemptionEndsAt,
  computeRedemptionEndsAt,
} from '../lib/windows';

describe('ClaimPass Window Logic', () => {
  describe('effectiveRedemptionEndsAt', () => {
    it('should use redemptionEndsAt when provided', () => {
      const endAt = new Date('2025-01-01T12:00:00Z');
      const redemptionEndsAt = new Date('2025-01-05T12:00:00Z');

      const result = effectiveRedemptionEndsAt(endAt, redemptionEndsAt);

      expect(result.getTime()).toBe(redemptionEndsAt.getTime());
    });

    it('should compute fallback when redemptionEndsAt is null', () => {
      const endAt = new Date('2025-01-01T12:00:00Z');

      const result = effectiveRedemptionEndsAt(endAt, null, 5);

      // Should be 5 days after endAt
      const expected = computeRedemptionEndsAt(endAt, 5);
      expect(result.getTime()).toBe(expected.getTime());
    });

    it('should use custom default days for fallback', () => {
      const endAt = new Date('2025-01-01T12:00:00Z');

      const result = effectiveRedemptionEndsAt(endAt, undefined, 10);

      // Should be 10 days after endAt
      const expected = computeRedemptionEndsAt(endAt, 10);
      expect(result.getTime()).toBe(expected.getTime());
    });
  });

  describe('canRedeemClaimPass with AFTER_EVENT mode', () => {
    const startAt = new Date('2025-01-01T10:00:00Z');
    const endAt = new Date('2025-01-01T18:00:00Z');
    const redemptionEndsAt = new Date('2025-01-06T18:00:00Z');
    const graceMinutes = 30;

    it('should reject redemption during event window', () => {
      const now = new Date('2025-01-01T14:00:00Z'); // During event

      const result = canRedeemClaimPass(
        now,
        startAt,
        endAt,
        graceMinutes,
        redemptionEndsAt,
        'AFTER_EVENT'
      );

      expect(result.allowed).toBe(false);
      expect(result.window).toBe('event');
      expect(result.reason).toBe('Redemption opens after event ends.');
    });

    it('should reject redemption during grace window', () => {
      const now = new Date('2025-01-01T18:15:00Z'); // During grace (15 mins after end)

      const result = canRedeemClaimPass(
        now,
        startAt,
        endAt,
        graceMinutes,
        redemptionEndsAt,
        'AFTER_EVENT'
      );

      expect(result.allowed).toBe(false);
      expect(result.window).toBe('grace');
      expect(result.reason).toBe('Redemption opens after grace period ends.');
    });

    it('should allow redemption after event and grace', () => {
      const now = new Date('2025-01-02T10:00:00Z'); // Day after event

      const result = canRedeemClaimPass(
        now,
        startAt,
        endAt,
        graceMinutes,
        redemptionEndsAt,
        'AFTER_EVENT'
      );

      expect(result.allowed).toBe(true);
      expect(result.window).toBe('redemption');
    });

    it('should reject after redemption window ends', () => {
      const now = new Date('2025-01-10T10:00:00Z'); // Well after deadline

      const result = canRedeemClaimPass(
        now,
        startAt,
        endAt,
        graceMinutes,
        redemptionEndsAt,
        'AFTER_EVENT'
      );

      expect(result.allowed).toBe(false);
      expect(result.window).toBe('after');
      expect(result.reason).toBe('Redemption period has ended.');
    });

    it('should reject before event starts', () => {
      const now = new Date('2024-12-31T10:00:00Z'); // Before event

      const result = canRedeemClaimPass(
        now,
        startAt,
        endAt,
        graceMinutes,
        redemptionEndsAt,
        'AFTER_EVENT'
      );

      expect(result.allowed).toBe(false);
      expect(result.window).toBe('before');
      expect(result.reason).toBe('Event has not started yet.');
    });
  });

  describe('canRedeemClaimPass with DURING_EVENT_AND_AFTER mode', () => {
    const startAt = new Date('2025-01-01T10:00:00Z');
    const endAt = new Date('2025-01-01T18:00:00Z');
    const redemptionEndsAt = new Date('2025-01-06T18:00:00Z');
    const graceMinutes = 30;

    it('should allow redemption during event window', () => {
      const now = new Date('2025-01-01T14:00:00Z'); // During event

      const result = canRedeemClaimPass(
        now,
        startAt,
        endAt,
        graceMinutes,
        redemptionEndsAt,
        'DURING_EVENT_AND_AFTER'
      );

      expect(result.allowed).toBe(true);
      expect(result.window).toBe('event');
    });

    it('should allow redemption during grace window', () => {
      const now = new Date('2025-01-01T18:15:00Z'); // During grace

      const result = canRedeemClaimPass(
        now,
        startAt,
        endAt,
        graceMinutes,
        redemptionEndsAt,
        'DURING_EVENT_AND_AFTER'
      );

      expect(result.allowed).toBe(true);
      expect(result.window).toBe('grace');
    });

    it('should allow redemption after event', () => {
      const now = new Date('2025-01-02T10:00:00Z'); // Day after

      const result = canRedeemClaimPass(
        now,
        startAt,
        endAt,
        graceMinutes,
        redemptionEndsAt,
        'DURING_EVENT_AND_AFTER'
      );

      expect(result.allowed).toBe(true);
      expect(result.window).toBe('redemption');
    });
  });

  describe('canRedeemClaimPass with fallback for older events', () => {
    it('should use 5-day fallback when redemptionEndsAt is null', () => {
      const startAt = new Date('2025-01-01T10:00:00Z');
      const endAt = new Date('2025-01-01T18:00:00Z');
      const now = new Date('2025-01-03T10:00:00Z'); // 2 days after event

      const result = canRedeemClaimPass(
        now,
        startAt,
        endAt,
        null,
        null, // No redemptionEndsAt - should use fallback
        'AFTER_EVENT'
      );

      // Should be allowed since now is within 5 days of endAt
      expect(result.allowed).toBe(true);
      expect(result.window).toBe('redemption');
    });

    it('should reject when past fallback deadline', () => {
      const startAt = new Date('2025-01-01T10:00:00Z');
      const endAt = new Date('2025-01-01T18:00:00Z');
      const now = new Date('2025-01-10T10:00:00Z'); // 9 days after event

      const result = canRedeemClaimPass(
        now,
        startAt,
        endAt,
        null,
        null, // No redemptionEndsAt
        'AFTER_EVENT'
      );

      // Should be rejected since now is > 5 days after endAt
      expect(result.allowed).toBe(false);
      expect(result.reason).toBe('Redemption period has ended.');
    });
  });
});

describe('collectableFrom: from when a saved spot can be collected (walk 3.3)', () => {
  const event = { startAt: new Date('2026-12-24T18:00:00Z'), endAt: new Date('2026-12-24T20:00:00Z'), graceMinutes: 15, redemptionMode: 'AFTER_EVENT', redemptionEndsAt: new Date('2026-12-29T20:00:00Z') };
  const from = (at: string, over: object = {}) => collectableFrom({ ...event, ...over }, event.redemptionEndsAt, new Date(at))?.toISOString() ?? null;

  it('is the end of the grace period while that is ahead, and nothing once it can be collected', () => {
    expect(from('2026-12-24T19:00:00Z')).toBe('2026-12-24T20:15:00.000Z');
    expect(from('2026-12-24T20:10:00Z')).toBe('2026-12-24T20:15:00.000Z');
    expect(from('2026-12-24T20:16:00Z')).toBeNull();
    expect(from('2026-12-24T19:00:00Z', { redemptionMode: 'DURING_EVENT_AND_AFTER' })).toBeNull();
  });

  it('is nothing when the window can never open', () => {
    expect(from('2026-12-24T19:00:00Z', { redemptionEndsAt: new Date('2026-12-24T20:15:00Z') })).toBeNull();
  });
});
