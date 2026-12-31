import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUEST_A, HOST } from '@/test/apiMocks';
import { leaveConversionNote, subscribeConversionNote, takeConversionNote } from './conversionNote';
import { forgetOtherWallets, forgetReservationKeys, leaveDepositNote, takeDepositNote } from './reservationKey';

describe('the note about an approved conversion that NovaGift did not send', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => vi.useRealTimers());

  it('is taken once, by the same project and wallet only', () => {
    leaveConversionNote('proj_1', HOST, 'sign_in_ended', 'att_1');
    expect(takeConversionNote('proj_2', HOST, 'att_1')).toBeNull();
    expect(takeConversionNote('proj_1', GUEST_A, 'att_1')).toBeNull();
    expect(takeConversionNote('proj_1', HOST, 'att_1')).toBe('sign_in_ended');
    expect(takeConversionNote('proj_1', HOST, 'att_1')).toBeNull();
  });

  it('is about one conversion: a card that shows another says nothing, and the note does not stay', () => {
    leaveConversionNote('proj_1', HOST, 'panel_left', 'att_1');
    expect(takeConversionNote('proj_1', HOST, 'att_2')).toBeNull();
    expect(takeConversionNote('proj_1', HOST, 'att_1')).toBeNull();
  });

  it("is not the deposit's note, nor the other way round: each speaks of its own approval", () => {
    leaveConversionNote('proj_1', HOST, 'panel_left', 'att_1');
    leaveDepositNote('proj_1', HOST, 'sign_in_ended');
    expect(takeDepositNote('proj_1', HOST)).toBe('sign_in_ended');
    expect(takeConversionNote('proj_1', HOST, 'att_1')).toBe('panel_left');
  });

  it('goes with the wallet: on a sign-out, and when another wallet connects', () => {
    leaveConversionNote('proj_1', HOST, 'panel_left', 'att_1');
    forgetReservationKeys();
    expect(takeConversionNote('proj_1', HOST, 'att_1')).toBeNull();
    leaveConversionNote('proj_1', HOST, 'panel_left', 'att_1');
    forgetOtherWallets(GUEST_A);
    expect(takeConversionNote('proj_1', HOST, 'att_1')).toBeNull();
  });

  it('says nothing any more after a sign-in\'s fifteen minutes, nor when what is stored is not a note', () => {
    vi.useFakeTimers();
    leaveConversionNote('proj_1', HOST, 'panel_left', 'att_1');
    vi.advanceTimersByTime(15 * 60_000 + 1);
    expect(takeConversionNote('proj_1', HOST, 'att_1')).toBeNull();
    leaveConversionNote('proj_1', HOST, 'panel_left', 'att_1');
    for (const name of Object.keys(sessionStorage)) sessionStorage.setItem(name, 'not a note');
    expect(takeConversionNote('proj_1', HOST, 'att_1')).toBeNull();
    expect(Object.keys(sessionStorage), 'and it does not stay').toEqual([]);
  });

  it('a panel already on screen hears of it', () => {
    const heard = vi.fn();
    const stop = subscribeConversionNote('proj_1', heard);
    leaveConversionNote('proj_2', HOST, 'panel_left', 'att_1');
    expect(heard).not.toHaveBeenCalled();
    leaveConversionNote('proj_1', HOST, 'panel_left', 'att_1');
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    leaveConversionNote('proj_1', HOST, 'panel_left', 'att_1');
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
