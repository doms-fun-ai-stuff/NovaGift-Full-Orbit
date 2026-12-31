/** What a guest reads in the keepsake sheet's entry and in the sheet "Save as NFT". */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NftState, NftView } from '@/api/ticketNft';
import { NETWORK_PASSPHRASE } from '@/config/stellar';
import { GUEST_A, GUEST_B, mockApi, TX_HASH } from '@/test/apiMocks';
import { ASK_AGAIN_MS, ASK_LATER_MS, CONFLICT, shortWallet } from './nftFlow';
import NftEntry from './NftEntry';
import SaveAsNft from './SaveAsNft';

vi.mock('./nftWallet', () => ({
  chooseNftWallet: async () => ({ wallet: { address: GUEST_A, type: 'xbull', test: false } }),
  signWithNftWallet: vi.fn(),
  walletReason: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const NFT = 'POST /api/tickets/guest/wallet/nft';
const BANNER = 'Simulation. No blockchain transaction is made.';
const PUBLIC_LINE = 'Optional. A public collectible in your own wallet.';
const SIMULATED_LINE = 'Optional. A simulation: no blockchain is used here.';
/** The server's sentences when nothing can be saved: a real ledger first, then the stand-in. */
const UNAVAILABLE =
  'Save as NFT is not available right now. Your stub and souvenir are safe in NovaPass.';
const SIMULATED_UNAVAILABLE =
  'The simulated save as NFT is not available right now. No blockchain is used. Your stub and souvenir are safe in NovaPass.';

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
const testnet = { ledger: 'testnet', simulated: false, ledgerLabel: 'Stellar Testnet' } as const;

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function renderEntry(nft: NftView) {
  mockApi({ [NFT]: { body: { nft } } });
  return render(<NftEntry edition="edition-1" open={vi.fn()} />);
}

function renderSheet() {
  return render(
    <SaveAsNft
      edition="edition-1"
      timeZone="America/Toronto"
      close={vi.fn()}
      setMessage={vi.fn()}
    />
  );
}

/** The pass page's part in it: its note, which stays until somebody closes it, and the sheet. */
function PageWithNote({ before = '' }: { before?: string }) {
  const [message, setMessage] = useState(before);
  const [shown, setShown] = useState(false);
  return (
    <>
      <p data-testid="note">{message}</p>
      <button onClick={() => setShown(!shown)}>{shown ? 'Close' : 'Open'}</button>
      {shown && (
        <SaveAsNft edition="edition-1" timeZone="America/Toronto" close={vi.fn()} setMessage={setMessage} />
      )}
    </>
  );
}

describe('the entry in the keepsake sheet', () => {
  it('calls a simulation a simulation, and says nothing before the first answer', async () => {
    const { container } = renderEntry(none);
    expect(container).toBeEmptyDOMElement();
    await screen.findByRole('button', { name: 'Save as NFT' });
    expect(screen.getByText(SIMULATED_LINE)).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/public/i);
  });

  it('says "public collectible" when the ledger is not simulated', async () => {
    renderEntry({ ...none, ...testnet });
    expect(await screen.findByText(PUBLIC_LINE)).toBeInTheDocument();
    expect(screen.queryByText(SIMULATED_LINE)).toBeNull();
  });

  it('is only the button on a remembered device with a request', async () => {
    const { container } = renderEntry({ state: 'saved', message: 'Sign in again.' });
    await screen.findByRole('button', { name: 'View NFT status' });
    expect(container).toHaveTextContent(/^View NFT status$/);
  });

  it.each<[string, NftView, string]>([
    ['a simulation', none, SIMULATED_UNAVAILABLE],
    ['a real ledger', { ...none, ...testnet }, UNAVAILABLE],
  ])("is the server's sentence when nothing can be saved, on %s", async (_name, own, message) => {
    const { container } = renderEntry({
      ...own,
      available: false,
      reason: 'ledger_unavailable',
      message,
    });
    await screen.findByText(message);
    expect(container.textContent).toBe(message);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each<[string, NftView]>([
    ['on a remembered device without a request', { state: 'none', message: UNAVAILABLE }],
    ['on such a device in a simulation', { state: 'none', message: SIMULATED_UNAVAILABLE }],
    ['when it is not enabled', { ...none, available: false, reason: 'not_enabled' }],
  ])('is hidden %s', async (_name, nft) => {
    vi.useFakeTimers();
    const { container } = renderEntry(nft);
    await pass(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    [503, 'nft_busy', ASK_AGAIN_MS],
    [429, 'rate_limited', ASK_LATER_MS],
  ])('asks again by itself after %i %s, in %i ms', async (status, error, later) => {
    vi.useFakeTimers();
    const refusal = { status, body: { error, message: 'Not now.' } };
    mockApi({ [NFT]: [refusal, { body: { nft: none } }] });
    const { container } = render(<NftEntry edition="edition-1" open={vi.fn()} />);
    await pass(0);
    await pass(later - 1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(container).toBeEmptyDOMElement();
    await pass(1);
    expect(screen.getByRole('button', { name: 'Save as NFT' })).toBeInTheDocument();
  });
});

describe('the sheet on a remembered device without a live session', () => {
  /** The server's sentences: a real ledger first, then the stand-in. */
  const PENDING = 'A save as NFT is in progress for this keepsake. Sign in again to see it.';
  const PAUSED = 'A save as NFT is paused for this keepsake. Sign in again to see it.';
  const SAVED = 'This keepsake was saved as an NFT. Sign in again to see the details.';
  const UNFINISHED =
    'Saving this keepsake as an NFT did not finish. Your stub and souvenir are safe in NovaPass. Sign in again to see more.';
  const SIMULATED_PENDING =
    'A simulated save is in progress for this keepsake. No blockchain is used. Sign in again to see it.';
  const SIMULATED_PAUSED =
    'A simulated save is paused for this keepsake. No blockchain is used. Sign in again to see it.';
  const SIMULATED_SAVED =
    'A simulated save is on record for this keepsake. No blockchain was used. Sign in again to see the details.';
  const SIMULATED_UNFINISHED =
    'A simulated save of this keepsake did not finish. Your stub and souvenir are safe in NovaPass. Sign in again to see more.';

  it.each<[NftState, string]>([
    ['none', UNAVAILABLE],
    ['none', SIMULATED_UNAVAILABLE],
    ['pending', PENDING],
    ['pending', PAUSED],
    ['saved', SAVED],
    ['failed', UNFINISHED],
    ['blocked', UNFINISHED],
    ['suspended', UNFINISHED],
    ['lost', UNFINISHED],
    ['pending', SIMULATED_PENDING],
    ['pending', SIMULATED_PAUSED],
    ['saved', SIMULATED_SAVED],
    ['failed', SIMULATED_UNFINISHED],
    ['blocked', SIMULATED_UNFINISHED],
    ['suspended', SIMULATED_UNFINISHED],
    ['lost', SIMULATED_UNFINISHED],
  ])('for %s shows only "%s" and never asks again', async (state, message) => {
    vi.useFakeTimers();
    mockApi({ [NFT]: { body: { nft: { state, message } } } });
    const { container } = renderSheet();
    await pass(0);
    expect(container.textContent?.trim()).toBe(message);
    expect(screen.queryByRole('button')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    document.dispatchEvent(new Event('visibilitychange'));
    await pass(10 * 60_000);
    expect(container.textContent?.trim()).toBe(message);
    expect(screen.queryByRole('button')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('stops asking, and takes the details away, when the session ends while pending', async () => {
    vi.useFakeTimers();
    const own = { ...none, available: false, state: 'pending', destination: GUEST_A };
    const answers = [{ ...own, message: 'Saving.' }, { state: 'pending', message: PENDING }];
    mockApi({ [NFT]: answers.map((nft) => ({ body: { nft } })) });
    const { container } = renderSheet();
    await pass(0);
    expect(container).toHaveTextContent('Wallet: ' + shortWallet(GUEST_A));

    await pass(ASK_AGAIN_MS);
    expect(container.textContent?.trim()).toBe(PENDING);
    expect(vi.getTimerCount()).toBe(0);
    await pass(10 * 60_000);
    expect(container.textContent?.trim()).toBe(PENDING);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each<[NftState, string]>([
    ['pending', SIMULATED_PENDING],
    ['saved', SAVED],
  ])('shows only the sentence for %s after a lost answer', async (state, message) => {
    // Time runs by itself here, so that the sheet can be used as in the other tests.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let status: NftView = none;
    const asked: string[] = [];
    mockApi({
      [NFT]: (call) => {
        const { action } = call as { action: string };
        asked.push(action);
        if (action === 'status') return { body: { nft: status } };
        if (action === 'challenge') {
          const challenge = { xdr: 'proof', networkPassphrase: NETWORK_PASSPHRASE, expiresAt: '' };
          return { body: { nft: none, challenge } };
        }
        status = { state, message };
        throw new Error('The connection broke.');
      },
    });
    const { container } = renderSheet();
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save to this wallet' }));
    await screen.findByText(message);
    expect(container.textContent?.trim()).toBe(message);
    expect(screen.queryByRole('button')).toBeNull();

    await pass(10 * 60_000);
    expect(container.textContent?.trim()).toBe(message);
    expect(asked).toEqual(['status', 'challenge', 'request', 'status']);
  });
});

describe('the sheet for the guest', () => {
  it('shows the details of the own request', async () => {
    const own = { ...none, available: false, state: 'saved', destination: GUEST_A };
    const nft = { ...own, editionNumber: 7, walletCheck: 'not_checked', message: 'The sentence.' };
    mockApi({ [NFT]: { body: { nft } } });
    renderSheet();
    await screen.findByText('The sentence.');
    expect(screen.getByText('Wallet: ' + shortWallet(GUEST_A))).toBeInTheDocument();
    expect(screen.getByText('Edition number: 7')).toBeInTheDocument();
    expect(screen.getByText('Ledger: Simulation (no blockchain)')).toBeInTheDocument();
  });

  it("shows the server's message for a paused request", async () => {
    const message = 'Saving is paused. Nothing is being sent right now.';
    const paused = { ...none, available: false, state: 'pending', paused: true, message };
    mockApi({ [NFT]: { body: { nft: { ...paused, destination: GUEST_A } } } });
    const { container } = renderSheet();
    await screen.findByText(message);
    expect(container).not.toHaveTextContent(/saving your keepsake|still saving/i);
  });

  it.each([
    [503, 'nft_busy', 'Please try again in a moment.'],
    [429, 'rate_limited', 'Too many requests. Wait a minute before trying again.'],
  ])("shows the server's sentence for %i above the wallet", async (status, error, message) => {
    mockApi({
      [NFT]: (call) =>
        (call as { action: string }).action === 'challenge'
          ? { status, body: { error, message } }
          : { body: { nft: none } },
    });
    renderSheet();
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save to this wallet' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(
      screen.getByText('This keepsake will be sent to ' + shortWallet(GUEST_A))
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save to this wallet' })).toBeEnabled();
  });

  it('takes back "Nothing was saved." when it is opened again, and no other note of the page', async () => {
    mockApi({ [NFT]: { body: { nft: none } } });
    render(<PageWithNote />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }));
    await screen.findByRole('button', { name: 'Save to this wallet' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByTestId('note')).toHaveTextContent('Nothing was saved.');
    // From here on something can be saved: the note must not stand beside it.
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await screen.findByRole('checkbox');
    expect(screen.getByTestId('note')).toBeEmptyDOMElement();
    cleanup();

    render(<PageWithNote before="Could not display this code." />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await screen.findByRole('checkbox');
    expect(screen.getByTestId('note')).toHaveTextContent('Could not display this code.');
  });

  it('does not cancel on the second click of a double click, and cancels on a single one', async () => {
    const answer = mockApi({ [NFT]: { body: { nft: none } } });
    // The challenge never comes back, so the sheet stays where only Cancel is offered.
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        String(init?.body ?? '').includes('"challenge"')
          ? new Promise<Response>(() => {})
          : answer(input, init)
      )
    );
    renderSheet();
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save to this wallet' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }), { detail: 2 });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose wallet' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }), { detail: 1 });
    expect(await screen.findByRole('button', { name: 'Choose wallet' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('names only the shortened wallet in a conflict', async () => {
    const conflict = { wallet: shortWallet(GUEST_B) };
    const refused = { error: 'destination_conflict', message: CONFLICT, conflict };
    mockApi({
      [NFT]: (body) =>
        (body as { action: string }).action === 'challenge'
          ? { status: 409, body: refused }
          : { body: { nft: none } },
    });
    const { container } = renderSheet();
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save to this wallet' }));
    await screen.findByText(CONFLICT);
    expect(container.textContent).toBe(`${BANNER}${CONFLICT} Wallet: ${shortWallet(GUEST_B)}`);
  });
});

describe('the consent in the sheet', () => {
  const NOTE = 'In this simulation nothing is made public. The sentences below say what saving on a real network would mean.';

  it('on the stand-in says first that nothing of it is made public here', async () => {
    mockApi({ [NFT]: { body: { nft: none } } });
    renderSheet();
    await screen.findByText('Saving is optional.');
    expect(screen.getByTestId('nft-consent-simulated')).toHaveTextContent(NOTE);
  });

  it('on a real ledger stands alone', async () => {
    mockApi({ [NFT]: { body: { nft: { ...none, ...testnet } } } });
    renderSheet();
    await screen.findByText('Saving is optional.');
    expect(screen.queryByTestId('nft-consent-simulated')).toBeNull();
  });

  const SIMULATED_BOX =
    'I understand this is a simulation and optional. On a real network it would be public and permanent.';
  const REAL_BOX = 'I understand this is public, permanent and optional';

  it.each<[string, NftView, string]>([
    ['the stand-in', none, SIMULATED_BOX],
    ['Stellar Testnet', { ...none, ...testnet }, REAL_BOX],
    ['a local network', { ...none, ledger: 'local', simulated: false }, REAL_BOX],
  ])('has a box that says what is agreed to on %s', async (_name, nft, words) => {
    mockApi({ [NFT]: { body: { nft } } });
    renderSheet();
    // The whole name of the only box, so neither text can stand beside the other.
    const box = await screen.findByRole('checkbox', { name: words });
    expect(screen.getAllByRole('checkbox')).toEqual([box]);
    expect(box).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Choose wallet' })).toBeDisabled();
    fireEvent.click(box);
    expect(screen.getByRole('button', { name: 'Choose wallet' })).toBeEnabled();
  });
});

describe('what the sheet says of the request in the wallet', () => {
  const REQUEST =
    "Your wallet will show a request with three 'Manage data' lines. It only proves this wallet is yours. It cannot move funds.";
  const OF_IT = /wallet will show|manage data|only proves|cannot move funds/i;

  /** Looks before a wallet is chosen, and again when the wallet is to be confirmed. */
  async function bothTimes(look: (container: HTMLElement) => void) {
    mockApi({ [NFT]: { body: { nft: none } } });
    const { container } = renderSheet();
    fireEvent.click(await screen.findByRole('checkbox'));
    look(container);
    fireEvent.click(screen.getByRole('button', { name: 'Choose wallet' }));
    await screen.findByRole('button', { name: 'Save to this wallet' });
    look(container);
  }

  it.each<[string, Record<string, string>]>([
    ["a wallet of the guest's own", { VITE_DEV_WALLET: 'false' }],
    [
      "a wallet of the guest's own, although a prompt is off",
      { VITE_DEV_WALLET: 'false', VITE_DEV_WALLET_PROMPT: 'false' },
    ],
  ])('is all there with %s', async (_wallet, settings) => {
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
    await bothTimes((container) => expect(container).toHaveTextContent(REQUEST));
  });

  it.each([undefined, 'false', 'true'])(
    'is nothing with the throwaway test wallet, which signs at once (its prompt: %o)',
    async (prompt) => {
      vi.stubEnv('VITE_DEV_WALLET', 'true');
      if (prompt !== undefined) vi.stubEnv('VITE_DEV_WALLET_PROMPT', prompt);
      await bothTimes((container) => expect(container).not.toHaveTextContent(OF_IT));
    }
  );
});

describe('the proof in the sheet', () => {
  const SIMULATED = 'Simulated ledger. This transaction is not on any blockchain.';
  const COLLECTION = 'CCJL37OB2XFJXSISD4ENOEN6GDCCBFAMIRBOHV7S5FPXH22W4AJNLZJW';
  const EXPLORER = 'https://stellar.expert/explorer/testnet/';
  const local = {
    ledger: 'local',
    simulated: false,
    ledgerLabel: 'Local test network (not public)',
  } as const;
  /** A saved request of the guest's own session on the stand-in. */
  const saved: NftView = {
    ...none,
    available: false,
    state: 'saved',
    editionNumber: 7,
    destination: GUEST_A,
    collection: 'after-hours-pilot',
    txHash: TX_HASH,
    walletCheck: 'not_checked',
    message: 'The sentence.',
  };
  const real: NftView = { ...saved, ...testnet, collection: COLLECTION, walletCheck: 'verified' };

  async function sheetFor(nft: NftView) {
    mockApi({ [NFT]: { body: { nft } } });
    const { container } = renderSheet();
    await screen.findByText(nft.message);
    return container;
  }

  it('on the stand-in is the collection, the transaction and that it is simulated, with no link', async () => {
    const container = await sheetFor(saved);
    expect(screen.getByTestId('nft-proof-collection').textContent).toBe(
      'Simulated collection: after-hours-pilot'
    );
    expect(screen.getByTestId('nft-proof-tx').textContent).toBe(
      `Simulated transaction: ${TX_HASH}`
    );
    expect(screen.getByText(SIMULATED)).toBeInTheDocument();
    expect(container.querySelector('a')).toBeNull();
    // The labels that were there before stay.
    expect(screen.getByText(BANNER)).toBeInTheDocument();
    expect(screen.getByText('Ledger: Simulation (no blockchain)')).toBeInTheDocument();
    expect(
      screen.getByText('The wallet type was not checked in this simulation.')
    ).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/minted|verified|on-chain|stellar/i);
  });

  it.each<[NftState]>([['saved'], ['moved'], ['lost']])(
    'on Stellar Testnet links to the transaction and the collection when %s',
    async (state) => {
      const container = await sheetFor({ ...real, state });
      expect(screen.getByTestId('nft-proof-collection').textContent).toBe(
        `Collection: ${COLLECTION}`
      );
      expect(screen.getByTestId('nft-proof-tx').textContent).toBe(`Transaction: ${TX_HASH}`);
      const links = [
        [screen.getByTestId('nft-proof-tx-link'), EXPLORER + 'tx/' + TX_HASH],
        [screen.getByTestId('nft-proof-collection-link'), EXPLORER + 'contract/' + COLLECTION],
      ] as const;
      for (const [link, href] of links) {
        expect(link).toHaveAttribute('href', href);
        expect(link).toHaveAttribute('target', '_blank');
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        expect(link).toHaveTextContent(/public website/);
      }
      expect(container.querySelectorAll('a')).toHaveLength(2);
      expect(container).not.toHaveTextContent(/simulat/i);
    }
  );

  it.each<[string, Partial<NftView>, string, string]>([
    ['a local network', local, 'Collection', 'Transaction'],
    [
      'a simulation, whatever ledger it names',
      { ledger: 'testnet', simulated: true },
      'Simulated collection',
      'Simulated transaction',
    ],
    [
      'a ledger the server cannot name',
      { ledger: null, ledgerLabel: '' },
      'Collection',
      'Transaction',
    ],
  ])('has no link for %s', async (_name, ledger, collection, transaction) => {
    const container = await sheetFor({ ...real, ...ledger });
    expect(screen.getByTestId('nft-proof-collection').textContent).toBe(
      `${collection}: ${COLLECTION}`
    );
    expect(screen.getByTestId('nft-proof-tx').textContent).toBe(`${transaction}: ${TX_HASH}`);
    expect(container.querySelector('a')).toBeNull();
  });

  it.each<[string, NftView]>([
    ['a pending request', { ...real, state: 'pending', txHash: undefined }],
    ['a pending request, even with a transaction', { ...real, state: 'pending' }],
    ['a failed request, even with a transaction', { ...real, state: 'failed' }],
    ['a saved request without a transaction', { ...real, txHash: undefined }],
    ['the same in a simulation', { ...saved, txHash: undefined }],
  ])('is not shown for %s', async (_name, nft) => {
    const container = await sheetFor(nft);
    expect(screen.queryByTestId(/^nft-proof/)).toBeNull();
    expect(container).not.toHaveTextContent(/collection:|transaction:/i);
    expect(container.querySelector('a')).toBeNull();
  });
});
