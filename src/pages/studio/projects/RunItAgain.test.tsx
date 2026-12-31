import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { StartsFrom } from '@/api/runAgain.api';
import { HOST, makeFunding, makeProjectResponse, makeRecipientRow, makeStandardProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import { rememberUnfinishedDraft } from '@/lib/projectDraft';
import ProjectDetails from './ProjectDetails';

// Run it again on the Studio project pages: where the control is, what the new draft shows, and how
// what it starts from is used by the screens that already set up an event or prepare funding. What a
// draft starts from comes from the server with the draft (project.startsFrom); the browser keeps nothing.
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: false }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const CORAL = { version: 1, assetVersion: 1, skin: 'coral', reveal: 'unfold', celebration: 'starlight' } as const;
const CARD = { version: 1, assetVersion: 3, wrap: 'card', skin: 'silver', reveal: 'unfold', celebration: 'confetti' } as const;
const TEMPLATE = 'Thank you for helping at launch night.';
const fromEvent: StartsFrom = { presentation: CORAL, note: null, senderName: null, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null };
const fromStandard: StartsFrom = { presentation: CARD, note: TEMPLATE, senderName: 'The volunteers desk', suggestedAmount: '3', suggestedCount: 2, wordsLeftBehind: null };

/** The draft a QR event becomes: a QR project with no event, as the server stores and returns it, with its start. */
function qrDraft(id: string, startsFrom: StartsFrom | null) {
  const response = makeProjectResponse({ funding: null });
  return { ...response, project: { ...response.project, id, name: 'Volunteer Night, spring', budget: '9', status: 'DRAFT', qrEvent: null, startsFrom } };
}
/** The same project once its event was set up in the wizard. Its start is still stored, as a record. */
function qrSetUp(id: string, startsFrom: StartsFrom | null) {
  const response = makeProjectResponse({ funding: makeFunding({ required: 9 }) });
  return { ...response, project: { ...response.project, id, name: 'Volunteer Night, spring', budget: '9', startsFrom } };
}
function standardDraft(id: string, startsFrom: StartsFrom | null, recipients: unknown[] = [], funding: ReturnType<typeof makeFunding> | null = null) {
  const response = makeStandardProjectResponse({ recipients, funding });
  return { ...response, project: { ...response.project, id, name: 'Thank-you gifts, spring', budget: '6', startsFrom } };
}
const side = (id: string, funding: unknown = null) => ({
  ['GET /api/outbox/projects/' + id + '/payouts']: { body: { payouts: [] } },
  ['GET /api/qr/projects/' + id + '/funding']: { body: { funding } },
  ['GET /api/qr/projects/' + id + '/claim-passes']: { body: { claimPasses: [] } },
  ['GET /accounts/' + HOST]: { body: {} },
});
const openProject = (id: string) => renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/' + id });
/** Anything this browser's storage holds about a draft or what it starts from: there must be none. */
const keptHere = () => Object.entries({ ...localStorage }).filter(([key, value]) => key.includes('run-again') || /startsFrom|suggestedAmount|suggestedCount|presentation/.test(String(value)));
const writes = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => !r.key.startsWith('GET ')).map((r) => r.key);

describe('Run it again on the Studio project pages', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    // Whatever a test did, nothing about a draft was put in this browser's storage.
    expect(keptHere()).toEqual([]);
  });

  it('I-1 a QR event: the control makes a draft and opens it; the draft shows what it starts from; the wizard is filled with the count, amount and design and a schedule of its own', async () => {
    const ended = makeProjectResponse({ status: 'ENDED', funding: makeFunding({ funded: 6, paid: 3, refunded: 3 }) });
    const api = mockApi({
      'GET /api/qr/projects/proj_1': { body: ended },
      ...side('proj_1', ended.funding),
      'POST /api/qr/projects/proj_1/run-again': { body: { project: { id: 'draft_1', name: 'Volunteer Night, spring', kind: 'QR_EVENT', ownerWallet: HOST, startsFrom: fromEvent } } },
      'GET /api/qr/projects/draft_1': [{ body: qrDraft('draft_1', fromEvent) }, { body: qrSetUp('draft_1', fromEvent) }],
      ...side('draft_1', makeFunding({ required: 9 })),
      'POST /api/qr/events': { body: { event: { id: 'evt_2' } } },
      'POST /api/qr/events/evt_2/codes': { body: { created: 3 } },
    });
    const user = userEvent.setup();
    openProject('proj_1');
    await user.click(await screen.findByTestId('run-again'));
    await user.type(screen.getByTestId('run-again-name'), 'Volunteer Night, spring');
    await user.click(screen.getByTestId('run-again-create'));

    // The new draft's own page: what it starts from, and that nothing was sent or paid.
    const notice = await screen.findByTestId('run-again-notice');
    expect(within(notice).getByTestId('run-again-design')).toHaveTextContent('Design: Coral');
    expect(within(notice).getByTestId('run-again-suggestion')).toHaveTextContent('Suggested: 3 gifts of 3 XLM each (9 XLM in all)');
    expect(notice).toHaveTextContent('Nothing has been sent or paid');
    expect(screen.getByTestId('draft-unfinished')).toBeInTheDocument();
    expect(screen.queryByTestId('run-again')).not.toBeInTheDocument();
    // Making and opening it asked the server for one thing that writes: the draft itself.
    expect(writes(api)).toEqual(['POST /api/qr/projects/proj_1/run-again']);
    expect(requestsOf(api).map((r) => r.key)).not.toContain('GET /api/qr/projects/draft_1/funding');

    // Setting it up: the wizard that finishes any draft, filled with the suggestions.
    const before = Date.now();
    await user.click(screen.getByTestId('draft-finish'));
    expect(screen.getByText('QR Event Details')).toBeInTheDocument();
    expect(screen.getByTestId('wizard-pool-size')).toHaveValue(3);
    expect(screen.getByTestId('wizard-amount')).toHaveValue('3');
    await user.click(screen.getByTestId('wizard-next'));
    expect(screen.getByTestId('wizard-skin')).toHaveValue('coral');
    expect(screen.getByTestId('wizard-code-count')).toHaveValue(3);
    await user.click(screen.getByTestId('wizard-submit'));

    expect(await screen.findByTestId('funding-status')).toBeInTheDocument();
    expect(writes(api)).toEqual(['POST /api/qr/projects/proj_1/run-again', 'POST /api/qr/events', 'POST /api/qr/events/evt_2/codes']);
    const event = requestsOf(api).find((r) => r.key === 'POST /api/qr/events')?.body as { startAt: string; endAt: string; presentation: unknown };
    expect(event).toMatchObject({ projectId: 'draft_1', poolSize: 3, amount: '3', presentation: CORAL });
    // A schedule of its own: it starts when the host got to the wizard, never when the earlier event did.
    expect(Math.abs(Date.parse(event.startAt) - before)).toBeLessThan(120_000);
    expect([event.startAt, event.endAt]).not.toContain(ended.project.qrEvent.startAt);
    expect(requestsOf(api).find((r) => r.key === 'POST /api/qr/events/evt_2/codes')?.body).toEqual({ count: 3 });
    // Once the event exists the start has been used: the server still holds it as a record, and the page no longer shows it.
    await waitFor(() => expect(screen.queryByTestId('run-again-notice')).not.toBeInTheDocument());
  });

  it('I-1 a Standard project: the draft shows the design, the message and the suggested gifts, and offers the suggested amount for new recipients', async () => {
    const sent = makeStandardProjectResponse({ status: 'ACTIVE', funding: makeFunding({ required: 9, funded: 9 }), recipients: [1, 2, 3].map((n) => makeRecipientRow(n, { status: 'ISSUED' })) });
    const api = mockApi({
      'GET /api/qr/projects/proj_std': { body: sent },
      ...side('proj_std', sent.funding),
      'POST /api/qr/projects/proj_std/run-again': { body: { project: { id: 'draft_s', name: 'Thank-you gifts, spring', kind: 'STANDARD', ownerWallet: HOST, startsFrom: fromStandard } } },
      'GET /api/qr/projects/draft_s': { body: standardDraft('draft_s', fromStandard) },
      ...side('draft_s'),
      'GET /api/contacts': { body: { items: [], total: 0, page: 1, pageSize: 20 } },
    });
    const user = userEvent.setup();
    openProject('proj_std');
    await user.click(await screen.findByTestId('run-again'));
    await user.type(screen.getByTestId('run-again-name'), 'Thank-you gifts, spring');
    await user.click(screen.getByTestId('run-again-create'));

    const notice = await screen.findByTestId('run-again-notice');
    expect(within(notice).getByTestId('run-again-design')).toHaveTextContent('Design: Mountain High');
    expect(within(notice).getByTestId('run-again-message')).toHaveTextContent('Message: “' + TEMPLATE + '” signed “The volunteers desk”');
    expect(within(notice).getByTestId('run-again-suggestion')).toHaveTextContent('Suggested: 2 gifts of 3 XLM each (6 XLM in all)');
    expect(within(notice).queryByTestId('run-again-left-behind')).not.toBeInTheDocument();
    // An ordinary new draft: no recipients, nothing due, nothing to send, and nothing to run again yet.
    expect(screen.getByText(/No recipients yet/)).toBeInTheDocument();
    expect(screen.getByTestId('standard-total-due')).toHaveTextContent('0 XLM');
    expect(screen.getByTestId('standard-prepare-funding')).toBeDisabled();
    expect(screen.queryByTestId('standard-send')).not.toBeInTheDocument();
    expect(screen.queryByTestId('run-again')).not.toBeInTheDocument();
    expect(writes(api)).toEqual(['POST /api/qr/projects/proj_std/run-again']);

    // The amount offered for a new recipient is the suggested 3 XLM, not the whole 6 XLM budget.
    await user.click(screen.getByTestId('add-recipients'));
    await user.click(screen.getByTestId('recipients-mode-contacts'));
    expect(screen.getByTestId('contacts-amount')).toHaveValue('3');
  });

  it('I-1 a draft opened where this browser kept nothing (another device, or after its site data was cleared) shows the same start: it comes with the draft', async () => {
    mockApi({ 'GET /api/qr/projects/draft_1': { body: qrDraft('draft_1', fromEvent) }, ...side('draft_1') });
    const user = userEvent.setup();
    expect(keptHere()).toEqual([]);
    openProject('draft_1');
    const notice = await screen.findByTestId('run-again-notice');
    expect(within(notice).getByTestId('run-again-design')).toHaveTextContent('Design: Coral');
    expect(within(notice).getByTestId('run-again-suggestion')).toHaveTextContent('Suggested: 3 gifts of 3 XLM each (9 XLM in all)');
    await user.click(screen.getByTestId('draft-finish'));
    expect(screen.getByTestId('wizard-pool-size')).toHaveValue(3);
    expect(screen.getByTestId('wizard-amount')).toHaveValue('3');
    await user.click(screen.getByTestId('wizard-next'));
    expect(screen.getByTestId('wizard-skin')).toHaveValue('coral');
    expect(keptHere()).toEqual([]);
  });

  it('I-5 a Standard draft: preparing funding sends the stored design and message; once the ledger exists the page no longer uses the start', async () => {
    const roster = [makeRecipientRow(1), makeRecipientRow(2)];
    const funding = makeFunding({ required: 6 });
    const api = mockApi({
      'GET /api/qr/projects/draft_s': [{ body: standardDraft('draft_s', fromStandard, roster) }, { body: standardDraft('draft_s', fromStandard, roster, funding) }],
      ...side('draft_s', funding),
      'POST /api/qr/projects/draft_s/standard/prepare': { body: { funding, totalAtomic: '60000000', recipients: 2 } },
    });
    const user = userEvent.setup();
    openProject('draft_s');
    expect(await screen.findByTestId('run-again-notice')).toBeInTheDocument();
    expect(screen.getByTestId('standard-total-due')).toHaveTextContent('6 XLM');
    await user.click(screen.getByTestId('standard-prepare-funding'));
    expect(await screen.findByTestId('funding-amount-due')).toHaveTextContent('6 XLM');
    expect(requestsOf(api).filter((r) => r.key.endsWith('/standard/prepare'))).toEqual([
      { key: 'POST /api/qr/projects/draft_s/standard/prepare', body: { presentation: CARD, note: TEMPLATE, senderName: 'The volunteers desk' } },
    ]);
    await waitFor(() => expect(screen.queryByTestId('run-again-notice')).not.toBeInTheDocument());
    // Funding still has to be paid, by the host, on this draft's own deposit details.
    expect(screen.getByTestId('funding-status')).toHaveTextContent('Not funded');
    expect(screen.getByTestId('standard-send')).toBeDisabled();
  });

  it('the notice says in one sentence when a message was left behind, and why', async () => {
    mockApi({
      'GET /api/qr/projects/draft_s': { body: standardDraft('draft_s', { ...fromStandard, note: null, wordsLeftBehind: 'names_recipient' }) },
      ...side('draft_s'),
    });
    openProject('draft_s');
    const notice = await screen.findByTestId('run-again-notice');
    expect(within(notice).getByTestId('run-again-left-behind')).toHaveTextContent('The earlier message or its signature was not copied, because it names one of the earlier recipients.');
    expect(within(notice).getByTestId('run-again-message')).toHaveTextContent('Signed “The volunteers desk”');
  });

  it('the host can start from a blank draft instead: the server empties the start, the notice goes, and preparing sends no design', async () => {
    const roster = [makeRecipientRow(1), makeRecipientRow(2)];
    const funding = makeFunding({ required: 6 });
    const api = mockApi({
      'GET /api/qr/projects/draft_s': [{ body: standardDraft('draft_s', fromStandard, roster) }, { body: standardDraft('draft_s', null, roster, funding) }],
      ...side('draft_s', funding),
      'DELETE /api/qr/projects/draft_s/run-again': { body: { cleared: true } },
      'POST /api/qr/projects/draft_s/standard/prepare': { body: { funding, totalAtomic: '60000000', recipients: 2 } },
    });
    const user = userEvent.setup();
    openProject('draft_s');
    await user.click(await screen.findByTestId('run-again-discard'));
    await waitFor(() => expect(screen.queryByTestId('run-again-notice')).not.toBeInTheDocument());
    expect(writes(api)).toEqual(['DELETE /api/qr/projects/draft_s/run-again']);
    await user.click(screen.getByTestId('standard-prepare-funding'));
    await screen.findByTestId('funding-amount-due');
    expect(requestsOf(api).find((r) => r.key.endsWith('/standard/prepare'))?.body).toEqual({});
  });

  it('the host edits the message on the draft (review S2): the server stores it, the notice shows it, and preparing sends the edited words with the design', async () => {
    const roster = [makeRecipientRow(1), makeRecipientRow(2)];
    const funding = makeFunding({ required: 6 });
    const edited: StartsFrom = { ...fromStandard, note: 'Thank you all, see you in spring.', senderName: 'The spring desk' };
    const api = mockApi({
      'GET /api/qr/projects/draft_s': [{ body: standardDraft('draft_s', fromStandard, roster) }, { body: standardDraft('draft_s', edited, roster, funding) }],
      ...side('draft_s', funding),
      'PATCH /api/qr/projects/draft_s/run-again': { body: { startsFrom: edited } },
      'POST /api/qr/projects/draft_s/standard/prepare': { body: { funding, totalAtomic: '60000000', recipients: 2 } },
    });
    const user = userEvent.setup();
    openProject('draft_s');
    await user.click(await screen.findByTestId('run-again-edit-words'));
    await user.clear(screen.getByTestId('run-again-note'));
    await user.type(screen.getByTestId('run-again-note'), 'Thank you all, see you in spring.');
    await user.clear(screen.getByTestId('run-again-sender'));
    await user.type(screen.getByTestId('run-again-sender'), 'The spring desk');
    await user.click(screen.getByTestId('run-again-save-words'));
    await waitFor(() => expect(screen.getByTestId('run-again-message')).toHaveTextContent('Message: “Thank you all, see you in spring.” signed “The spring desk”'));
    expect(requestsOf(api).find((r) => r.key.startsWith('PATCH '))).toEqual({ key: 'PATCH /api/qr/projects/draft_s/run-again', body: { note: 'Thank you all, see you in spring.', senderName: 'The spring desk' } });
    await user.click(screen.getByTestId('standard-prepare-funding'));
    await screen.findByTestId('funding-amount-due');
    expect(requestsOf(api).find((r) => r.key.endsWith('/standard/prepare'))?.body).toEqual({ presentation: CARD, note: 'Thank you all, see you in spring.', senderName: 'The spring desk' });
  });

  it('the host leaves the message out alone (review S2): the design and the suggestions stay, and preparing sends the design without words', async () => {
    const roster = [makeRecipientRow(1), makeRecipientRow(2)];
    const funding = makeFunding({ required: 6 });
    const without: StartsFrom = { ...fromStandard, note: null, senderName: null };
    const api = mockApi({
      'GET /api/qr/projects/draft_s': [{ body: standardDraft('draft_s', fromStandard, roster) }, { body: standardDraft('draft_s', without, roster, funding) }],
      ...side('draft_s', funding),
      'PATCH /api/qr/projects/draft_s/run-again': { body: { startsFrom: without } },
      'POST /api/qr/projects/draft_s/standard/prepare': { body: { funding, totalAtomic: '60000000', recipients: 2 } },
    });
    const user = userEvent.setup();
    openProject('draft_s');
    await user.click(await screen.findByTestId('run-again-drop-words'));
    await waitFor(() => expect(screen.queryByTestId('run-again-message')).not.toBeInTheDocument());
    expect(screen.getByTestId('run-again-design')).toHaveTextContent('Design: Mountain High');
    expect(screen.getByTestId('run-again-suggestion')).toHaveTextContent('Suggested: 2 gifts of 3 XLM each (6 XLM in all)');
    expect(requestsOf(api).find((r) => r.key.startsWith('PATCH '))?.body).toEqual({ note: null, senderName: null });
    await user.click(screen.getByTestId('standard-prepare-funding'));
    await screen.findByTestId('funding-amount-due');
    expect(requestsOf(api).find((r) => r.key.endsWith('/standard/prepare'))?.body).toEqual({ presentation: CARD });
  });

  it.each([
    ['with its start', fromEvent],
    ['after its start was emptied', null],
  ])('S4 a QR draft made by Run it again (%s) is not shown as a failed creation: the header and the panel say what is true, and offer the same actions', async (_what, startsFrom) => {
    mockApi({ 'GET /api/qr/projects/draft_1': { body: qrDraft('draft_1', startsFrom) }, ...side('draft_1') });
    openProject('draft_1');
    const panel = await screen.findByTestId('draft-unfinished');
    expect(screen.getByText('New draft • XLM • budget 9 XLM')).toBeInTheDocument();
    expect(panel).toHaveTextContent('NEW DRAFT · EVENT NOT SET UP');
    expect(panel).toHaveTextContent(
      'This draft was started from an earlier project. Its event is not set up yet: it has no schedule and no tickets. Nothing was funded. Set it up here: this draft is completed, no second project is created. Or delete it.',
    );
    expect(panel).not.toHaveTextContent(/stopped|UNFINISHED/i);
    expect(screen.queryByText(/Unfinished draft/)).not.toBeInTheDocument();
    expect(within(panel).getByTestId('draft-finish')).toHaveTextContent('Finish setting up the event');
    expect(within(panel).getByTestId('draft-delete')).toHaveTextContent('Delete draft');
    expect(within(panel).queryByTestId('draft-use-standard')).not.toBeInTheDocument();
  });

  it('S4 every other draft reads exactly as it did: a creation that stopped keeps its header, its heading, its sentence and its three actions, word for word', async () => {
    rememberUnfinishedDraft({ id: 'proj_std', name: 'Team Thanks', budget: '9' });
    mockApi({ 'GET /api/qr/projects/proj_std': { body: makeStandardProjectResponse({ recipients: [] }) }, ...side('proj_std') });
    openProject('proj_std');
    const panel = await screen.findByTestId('draft-unfinished');
    expect(screen.getByText('Unfinished draft • XLM • budget 9 XLM')).toBeInTheDocument();
    expect(panel.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'UNFINISHED DRAFT' +
        'Creating this QR event stopped before its schedule and tickets were set up. Nothing was funded. Finish it here: this draft is completed, no second project is created. Or delete it.' +
        'Finish setting up the event' + 'Use it as a Standard gift project instead' + 'Delete draft',
    );
    expect(screen.queryByText(/New draft/)).not.toBeInTheDocument();
    localStorage.removeItem('novagift:unfinished-drafts');
  });

  it('a draft with no stored start is a plain draft: no notice, and the wizard starts from its usual values', async () => {
    mockApi({ 'GET /api/qr/projects/draft_1': { body: qrDraft('draft_1', null) }, ...side('draft_1') });
    const user = userEvent.setup();
    openProject('draft_1');
    expect(await screen.findByTestId('draft-unfinished')).toBeInTheDocument();
    expect(screen.queryByTestId('run-again-notice')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('draft-finish'));
    // The usual gift, 3 XLM, as often as this draft's 9 XLM budget pays for it.
    expect(screen.getByTestId('wizard-pool-size')).toHaveValue(3);
    expect(screen.getByTestId('wizard-amount')).toHaveValue('3');
    await user.click(screen.getByTestId('wizard-next'));
    expect(screen.getByTestId('wizard-skin')).toHaveValue('vaporwave');
  });

  it('the control is offered only on a project that was set up: a QR event, and a Standard project whose funding was prepared, whatever happened since', async () => {
    const prepared = makeFunding({ required: 9 });
    mockApi({
      'GET /api/qr/projects/proj_1': { body: makeProjectResponse({ status: 'DRAFT', funding: makeFunding({ required: 6 }) }) },
      ...side('proj_1', makeFunding({ required: 6 })),
      'GET /api/qr/projects/proj_std': { body: makeStandardProjectResponse({ funding: prepared, status: 'DRAFT' }) },
      ...side('proj_std', prepared),
    });
    const event = openProject('proj_1');
    expect(await screen.findByTestId('run-again')).toHaveTextContent('Run it again');
    event.unmount();
    openProject('proj_std');
    expect(await screen.findByTestId('run-again')).toHaveTextContent('Run it again');
  });

  it('the control is not offered on a draft with nothing set up: a Standard draft with a list whose funding was never prepared, and an empty one', async () => {
    mockApi({
      'GET /api/qr/projects/proj_std': { body: makeStandardProjectResponse() },
      ...side('proj_std'),
      'GET /api/qr/projects/empty_std': { body: standardDraft('empty_std', null) },
      ...side('empty_std'),
    });
    const listed = openProject('proj_std');
    expect(await screen.findByTestId('standard-total-due')).toHaveTextContent('9 XLM');
    expect(screen.getAllByTestId('recipient-row')).toHaveLength(3);
    expect(screen.queryByTestId('run-again')).not.toBeInTheDocument();
    listed.unmount();
    openProject('empty_std');
    await screen.findByTestId('standard-total-due');
    expect(screen.queryByTestId('run-again')).not.toBeInTheDocument();
  });
});
