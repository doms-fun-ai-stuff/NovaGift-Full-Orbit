import { describe, it, expect, afterEach, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@/test-utils';
import { makeTicket, mockApi, requestsOf } from '@/test/apiMocks';
import App from '@/App';
import { openTarget } from '@/lib/openTarget';

function visit(path: string) {
  window.history.pushState({}, '', path);
  render(<App />, { withRouter: false });
}

describe('unknown and retired addresses (bug bash M2)', () => {
  afterEach(() => {
    window.history.pushState({}, '', '/');
    vi.unstubAllGlobals();
  });

  it('shows a Not found page inside the layout, with links home and to Studio', async () => {
    mockApi({});
    visit('/no-such-page');
    expect(await screen.findByTestId('not-found')).toHaveTextContent('Page not found');
    expect(screen.getByRole('link', { name: 'Create a gift' })).toHaveAttribute('href', '/create');
    expect(screen.getByRole('link', { name: 'Studio projects' })).toHaveAttribute('href', '/studio/projects');
    expect(screen.getByRole('img', { name: /NovaGift/i })).toBeInTheDocument(); // the layout is still there
  });

  it('is never blank for debug tools that are switched off, and says how to turn them on in development', async () => {
    mockApi({});
    visit('/debug/swap');
    expect(await screen.findByTestId('not-found')).toHaveTextContent('Debug tools are off. Start the dev server with VITE_ENABLE_DEBUG=true');
  });

  it('explains swapping is not switched on', async () => {
    mockApi({});
    visit('/swap');
    expect(await screen.findByTestId('not-found')).toHaveTextContent('Swapping tokens is not switched on in this build.');
  });

  it.each(['/claim/abc123', '/c/abc123', '/claim/abc123/success', '/fund/abc123', '/open/abc123'])(
    'tells an old envelope link (%s) that gift links now look like /claim-pass/…',
    async (path) => {
      mockApi({});
      visit(path);
      expect(await screen.findByTestId('not-found')).toHaveTextContent('Gift links now look like /claim-pass/');
    },
  );
});

describe('the Open page', () => {
  const origin = 'http://localhost:3000';
  const token = 'a'.repeat(64);

  it('forwards a gift link, a pass token, a ticket link or a ticket code', () => {
    expect(openTarget(`${origin}/claim-pass/${token}`, origin)).toEqual({ to: `/claim-pass/${token}` });
    expect(openTarget(token, origin)).toEqual({ to: `/claim-pass/${token}` });
    expect(openTarget(`${origin}/qr-claim?code=TICKET1`, origin)).toEqual({ to: '/qr-claim?code=TICKET1' });
    expect(openTarget('TICKET1', origin)).toEqual({ to: '/qr-claim?code=TICKET1' });
  });

  it('takes a ticket code in small letters and with spaces around it: the codes are printed in capitals (walk round, 2.3)', () => {
    for (const typed of ['ticket1', '  Ticket1 ', 'TICKET1\n']) expect(openTarget(typed, origin), typed).toEqual({ to: '/qr-claim?code=TICKET1' });
    expect(openTarget(` ${origin}/qr-claim?code=ticket1 `, origin)).toEqual({ to: '/qr-claim?code=TICKET1' });
    // Capitals only: 0 and O, 1 and I are never made of each other, and what is no ticket code stays as it is.
    expect(openTarget('o0i1', origin)).toEqual({ to: '/qr-claim?code=O0I1' });
    expect(openTarget('aB'.repeat(32), origin)).toEqual({ to: `/claim-pass/${'aB'.repeat(32)}` });
  });

  it('a ticket code that is not found can be tried again, with what was typed (walk round, 2.3)', async () => {
    const api = mockApi({ 'GET /api/qr/TICKT1': { status: 404, body: { error: 'code_not_found' } }, 'GET /api/qr/TICKET1': { body: makeTicket() } });
    visit('/open');
    const user = userEvent.setup();
    await user.type(await screen.findByTestId('open-gift-link'), ' tickt1');
    await user.click(screen.getByRole('button', { name: /open now/i }));
    expect(await screen.findByTestId('claim-error')).toHaveTextContent('We could not find this ticket.');
    expect(screen.getByRole('button', { name: 'Go to NovaGift' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    const field = await screen.findByTestId('open-gift-link');
    expect(field).toHaveValue(' tickt1');
    expect(field).toHaveFocus();
    await user.clear(field);
    await user.type(field, 'ticket1{Enter}');
    expect(await screen.findByTestId('claim-amount')).toHaveTextContent('3 XLM');
    expect(requestsOf(api).filter((r) => r.key.startsWith('GET /api/qr/TICK')).map((r) => r.key)).toEqual(['GET /api/qr/TICKT1', 'GET /api/qr/TICKET1']);
  });

  it('forwards the link of a gift to a wallet, and the locator at its end, to the gift page', () => {
    const locator = '0123456789abcdef'.repeat(2); // 32 lower-case hex characters, as the server makes them
    for (const pasted of [`${origin}/gift/${locator}`, `${origin}/gift/${locator}/`, `  /gift/${locator}  `, locator]) {
      expect(openTarget(pasted, origin), pasted.trim()).toEqual({ to: `/gift/${locator}` });
    }
    // Anything else of that length is what it was: a pass token has 64 characters, and no other alphabet makes a locator.
    expect(openTarget(locator.toUpperCase(), origin)).toEqual({ to: `/claim-pass/${locator.toUpperCase()}` });
    expect(openTarget(`${origin}/gift/not-a-locator`, origin)).toEqual({ problem: 'unknown' });
  });

  it('says of every kind of gift link where it comes from, also when what was pasted is none', async () => {
    mockApi({});
    visit('/open');
    expect(await screen.findByRole('heading', { name: 'Check your invitation' })).toBeInTheDocument();
    expect(screen.getByText('A gift arrives by email, or as a link its sender shares with you.')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox', { name: /link or code/i }), 'hello there!');
    await user.click(screen.getByRole('button', { name: /open now/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Paste the link from your gift email (it contains /claim-pass/), the gift link its sender shared with you, or the one from a ticket QR code.'
    );
  });

  it('recognises an old envelope link instead of opening a page that can only fail', () => {
    expect(openTarget(`${origin}/claim/abc123?t=x`, origin)).toEqual({ problem: 'old_envelope' });
    expect(openTarget('https://example.com/whatever', origin)).toEqual({ problem: 'unknown' });
  });
});
