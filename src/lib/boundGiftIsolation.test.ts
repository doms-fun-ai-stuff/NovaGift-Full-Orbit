/**
 * What the pages of a gift to a wallet read belongs to one wallet session (rule G5; check B-10). The app drops
 * every request of the previous wallet when the wallet changes or the session is lost (lib/walletScopeCache, wired
 * in App.tsx). These requests are among them: they are not on the short list of guest requests that are kept.
 */
import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { GUEST_A } from '@/test/apiMocks';
import { dropWalletQueries } from './walletScopeCache';

describe('the requests of a gift to a wallet go with the wallet', () => {
  it('the recipient\'s private view and the sender\'s record are dropped; a guest\'s emailed link is kept', () => {
    const client = new QueryClient();
    const locator = '0123456789abcdef0123456789abcdef';
    client.setQueryData(['bound-gift', locator, GUEST_A, 0], { access: 'recipient', note: 'private' });
    client.setQueryData(['bound-gifts-sent', 'proj_1'], [{ link: 'x' }]);
    client.setQueryData(['bound-gifts-sent', 'proj_1', 'rec:issued:'], [{ link: 'x' }]);
    client.setQueryData(['claim-pass', 'digest'], { status: 'ISSUED' });
    dropWalletQueries(client);
    expect(client.getQueryData(['bound-gift', locator, GUEST_A, 0])).toBeUndefined();
    expect(client.getQueryData(['bound-gifts-sent', 'proj_1'])).toBeUndefined();
    expect(client.getQueryData(['bound-gifts-sent', 'proj_1', 'rec:issued:'])).toBeUndefined();
    expect(client.getQueryData(['claim-pass', 'digest'])).toEqual({ status: 'ISSUED' });
  });
});
