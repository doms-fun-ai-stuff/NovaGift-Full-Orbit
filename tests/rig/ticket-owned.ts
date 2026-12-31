import { test as base, type Route } from '@playwright/test';
import type { StudioApi } from './support/api';

// One host and one new event per test. Never search for or close other runs.
type Owner = (host: StudioApi, path: string) => void;
export const test = base.extend<{ ownEvent: Owner }>({
  ownEvent: async ({ browser }, provide) => {
    if (!browser.isConnected()) throw new Error('Browser disconnected before fixture setup');
    const cleanup: Array<() => Promise<void>> = [];
    try {
      await provide((host, path) => {
        cleanup.push(async () => {
          const response = await host.raw<{ event: { status: string }, devices: Array<{ id: string }> }>('GET', path + '/summary');
          if (response.status !== 200) throw new Error('Cannot check private event grants');
          const calls = response.body.devices.map(device => '/devices/' + device.id + '/revoke');
          if (response.body.event.status === 'OPEN') calls.push('/close');
          const results = await Promise.allSettled(calls.map(suffix => host.raw('POST', path + suffix, {})));
          if (!results.every(r => r.status === 'fulfilled' && r.value.status === 200)) throw new Error('Private event cleanup failed');
        });
      });
    } finally {
      for (const release of cleanup) await release();
    }
  },
});

// Preserve the normal URL unless the local review runner started its own fresh API.
export function guestView(route: Route) {
  const url = new URL(route.request().url());
  if (process.env.TICKET_REVIEW_PEER === '1' && url.origin === 'http://127.0.0.1:31543' && url.pathname === '/api/tickets/guest/view') {
    url.port = '30371';
    return route.continue({ url: url.href });
  }
  return route.continue();
}
