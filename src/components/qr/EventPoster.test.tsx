import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeFunding, makeProjectResponse, mockApi } from '@/test/apiMocks';
import { dayHere } from '@/test/dates';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from '@/pages/studio/projects/ProjectDetails';
import { EventPoster } from './EventPoster';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const GUEST_LINE = 'Scan the personal ticket your host emails or hands you to claim your 3 XLM.';

/**
 * Every ticket is one guest's gift, so nothing on or behind the poster may carry
 * one: no image or drawing a phone could scan, no link, and no ticket code or
 * claim address anywhere in its markup (text, alt text, data attributes).
 */
function expectNoTicketOn(panel: HTMLElement, codes: string[]) {
  expect(panel.querySelectorAll('img, canvas, svg, picture, object, embed, iframe, a, [style*="url("]')).toHaveLength(0);
  const markup = panel.outerHTML;
  expect(markup).not.toMatch(/qr-claim|claim-pass|code=/i);
  for (const code of codes) expect(markup).not.toContain(code);
}

// Only this file's own spies are restored: the shared test setup mocks browser APIs that must stay mocked.
const spies: Array<{ mockRestore: () => void }> = [];
const spy = <T extends { mockRestore: () => void }>(s: T) => (spies.push(s), s);

/** jsdom draws nothing: a stand-in 2D canvas records every text drawn, and downloads are captured. */
function fakeCanvas() {
  const drawn: string[] = [];
  const ctx = {
    font: '', fillStyle: '', textAlign: '', textBaseline: '',
    scale: vi.fn(), fillRect: vi.fn(),
    fillText: vi.fn((text: string) => drawn.push(text)),
    measureText: (text: string) => ({ width: text.length * 7 }),
  };
  spy(vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never));
  spy(vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,iVBORw0KGgo='));
  const downloads: { href: string; download: string }[] = [];
  spy(
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ href: this.href, download: this.download });
    }),
  );
  return { drawn, downloads };
}

describe('EventPoster', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    while (spies.length) spies.pop()!.mockRestore();
  });

  it('prints the event and how guests really get their gift, with no QR code or claim link', () => {
    render(
      <EventPoster event={{ name: 'Volunteer Night', assetCode: 'XLM', amount: '3', startAt: '2026-12-19T18:00:00Z', endAt: '2026-12-19T22:00:00Z' }} />,
    );
    const poster = screen.getByTestId('event-poster');
    expect(poster).toHaveTextContent('Volunteer Night');
    expect(screen.getByTestId('poster-guest-line').textContent).toBe(GUEST_LINE);
    expect(poster).not.toHaveTextContent(/Scan to claim/);
    expectNoTicketOn(poster.parentElement!, []);
    expect(screen.getByRole('button', { name: 'Download PNG' })).toBeInTheDocument();
  });

  it('Download PNG draws the poster\'s own text on a plain canvas and downloads it: nothing else is in the image', async () => {
    const { drawn, downloads } = fakeCanvas();
    render(
      <EventPoster event={{ name: 'Volunteer Night', assetCode: 'XLM', amount: '3', startAt: '2026-12-19T18:00:00Z', endAt: '2026-12-19T22:00:00Z' }} />,
    );
    const shown = [...screen.getByTestId('event-poster').children].map((el) => el.textContent?.trim());
    await userEvent.click(screen.getByRole('button', { name: 'Download PNG' }));
    expect(downloads).toEqual([{ href: 'data:image/png;base64,iVBORw0KGgo=', download: 'Volunteer_Night_poster.png' }]);
    // The drawn lines, joined, are exactly the poster's four lines: name, dates, guest line, NovaGift.
    expect(drawn.join(' ')).toBe(shown.join(' '));
    expect(shown).toEqual(['Volunteer Night', expect.stringMatching(new RegExp(dayHere('2026-12-19T18:00:00Z', 'short') + '.*–.*' + dayHere('2026-12-19T22:00:00Z', 'short'))), GUEST_LINE, 'NovaGift']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('Download PNG says so if the browser cannot draw', async () => {
    spy(vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null));
    render(<EventPoster event={{ name: 'Night', assetCode: 'XLM', amount: '1', startAt: '2026-12-19T18:00:00Z', endAt: '2026-12-19T22:00:00Z' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Download PNG' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Could not create the poster image. Please try again.');
  });

  it('on the event page, carries none of the event\'s tickets (it used to encode ticket 1\'s claim link)', async () => {
    const funding = makeFunding({ funded: 6 });
    mockApi({
      'GET /api/qr/projects/proj_1': { body: makeProjectResponse({ status: 'ACTIVE', funding }) },
      'GET /api/qr/projects/proj_1/funding': { body: { funding } },
      'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
    });
    renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
    const poster = await screen.findByTestId('event-poster');
    // The page lists its two tickets...
    const codes = screen.getAllByTestId('ticket-row').map((row) => row.getAttribute('data-code') ?? '');
    expect(codes).toEqual(['TICKET1', 'TICKET2']);
    // ...and the old poster drew ticket 1's QR code a moment after rendering: give it that moment.
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(screen.getByTestId('poster-guest-line').textContent).toBe(GUEST_LINE);
    expectNoTicketOn(poster.parentElement!, codes);
    // The downloaded image carries none of them either.
    const { drawn, downloads } = fakeCanvas();
    await userEvent.click(screen.getByRole('button', { name: 'Download PNG' }));
    expect(downloads).toHaveLength(1);
    for (const code of codes) expect(drawn.join(' ')).not.toContain(code);
    expect(drawn.join(' ')).not.toMatch(/qr-claim|claim-pass|code=/i);
  });
});
