/**
 * The data-testid values added in the later rounds (drafts, window state, retries,
 * not found, contacts, the new-wallet notes and hints), rendered in the states
 * that carry them. Fails if one of them disappears from the UI.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { render } from '@testing-library/react';
import ProjectDetails from '@/pages/studio/projects/ProjectDetails';
import ProjectsIndex from '@/pages/studio/projects/ProjectsIndex';
import ContactsPage from '@/pages/ContactsPage';
import NotFound from '@/pages/NotFound';
import { Open } from '@/pages/Open';
import { QrClaimPage } from '@/pages/QrClaimPage';
import { NewProjectModal } from '@/components/projects/NewProjectModal';
import { AddRecipientsModal } from '@/components/projects/AddRecipientsModal';
import { InviteForm } from '@/components/studio/InviteForm';
import { PayoutReceipt } from '@/components/guest/PayoutReceipt';
import type { QrCode } from '@/api/projects.api';
import { rememberUnfinishedDraft } from '@/lib/projectDraft';
import { confirmedPayout, makeFunding, makeProjectResponse, makeTicket, mockApi, TEST_SETTINGS } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean; publicKey: string }) => unknown) => select({ connected: false, publicKey: '' }), {
    getState: () => ({}),
  }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const IDS = [
  'project-not-found', 'project-forbidden', 'event-window-state', 'end-event-effect', 'funding-network',
  'draft-unfinished', 'draft-finish', 'draft-delete', 'wizard-draft-note', 'wizard-budget-format', 'wizard-new-wallet-warning',
  'project-unfinished', 'invite-email-hint', 'recipients-new-wallet-warning',
  'contacts-delete', 'contacts-delete-confirm', 'contacts-delete-yes', 'contact-field-error', 'contact-form-error',
  'contacts-import-result', 'contacts-import-row',
  'not-found', 'open-gift-link', 'claim-new-wallet-note', 'save-my-spot-email-hint', 'receipt-local-ledger',
];

const seen = new Set<string>();
const collect = () => document.querySelectorAll('[data-testid]').forEach((el) => seen.add(el.getAttribute('data-testid')!));
const PROJECT = 'GET /api/qr/projects/proj_1';
const openProject = () => renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });

async function studioStates() {
  mockApi({ [PROJECT]: { status: 404, body: { error: 'project_not_found', message: 'Not found' } } });
  openProject();
  await screen.findByTestId('project-not-found');
  collect();
  cleanup();

  mockApi({ [PROJECT]: { status: 403, body: { error: 'forbidden', message: 'Forbidden' } } });
  openProject();
  await screen.findByTestId('project-forbidden');
  collect();
  cleanup();

  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2037-01-02T12:00:00Z')); // past the fixture event's end
  const funding = makeFunding({ funded: 6 });
  mockApi({
    [PROJECT]: { body: makeProjectResponse({ status: 'ACTIVE', funding }) },
    'GET /api/qr/projects/proj_1/funding': { body: { funding } },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
    'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
  });
  openProject();
  await screen.findByTestId('event-window-state');
  collect();
  cleanup();
  vi.useRealTimers();
  // The details for paying by hand belong to an event whose times are not over (review 6, S5).
  openProject();
  await screen.findByTestId('funding-network');
  collect();
  cleanup();

  const draft = makeProjectResponse({ funding: null });
  mockApi({
    [PROJECT]: { body: { ...draft, project: { ...draft.project, qrEvent: null } } },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
  });
  openProject();
  await userEvent.click(await screen.findByTestId('draft-finish'));
  await screen.findByTestId('wizard-draft-note');
  collect();
  cleanup();

  rememberUnfinishedDraft({ id: 'p_draft', name: 'Volunteer Night', budget: '6' });
  mockApi({
    'GET /api/qr/projects': {
      body: { projects: [{ id: 'p_draft', name: 'Volunteer Night', kind: 'STANDARD', assetCode: 'XLM', budget: '6', status: 'DRAFT', _count: { recipients: 0 } }] },
    },
  });
  renderRoute(<ProjectsIndex />, { path: '/studio/projects', url: '/studio/projects' });
  await screen.findByTestId('project-unfinished');
  collect();
  cleanup();
  localStorage.clear();
}

async function formStates() {
  mockApi({});
  const user = userEvent.setup();
  renderRoute(<NewProjectModal isOpen onClose={vi.fn()} />, { path: '/', url: '/' });
  await user.click(screen.getByTestId('wizard-kind-qr'));
  await user.type(screen.getByTestId('wizard-name'), 'Volunteer Night');
  await user.type(screen.getByTestId('wizard-budget'), 'abc');
  collect();
  await user.clear(screen.getByTestId('wizard-budget'));
  await user.type(screen.getByTestId('wizard-budget'), '30');
  await user.click(screen.getByTestId('wizard-next'));
  await user.clear(screen.getByTestId('wizard-amount'));
  await user.type(screen.getByTestId('wizard-amount'), '1');
  await screen.findByTestId('wizard-new-wallet-warning');
  collect();
  cleanup();

  const codes = [{ id: 'code_2', code: 'TICKET2', status: 'ACTIVE', assignedContact: null }] as QrCode[];
  renderRoute(<InviteForm eventId="evt_1" codes={codes} onSent={vi.fn()} />, { path: '/', url: '/' });
  await user.type(screen.getByTestId('invite-email-input'), 'guest@example');
  collect();
  cleanup();

  renderRoute(<AddRecipientsModal open projectId="proj_std" existingEmails={[]} suggestedAmount="3" onClose={vi.fn()} onAdded={vi.fn()} />, { path: '/', url: '/' });
  await user.click(screen.getByTestId('csv-input'));
  await user.paste('name,email,amount\nKim,kim@example.test,2');
  await screen.findByTestId('recipients-new-wallet-warning');
  collect();
  cleanup();
}

async function contactStates() {
  const user = userEvent.setup();
  mockApi({
    'GET /api/contacts': { body: { items: [{ id: 'c1', displayName: 'Erin', email: 'erin@example.test' }], total: 1, page: 1, pageSize: 20 } },
    'POST /api/contacts': { status: 409, body: { error: 'duplicate_contact', message: 'Duplicate' } },
    'POST /api/contacts/import': {
      body: { created: 0, duplicates: 1, invalid: 0, total: 1, rows: [{ row: 2, status: 'duplicate', name: 'Erin' }] },
    },
  });
  renderRoute(<ContactsPage />, { path: '/', url: '/' });
  await screen.findByText('Erin');
  await user.click(screen.getAllByRole('checkbox').at(-1)!);
  await user.click(screen.getByTestId('contacts-delete'));
  collect();
  await user.click(screen.getByRole('button', { name: 'Keep them' }));

  await user.click(screen.getByText(/Import Contacts from CSV/));
  await user.type(screen.getByPlaceholderText(/name,email,wallet,tags/), 'name,email{enter}Erin,erin@example.test');
  await user.click(screen.getByRole('button', { name: /Import Contacts/ }));
  await screen.findByTestId('contacts-import-result');
  collect();

  await user.click(screen.getAllByRole('button', { name: /Add Contact/ })[0]);
  await user.type(screen.getByPlaceholderText('Enter full name'), 'Erin');
  await user.type(screen.getByPlaceholderText('email@example.com (optional)'), 'erin@');
  await user.click(screen.getAllByRole('button', { name: /Add Contact/ }).at(-1)!);
  collect(); // the field error
  await user.type(screen.getByPlaceholderText('email@example.com (optional)'), 'example.test');
  await user.click(screen.getAllByRole('button', { name: /Add Contact/ }).at(-1)!);
  await screen.findByTestId('contact-form-error');
  collect();
  cleanup();
}

async function guestStates() {
  render(
    <MemoryRouter initialEntries={['/no-such-page']}>
      <Routes>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </MemoryRouter>,
  );
  collect();
  cleanup();

  render(
    <MemoryRouter>
      <Open />
    </MemoryRouter>,
  );
  collect();
  cleanup();

  mockApi({ 'GET /api/qr/TICKET1': { body: { ...makeTicket(), amount: '1', newWalletMinAtomic: '30000000' } } });
  renderRoute(<QrClaimPage />, { path: '/qr-claim', url: '/qr-claim?code=TICKET1' });
  await screen.findByTestId('claim-new-wallet-note');
  collect();
  fireEvent.click(screen.getByTestId('save-my-spot'));
  await userEvent.type(screen.getByTestId('save-my-spot-email'), 'guest@example');
  collect();
  cleanup();

  mockApi({ 'GET /api/qr/settings': { body: { ...TEST_SETTINGS, network: 'simulated' } } });
  renderRoute(<PayoutReceipt payout={confirmedPayout({ explorerUrl: null })} amount="3" assetCode="XLM" />, { path: '/', url: '/' });
  await screen.findByTestId('receipt-local-ledger');
  collect();
  cleanup();
}

describe('data-testid values added in the later rounds', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders every one of them in the state that carries it', async () => {
    await studioStates();
    await formStates();
    await contactStates();
    await guestStates();
    expect(IDS.filter((id) => !seen.has(id))).toEqual([]);
  });
});
