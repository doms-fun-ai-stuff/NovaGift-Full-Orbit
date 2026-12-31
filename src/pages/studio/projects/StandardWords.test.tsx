import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GUEST_A, HOST, makeFunding, makeRecipientRow, makeStandardProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

// A Standard project's own words: the host writes a message and a signature at Prepare funding (review S3).
// They are the host's own message to their own recipients, so nothing limits what they hold here.
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: false }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const PREPARE = 'POST /api/qr/projects/proj_std/standard/prepare';
const nine = (over: Parameters<typeof makeFunding>[0] = {}) => makeFunding({ required: 9, ...over });
/** The project as the server answers it; `words` are what its ledger row stores, once funding was prepared. */
function project(over: { funding?: ReturnType<typeof makeFunding> | null; recipients?: unknown[]; status?: string; words?: { note?: string; senderName?: string }; startsFrom?: unknown } = {}) {
  const response = makeStandardProjectResponse({ funding: over.funding ?? null, recipients: over.recipients, status: over.status });
  const qrEvent = over.funding
    ? { id: 'evt_1', startAt: '2026-12-19T00:00:00Z', endAt: '2026-12-19T00:00:00Z', eventType: 'DIRECT', poolSize: 1, amountAtomic: '90000000', spentAtomic: '0', generated: 0, redeemed: 0, codes: [], metadata: over.words ?? {} }
    : null;
  return { ...response, project: { ...response.project, qrEvent, startsFrom: over.startsFrom ?? null } };
}
const side = (funding: unknown = null) => ({
  'GET /api/qr/projects/proj_std/funding': { body: { funding } },
  'GET /api/outbox/projects/proj_std/payouts': { body: { payouts: [] } },
  ['GET /accounts/' + HOST]: { body: {} },
});
const open = () => renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_std' });
const prepares = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === PREPARE).map((r) => r.body);

describe('a Standard project: the message and the signature at Prepare funding', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('the host writes a message and a signature, and Prepare funding sends both; left empty, the request is as it was', async () => {
    const api = mockApi({
      'GET /api/qr/projects/proj_std': [{ body: project() }, { body: project({ funding: nine(), words: { note: 'Thank you for helping at launch night.', senderName: 'The volunteers desk' } }) }],
      ...side(nine()),
      [PREPARE]: { body: { funding: nine(), totalAtomic: '90000000', recipients: 3 } },
    });
    const user = userEvent.setup();
    open();
    const note = await screen.findByTestId('standard-note');
    expect(note).toHaveValue('');
    expect(screen.getByTestId('standard-sender-name')).toHaveValue('');
    expect(screen.getByLabelText('Message (optional)')).toBe(note);
    expect(screen.getByLabelText('Signed (optional)')).toBe(screen.getByTestId('standard-sender-name'));
    await user.type(note, '  Thank you for helping at launch night. ');
    await user.type(screen.getByTestId('standard-sender-name'), 'The volunteers desk');
    await user.click(screen.getByTestId('standard-prepare-funding'));
    expect(await screen.findByTestId('funding-amount-due')).toHaveTextContent('9 XLM');
    expect(prepares(api)).toEqual([{ note: 'Thank you for helping at launch night.', senderName: 'The volunteers desk' }]);
  });

  // What the email (renderGiftEmail) and the gift's page show; an unsigned gift arrives under the project's own name.
  describe('the host reads under which name the gift arrives (walk round, 3.6)', () => {
    const bound = (n: number) => ({ ...makeRecipientRow(n), email: null, wallet: GUEST_A, metadata: { bound: { network: 'Test SDF Network ; September 2015' } } });
    const named = (name: string, recipients?: unknown[]) => {
      const answer = project({ recipients });
      return { ...answer, project: { ...answer.project, name } };
    };
    const SENDER_LESS = 'A gift to a wallet says that its sender did not add a name.';

    it.each([
      ['every recipient by email', named('Design check'), 'Without a signature the gift arrives as “From Design check”, the name of this project.'],
      ['a name that holds an address is kept back', named('Gift for maya@example.test'), 'Without a signature the gift does not say who sent it.'],
      ['email and wallet', named('Design check', [makeRecipientRow(1), bound(2)]), 'Without a signature the gift arrives as “From Design check”, the name of this project. ' + SENDER_LESS],
      ['only wallets', named('Design check', [bound(1)]), 'Without a signature the gift says that its sender did not add a name.'],
    ])('%s', async (_who, body, words) => {
      mockApi({ 'GET /api/qr/projects/proj_std': { body }, ...side() });
      const user = userEvent.setup();
      open();
      const field = await screen.findByTestId('standard-sender-name');
      expect(screen.getByTestId('standard-arrives-as').textContent).toBe(words);
      expect(field).toHaveAccessibleDescription(words);
      await user.type(field, '  Jules ');
      expect(screen.getByTestId('standard-arrives-as').textContent).toBe('The gift arrives as “From Jules”.');
    });
  });

  it('with nothing typed the prepare request carries no words, exactly as before', async () => {
    const api = mockApi({
      'GET /api/qr/projects/proj_std': [{ body: project() }, { body: project({ funding: nine() }) }],
      ...side(nine()),
      [PREPARE]: { body: { funding: nine(), totalAtomic: '90000000', recipients: 3 } },
    });
    open();
    await userEvent.click(await screen.findByTestId('standard-prepare-funding'));
    await screen.findByTestId('funding-amount-due');
    expect(prepares(api)).toEqual([{}]);
  });

  it('the host may write anything: a number, a name, a link and a date are sent as typed', async () => {
    const api = mockApi({
      'GET /api/qr/projects/proj_std': [{ body: project() }, { body: project({ funding: nine() }) }],
      ...side(nine()),
      [PREPARE]: { body: { funding: nine(), totalAtomic: '90000000', recipients: 3 } },
    });
    const user = userEvent.setup();
    open();
    const words = 'Dear Maya and Lee, doors open at 18:30 on December 24. Details: novagift.app/night';
    await user.type(await screen.findByTestId('standard-note'), words);
    await user.click(screen.getByTestId('standard-prepare-funding'));
    await screen.findByTestId('funding-amount-due');
    expect(prepares(api)).toEqual([{ note: words }]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('after preparing, the fields show what is stored; a changed message is saved by the same request, and a cleared one is removed', async () => {
    const stored = { note: 'Thank you for helping at launch night.', senderName: 'The volunteers desk' };
    const api = mockApi({
      'GET /api/qr/projects/proj_std': { body: project({ funding: nine(), words: stored }) },
      ...side(nine()),
      [PREPARE]: { body: { funding: nine(), totalAtomic: '90000000', recipients: 3 } },
    });
    const user = userEvent.setup();
    open();
    const note = await screen.findByTestId('standard-note');
    expect(note).toHaveValue(stored.note);
    expect(screen.getByTestId('standard-sender-name')).toHaveValue(stored.senderName);
    // Nothing changed: nothing to save.
    expect(screen.queryByTestId('standard-save-words')).not.toBeInTheDocument();
    await user.clear(note);
    await user.type(note, 'See you all in spring.');
    await user.clear(screen.getByTestId('standard-sender-name'));
    await user.click(screen.getByTestId('standard-save-words'));
    await waitFor(() => expect(prepares(api)).toEqual([{ note: 'See you all in spring.', senderName: '' }]));
  });

  it('a signature saved in another tab meanwhile stays: only the message that was changed here is sent', async () => {
    const here = { note: 'Thank you.', senderName: 'The volunteers desk' };
    const there = { ...here, senderName: 'Jules and the volunteers' };
    const api = mockApi({
      'GET /api/qr/projects/proj_std': [{ body: project({ funding: nine(), words: here }) }, { body: project({ funding: nine(), words: there }) }],
      ...side(nine()),
      [PREPARE]: { body: { funding: nine(), totalAtomic: '90000000', recipients: 3 } },
    });
    const user = userEvent.setup();
    open();
    await user.type(await screen.findByTestId('standard-note'), ' See you in spring.');
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(requestsOf(api).filter((r) => r.key === 'GET /api/qr/projects/proj_std').length).toBeGreaterThan(1));
    await waitFor(() => expect(screen.getByTestId('standard-sender-name')).toHaveValue(there.senderName));
    expect(screen.getByTestId('standard-note')).toHaveValue('Thank you. See you in spring.');
    await user.click(screen.getByTestId('standard-save-words'));
    await waitFor(() => expect(prepares(api)).toEqual([{ note: 'Thank you. See you in spring.' }]));
  });

  it('once the first gift was sent the words are fixed: no fields', async () => {
    mockApi({
      'GET /api/qr/projects/proj_std': { body: project({ funding: nine({ funded: 9 }), status: 'ACTIVE', recipients: [1, 2, 3].map((n) => makeRecipientRow(n, { status: 'ISSUED' })), words: { note: 'Thank you.' } }) },
      ...side(nine({ funded: 9 })),
    });
    open();
    await screen.findByTestId('funding-status');
    expect(screen.queryByTestId('standard-note')).not.toBeInTheDocument();
    expect(screen.queryByTestId('standard-sender-name')).not.toBeInTheDocument();
  });

  it('on a draft made by Run it again the notice holds the words until funding is prepared: one place to write them at a time', async () => {
    const startsFrom = { presentation: null, note: 'Thank you all.', senderName: null, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null };
    mockApi({ 'GET /api/qr/projects/proj_std': { body: project({ startsFrom }) }, ...side() });
    open();
    expect(await screen.findByTestId('run-again-edit-words')).toBeInTheDocument();
    expect(screen.queryByTestId('standard-note')).not.toBeInTheDocument();
  });
});

describe('what is on screen is what may be sent', () => {
  afterEach(() => vi.unstubAllGlobals());
  const send = 'POST /api/qr/projects/proj_std/standard/send';
  const funding = nine({ funded: 9 });
  const words = { note: 'Welcome', senderName: 'Jules' };
  const get = 'GET /api/qr/projects/proj_std';

  it('disables Send through a clear, a delayed save and the refresh, then sends the cleared value', async () => {
    const api = mockApi({
      [get]: [{ body: project({ funding, words }) }, { body: project({ funding, words: { senderName: 'Jules' } }) }],
      ...side(funding), [PREPARE]: { body: { funding } }, [send]: { body: { sent: 3, expiresAt: '2027-01-01' } },
    });
    let release!: () => void;
    const wait = new Promise<void>(done => { release = done; });
    vi.stubGlobal('fetch', async (...args: Parameters<typeof api>) => {
      if (String(args[0]).endsWith('/standard/prepare')) await wait;
      return api(...args);
    });
    open();
    const user = userEvent.setup();
    await user.clear(await screen.findByTestId('standard-note'));
    const button = screen.getByTestId('standard-send');
    expect(button).toBeDisabled();
    expect(screen.getByText('Save the message and signature before sending.')).toBeVisible();
    await user.click(screen.getByTestId('standard-save-before-send'));
    expect(button).toBeDisabled();
    expect(screen.getByTestId('standard-note')).toBeDisabled();
    release();
    await waitFor(() => expect(button).toBeEnabled());
    expect(prepares(api)).toEqual([{ note: '' }]);
    await user.click(button);
    expect(requestsOf(api).find(r => r.key === send)?.body).toMatchObject({
      expectedDesign: { note: '', senderName: 'Jules', presentation: { skin: 'silver' } },
    });
  });

  it('refreshes the words after a conflict and waits for a new click', async () => {
    const api = mockApi({
      [get]: [{ body: project({ funding, words }) }, { body: project({ funding, words: { note: 'Updated' } }) }],
      ...side(funding), [send]: { status: 409, body: { error: 'design_changed', message: 'Review the gift.' } },
    });
    open();
    await userEvent.click(await screen.findByTestId('standard-send'));
    await waitFor(() => expect(screen.getByTestId('standard-note')).toHaveValue('Updated'));
    expect(screen.getByTestId('standard-sender-name')).toHaveValue('');
    expect(await screen.findByRole('alert')).toHaveTextContent(/review/i);
    expect(requestsOf(api).filter(r => r.key === send)).toHaveLength(1);
  });

  it('keeps Prepare closed until the Run it again editor is saved or cancelled', async () => {
    const api = mockApi({ [get]: { body: project({ startsFrom: words }) }, ...side() });
    open();
    await userEvent.click(await screen.findByTestId('run-again-edit-words'));
    await userEvent.clear(screen.getByTestId('run-again-note'));
    const button = screen.getByTestId('standard-prepare-funding');
    expect(button).toBeDisabled();
    expect(screen.getByText('Save or cancel the message in Run it again before preparing funding.')).toBeVisible();
    expect(prepares(api)).toEqual([]);
    await userEvent.click(screen.getByTestId('run-again-cancel-words'));
    expect(button).toBeEnabled();
  });
});
