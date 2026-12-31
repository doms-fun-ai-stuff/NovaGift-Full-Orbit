import { PASS_RECEIPT_POLL } from '@/components/guest/receiptPolling';

/**
 * How often the page of a gift to a wallet looks for a payment that is not confirmed yet.
 *
 * The server allows 30 looks at a gift's link in 5 minutes for each address, shared by every window on it. A
 * payment is normally confirmed a few seconds after the collection, so the first looks are close together; then
 * one every 30 seconds. A window that is open but not the one in use looks once a minute. In the first five
 * minutes that is 17 looks for the window that collected and 5 for a second one, which with each window's first
 * read leaves room for a few reloads.
 */
const LOOKS_AFTER_COLLECT = [2, 2, 2, 3, 3, 4, 6, 8];
const LOOKS_AFTER_REOPEN = [4, 6, 8];
const STEADY_LOOK_S = 30;
const UNFOCUSED_LOOK_S = 60;

/** Milliseconds until the next look, or false once the page stops looking (ten minutes). */
export function nextLookMs(elapsedMs: number, collectedHere: boolean, focused: boolean): number | false {
  if (elapsedMs >= PASS_RECEIPT_POLL.stopAfterMs) return false;
  if (!focused) return UNFOCUSED_LOOK_S * 1000;
  let until = 0;
  for (const seconds of collectedHere ? LOOKS_AFTER_COLLECT : LOOKS_AFTER_REOPEN) {
    until += seconds * 1000;
    if (elapsedMs < until - 500) return seconds * 1000; // half a second of slack for a look that started late
  }
  return STEADY_LOOK_S * 1000;
}
