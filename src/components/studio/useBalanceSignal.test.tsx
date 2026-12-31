import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { renderHook } from '@testing-library/react';
import type { Funding, Payout } from '@/api/funding.api';
import { onBalanceChange } from '@/lib/walletBalance';
import { confirmedPayout, GUEST_A, HOST, makeFunding, makePayout } from '@/test/apiMocks';
import { fundingWithConversion, makeAttempt, makeUsdcPayment } from '@/test/conversionMocks';
import { useBalanceSignal } from './useBalanceSignal';

const heard = vi.fn();
let stop: () => void = () => {};
beforeEach(() => {
  heard.mockReset();
  stop = onBalanceChange(HOST, heard);
});
afterEach(() => stop());

type Page = { funding: Funding | null; payouts?: Payout[] };
const open = (initialProps: Page) => renderHook(({ funding, payouts }: Page) => useBalanceSignal(HOST, funding, payouts), { initialProps, wrapper: StrictMode });
const refund = (status: Payout['status']) => makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, status });

describe('useBalanceSignal', () => {
  it('is quiet while nothing is confirmed, and about what had happened before the page was opened', () => {
    const paid: Funding = { ...makeFunding({ funded: 6 }), usdcHistory: [makeUsdcPayment()] };
    const { rerender } = open({ funding: null });
    rerender({ funding: paid });
    rerender({ funding: { ...paid }, payouts: [refund('confirmed'), confirmedPayout()] }); // the payouts are first known a moment later
    rerender({ funding: { ...paid }, payouts: [refund('confirmed'), confirmedPayout({ id: 'job_2', destination: GUEST_A })] });
    expect(heard).not.toHaveBeenCalled();
    const other = open({ funding: fundingWithConversion() });
    other.rerender({ funding: fundingWithConversion({ attempt: makeAttempt('PREPARED') }), payouts: [refund('queued')] });
    other.rerender({ funding: fundingWithConversion({ attempt: makeAttempt('PREPARED') }), payouts: [refund('submitted')] });
    expect(heard).not.toHaveBeenCalled();
  });

  it('speaks once for the conversion, once for the deposit and once for the refund, whatever the page reads in between', () => {
    const converted = fundingWithConversion({ attempt: makeAttempt('CONVERTED') });
    const { rerender } = open({ funding: fundingWithConversion(), payouts: [] });
    rerender({ funding: converted, payouts: [] });
    expect(heard).toHaveBeenCalledTimes(1);
    rerender({ funding: { ...converted }, payouts: [] }); // the page read it again
    expect(heard).toHaveBeenCalledTimes(1);

    // The deposit's own answer, which does not speak of the conversion, then the project's read, which names both.
    const deposited = makeFunding({ funded: 6 });
    rerender({ funding: deposited, payouts: [] });
    expect(heard).toHaveBeenCalledTimes(2);
    rerender({ funding: { ...fundingWithConversion({}, deposited), usdcHistory: [makeUsdcPayment()] }, payouts: [] });
    expect(heard).toHaveBeenCalledTimes(2);

    // A gift goes to somebody else's wallet; the refund comes back to this one, and counts when Stellar has confirmed it.
    rerender({ funding: deposited, payouts: [confirmedPayout(), refund('submitted')] });
    expect(heard).toHaveBeenCalledTimes(2);
    rerender({ funding: deposited, payouts: [confirmedPayout(), refund('confirmed')] });
    expect(heard).toHaveBeenCalledTimes(3);
    rerender({ funding: { ...deposited }, payouts: [confirmedPayout(), refund('confirmed')] });
    expect(heard).toHaveBeenCalledTimes(3);
  });

  it('a conversion that the answer about it tells of, before or without any funding that names it: once, whichever comes first', () => {
    const { result, rerender } = open({ funding: fundingWithConversion({ attempt: makeAttempt('PREPARED') }), payouts: [] });
    // Closed at once, because the event had ended meanwhile: no funding answer will ever name it.
    result.current('att_1');
    result.current('att_1'); // looked at again
    expect(heard).toHaveBeenCalledTimes(1);
    // Where the funding names it as well, that is no second change.
    rerender({ funding: fundingWithConversion({ attempt: makeAttempt('CONVERTED') }), payouts: [] });
    expect(heard).toHaveBeenCalledTimes(1);
    // The page read it first, and the answer comes after.
    rerender({ funding: fundingWithConversion({ attempt: makeAttempt('CONVERTED', { id: 'att_2' }) }), payouts: [] });
    result.current('att_2');
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('hears of a payment from USDC that was finished in another window: conversion and deposit in one reading are one change', () => {
    const { rerender } = open({ funding: fundingWithConversion() });
    rerender({ funding: { ...fundingWithConversion({}, makeFunding({ funded: 6 })), usdcHistory: [makeUsdcPayment()] } });
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
