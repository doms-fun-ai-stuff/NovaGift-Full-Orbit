import { readPresentation } from '@/lib/presentation';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  confirmedPayout,
  GUEST_A,
  HOST,
  makeFunding,
  makePayout,
  makeRecipientRow,
  makeStandardProjectResponse,
  mockApi,
  requestsOf,
} from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import { holdDesign } from '@/lib/heldDesign';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const PROJECT = 'GET /api/qr/projects/proj_std';
const routesFor = (funding: ReturnType<typeof makeFunding> | null, extra: Record<string, unknown> = {}, recipients?: unknown[]) => ({
  [PROJECT]: { body: makeStandardProjectResponse({ funding, recipients, status: funding?.fundedAtomic !== '0' ? 'ACTIVE' : 'DRAFT' }) },
  'GET /api/qr/projects/proj_std/funding': { body: { funding } },
  'GET /api/outbox/projects/proj_std/payouts': { body: { payouts: [] } },
  [`GET /accounts/${HOST}`]: { body: {} },
  ...extra,
});
const open = () => renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_std' });
const nine = (over: Parameters<typeof makeFunding>[0] = {}) => makeFunding({ required: 9, ...over });
/** The project once Prepare funding made its ledger, with what the server stored there. */
const prepared = (metadata: Record<string, unknown>) => {
  const made = makeStandardProjectResponse({ funding: nine() });
  const ledger = {
    id: 'evt_1', startAt: '2026-12-19T00:00:00Z', endAt: '2026-12-19T00:00:00Z', eventType: 'DIRECT', poolSize: 1,
    amountAtomic: '90000000', spentAtomic: '0', generated: 0, redeemed: 0, codes: [], metadata,
  };
  return { ...made, project: { ...made.project, qrEvent: ledger } };
};

describe('STANDARD project page', () => {
  afterEach(() => {
    localStorage.removeItem('novagift:project-designs');
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(['project', 'funding', 'project totals'])('S7 · Refresh crosses my Send with a slow %s read and a lost send answer', async slow => {
    const user = userEvent.setup();
    const before = nine({ funded: 9 });
    const after = nine({ funded: 9, reserved: 9 });
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const recipients = [1, 2, 3].map(i => makeRecipientRow(i, {
      status: 'ISSUED', pass: { status: 'ISSUED', expiresAt, redeemedAt: null, walletAddress: null, payout: null },
    }));
    const read = 'GET /api/qr/projects/proj_std/funding';
    const send = 'POST /api/qr/projects/proj_std/standard/send';
    let committed = false;
    const api = mockApi(routesFor(before, {
      [PROJECT]: () => ({ body: makeStandardProjectResponse(committed
        ? { funding: after, recipients, status: 'ACTIVE' } : { funding: before }) }),
      [read]: () => ({ body: { funding: committed ? after : before } }),
      [send]: () => {
        committed = true;
        return { status: 502 };
      },
    }));
    // Refresh starts both reads together. Let one reach the server before Send and the other
    // afterwards. Neither response is inconsistent by itself.
    let resume!: () => void;
    const delayed = new Promise<void>(resolve => { resume = resolve; });
    const late = slow === 'funding' ? read : PROJECT;
    const early = late === PROJECT ? read : PROJECT;
    let refreshing = false;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      // The project route itself can also read draft recipients before Send commits, then read
      // the new funding. In this order both totals are new while every recipient still says draft.
      if (refreshing && slow === 'project totals' && !committed) {
        if ('GET ' + path === PROJECT) {
          const response = await api(input, init);
          const draft = await response.json();
          await delayed;
          return Response.json({ ...draft, funding: after });
        }
        if ('GET ' + path === read) await delayed;
      } else if (refreshing && 'GET ' + path === late) await delayed;
      return api(input, init);
    });
    open();
    await screen.findByTestId('money-updated-ago');
    const count = (key: string) => requestsOf(api).filter(r => r.key === key).length;
    const first = slow === 'project totals' ? PROJECT : early;
    const initial = count(first);
    const projects = count(PROJECT);
    refreshing = true;
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(count(first)).toBe(initial + 1));
    await user.click(screen.getByTestId('standard-send'));
    expect(committed).toBe(true);
    await act(async () => resume());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
    expect.soft(screen.queryAllByText('Sent, waiting for claim')).toHaveLength(3);
    expect.soft(screen.getByTestId('studio-reserved').textContent).toBe('9 XLM');
    expect.soft(screen.getByTestId('studio-available').textContent).toBe('0 XLM');
    expect.soft(screen.queryByTestId('refund-unspent')).toBeNull();
    expect(count(PROJECT)).toBeLessThanOrEqual(projects + 2);
  });

  it('S7 · the link expires between reading its pass and adding up the holds in the same refresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const expiresAt = new Date(Date.now() + 1_000).toISOString();
    const held = makeFunding({ required: 3, funded: 3, reserved: 3 });
    const free = makeFunding({ required: 3, funded: 3 });
    const project = (status: string, funding: typeof held) => ({
      body: makeStandardProjectResponse({
        status: 'ACTIVE', funding,
        recipients: [{ ...makeRecipientRow(1, { status, pass: { status, expiresAt } }), claimPassId: 'pass_1' }],
      }),
    });
    const api = mockApi(routesFor(held, {
      [PROJECT]: [project('ISSUED', held), () => {
        vi.setSystemTime(Date.parse(expiresAt) + 1);
        return project('ISSUED', free);
      }, project('EXPIRED', free)],
      'GET /api/qr/projects/proj_std/funding': [{ body: { funding: held } }, { body: { funding: free } }],
    }));
    open();
    await screen.findByTestId('money-updated-ago');
    expect(screen.getByTestId('studio-reserved')).toHaveTextContent('3 XLM');
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByTestId('refund-unspent');
    vi.useRealTimers();
    expect(screen.getByTestId('recipient-status').textContent).toBe('Expired, not claimed');
    expect(requestsOf(api).filter(r => r.key === PROJECT)).toHaveLength(3);
  });

  it('lists recipients with their total, then prepares funding', async () => {
    const api = mockApi({
      ...routesFor(null),
      [PROJECT]: [{ body: makeStandardProjectResponse() }, { body: makeStandardProjectResponse({ funding: nine() }) }],
      'POST /api/qr/projects/proj_std/standard/prepare': { body: { funding: nine(), totalAtomic: '90000000', recipients: 3 } },
      'GET /api/qr/projects/proj_std/funding': { body: { funding: nine() } },
    });
    const user = userEvent.setup();
    open();
    expect(await screen.findByTestId('standard-total-due')).toHaveTextContent('9 XLM');
    // The total of the gifts, not what is due (review W8): a paid project shows it too, and the list can still change.
    expect(screen.getByRole('heading', { name: /^Recipients/ })).toHaveTextContent('Recipients (3) · Gift total 9 XLM');
    expect(screen.getByText('Preparing adds up the gifts as they are now and gives you the deposit details. You can still change them until the first gift is sent. Prepare again if the total changes.')).toBeInTheDocument();
    expect(screen.getAllByTestId('recipient-row').map((r) => r.getAttribute('data-status'))).toEqual(['draft', 'draft', 'draft']);
    expect(screen.queryByTestId('funding-status')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('standard-prepare-funding'));
    expect(await screen.findByTestId('funding-amount-due')).toHaveTextContent('9 XLM');
    expect(screen.getByTestId('funding-status')).toHaveTextContent('Not funded');
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    expect(requestsOf(api).filter((r) => r.key.endsWith('/standard/prepare'))).toEqual([
      { key: 'POST /api/qr/projects/proj_std/standard/prepare', body: {} },
    ]);
  });

  it('the design chosen when the project was made is named before funding, and stored with it (walk 3.5)', async () => {
    const chosen = { version: 1, assetVersion: 3, wrap: 'card', skin: 'silver', reveal: 'unfold', celebration: 'confetti' } as const;
    holdDesign('proj_std', chosen);
    const api = mockApi({
      ...routesFor(null),
      [PROJECT]: [{ body: makeStandardProjectResponse() }, { body: prepared({ presentation: chosen }) }],
      'POST /api/qr/projects/proj_std/standard/prepare': { body: { funding: nine(), totalAtomic: '90000000', recipients: 3 } },
      'GET /api/qr/projects/proj_std/funding': { body: { funding: nine() } },
    });
    open();
    expect(await screen.findByText('Design: Mountain High')).toBeVisible();
    await userEvent.click(screen.getByTestId('standard-prepare-funding'));
    await screen.findByTestId('funding-amount-due');
    expect(requestsOf(api).filter((r) => r.key.endsWith('/standard/prepare'))).toEqual([
      { key: 'POST /api/qr/projects/proj_std/standard/prepare', body: { presentation: chosen } },
    ]);
    // From here on the project says what its gifts look like, once.
    expect(screen.getAllByText('Design: Mountain High')).toHaveLength(1);
  });

  it('a project without a chosen design names the standard one before funding, and another project\'s choice is not taken for its own', async () => {
    holdDesign('proj_other', { version: 1, assetVersion: 1, skin: 'coral', reveal: 'unfold', celebration: 'starlight' });
    mockApi(routesFor(null));
    open();
    expect(await screen.findByText('Design: Silver')).toBeVisible();
  });

  it('once funding is prepared, what this browser remembers says nothing: the project does', async () => {
    holdDesign('proj_std', { version: 1, assetVersion: 1, skin: 'coral', reveal: 'unfold', celebration: 'starlight' });
    mockApi({ ...routesFor(nine()), [PROJECT]: { body: prepared({}) } });
    open();
    expect(await screen.findByText('Design: Silver')).toBeVisible();
    expect(screen.queryByText('Design: Coral')).toBeNull();
  });

  it('explains a recipient without an email when preparing', async () => {
    mockApi({
      ...routesFor(null),
      'POST /api/qr/projects/proj_std/standard/prepare': { status: 400, body: { error: 'recipient_email_required', ids: ['rec_1'] } },
    });
    open();
    await userEvent.click(await screen.findByTestId('standard-prepare-funding'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Every recipient needs an email address');
  });

  it('contacts are not each offered the whole budget: the field is empty, and the sum is shown against what is left (walk round, 1.7)', async () => {
    mockApi(routesFor(null, { 'GET /api/contacts': { body: { items: ['Omar', 'Tia'].map((name) => ({ id: name, displayName: name, email: name + '@example.test', wallet: null })), total: 2, page: 1, pageSize: 100 } } }, [makeRecipientRow(1)]));
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('add-recipients'));
    await user.click(screen.getByTestId('recipients-mode-contacts'));
    expect(screen.getByTestId('contacts-amount')).toHaveValue('');
    expect(screen.getByTestId('contacts-sum')).toHaveTextContent('Left of the budget: 6 XLM.'); // 9, less the 3 of the one listed
    for (const option of await screen.findAllByTestId('contact-option')) await user.click(option);
    await user.type(screen.getByTestId('contacts-amount'), '6');
    expect(screen.getByTestId('contacts-sum')).toHaveTextContent('2 × 6 XLM = 12 XLM, 6 XLM more than what is left of the budget (6 XLM).');
  });

  it('sends every gift once funded, with a demo expiry in minutes', async () => {
    vi.stubEnv('VITE_DEMO_SHORTCUT', 'true');
    const api = mockApi({
      ...routesFor(nine({ funded: 9 })),
      'POST /api/qr/projects/proj_std/standard/send': { body: { sent: 3, expiresAt: '2026-12-19T15:10:00Z', funding: nine({ funded: 9 }) } },
    });
    const user = userEvent.setup();
    open();
    expect(await screen.findByTestId('funding-status')).toHaveTextContent('Funded');
    // Funding no longer locks the list: it stays editable until the first gift is sent.
    expect(screen.getByTestId('add-recipients')).toBeInTheDocument();
    await user.type(screen.getByTestId('standard-expiry-minutes'), '5');
    await user.click(screen.getByTestId('standard-send'));

    expect(await screen.findByText(/Sent 3 gifts\./)).toBeInTheDocument();
    expect(requestsOf(api).find((r) => r.key.endsWith('/standard/send'))?.body).toEqual({ expectedDesign: { note: '', senderName: '', presentation: readPresentation(null) }, expiresInMinutes: 5, expected: [1, 2, 3].map((n) => ({ email: `guest${n}@example.test`, amountAtomic: '30000000' })) });
  });

  it('the timeline shows Funded once the gifts are paid for, before they are sent, and only while that is so (S36)', async () => {
    // The server keeps the project a DRAFT until its gifts are sent.
    let funding = nine();
    const api = mockApi({
      ...routesFor(funding),
      [PROJECT]: () => ({ body: makeStandardProjectResponse({ funding, status: 'DRAFT' }) }),
      'GET /api/qr/projects/proj_std/funding': () => ({ body: { funding } }),
    });
    open();
    const step = async (name: string) =>
      within((await screen.findByText('Project Timeline')).parentElement as HTMLElement).getByText(name).parentElement;
    const reload = async (next: typeof funding) => {
      const before = requestsOf(api).filter((r) => r.key === PROJECT).length;
      funding = next;
      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await waitFor(() => expect(requestsOf(api).filter((r) => r.key === PROJECT).length).toBeGreaterThan(before));
    };
    expect(await step('Draft')).toHaveTextContent('✓');
    expect(await step('Funded')).toHaveTextContent('2Funded');

    await reload(nine({ funded: 9 }));
    await waitFor(async () => expect(await step('Funded')).toHaveTextContent('✓'));
    expect(await step('Issued')).toHaveTextContent('3Issued');

    // Taken back, or prepared for another list: not funded.
    await reload({ ...nine({ funded: 9, refunded: 9 }), isFullyFunded: false });
    await waitFor(async () => expect(await step('Funded')).toHaveTextContent('2Funded'));
    await reload(makeFunding({ required: 6, funded: 9 }));
    await screen.findByText(/Prepare again before paying/);
    expect(await step('Funded')).toHaveTextContent('2Funded');
  });

  it('a list changed in another tab is refused on Send: the page says so and reads the recipients again', async () => {
    const fresh = [makeRecipientRow(1), makeRecipientRow(2), makeRecipientRow(4)];
    const api = mockApi({
      ...routesFor(nine({ funded: 9 })),
      [PROJECT]: [
        { body: makeStandardProjectResponse({ funding: nine({ funded: 9 }), status: 'ACTIVE' }) },
        { body: makeStandardProjectResponse({ funding: nine({ funded: 9 }), status: 'ACTIVE', recipients: fresh }) },
      ],
      'POST /api/qr/projects/proj_std/standard/send': {
        status: 409,
        body: { error: 'recipients_changed', message: 'The recipients changed since this page was loaded', recipients: [] },
      },
    });
    open();
    expect(await screen.findByTestId('funding-status')).toHaveTextContent('Funded');
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The recipients changed in another tab or window, so nothing was sent. Check the list below, then send again.',
    );
    // The page shows the list as it is now, and the host is still on it.
    await waitFor(() => expect(screen.getByText('guest4@example.test')).toBeInTheDocument());
    expect(screen.queryByText('guest3@example.test')).not.toBeInTheDocument();
    expect(requestsOf(api).filter((req) => req.key === PROJECT).length).toBeGreaterThanOrEqual(2);
    expect(requestsOf(api).find((req) => req.key.endsWith('/standard/send'))?.body).toMatchObject({
      expected: [1, 2, 3].map((n) => ({ email: `guest${n}@example.test`, amountAtomic: '30000000' })),
    });
    expect(screen.getByTestId('standard-send')).toBeInTheDocument();
  });

  it('a double click on Send emails every gift once', async () => {
    const api = mockApi({
      ...routesFor(nine({ funded: 9 })),
      'POST /api/qr/projects/proj_std/standard/send': { body: { sent: 3, expiresAt: '2026-12-26T15:00:00Z', funding: nine({ funded: 9 }) } },
    });
    open();
    expect(await screen.findByTestId('funding-status')).toHaveTextContent('Funded');
    const send = screen.getByTestId('standard-send');
    act(() => {
      send.click();
      send.click();
    });
    expect(await screen.findByText(/Sent 3 gifts\./)).toBeInTheDocument();
    expect(requestsOf(api).filter((r) => r.key.endsWith('/standard/send'))).toHaveLength(1);
  });

  it('uses whole days without the demo flag, and explains funding_required', async () => {
    const api = mockApi({
      ...routesFor(nine({ funded: 9 })),
      // A refund was taken before sending: the amount is due again, and the answer carries the funding.
      'POST /api/qr/projects/proj_std/standard/send': { status: 409, body: { error: 'funding_required', funding: nine({ funded: 6 }) } },
      // The refresh after the refusal fails, so only the answer's own funding can show the new amount due.
      'GET /api/qr/projects/proj_std/funding': [{ body: { funding: nine({ funded: 9 }) } }, { status: 502, body: { error: 'horizon_unavailable' } }],
    });
    open();
    await screen.findByTestId('funding-status');
    expect(screen.queryByTestId('standard-expiry-minutes')).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Fund this event first');
    expect(requestsOf(api).find((r) => r.key.endsWith('/standard/send'))?.body).toEqual({ expectedDesign: { note: '', senderName: '', presentation: readPresentation(null) }, expiresInMinutes: 10080, expected: [1, 2, 3].map((n) => ({ email: `guest${n}@example.test`, amountAtomic: '30000000' })) });
    // The page shows the funding from the answer (amount due from the server) at once.
    await waitFor(() => expect(screen.getByTestId('funding-status')).toHaveTextContent('Partially funded'));
  });

  it('offers no funding after gifts were sent, even when a refund brings an amount due back', async () => {
    const sentRow = (n: number) =>
      makeRecipientRow(n, { status: 'EXPIRED', pass: { status: 'EXPIRED', expiresAt: '2026-12-19T00:00:00Z', redeemedAt: null, walletAddress: null, payout: null } });
    // An expired gift was refunded: the server now reports 3 XLM due again.
    const refunded = nine({ funded: 9, paid: 6, refunded: 3 });
    const funding = { ...refunded, shortfallAtomic: '30000000', isFullyFunded: false, deposit: refunded.deposit && { ...refunded.deposit, amountDueAtomic: '30000000' } };
    mockApi(routesFor(funding, {}, [sentRow(1), makeRecipientRow(2, { status: 'OPENED' }), makeRecipientRow(3, { status: 'OPENED' })]));
    open();
    expect(await screen.findByTestId('funding-status')).toHaveTextContent('Funding closed');
    expect(screen.getByTestId('funding-closed')).toHaveTextContent('Gifts were sent, so this project takes no more funding.');
    expect(screen.getByTestId('funding-settled')).toHaveTextContent(/Funded9 XLM.*Paid to guests6 XLM.*Refunds requested3 XLM/);
    expect(screen.queryByTestId('fund-with-wallet')).not.toBeInTheDocument();
    expect(screen.queryByTestId('funding-amount-due')).not.toBeInTheDocument();
    expect(screen.queryByTestId('standard-prepare-funding')).not.toBeInTheDocument();
  });

  it('numbers its steps once (no "STEP 1 OF 2" inside step 1) and shows no float line before it exists (Docker review)', async () => {
    mockApi(routesFor(nine({ funded: 0, float: false })));
    open();
    expect(await screen.findByTestId('funding-status')).toHaveTextContent('Not funded');
    expect(screen.queryByText(/STEP 1 OF 2/)).toBeNull();
    expect(screen.getByText('DEPOSIT')).toBeInTheDocument();
    expect(screen.queryByTestId('studio-fee-float')).toBeNull();
    expect(screen.queryByText('Unavailable')).toBeNull();
  });

  it('locks the list once a gift was sent', async () => {
    const sentRow = makeRecipientRow(1, { status: 'ISSUED', pass: { status: 'ISSUED', expiresAt: '2026-12-26T00:00:00Z', redeemedAt: null, walletAddress: null, payout: null } });
    mockApi(routesFor(nine({ funded: 9 }), {}, [sentRow, makeRecipientRow(2), makeRecipientRow(3)]));
    open();
    expect(await screen.findByText(/The list is locked because gifts were sent/)).toBeInTheDocument();
    expect(screen.queryByTestId('add-recipients')).not.toBeInTheDocument();
  });

  it("shows each gift's status, where it was paid and the transaction", async () => {
    const paid = confirmedPayout({ kind: 'GIFT', recipientId: 'rec_2' });
    const recipients = [
      makeRecipientRow(1, { status: 'ISSUED', pass: { status: 'ISSUED', expiresAt: '2026-12-26T00:00:00Z', redeemedAt: null, walletAddress: null, payout: null } }),
      makeRecipientRow(2, { status: 'OPENED', pass: { status: 'REDEEMED', expiresAt: '2026-12-26T00:00:00Z', redeemedAt: '2026-12-19T16:00:00Z', walletAddress: GUEST_A, payout: paid } }),
      makeRecipientRow(3, { status: 'EXPIRED', pass: { status: 'EXPIRED', expiresAt: '2026-12-19T00:00:00Z', redeemedAt: null, walletAddress: null, payout: null } }),
    ];
    mockApi(routesFor(nine({ funded: 9, paid: 3 }), {}, recipients));
    open();
    const rows = await screen.findAllByTestId('recipient-row');
    expect(rows.map((r) => r.getAttribute('data-status'))).toEqual(['issued', 'opened', 'expired']);
    expect(rows.map((r) => within(r).getByTestId('recipient-status').textContent)).toEqual([
      'Sent, waiting for claim',
      'Paid',
      'Expired, not claimed',
    ]);
    expect(within(rows[1]).getByTestId('recipient-tx')).toHaveAttribute('href', paid.explorerUrl);
  });

  it('takes back unspent funds after confirming the exact amount and address', async () => {
    const refund = makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, amountAtomic: '60000000' });
    const api = mockApi({
      ...routesFor(nine({ funded: 9, paid: 3 })),
      'POST /api/qr/projects/proj_std/refund': { body: { refundAtomic: '60000000', payout: refund, funding: nine({ funded: 9, paid: 3, refunded: 6 }) } },
    });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('refund-unspent'));
    const confirm = screen.getByRole('alertdialog', { name: 'Take back unspent funds?' });
    expect(confirm).toHaveTextContent(`Send 6 XLM back to your wallet ${HOST}?`);
    await user.click(screen.getByTestId('refund-confirm'));

    expect(await screen.findByTestId('refund-status')).toHaveTextContent('Refund of 6 XLM: on its way, queued to be sent.');
    // Rewritten for the reviewed amount (queued item 1): the request carries the amount the confirmation showed.
    expect(requestsOf(api).find((r) => r.key.endsWith('/refund'))?.body).toEqual({ expectedRefundAtomic: '60000000' });
  });

  it('a refund whose answer named no reason: nothing is sent again, and the refund shows once the payouts have been read', async () => {
    const refund = makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, amountAtomic: '60000000' });
    const REFUND = 'POST /api/qr/projects/proj_std/refund';
    let taken = false; // the server took the funds back, and then its answer failed
    const funding = () => nine({ funded: 9, paid: 3, refunded: taken ? 6 : 0 });
    const api = mockApi(routesFor(null, {
      [PROJECT]: () => ({ body: makeStandardProjectResponse({ funding: funding(), status: 'ACTIVE' }) }),
      'GET /api/qr/projects/proj_std/funding': () => ({ body: { funding: funding() } }),
      'GET /api/outbox/projects/proj_std/payouts': () => ({ body: { payouts: taken ? [refund] : [] } }),
      [REFUND]: () => {
        taken = true;
        return { status: 500, body: { error: 'internal_server_error', message: 'Something went wrong on our side. Please try again.' } };
      },
    }));
    let answer!: () => void;
    const slow = new Promise<void>((resolve) => { answer = resolve; });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (taken && new URL(String(input), 'http://localhost').pathname.endsWith('/payouts')) await slow;
      return api(input, init);
    });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));

    const words = 'We could not confirm whether the funds were taken back. Check for a new refund before trying again.';
    expect(await screen.findByText(words)).toBeVisible();
    expect(screen.queryByTestId('refund-confirm')).toBeNull();
    expect(screen.queryByTestId('refund-status'), 'not read yet: there is no refund to point at').toBeNull();
    await act(async () => answer());
    expect(await screen.findByTestId('refund-status')).toHaveTextContent('Refund of 6 XLM: on its way, queued to be sent.');
    expect(screen.queryByTestId('refund-unspent'), 'nothing is left to take back').toBeNull();
    expect(requestsOf(api).filter((r) => r.key === REFUND).map((r) => r.body)).toEqual([{ expectedRefundAtomic: '60000000' }]);
  });

  it('explains nothing_to_refund', async () => {
    mockApi({
      ...routesFor(nine({ funded: 9, paid: 3 })),
      'POST /api/qr/projects/proj_std/refund': { status: 409, body: { error: 'nothing_to_refund' } },
    });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('There is nothing to take back'));
  });

  it('never shows the funding panel while the recipients no longer match the prepared total (funds review, finding 2)', async () => {
    // Prepared for 9 XLM, then a recipient was edited to 6 XLM: the gifts now add up to 12.
    const recipients = [makeRecipientRow(1), makeRecipientRow(2), makeRecipientRow(3, { amount: '6' })];
    const api = mockApi({
      ...routesFor(nine(), {}, recipients),
      'POST /api/qr/projects/proj_std/standard/prepare': { body: { funding: makeFunding({ required: 12 }), totalAtomic: '120000000', recipients: 3 } },
    });
    const user = userEvent.setup();
    open();
    expect(await screen.findByTestId('standard-prepare-funding')).toHaveTextContent('Prepare funding again');
    expect(screen.getByText(/now add up to 12 XLM, but funding was prepared for 9 XLM/)).toBeInTheDocument();
    expect(screen.queryByTestId('fund-with-wallet')).toBeNull();
    expect(screen.queryByTestId('funding-amount-due')).toBeNull();
    await user.click(screen.getByTestId('standard-prepare-funding'));
    expect(requestsOf(api).filter((r) => r.key.endsWith('/standard/prepare'))).toHaveLength(1);
  });
});
