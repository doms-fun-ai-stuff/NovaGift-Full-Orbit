/**
 * After a claim made on this page its result stands where the claim step was. In a low window that place lies out of sight
 * (rehearsal of 30 December 2026: a guest saw only buttons, and not that the gift was paid). It is brought into view, once.
 */
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { cleanup, render, screen } from '@/test-utils';
import { DirectGift } from './PublicGift';

const page = (submitted: boolean, status = 'Gift on its way') => (
  <DirectGift gift={{ amount: '3', assetCode: 'XLM' }} sender="Jules" submitted={submitted} status={status}>
    {submitted ? <p>Payment on its way</p> : <button type="button">Claim 3 XLM</button>}
  </DirectGift>
);
const HEIGHT = 480;
const height = window.innerHeight;
let top = 0;
const scrolled = vi.fn();
let place: MockInstance;
beforeEach(() => {
  window.innerHeight = HEIGHT;
  place = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, top, 300, 200));
  Element.prototype.scrollIntoView = function (this: Element, how) {
    scrolled(this, how);
  };
});
afterEach(() => {
  cleanup();
  scrolled.mockReset();
  place.mockRestore();
  window.innerHeight = height;
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
});

it.each([
  ['below the edge', HEIGHT + 200],
  ['with only its first line above the edge', HEIGHT - 20],
  ['above the edge', -60],
])('brings the result into view when it lies %s, once', (_where, at) => {
  top = at;
  const { rerender } = render(page(false));
  expect(scrolled).not.toHaveBeenCalled();
  rerender(page(true));
  expect(scrolled).toHaveBeenCalledTimes(1);
  expect(scrolled.mock.calls[0]).toEqual([screen.getByText('Payment on its way').parentElement, { block: 'start' }]);
  rerender(page(true, 'Payment confirmed')); // the person may have moved on since: the page does not pull them back
  expect(scrolled).toHaveBeenCalledTimes(1);
});

it('leaves the page where it is when the result can be seen', () => {
  top = 200;
  const { rerender } = render(page(false));
  rerender(page(true));
  expect(scrolled).not.toHaveBeenCalled();
});

it('does not move a page that is opened after the claim', () => {
  top = HEIGHT + 200;
  const { rerender } = render(page(true));
  rerender(page(true, 'Payment confirmed'));
  expect(scrolled).not.toHaveBeenCalled();
});
