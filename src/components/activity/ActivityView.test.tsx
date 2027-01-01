import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@/test-utils';
import { GUEST_A, HOST, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS, TX_HASH } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';

const { mockBootstrap, mockUseActivity } = vi.hoisted(() => ({
  mockBootstrap: vi.fn(),
  mockUseActivity: vi.fn(),
}));

vi.mock('@/hooks/useStudioAuthBootstrap', () => ({ useStudioAuthBootstrap: mockBootstrap }));
// The older envelope records come from here; the gifts come from the API below.
vi.mock('@/hooks/useActivity', async (original) => ({ ...(await original<typeof import('@/hooks/useActivity')>()), useActivity: mockUseActivity }));

import { ActivityView } from './ActivityView';

const CONNECT = /please connect your wallet to view your activity/i;
const signedIn = { hasSession: true, bootstrapping: false, authError: null, retry: vi.fn() };
const none = { data: { items: [] }, isLoading: false, isError: false, error: null, refetch: vi.fn() };
const PROJECTS = 'GET /api/qr/projects';
const RECEIVED = 'GET /api/activity/received';

const sent = (over: object = {}) => ({
  id: 'p1', ownerWallet: HOST, name: 'Gift for ana@inbox.test', kind: 'STANDARD', status: 'ACTIVE', assetCode: 'XLM', budget: '3', issueAt: '2026-12-20T10:00:00.000Z',
  paidGifts: 1, _count: { recipients: 1 }, ...over,
});
const got = (over: object = {}) => ({
  amountAtomic: '30000000', assetCode: 'XLM', confirmedAt: '2026-12-21T10:00:00.000Z', txHash: TX_HASH, explorerUrl: null,
  senderName: 'Jules', title: 'For the garden', presentation: { version: 1, assetVersion: 3, wrap: 'wax', skin: 'holoBlue', reveal: 'instant', celebration: 'none' }, ...over,
});
const answers = (projects: unknown[], gifts: unknown[]) =>
  mockApi({ [PROJECTS]: { body: { projects } }, [RECEIVED]: { body: { gifts } }, [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, network: 'simulated' } } });
const rows = () => screen.getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent));

beforeEach(() => {
  mockUseActivity.mockReturnValue(none);
  mockBootstrap.mockReturnValue(signedIn);
});
afterEach(() => {
  cleanup();
  signOutHost();
  vi.unstubAllGlobals();
});

describe('ActivityView sign-in state', () => {
  it('asks for a wallet when there is no session and no sign-in running, and asks the server nothing', () => {
    const api = mockApi({});
    mockBootstrap.mockReturnValue({ ...signedIn, hasSession: false });
    render(<ActivityView />);
    expect(screen.getByText(CONNECT)).toBeInTheDocument();
    expect(requestsOf(api)).toEqual([]);
  });

  it('shows signing-in progress instead of the wallet prompt while signing in', () => {
    mockApi({});
    mockBootstrap.mockReturnValue({ ...signedIn, hasSession: false, bootstrapping: true });
    render(<ActivityView />);
    expect(screen.getByText(/signing in with your wallet/i)).toBeInTheDocument();
    expect(screen.queryByText(CONNECT)).not.toBeInTheDocument();
  });

  it('shows activity once the wallet session exists', async () => {
    signInHost();
    answers([], []);
    render(<ActivityView />);
    expect(screen.queryByText(CONNECT)).not.toBeInTheDocument();
    expect(screen.queryByText(/signing in with your wallet/i)).not.toBeInTheDocument();
    expect(await screen.findByText('No activity found')).toBeInTheDocument();
  });
});

describe('the gifts this wallet has sent and received', () => {
  beforeEach(() => signInHost());

  it('lists both, newest first, with one read each', async () => {
    const api = answers([sent()], [got()]);
    render(<ActivityView />);
    await screen.findByRole('table');
    const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
    expect(rows()).toEqual([
      ['↙Received', '3 XLM', 'JulesFor the garden', 'Received', day('2026-12-21T10:00:00.000Z'), 'View'],
      ['↗Sent', '3 XLM', 'Gift for an email address', 'Collected', day('2026-12-20T10:00:00.000Z'), 'Open'],
    ]);
    expect(screen.getByRole('link', { name: 'Open Gift for an email address' })).toHaveAttribute('href', '/studio/projects/p1');
    expect(requestsOf(api).map(({ key }) => key).filter((key) => key !== SETTINGS_KEY).sort()).toEqual([RECEIVED, PROJECTS]);
    expect(screen.queryByText(/No activity found/)).not.toBeInTheDocument();
  });

  it('says of every sent gift how far it is, and leaves out what was not sent', async () => {
    answers(
      [
        sent({ id: 'a', name: 'Waiting', paidGifts: 0 }),
        sent({ id: 'b', name: 'Too late', paidGifts: 0, expiredGifts: 1 }),
        sent({ id: 'c', name: 'Five friends', paidGifts: 2, budget: '15', _count: { recipients: 5 } }),
        sent({ id: 'd', name: 'Not paid yet', status: 'DRAFT' }),
        sent({ id: 'e', name: 'Volunteer night', kind: 'QR_EVENT', budget: '30', paidGifts: undefined, _count: undefined, qrEvent: { startAt: '2026-12-20T10:00:00.000Z', endAt: '2026-12-20T12:00:00.000Z', _count: { codes: 10 }, generated: 10, redeemed: 4, amountAtomic: '30000000', paidAtomic: '120000000' } }),
        sent({ id: 'f', name: 'No tickets made', kind: 'QR_EVENT', _count: undefined, qrEvent: { startAt: '2026-12-20T10:00:00.000Z', endAt: '2026-12-20T12:00:00.000Z', _count: { codes: 0 }, generated: 0 } }),
      ],
      [],
    );
    render(<ActivityView />);
    await screen.findByRole('table');
    expect(rows().map((cells) => [cells[2], cells[1], cells[3]])).toEqual([
      ['Waiting', '3 XLM', 'Not collected yet'],
      ['Too late', '3 XLM', 'Expired'],
      ['Five friends', '15 XLMfor 5 gifts', '2 of 5 collected'],
      ['Volunteer night', '30 XLMfor 10 gifts', '4 of 10 collected'],
    ]);
  });

  // Review 6, S3: tickets are paper; the gifts are those of the pool, and paid means a confirmed payment.
  it('counts the gifts of an event as the Projects page does, with their amount, and leaves out one that was never paid', async () => {
    const event = (id: string, name: string, tickets: number, paid: number, over: object = {}, qr: object = {}) =>
      sent({
        id, name, kind: 'QR_EVENT', budget: '99', paidGifts: undefined, _count: undefined, windowStatus: 'active', ...over,
        qrEvent: { startAt: '2026-12-20T10:00:00.000Z', endAt: '2026-12-20T12:00:00.000Z', poolSize: 2, amountAtomic: '30000000', fundedAtomic: '60000000',
          _count: { codes: tickets }, generated: tickets, redeemed: paid, paidAtomic: String(paid * 30000000), ...qr },
      });
    answers(
      [
        event('a', 'Spare tickets, all paid', 5, 2),
        event('b', 'Spare tickets, one paid', 5, 1),
        event('c', 'One ticket so far', 1, 1),
        event('d', 'Claimed, not paid yet', 2, 0, {}, { redeemed: 2 }),
        event('e', 'Ended and never paid', 5, 0, { status: 'ENDED', windowStatus: 'ended' }, { fundedAtomic: '0' }),
      ],
      [],
    );
    render(<ActivityView />);
    await screen.findByRole('table');
    expect(rows().map((cells) => [cells[2], cells[1], cells[3]])).toEqual([
      ['Spare tickets, all paid', '6 XLMfor 2 gifts', 'All collected'],
      ['Spare tickets, one paid', '6 XLMfor 2 gifts', '1 of 2 collected'],
      ['One ticket so far', '3 XLM', 'Collected'],
      ['Claimed, not paid yet', '6 XLMfor 2 gifts', '0 of 2 collected'],
    ]);
  });

  // The second reviewer of review 6: a place of an event that nobody took, and nobody can take any more, was sent to nobody.
  it('an event that is over sent only what was collected or still can be; the status keeps the whole', async () => {
    const over = (id: string, name: string, gifts: number, tickets: number, paid: number, more: object = {}, qr: object = {}) =>
      sent({
        id, name, kind: 'QR_EVENT', status: 'ENDED', budget: '99', paidGifts: undefined, _count: undefined, windowStatus: 'ended', ...more,
        qrEvent: { startAt: '2026-12-20T10:00:00.000Z', endAt: '2026-12-20T12:00:00.000Z', poolSize: gifts, amountAtomic: '30000000', fundedAtomic: String(gifts * 30000000),
          _count: { codes: tickets }, generated: tickets, redeemed: paid, paidAtomic: String(paid * 30000000), ...qr },
      });
    answers(
      [
        over('a', 'One of five, the rest taken back', 5, 5, 1, {}, { refundedAtomic: '120000000' }),
        over('b', 'Never activated, taken back whole', 2, 2, 0, {}, { refundedAtomic: '60000000' }),
        over('c', 'Never activated, not ended by hand', 2, 2, 0, { status: 'FUNDED' }),
        over('d', 'A saved spot can still be collected', 5, 5, 1, { status: 'ACTIVE', windowStatus: 'redemption-only', savedSpots: 1 }),
        over('e', 'More tickets than gifts', 2, 5, 1),
        over('f', 'Fewer tickets than gifts', 10, 5, 2),
        over('g', 'Every gift collected', 2, 5, 2),
        over('h', 'Open', 5, 5, 1, { status: 'ACTIVE', windowStatus: 'active' }),
        sent({ id: 'i', name: 'A gift by email, too late', paidGifts: 0, expiredGifts: 1 }),
      ],
      [],
    );
    render(<ActivityView />);
    await screen.findByRole('table');
    expect(rows().map((cells) => [cells[2], cells[1], cells[3]])).toEqual([
      ['One of five, the rest taken back', '3 XLM', '1 of 5 collected'],
      ['A saved spot can still be collected', '6 XLMfor 2 gifts', '1 of 5 collected'],
      ['More tickets than gifts', '3 XLM', '1 of 2 collected'],
      ['Fewer tickets than gifts', '6 XLMfor 2 gifts', '2 of 5 collected'],
      ['Every gift collected', '6 XLMfor 2 gifts', 'All collected'],
      ['Open', '15 XLMfor 5 gifts', '1 of 5 collected'],
      ['A gift by email, too late', '3 XLM', 'Expired'],
    ]);
  });

  // Review 6, S4: the server gives an administrator every host's projects.
  it('shows only the projects of the wallet that is signed in', async () => {
    answers([sent({ id: 'a', name: 'Mine' }), sent({ id: 'b', name: 'Of another host', ownerWallet: GUEST_A }), sent({ id: 'c', name: 'Of no wallet', ownerWallet: null })], []);
    render(<ActivityView />);
    await screen.findByRole('table');
    expect(rows().map((cells) => cells[2])).toEqual(['Mine']);
  });

  it('Sent and Received show their own, and ask for nothing again', async () => {
    const api = answers([sent()], [got()]);
    render(<ActivityView />);
    await screen.findByRole('table');
    const asked = requestsOf(api).length;
    fireEvent.click(screen.getByRole('button', { name: 'Sent' }));
    expect(rows().map((cells) => cells[0])).toEqual(['↗Sent']);
    fireEvent.click(screen.getByRole('button', { name: 'Received' }));
    expect(rows().map((cells) => cells[0])).toEqual(['↙Received']);
    expect(requestsOf(api)).toHaveLength(asked);
  });

  it('a received gift opens with its design, its transaction and the network it is on', async () => {
    answers([], [got({ assetCode: 'USDC', amountAtomic: '7450000', senderName: null })]);
    render(<ActivityView />);
    const view = await screen.findByRole('button', { name: 'View the gift from For the garden' });
    expect(rows()[0].slice(1, 3)).toEqual(['0.745 USDC', 'For the garden']);
    fireEvent.click(view);
    const details = screen.getByRole('dialog', { name: 'Gift received' });
    expect(details).toHaveTextContent('0.745 USDC');
    expect(details).toHaveTextContent(TX_HASH);
    expect(await within(details).findByText('Recorded on the local simulation, so there is no public explorer page for it.')).toBeInTheDocument();
    expect(within(details).queryByRole('link')).not.toBeInTheDocument();
    expect(details.querySelector('img')?.getAttribute('src')).toMatch(/holoBlue/i);
    fireEvent.click(within(details).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('on a public network the transaction can be looked up', async () => {
    mockApi({ [PROJECTS]: { body: { projects: [] } }, [RECEIVED]: { body: { gifts: [got({ explorerUrl: 'https://stellar.expert/explorer/testnet/tx/' + TX_HASH })] } } });
    render(<ActivityView />);
    fireEvent.click(await screen.findByRole('button', { name: 'View the gift from Jules' }));
    expect(screen.getByRole('link', { name: 'View on Stellar Expert' })).toHaveAttribute('href', 'https://stellar.expert/explorer/testnet/tx/' + TX_HASH);
    expect(screen.queryByText(/local simulation/)).not.toBeInTheDocument();
  });

  it('with nothing yet, says so in the words of a gift and not of an envelope', async () => {
    answers([], []);
    render(<ActivityView />);
    const empty = (await screen.findByText('No activity found')).parentElement!;
    expect(empty).toHaveTextContent('A gift is listed here once you have sent it, or once its payment to this wallet is confirmed.');
    expect(within(empty).getByRole('link', { name: 'Create a gift' })).toHaveAttribute('href', '/create');
    fireEvent.click(screen.getByRole('button', { name: 'Sent' }));
    expect(empty).toHaveTextContent('This wallet has not sent a gift yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Received' }));
    expect(empty).toHaveTextContent('No gift has been paid to this wallet yet.');
    expect(document.body.textContent).not.toMatch(/envelope/i);
  });

  // Review 6, S8: the sidebar has read the list before the gift was sent, and the page is opened right after.
  it('opened right after a gift, it reads both lists again, and says "none" of nothing while it does', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } });
    queryClient.setQueryData(['studio', 'projects', 'list', 'page'], []);
    queryClient.setQueryData(['activity', 'received'], []);
    const api = answers([sent()], [got()]);
    const answer = api.getMockImplementation()!;
    let go!: () => void;
    const held = new Promise<void>((resolve) => (go = resolve));
    api.mockImplementation(async (...asked) => (await held, answer(...asked)));
    render(<ActivityView />, { queryClient });
    for (const name of ['Sent', 'Received', 'All']) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(screen.getByText('Loading activity...')).toBeVisible();
      expect(document.body).not.toHaveTextContent(/No activity found|has not sent a gift yet|No gift has been paid/);
    }
    go();
    await screen.findByRole('table');
    await waitFor(() => expect(rows().map((cells) => cells[0])).toEqual(['↙Received', '↗Sent']));
  });

  it('says which half could not be read, keeps the other, and never calls it empty', async () => {
    const api = mockApi({ [PROJECTS]: { body: { projects: [sent()] } }, [RECEIVED]: [{ status: 403, body: { error: 'forbidden' } }, { body: { gifts: [got()] } }] });
    render(<ActivityView />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The gifts you received could not be read.');
    expect(rows().map((cells) => cells[0])).toEqual(['↗Sent']);
    fireEvent.click(screen.getByRole('button', { name: 'Received' }));
    expect(screen.queryByText('No activity found')).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(rows().map((cells) => cells[0])).toEqual(['↙Received']));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(requestsOf(api).filter(({ key }) => key === PROJECTS)).toHaveLength(1);
  });

  it('still lists the older envelope records', async () => {
    answers([], []);
    mockUseActivity.mockReturnValue({
      ...none,
      data: { items: [{ id: 'env_1', type: 'sent', amount: '5', currency: 'XLM', from: 'GAAA', to: 'GBBB', status: 'completed', date: '2026-12-01T00:00:00.000Z' }] },
    });
    render(<ActivityView />);
    await screen.findByRole('table');
    expect(rows()[0].slice(0, 4)).toEqual(['↗Sent', '5 XLM', 'GBBB', 'Completed']);
    expect(screen.getByRole('button', { name: 'View the gift for GBBB' })).toBeVisible();
  });
});
