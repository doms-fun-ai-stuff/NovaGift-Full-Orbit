/**
 * The app serves /gift/:locator (feature 04) outside the Studio layout, like the other gift links, and shows a
 * signed-out visitor only the generic page there. The page title stays the app's own.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@/test-utils';
import { mockApi, requestsOf } from '@/test/apiMocks';
import App from './App';

describe('the route of a gift to a wallet', () => {
  afterEach(() => {
    cleanup();
    window.history.pushState({}, '', '/');
    vi.unstubAllGlobals();
  });

  it('opens the generic page for a signed-out visitor, with no Studio navigation and no request about the gift', async () => {
    const api = mockApi({});
    document.title = 'NovaGift';
    window.history.pushState({}, '', '/gift/0123456789abcdef0123456789abcdef');
    render(<App />, { withRouter: false });
    const page = await screen.findByTestId('bound-gift-generic');
    expect(page).toHaveTextContent('A gift is waiting.');
    expect(page).toHaveTextContent('Sign in with the wallet it was sent to.');
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByText('Page not found')).toBeNull();
    expect(document.title).toBe('NovaGift');
    expect(requestsOf(api).filter((r) => r.key.includes('/api/bound-gifts'))).toEqual([]);
  });
});
