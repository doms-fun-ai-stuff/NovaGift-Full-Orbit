import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { guestStore } from '@/api/tickets';
import { lateReply, mockApi, requestsOf } from '@/test/apiMocks';
import PassWalletPage from './PassWalletPage';

vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'local-image') } }));
vi.mock('@/contexts/ThemeContext.helpers', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('./visual/PassStage', () => ({ PassStage: () => <div /> }));
vi.mock('@/api/ticketNft', async (o) => ({ ...(await o<object>()), passNftEnabled: () => true }));
const mounts = vi.hoisted(() => ({ up: 0, down: 0 }));
vi.mock('./nft/NftEntry', () => ({
  default: ({ open }: { open: () => void }) => <button onClick={open}>Save as NFT</button>,
}));
vi.mock('./nft/SaveAsNft', async () => {
  const { useEffect } = await import('react');
  function SaveSheet() {
    useEffect(() => {
      mounts.up++;
      return () => {
        mounts.down++;
      };
    }, []);
    return <p>waiting for the wallet</p>;
  }
  return { default: SaveSheet };
});
const path = 'POST /api/tickets/guest/wallet';
const edition = '11111111-1111-4111-8111-111111111111';
const body = (over: { serverTime?: string; status?: string; admitted?: boolean } = {}) => {
  const admitted = over.admitted ?? true;
  return {
    body: {
      serverTime: over.serverTime ?? '2036-12-29T04:59:00Z',
      active: edition,
      holder: 'holder',
      terminal: null,
      passes: [
        {
          edition,
          remembered: false,
          artwork: 0,
          keepsake: admitted ? { version: 1, perk: 'Souvenir' } : null,
          event: {
            id: 'evening',
            name: 'After Hours',
            venue: 'The Hall',
            timeZone: 'America/Toronto',
            startsAt: '2036-12-29T01:00:00Z',
            endsAt: '2036-12-29T05:00:00Z',
            rsvpUntil: '2036-12-29T00:00:00Z',
            status: over.status ?? 'OPEN',
            entrance: null,
            identityCheck: false,
          },
          guest: {
            name: 'Maya',
            status: 'CONFIRMED',
            checkedInAt: admitted ? '2036-12-29T03:00:00Z' : null,
            gate: admitted ? 'West' : null,
            hasKeepsake: admitted,
            code: admitted ? null : 'fixture',
          },
        },
      ],
    },
  };
};
const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
beforeEach(() => {
  mounts.up = 0;
  mounts.down = 0;
  vi.useFakeTimers({
    now: Date.parse('2036-12-29T04:59:00Z'),
    toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'],
  });
  guestStore.set('session', 'fixture');
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  guestStore.remove('session');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function saveSheet() {
  render(
    <MemoryRouter>
      <PassWalletPage />
    </MemoryRouter>
  );
  await tick();
  await tick();
  fireEvent.click(screen.getByText('View keepsake'));
  for (let i = 0; i < 20 && !screen.queryByText('Save as NFT'); i++) await tick(1);
  fireEvent.click(screen.getByText('Save as NFT'));
  for (let i = 0; i < 20 && !screen.queryByText('waiting for the wallet'); i++) await tick(1);
  expect(screen.getByText('waiting for the wallet')).toBeInTheDocument();
}
it('the save sheet stays through a read a minute later', async () => {
  mockApi({
    [path]: [
      body({ serverTime: '2036-12-29T03:30:00Z' }),
      body({ serverTime: '2036-12-29T03:31:00Z' }),
    ],
  });
  await saveSheet();
  await tick(61_000);
  expect(mounts).toEqual({ up: 1, down: 0 });
});
it('the save sheet stays when the event reaches its end by the clock', async () => {
  mockApi({ [path]: [body(), lateReply().route] });
  await saveSheet();
  await tick(61_000);
  expect(screen.queryByText('waiting for the wallet')).toBeInTheDocument();
  expect(mounts).toEqual({ up: 1, down: 0 });
});
it('the save sheet stays when the host ends the event early', async () => {
  mockApi({
    [path]: [
      body({ serverTime: '2036-12-29T03:30:00Z' }),
      body({ serverTime: '2036-12-29T03:31:00Z', status: 'CLOSED' }),
    ],
  });
  await saveSheet();
  await tick(61_000);
  expect(mounts).toEqual({ up: 1, down: 0 });
});
it('coming back to the tab five times in a minute stays inside the twelve reads a guest has', async () => {
  const api = mockApi({
    [path]: [
      body({ admitted: false }),
      body({ admitted: false }),
      ...Array.from({ length: 40 }, (_, i) =>
        body({ admitted: false, serverTime: `2036-12-29T04:59:0${Math.min(9, i)}Z` })
      ),
    ],
  });
  render(
    <MemoryRouter>
      <PassWalletPage />
    </MemoryRouter>
  );
  await tick();
  for (let i = 0; i < 5; i++) {
    fireEvent(document, new Event('visibilitychange'));
    fireEvent.focus(window);
    await tick(1000);
  }

  expect(requestsOf(api).length).toBeLessThanOrEqual(12);
});
