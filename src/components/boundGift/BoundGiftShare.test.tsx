import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BoundGiftShare, CopyLink } from './BoundGiftShare';

const LINK = 'http://127.0.0.1:30873/gift/0123456789abcdef0123456789abcdef';
/** userEvent installs its own clipboard; this replaces it after setup, as a browser that allows or refuses copying. */
function clipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}

describe('sharing a gift to a wallet (rule G11; check B-3)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('offers Telegram\'s share link with the gift\'s link and a generic sentence, opened in a new tab', () => {
    render(<BoundGiftShare link={LINK} />);
    const telegram = screen.getByTestId('bound-share-telegram');
    const url = new URL(telegram.getAttribute('href') ?? '');
    expect(url.origin + url.pathname).toBe('https://t.me/share/url');
    expect(url.searchParams.get('url')).toBe(LINK);
    expect(url.searchParams.get('text')).toBe('A gift is waiting for you on NovaGift. Open the link and sign in with the wallet it was sent to.');
    expect(telegram).toHaveAttribute('target', '_blank');
    expect(telegram.getAttribute('rel')).toContain('noopener');
    expect(telegram).toHaveTextContent('Share on Telegram');
  });

  it('shows the link itself, selectable, and says that opening Telegram proves nothing and closing it cancels nothing', () => {
    render(<BoundGiftShare link={LINK} />);
    const shown = screen.getByTestId('bound-share-link');
    expect(shown).toHaveTextContent(LINK);
    expect(shown.className).toContain('select-all');
    expect(screen.getByTestId('bound-share')).toHaveTextContent('Opening Telegram does not tell us that anyone received the link, and closing it cancels nothing.');
    expect(screen.getByTestId('bound-share')).toHaveTextContent('The link stays the same however often you share it.');
    expect(screen.getByTestId('bound-share')).not.toHaveTextContent(/\b(sent|delivered)\b/i);
  });

  it('Copy link copies exactly the link and says so', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    clipboard(writeText);
    render(<BoundGiftShare link={LINK} />);
    await user.click(screen.getByTestId('bound-share-copy'));
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(await screen.findByTestId('bound-share-copy')).toHaveTextContent('Link copied');
    expect(screen.queryByTestId('bound-share-copy-failed')).toBeNull();
  });

  it('when copying fails the link is shown to select and copy by hand', async () => {
    const user = userEvent.setup();
    clipboard(async () => {
      throw new Error('denied');
    });
    render(<CopyLink link={LINK} />);
    // On its own (the gift page) the link is not printed until it is needed.
    expect(screen.queryByTestId('bound-share-link')).toBeNull();
    await user.click(screen.getByTestId('bound-share-copy'));
    expect(await screen.findByTestId('bound-share-copy-failed')).toHaveTextContent('Copying did not work in this browser. Select the link and copy it by hand.');
    const shown = screen.getByTestId('bound-share-link');
    expect(shown).toHaveTextContent(LINK);
    expect(shown.className).toContain('select-all');
    expect(screen.getByTestId('bound-share-copy')).toHaveTextContent('Copy link');
  });

  it('a browser with no clipboard at all is a failed copy, not a crash', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    render(<CopyLink link={LINK} />);
    await user.click(screen.getByTestId('bound-share-copy'));
    expect(await screen.findByTestId('bound-share-copy-failed')).toBeVisible();
    expect(screen.getByTestId('bound-share-link')).toHaveTextContent(LINK);
  });
});
