/**
 * The "Gift emailed" confirmation's expiry line.
 * - First-time-user report D12: in Canadian English the time ends "p.m." and the sentence's own full
 *   stop followed it ("11:35 p.m..").
 * - Review correction (c): an uncollected gift does not come back by itself; the sender takes it back.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { GiftDraft } from '@/lib/giftDraft';
import type { useSendGift } from '@/hooks/useSendGift';
import { starter } from './useDesign';
import { GiftProgress } from './GiftProgress';

type Sender = ReturnType<typeof useSendGift>;
const EXPIRES = '2026-12-23T04:35:00.000Z';
const draft: GiftDraft = {
  amount: '3', email: 'maya@example.test', senderName: 'Jules', note: '', expiresInMinutes: 60,
  owner: 'GOWNER', idempotencyKey: 'k', presentation: starter, projectId: 'proj_gift', sent: { expiresAt: EXPIRES },
};
const sender = { phase: 'sent', draft, funding: null, error: null, step: null, reset: vi.fn() } as unknown as Sender;

/** Renders the confirmation as a browser set to this language and place would. */
function showIn(locale: string) {
  const real = Date.prototype.toLocaleString;
  vi.spyOn(Date.prototype, 'toLocaleString').mockImplementation(function (this: Date, _locales, options) {
    return real.call(this, locale, { ...options, timeZone: 'America/Toronto' });
  });
  render(
    <MemoryRouter>
      <GiftProgress sender={sender} draft={draft} onContinue={vi.fn()} />
    </MemoryRouter>,
  );
  return screen.getByText(/^The link expires/);
}

describe('the expiry line of a sent gift', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads as one sentence in Canadian English: "p.m." is not followed by a second full stop', () => {
    const line = showIn('en-CA');
    expect(line).toHaveTextContent('The link expires Tuesday, December 22, 2026 at 11:35 p.m. If the gift');
    expect(line.textContent).not.toContain('..');
  });

  it('still ends the sentence where the time does not end in a full stop', () => {
    const line = showIn('en-US');
    expect(line).toHaveTextContent('The link expires Tuesday, December 22, 2026 at 11:35 PM. If the gift');
    expect(line.textContent).not.toContain('..');
  });

  it('does not promise that an uncollected gift comes back by itself', () => {
    const line = showIn('en-CA');
    expect(line).toHaveTextContent('If the gift is not collected by then, it does not come back to you by itself: you take it back in Studio.');
    expect(line).not.toHaveTextContent(/returns|returned|refunded/i);
  });
});
