/**
 * The whole path behind the sheet with the app's real wallet store and wallet code. Only the
 * wallet kit's package (its chooser and the wallets themselves) and the server are stand-ins.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ModalOptions = {
  onWalletSelected: (option: { id: string }) => Promise<void>;
  onClosed: () => void;
};

const RECENT = '@StellarWalletsKit/usedWalletsIds';
const wallets = vi.hoisted(() => ({
  /** What the guest picks in the chooser; null closes it. */
  pick: 'xbull' as string | null,
  current: '',
  address: '',
  signTx: vi.fn(),
}));

vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: vi.fn().mockImplementation(() => ({
    // Like the kit's own chooser, which writes its list before it reports the choice.
    openModal: async ({ onWalletSelected, onClosed }: ModalOptions) => {
      if (!wallets.pick) return onClosed();
      const recent = JSON.parse(localStorage.getItem(RECENT) ?? '[]') as string[];
      localStorage.setItem(RECENT, JSON.stringify([wallets.pick, ...recent]));
      await onWalletSelected({ id: wallets.pick });
    },
    setWallet: (id: string) => {
      wallets.current = id;
    },
    getPublicKey: async () => wallets.address,
    signTx: wallets.signTx,
  })),
  WalletNetwork: { TESTNET: 'TESTNET', PUBLIC: 'PUBLIC' },
  FREIGHTER_ID: 'freighter',
  FreighterModule: vi.fn(),
  AlbedoModule: vi.fn(),
  xBullModule: vi.fn(),
  RabetModule: vi.fn(),
  LobstrModule: vi.fn(),
  HanaModule: vi.fn(),
}));

import type { NftView } from '@/api/ticketNft';
import { guestStore } from '@/api/tickets';
import { NETWORK_PASSPHRASE } from '@/config/stellar';
import { useWalletStore } from '@/stores/useWalletStore';
import { GUEST_A, GUEST_B, HOST, mockApi, requestsOf } from '@/test/apiMocks';
import {
  ASK_AGAIN_MS,
  ASK_LATER_MS,
  CONFLICT,
  NOTHING_SAVED,
  shortWallet,
  statusLine,
  timeoutLine,
  UNSURE,
} from './nftFlow';
import { useNftKeepsake } from './useNftKeepsake';

const none: NftView = {
  available: true,
  ledger: 'simulated',
  simulated: true,
  ledgerLabel: 'Simulation (no blockchain)',
  state: 'none',
  consentVersion: 'v2',
  consentText: ['Saving is optional.'],
  message: 'You can save this keepsake as an NFT. It is optional.',
};
const saved = (destination: string): NftView => ({
  ...none,
  available: false,
  state: 'saved',
  destination,
  editionNumber: 1,
  message: 'Simulation: edition #1 is recorded for the wallet you chose. No blockchain was used.',
});
const challenged = {
  body: {
    nft: none,
    challenge: {
      xdr: 'challenge-xdr',
      networkPassphrase: NETWORK_PASSPHRASE,
      expiresAt: '2026-12-27T21:05:00Z',
    },
  },
};

type Reply = { status?: number; body?: unknown };
type Answers = Record<'status' | 'challenge' | 'request', () => Reply>;

/** The one endpoint, answering by action. An answer that throws is a connection that broke. */
const serve = (answers: Partial<Answers>) =>
  mockApi({
    'POST /api/tickets/guest/wallet/nft': (body) => {
      const { action } = body as { action: keyof Answers };
      const answer = answers[action];
      if (!answer) throw new Error('Unexpected action: ' + action);
      return answer();
    },
  });

const actionsOf = (api: ReturnType<typeof serve>) =>
  requestsOf(api).map(({ body }) => (body as { action: string }).action);
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const open = () =>
  renderHook(() =>
    useNftKeepsake({ edition: 'edition-1', stepAside: vi.fn(), onAbandoned: vi.fn() })
  );

/** Opens the sheet, agrees and picks a wallet. */
async function choose() {
  const comeBack = vi.fn();
  const { result } = renderHook(() =>
    useNftKeepsake({ edition: 'edition-1', stepAside: () => comeBack, onAbandoned: vi.fn() })
  );
  await waitFor(() => expect(result.current.flow.step).toBe('consent'));
  act(() => result.current.agree(true));
  await act(() => result.current.choose());
  expect(comeBack).toHaveBeenCalledTimes(1);
  return result;
}

const contents = (storage: Storage) =>
  Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? '')
    .sort()
    .map((key) => [key, storage.getItem(key)]);
const kept = () => ({ local: contents(localStorage), session: contents(sessionStorage) });

beforeEach(() => {
  vi.stubEnv('VITE_DEV_WALLET', '');
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  wallets.pick = 'xbull';
  wallets.current = 'lobstr';
  wallets.address = GUEST_A;
  wallets.signTx.mockReset();
  wallets.signTx.mockImplementation(async () => ({ result: 'signed with ' + wallets.current }));

  // An organizer is signed in with LOBSTR in this browser.
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('wallet_type', 'lobstr');
  localStorage.setItem('wallet_connected', 'true');
  localStorage.setItem('wallet_address', HOST);
  localStorage.setItem(RECENT, '["lobstr"]');
  guestStore.set('session', 'guest-session');
  useWalletStore.setState({
    publicKey: HOST,
    connected: true,
    isInstalled: true,
    connecting: false,
    walletType: 'lobstr',
    _initialized: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the wallet an organizer uses in this browser', () => {
  it('is the same in the store and in storage after a guest chooses and saves', async () => {
    const api = serve({
      status: () => ({ body: { nft: none } }),
      challenge: () => challenged,
      request: () => ({ body: { nft: saved(GUEST_A) } }),
    });
    const before = { state: useWalletStore.getState(), kept: kept() };
    const changed = vi.fn();
    const unsubscribe = useWalletStore.subscribe(changed);

    const page = await choose();
    const wallet = { address: GUEST_A, type: 'xbull', test: false };
    expect(page.current.flow).toMatchObject({ step: 'confirm', wallet });
    expect(useWalletStore.getState()).toBe(before.state);
    expect(kept()).toEqual(before.kept);

    await act(() => page.current.save());
    expect(page.current.flow).toMatchObject({ step: 'result', nft: { state: 'saved' } });
    expect(useWalletStore.getState()).toBe(before.state);
    expect(kept()).toEqual(before.kept);
    expect(changed).not.toHaveBeenCalled();
    unsubscribe();

    // The guest's wallet signed the guest's request.
    expect(requestsOf(api).at(-1)?.body).toEqual({
      session: 'guest-session',
      action: 'request',
      edition: 'edition-1',
      destination: GUEST_A,
      consent: 'v2',
      signedXdr: 'signed with xbull',
    });
    // And the organizer's next signature still comes from the organizer's wallet.
    await expect(useWalletStore.getState().signXdr('payment-xdr', HOST)).resolves.toBe(
      'signed with lobstr'
    );
  });

  it('is the same after the guest closes the wallet chooser', async () => {
    serve({ status: () => ({ body: { nft: none } }) });
    wallets.pick = null;
    const before = { state: useWalletStore.getState(), kept: kept() };
    const page = await choose();
    expect(page.current.flow).toMatchObject({ step: 'consent', notice: NOTHING_SAVED });
    expect(useWalletStore.getState()).toBe(before.state);
    expect(kept()).toEqual(before.kept);
  });

  it('is the same when the guest declines in the wallet', async () => {
    serve({ status: () => ({ body: { nft: none } }), challenge: () => challenged });
    wallets.signTx.mockRejectedValueOnce(new Error('User declined access'));
    const before = { state: useWalletStore.getState(), kept: kept() };
    const page = await choose();
    await act(() => page.current.save());
    expect(page.current.flow).toMatchObject({ step: 'consent', notice: NOTHING_SAVED });
    expect(useWalletStore.getState()).toBe(before.state);
    expect(kept()).toEqual(before.kept);
    await expect(useWalletStore.getState().signXdr('payment-xdr', HOST)).resolves.toBe(
      'signed with lobstr'
    );
  });
});

describe('a request whose answer never arrived', () => {
  it.each<[string, () => Reply]>([
    ['the connection broke', () => { throw new Error('The connection broke.'); }],
    ['408', () => ({ status: 408, body: {} })],
    ['500', () => ({ status: 500, body: { error: 'internal' } })],
    ['502 without a body of ours', () => ({ status: 502, body: {} })],
  ])('is never called "%s, nothing was saved": the page asks how it stands', async (_name, lost) => {
    let status: Reply = { body: { nft: none } };
    const api = serve({
      status: () => status,
      challenge: () => challenged,
      request: () => {
        status = { body: { nft: saved(GUEST_A) } }; // the server had done it
        return lost();
      },
    });
    const page = await choose();
    await act(() => page.current.save());
    expect(actionsOf(api)).toEqual(['status', 'challenge', 'request', 'status']);
    expect(page.current.flow).toMatchObject({ step: 'result', notice: '', nft: { state: 'saved' } });
  });

  it('may have arrived, says the page when no request is there yet', async () => {
    serve({ status: () => ({ body: { nft: none } }), challenge: () => challenged, request: () => ({ status: 408, body: {} }) });
    const page = await choose();
    await act(() => page.current.save());
    expect(page.current.flow).toMatchObject({ step: 'consent', notice: UNSURE });
  });
});

describe('a request that exists for another wallet', () => {
  const conflict = { step: 'conflict', wallet: null, otherWallet: shortWallet(GUEST_B) };

  it('is a conflict when the answer was lost and the status is about that wallet', async () => {
    let status: Reply = { body: { nft: none } };
    const api = serve({
      status: () => status,
      challenge: () => challenged,
      request: () => {
        status = { body: { nft: saved(GUEST_B) } };
        throw new Error('The connection broke.');
      },
    });
    const page = await choose();
    await act(() => page.current.save());
    expect(actionsOf(api)).toEqual(['status', 'challenge', 'request', 'status']);
    expect(page.current.flow).toMatchObject(conflict);
    expect(statusLine(page.current.flow)).toBe(CONFLICT);
  });

  it('is a conflict before anything is signed when the challenge is refused', async () => {
    serve({
      status: () => ({ body: { nft: none } }),
      challenge: () => ({
        status: 409,
        body: {
          error: 'destination_conflict',
          message: CONFLICT,
          conflict: { wallet: shortWallet(GUEST_B) },
        },
      }),
    });
    const page = await choose();
    await act(() => page.current.save());
    expect(page.current.flow).toMatchObject(conflict);
    expect(wallets.signTx).not.toHaveBeenCalled();
  });
});

const pending: NftView = { ...saved(GUEST_A), state: 'pending', message: 'Saving.' };
const turnedAway = {
  nft_busy: {
    status: 503,
    body: { error: 'nft_busy', message: 'Please try again in a moment.' },
  },
  rate_limited: {
    status: 429,
    body: {
      error: 'rate_limited',
      message: 'Too many requests. Wait a minute before trying again.',
    },
  },
};

describe.each([
  ['nft_busy', ASK_AGAIN_MS],
  ['rate_limited', ASK_LATER_MS],
] as const)('a call the server turned away with %s', (code, later) => {
  const refusal: Reply = turnedAway[code];
  const sentence = turnedAway[code].body.message;

  it.each(['challenge', 'request'] as const)(
    'leaves the guest on the confirm screen after the %s, and the same button saves',
    async (action) => {
      let refusals = 1;
      const orRefusal = (answer: Reply) => () => (refusals-- > 0 ? refusal : answer);
      const answers = {
        challenge: () => challenged,
        request: (): Reply => ({ body: { nft: saved(GUEST_A) } }),
      };
      const api = serve({
        status: () => ({ body: { nft: none } }),
        ...answers,
        [action]: orRefusal(answers[action]()),
      });
      const page = await choose();
      const chosen = page.current.flow;
      await act(() => page.current.save());
      expect(page.current.flow).toEqual({ ...chosen, notice: sentence });
      expect(page.current.flow.step).toBe('confirm');

      await act(() => page.current.save());
      expect(page.current.flow).toMatchObject({ step: 'result', nft: { state: 'saved' } });
      // It was not taken for a lost answer: the status was read once, on opening.
      expect(actionsOf(api)).toEqual(
        action === 'challenge'
          ? ['status', 'challenge', 'challenge', 'request']
          : ['status', 'challenge', 'request', 'challenge', 'request']
      );
    }
  );

  it('keeps a pending request on screen, in a poll and after "Check again"', async () => {
    let status: Reply = { body: { nft: none } };
    const api = serve({
      status: () => status,
      challenge: () => challenged,
      request: () => ({ body: { nft: pending } }),
    });
    const page = await choose();
    vi.useFakeTimers();
    await act(() => page.current.save());
    const shown = page.current.flow;
    expect(shown).toMatchObject({ step: 'result', nft: pending });

    status = refusal;
    await pass(ASK_AGAIN_MS);
    expect(actionsOf(api)).toEqual(['status', 'challenge', 'request', 'status']);
    expect(page.current.flow).toBe(shown);

    await pass(180_000);
    expect(page.current.flow).toEqual({ ...shown, timedOut: true });
    act(() => page.current.reload());
    await pass(0);
    expect(page.current.flow).toEqual(shown);

    status = { body: { nft: saved(GUEST_A) } };
    await pass(later - 1);
    expect(page.current.flow).toEqual(shown);
    await pass(1);
    expect(page.current.flow).toMatchObject({ step: 'result', nft: { state: 'saved' } });
  });

  it('keeps asking when the sheet has just been opened', async () => {
    vi.useFakeTimers();
    let status = refusal;
    serve({ status: () => status });
    const { result } = open();
    await pass(0);
    expect(result.current.flow.step).toBe('loading');
    expect(statusLine(result.current.flow)).toBe('Checking your keepsake…');
    status = { body: { nft: none } };
    await pass(later - 1);
    expect(result.current.flow.step).toBe('loading');
    await pass(1);
    expect(result.current.flow).toMatchObject({ step: 'consent', notice: '' });
  });

  it('keeps asking after a lost answer, and says nothing about the request meanwhile', async () => {
    let status: Reply = { body: { nft: none } };
    serve({
      status: () => status,
      challenge: () => challenged,
      request: () => {
        status = refusal;
        throw new Error('The connection broke.');
      },
    });
    const page = await choose();
    vi.useFakeTimers();
    await act(() => page.current.save());
    expect(page.current.flow).toMatchObject({ step: 'loading', wallet: { address: GUEST_A } });
    status = { body: { nft: pending } };
    await pass(later);
    expect(page.current.flow).toMatchObject({ step: 'result', nft: pending });
  });
});

describe('what the page says after three minutes', () => {
  afterEach(() => {
    Reflect.deleteProperty(document, 'hidden');
  });

  it('is about its own last look, which can be long ago on a phone that was put away', async () => {
    let status: Reply = { body: { nft: none } };
    const api = serve({ status: () => status, challenge: () => challenged, request: () => ({ body: { nft: pending } }) });
    const page = await choose();
    vi.useFakeTimers();
    await act(() => page.current.save());
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    status = { body: { nft: saved(GUEST_A) } }; // saved while nobody looked
    const reads = actionsOf(api).length;
    await pass(180_000);
    expect(actionsOf(api)).toHaveLength(reads);
    expect(timeoutLine(page.current.flow)).toBe('It was not finished when this page last looked. You can close this and check again later.');
    act(() => page.current.reload());
    await pass(0);
    expect(page.current.flow).toMatchObject({ step: 'result', timedOut: false, nft: { state: 'saved' } });
  });
});

describe('how often one open sheet reads the status by itself', () => {
  it.each<[string, Reply, number]>([
    ['a pending request', { body: { nft: pending } }, 15],
    ['nft_busy', turnedAway.nft_busy, 15],
    ['rate_limited', turnedAway.rate_limited, 8],
  ])('for %s, however often the guest returns to the page', async (_name, status, reads) => {
    vi.useFakeTimers();
    const api = serve({ status: () => status });
    open();
    await pass(0);
    expect(actionsOf(api)).toHaveLength(1);
    for (let second = 1; second < 60; second++) {
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      await pass(1_000);
    }
    // One minute, the read on opening included. The server allows 30 calls.
    expect(actionsOf(api)).toHaveLength(reads);
  });
});
