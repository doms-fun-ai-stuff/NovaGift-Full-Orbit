import { describe, it, expect } from 'vitest';
import { lateVenuePollDelay, PASS_RECEIPT_POLL, receiptPollDelay, TICKET_RECEIPT_POLL, venuePollDelay } from './receiptPolling';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

describe('receiptPollDelay', () => {
  it('checks a ticket every 4 s for the first minute, then every 15 s', () => {
    expect(receiptPollDelay(0, TICKET_RECEIPT_POLL)).toBe(4000);
    expect(receiptPollDelay(59 * SECOND, TICKET_RECEIPT_POLL)).toBe(4000);
    expect(receiptPollDelay(MINUTE, TICKET_RECEIPT_POLL)).toBe(15000);
    expect(receiptPollDelay(9 * MINUTE, TICKET_RECEIPT_POLL)).toBe(15000);
  });

  it('stops after ten minutes', () => {
    expect(receiptPollDelay(10 * MINUTE, TICKET_RECEIPT_POLL)).toBe(false);
    expect(receiptPollDelay(10 * MINUTE, PASS_RECEIPT_POLL)).toBe(false);
  });

  it('keeps rate-limited pass lookups at 15 s throughout', () => {
    expect(receiptPollDelay(0, PASS_RECEIPT_POLL)).toBe(15000);
    expect(receiptPollDelay(5 * MINUTE, PASS_RECEIPT_POLL)).toBe(15000);
  });
});

describe('venue receipt checks', () => {
  it('uses bounded jitter and slows checks across the full payment queue', () => {
    for (const [elapsed, low, high] of [
      [0, 6000, 10000], [30_000, 18000, 30000], [120_000, 40000, 60000], [25 * MINUTE, 60000, 90000],
    ]) {
      expect(venuePollDelay(elapsed)).toBeGreaterThanOrEqual(low);
      expect(venuePollDelay(elapsed)).toBeLessThanOrEqual(high);
    }
    expect(venuePollDelay(30 * MINUTE)).toBe(false);
  });

  it('checks a payout that could not be confirmed only at the late pace, within the same limit (H5)', () => {
    for (const elapsed of [0, 10_000, 2 * MINUTE, 29 * MINUTE]) {
      expect(lateVenuePollDelay(elapsed)).toBeGreaterThanOrEqual(60000);
      expect(lateVenuePollDelay(elapsed)).toBeLessThanOrEqual(90000);
    }
    expect(lateVenuePollDelay(30 * MINUTE)).toBe(false);
    expect(lateVenuePollDelay(10 * MINUTE, TICKET_RECEIPT_POLL.stopAfterMs)).toBe(false);
  });
});
