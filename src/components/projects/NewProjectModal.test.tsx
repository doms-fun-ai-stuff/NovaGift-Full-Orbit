import { describe, it, expect, vi, afterEach, onTestFinished } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '@/hooks/useToast';
import { useToast } from '@/hooks/useToast.helpers';
import { rememberUnfinishedDraft, unfinishedDraft } from '@/lib/projectDraft';
import { rememberNewWalletMinimum, resetNewWalletMinimum } from '@/lib/newWalletMinimum';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { PRESET_SKINS } from '@/store/skins';
import { NewProjectModal } from './NewProjectModal';

vi.mock('@/lib/eventTime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/eventTime')>()),
  deviceTimeZone: () => 'America/Toronto',
}));

const routes = {
  'POST /api/qr/projects': { body: { project: { id: 'proj_1' } } },
  'POST /api/qr/events': { body: { event: { id: 'evt_1' } } },
  'POST /api/qr/events/evt_1/codes': { body: { created: 2 } },
};

const skinOption = (id: string) =>
  within(screen.getByTestId('wizard-skin')).getAllByRole<HTMLOptionElement>('option').find((o) => o.value === id)!;

/** Opens the wizard at 10:05:30 in Toronto and fills in a 2 x 3 XLM event; `extra` adds or replaces API routes. */
async function fillVolunteerNight(extra: Parameters<typeof mockApi>[0] = {}) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-19T15:05:30Z'));
  const api = mockApi({ ...routes, ...extra });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <MemoryRouter>
          <NewProjectModal isOpen onClose={vi.fn()} />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  await user.click(screen.getByTestId('wizard-kind-qr'));
  await user.type(screen.getByTestId('wizard-name'), 'Volunteer Night');
  await user.type(screen.getByTestId('wizard-budget'), '6');
  await user.click(screen.getByTestId('wizard-next'));
  await user.clear(screen.getByTestId('wizard-pool-size'));
  await user.type(screen.getByTestId('wizard-pool-size'), '2');
  await user.clear(screen.getByTestId('wizard-amount'));
  await user.type(screen.getByTestId('wizard-amount'), '3');
  return { api, user };
}

describe('NewProjectModal event schedule', () => {
  afterEach(() => {
    cleanup(); // unmount before the wallet store changes underneath
    signOutHost();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('offers no "Assigned" event type: the wizard cannot bind a ticket to a guest, so it acted as a pool', async () => {
    await fillVolunteerNight();
    const eventType = screen.getByDisplayValue('Pool (First-come, first-served)') as HTMLSelectElement;
    expect([...eventType.options].map((o) => o.value)).toEqual(['POOL', 'CHECKIN']);
  });

  it('starts now and ends in an hour, in the device timezone', async () => {
    await fillVolunteerNight();
    expect(screen.getByTestId('wizard-start-date')).toHaveValue('2026-12-19');
    expect(screen.getByTestId('wizard-start-time')).toHaveValue('10:05');
    expect(screen.getByTestId('wizard-end-date')).toHaveValue('2026-12-19');
    expect(screen.getByTestId('wizard-end-time')).toHaveValue('11:05');
    expect(screen.getByTestId('wizard-timezone')).toHaveTextContent('America/Toronto');
  });

  it('sends a short same-day event with its local times, timezone and instants', async () => {
    const { api, user } = await fillVolunteerNight();
    fireEvent.change(screen.getByTestId('wizard-end-time'), { target: { value: '10:15' } });
    await user.click(screen.getByTestId('wizard-next'));
    expect(screen.getByText(/When: 2026-12-19 10:05 to 2026-12-19 10:15 \(America\/Toronto\)/)).toBeInTheDocument();
    await user.click(screen.getByTestId('wizard-submit'));

    await vi.waitFor(() => expect(requestsOf(api).map((r) => r.key)).toContain('POST /api/qr/events/evt_1/codes'));
    const sent = requestsOf(api);
    expect(sent.find((r) => r.key === 'POST /api/qr/events')?.body).toMatchObject({
      projectId: 'proj_1',
      startDateLocal: '2026-12-19',
      startTimeLocal: '10:05',
      endDateLocal: '2026-12-19',
      endTimeLocal: '10:15',
      timeZone: 'America/Toronto',
      startAt: '2026-12-19T15:05:00.000Z',
      endAt: '2026-12-19T15:15:00.000Z',
      poolSize: 2,
      amount: '3',
    });
    expect(sent.find((r) => r.key === 'POST /api/qr/events/evt_1/codes')?.body).toEqual({ count: 2 });
  });

  // The page said "Redemption Mode: After Event Only" while guests claimed their tickets during the event.
  it('says that the collection choice is about saved spots, not tickets, and sends the value it stands for', async () => {
    const { api, user } = await fillVolunteerNight();
    expect(screen.getByText('Saved spots can be collected')).toBeInTheDocument();
    expect(screen.getByText(/can use their Claim Pass\. Tickets claimed directly are not affected\.$/)).toBeInTheDocument();
    expect(screen.getByLabelText('After the event only')).toBeChecked();
    await user.click(screen.getByLabelText('During the event and after'));
    await user.click(screen.getByTestId('wizard-next'));
    expect(screen.getByText('- Saved spots can be collected: During the event and after')).toBeInTheDocument();
    await user.click(screen.getByText('Back'));
    await user.click(screen.getByLabelText('After the event only'));
    await user.click(screen.getByTestId('wizard-next'));
    expect(screen.getByText('- Saved spots can be collected: After the event only')).toBeInTheDocument();
    expect(screen.queryByText(/Redemption Mode/)).toBeNull();
    await user.click(screen.getByTestId('wizard-submit'));
    await vi.waitFor(() => expect(requestsOf(api).find((r) => r.key === 'POST /api/qr/events')?.body).toMatchObject({ redemptionMode: 'AFTER_EVENT' }));
  });

  it('offers every ticket design, locked ones disabled at their threshold, and stores an unlocked choice', async () => {
    signInHost();
    const { api, user } = await fillVolunteerNight({ 'GET /api/aura': { body: makeAura(3) } }); // 30 AP
    await user.click(screen.getByTestId('wizard-next'));
    await waitFor(() => expect(skinOption('cameo')).toBeEnabled());
    const options = within(screen.getByTestId('wizard-skin')).getAllByRole<HTMLOptionElement>('option');
    expect(options.map((o) => o.value)).toEqual(PRESET_SKINS.map((s) => s.id));
    expect(options.filter((o) => !o.disabled).map((o) => o.value)).toEqual([
      'silver', 'amethyst', 'vaporwave', 'coral', 'iceglass', 'pixelMint', 'signature', 'heirloom', 'holoBlue', 'cameo',
    ]);
    expect(skinOption('emerald')).toBeDisabled();
    expect(skinOption('emerald')).toHaveTextContent('Emerald (locked · 50 AP, 20 to go)');
    await user.selectOptions(screen.getByTestId('wizard-skin'), 'cameo');
    await user.click(screen.getByTestId('wizard-submit'));

    await vi.waitFor(() => expect(requestsOf(api).map((r) => r.key)).toContain('POST /api/qr/events'));
    expect(requestsOf(api).find((r) => r.key === 'POST /api/qr/events')?.body).toMatchObject({
      presentation: { version: 1, assetVersion: 1, skin: 'cameo', reveal: 'unfold', celebration: 'starlight' },
    });
  });

  it('signed out, keeps the default design and locks the designs that need points', async () => {
    const { user } = await fillVolunteerNight();
    await user.click(screen.getByTestId('wizard-next'));
    expect(screen.getByTestId('wizard-skin')).toHaveValue('vaporwave');
    expect(skinOption('holoBlue')).toBeDisabled();
    expect(skinOption('holoBlue')).toHaveTextContent('Holo Blue (locked)');
    expect(skinOption('silver')).toBeEnabled();
  });

  it('explains a design the server refuses, naming the points needed, and reloads the unlocks', async () => {
    signInHost();
    const refusal = {
      error: 'skin_locked',
      message: 'This skin unlocks at 50 Aura Points; the project owner has 40.',
      skinId: 'emerald',
      minAuraPoints: 50,
      auraPoints: 40,
    };
    const { api, user } = await fillVolunteerNight({
      'GET /api/aura': [{ body: makeAura(5) }, { body: makeAura(4) }],
      'POST /api/qr/events': { status: 403, body: refusal },
    });
    await user.click(screen.getByTestId('wizard-next'));
    await waitFor(() => expect(skinOption('emerald')).toBeEnabled());
    await user.selectOptions(screen.getByTestId('wizard-skin'), 'emerald');
    await user.click(screen.getByTestId('wizard-submit'));

    expect(
      await screen.findByText(
        'Emerald unlocks at 50 Aura Points and you have 40. Choose an unlocked design, or deliver more gifts to unlock it.',
      ),
    ).toBeVisible();
    await waitFor(() => expect(skinOption('emerald')).toBeDisabled());
    expect(requestsOf(api).filter((r) => r.key === 'GET /api/aura')).toHaveLength(2);
    expect(requestsOf(api).map((r) => r.key)).not.toContain('POST /api/qr/events/evt_1/codes');
  });

  it('refuses an end before the start', async () => {
    const { api } = await fillVolunteerNight();
    fireEvent.change(screen.getByTestId('wizard-end-time'), { target: { value: '09:50' } });
    expect(screen.getByTestId('wizard-schedule-error')).toHaveTextContent('The event must end after it starts.');
    expect(screen.getByTestId('wizard-next')).toBeDisabled();
    expect(requestsOf(api)).toEqual([]); // only the public settings are read
  });

  it('refuses gifts under 1 XLM, which could not open a new Stellar account', async () => {
    await fillVolunteerNight();
    await userEvent.clear(screen.getByTestId('wizard-amount'));
    await userEvent.type(screen.getByTestId('wizard-amount'), '0.5');
    expect(screen.getByTestId('wizard-budget-error')).toHaveTextContent(
      'Each gift must be at least 1 XLM, the smallest gift NovaGift sends.',
    );
    expect(screen.getByTestId('wizard-next')).toBeDisabled();
  });

  it('says why the event cannot be created with more codes than gifts, or with none', async () => {
    const { user } = await fillVolunteerNight();
    await user.click(screen.getByTestId('wizard-next'));
    const count = screen.getByTestId('wizard-code-count');
    expect(screen.queryByTestId('wizard-code-count-problem')).not.toBeInTheDocument();
    // Two gifts, three people invited: how to do it is said before a number is refused, and again when it is.
    expect(count).toHaveAccessibleDescription(
      "Recommended: 2 (matches pool size). You can add more on the event's page until it ends. Guests can claim gifts or hold them by saving a spot, first come, first served. Holds can expire or be released.",
    );
    await user.type(count, '{selectall}5');
    expect(screen.getByTestId('wizard-submit')).toBeDisabled();
    expect(screen.getByTestId('wizard-code-count-problem')).toHaveTextContent(
      'Enter 2 or fewer: this event has 2 gifts. To invite more people, create the event first, then add codes on its page.',
    );
    await user.clear(count);
    expect(screen.getByTestId('wizard-submit')).toBeDisabled();
    expect(screen.getByTestId('wizard-code-count-problem')).toHaveTextContent('Enter at least 1.');
    await user.type(count, '{selectall}2');
    expect(screen.queryByTestId('wizard-code-count-problem')).not.toBeInTheDocument();
    expect(screen.getByTestId('wizard-submit')).toBeEnabled();
  });

  it('refuses gifts that add up to more than the budget', async () => {
    await fillVolunteerNight();
    await userEvent.clear(screen.getByTestId('wizard-amount'));
    await userEvent.type(screen.getByTestId('wizard-amount'), '4');
    expect(screen.getByTestId('wizard-budget-error')).toHaveTextContent('2 gifts of 4 XLM need 8 XLM, more than the 6 XLM budget.');
    expect(screen.getByTestId('wizard-next')).toBeDisabled();
  });
});

/** The toasts the app shell would show. */
function Toasts() {
  const { toasts } = useToast();
  return (
    <ul data-testid="toasts">
      {toasts.map((t) => (
        <li key={t.id}>{t.message}</li>
      ))}
    </ul>
  );
}

const networkDown = () => {
  throw new TypeError('Failed to fetch');
};

describe('NewProjectModal after a failed creation', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  /** Fills in Volunteer Night (2 x 3 XLM, 6 XLM budget) and opens the review step. */
  async function reviewVolunteerNight(extra: Parameters<typeof mockApi>[0], props: { onClose?: () => void } = {}) {
    const api = mockApi({ ...routes, ...extra });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <MemoryRouter>
            <NewProjectModal isOpen onClose={props.onClose ?? vi.fn()} />
            <Toasts />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );
    await user.click(screen.getByTestId('wizard-kind-qr'));
    await user.type(screen.getByTestId('wizard-name'), 'Volunteer Night');
    await user.type(screen.getByTestId('wizard-budget'), '6');
    await user.click(screen.getByTestId('wizard-next'));
    await user.clear(screen.getByTestId('wizard-pool-size'));
    await user.type(screen.getByTestId('wizard-pool-size'), '2');
    await user.clear(screen.getByTestId('wizard-amount'));
    await user.type(screen.getByTestId('wizard-amount'), '3');
    await user.click(screen.getByTestId('wizard-next'));
    return { api, user };
  }
  const keys = (api: ReturnType<typeof mockApi>) => requestsOf(api).map((r) => r.key);

  it('reuses the draft when the event step fails and the host retries: exactly one project', async () => {
    const { api, user } = await reviewVolunteerNight({
      'POST /api/qr/events': [networkDown, { body: { event: { id: 'evt_1' } } }],
    });
    await user.click(screen.getByTestId('wizard-submit'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/reach NovaGift/i);
    expect(screen.getByTestId('wizard-draft-note')).toHaveTextContent('Saved as a draft: “Volunteer Night” with a 6 XLM budget.');

    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(keys(api)).toContain('POST /api/qr/events/evt_1/codes'));
    expect(keys(api).filter((k) => k === 'POST /api/qr/projects')).toHaveLength(1);
    const events = requestsOf(api).filter((r) => r.key === 'POST /api/qr/events');
    expect(events.map((r) => (r.body as { projectId: string }).projectId)).toEqual(['proj_1', 'proj_1']);
    expect(unfinishedDraft('proj_1')).toBeNull();
  });

  it('keeps the draft kind fixed and applies a new name or budget to the same project', async () => {
    const { api, user } = await reviewVolunteerNight({
      'POST /api/qr/events': [{ status: 409, body: { error: 'conflict', message: 'Busy' } }, { body: { event: { id: 'evt_1' } } }],
      'PATCH /api/qr/projects/proj_1': { body: { project: { id: 'proj_1' } } },
    });
    await user.click(screen.getByTestId('wizard-submit'));
    await screen.findByTestId('wizard-draft-note');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByTestId('wizard-kind-standard'));
    expect(screen.getByTestId('wizard-kind-standard')).toHaveAttribute('aria-disabled', 'true');
    await user.clear(screen.getByTestId('wizard-name'));
    await user.type(screen.getByTestId('wizard-name'), 'Volunteer Night 2');
    await user.click(screen.getByTestId('wizard-next'));
    expect(screen.getByText('QR Event Details')).toBeInTheDocument();
    await user.click(screen.getByTestId('wizard-next'));
    await user.click(screen.getByTestId('wizard-submit'));

    await waitFor(() => expect(keys(api)).toContain('POST /api/qr/events/evt_1/codes'));
    expect(requestsOf(api).filter((r) => r.key === 'PATCH /api/qr/projects/proj_1').map((r) => r.body)).toEqual([{ name: 'Volunteer Night 2' }]);
    expect(keys(api).filter((k) => k === 'POST /api/qr/projects')).toHaveLength(1);
  });

  it('sends the kind at creation and one idempotency key on every attempt', async () => {
    const { api, user } = await reviewVolunteerNight({ 'POST /api/qr/projects': [networkDown, { body: { project: { id: 'proj_1' } } }] });
    await user.click(screen.getByTestId('wizard-submit'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/reach NovaGift/i);
    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(keys(api)).toContain('POST /api/qr/events/evt_1/codes'));

    const creations = api.mock.calls.filter(([url, init]) => String(url).endsWith('/api/qr/projects') && init?.method === 'POST');
    expect(creations).toHaveLength(2);
    const keysSent = creations.map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
    expect(keysSent[0]).toMatch(/^.{8,128}$/);
    expect(keysSent[1]).toBe(keysSent[0]);
    expect(JSON.parse(String(creations[0][1]?.body))).toMatchObject({ name: 'Volunteer Night', kind: 'QR_EVENT', budget: '6' });
  });

  // The first press made the project, but its answer was lost. With another name the server refuses the same key.
  it('a lost answer, then another name: says that the first project may exist, and the next press makes a new one', async () => {
    const refused = { status: 409, body: { error: 'idempotency_key_reused', message: 'This Idempotency-Key was already used to create a different project' } };
    const { api, user } = await reviewVolunteerNight({ 'POST /api/qr/projects': [networkDown, refused, { body: { project: { id: 'proj_2' } } }] });
    const reread = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    onTestFinished(() => reread.mockRestore());
    await user.click(screen.getByTestId('wizard-submit'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/reach NovaGift/i);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.clear(screen.getByTestId('wizard-name'));
    await user.type(screen.getByTestId('wizard-name'), 'Volunteer Night 2');
    await user.click(screen.getByTestId('wizard-next'));
    await user.click(screen.getByTestId('wizard-next'));
    await user.click(screen.getByTestId('wizard-submit'));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(
      'An earlier try may have made this project already, with the name and budget entered then. Look for it under Projects first. To make another project with what is entered now, press Create again.',
    ));
    expect(screen.queryByText(/Idempotency-Key/)).toBeNull();
    expect(reread, 'the list behind the window shows the first project').toHaveBeenCalledWith({ queryKey: ['studio', 'projects'] });
    expect(keys(api).filter((k) => k === 'POST /api/qr/projects'), 'nothing is made before the host has read it').toHaveLength(2);

    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(keys(api)).toContain('POST /api/qr/events/evt_1/codes'));
    const creations = api.mock.calls.filter(([url, init]) => String(url).endsWith('/api/qr/projects') && init?.method === 'POST');
    const [first, second, third] = creations.map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
    expect(second, 'the changed name went with the key of the lost press').toBe(first);
    expect(third).toMatch(/^.{8,128}$/);
    expect(third).not.toBe(first);
    expect(JSON.parse(String(creations[2][1]?.body))).toMatchObject({ name: 'Volunteer Night 2' });
    expect((requestsOf(api).find((r) => r.key === 'POST /api/qr/events')?.body as { projectId: string }).projectId).toBe('proj_2');
  });

  it('closing after a failure deletes the half-made project', async () => {
    const onClose = vi.fn();
    const { api, user } = await reviewVolunteerNight(
      { 'POST /api/qr/events': networkDown, 'DELETE /api/qr/projects/proj_1': { body: { deleted: true, projectId: 'proj_1' } } },
      { onClose },
    );
    await user.click(screen.getByTestId('wizard-submit'));
    await screen.findByTestId('wizard-draft-note');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('toasts')).toHaveTextContent('The unfinished project "Volunteer Night" was removed.'));
    expect(keys(api)).toContain('DELETE /api/qr/projects/proj_1');
    expect(unfinishedDraft('proj_1')).toBeNull();
  });

  it('keeps one labelled draft when the server refuses to delete it', async () => {
    const { user } = await reviewVolunteerNight({
      'POST /api/qr/events': networkDown,
      'DELETE /api/qr/projects/proj_1': { status: 409, body: { error: 'project_not_deletable', reason: 'funded', message: 'Funded' } },
    });
    await user.click(screen.getByTestId('wizard-submit'));
    await screen.findByTestId('wizard-draft-note');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.getByTestId('toasts')).toHaveTextContent('"Volunteer Night" was not removed. A payment for it was found and recorded, so it was kept.'),
    );
    expect(unfinishedDraft('proj_1')).toEqual({ id: 'proj_1', name: 'Volunteer Night', budget: '6' });
  });

  // Deposit reservation: a payment the server prepared for the draft may still arrive, or has reached the ledger.
  it.each([
    ['payment_in_progress', '"Volunteer Night" was not removed. A payment for it may still be on its way, so it was kept. Try again in a few minutes. Open it from Projects to finish setting it up.'],
    ['has_money_history', '"Volunteer Night" was not removed. A payment for it reached Stellar, so it is kept. Open it from Projects to finish setting it up.'],
  ])('keeps one labelled draft and says why when the server refuses to delete it for %s', async (reason, words) => {
    const { user } = await reviewVolunteerNight({
      'POST /api/qr/events': networkDown,
      'DELETE /api/qr/projects/proj_1': { status: 409, body: { error: 'project_not_deletable', reason, message: 'server words' } },
    });
    await user.click(screen.getByTestId('wizard-submit'));
    await screen.findByTestId('wizard-draft-note');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByTestId('toasts')).toHaveTextContent(words));
    expect(screen.getByTestId('toasts')).not.toHaveTextContent('server words');
    expect(unfinishedDraft('proj_1')).toEqual({ id: 'proj_1', name: 'Volunteer Night', budget: '6' });
  });

  it('keeps the draft, and says why, when the server cannot check Stellar for a payment to it (funds review)', async () => {
    const { user } = await reviewVolunteerNight({
      'POST /api/qr/events': networkDown,
      'DELETE /api/qr/projects/proj_1': { status: 502, body: { error: 'horizon_unavailable', message: 'Could not check' } },
    });
    await user.click(screen.getByTestId('wizard-submit'));
    await screen.findByTestId('wizard-draft-note');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.getByTestId('toasts')).toHaveTextContent('because NovaGift could not check Stellar for a payment to it'),
    );
    expect(unfinishedDraft('proj_1')).not.toBeNull();
  });

  it('Escape closes the wizard, but not while a creation is running', async () => {
    const onClose = vi.fn();
    await reviewVolunteerNight({}, { onClose });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('explains a budget that is not a number', async () => {
    mockApi(routes);
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <MemoryRouter>
            <NewProjectModal isOpen onClose={vi.fn()} />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );
    await user.click(screen.getByTestId('wizard-kind-qr'));
    await user.type(screen.getByTestId('wizard-name'), 'Volunteer Night');
    await user.type(screen.getByTestId('wizard-budget'), 'abc');
    expect(screen.getByTestId('wizard-budget-format')).toHaveTextContent('Enter the budget as a number of XLM');
    expect(screen.getByTestId('wizard-next')).toBeDisabled();
    await user.clear(screen.getByTestId('wizard-budget'));
    await user.type(screen.getByTestId('wizard-budget'), '12.5');
    expect(screen.queryByTestId('wizard-budget-format')).toBeNull();
  });

  it('warns that a gift under the new-wallet minimum cannot reach a brand-new wallet', async () => {
    rememberNewWalletMinimum('30000000');
    const user = userEvent.setup();
    mockApi(routes);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <MemoryRouter>
            <NewProjectModal isOpen onClose={vi.fn()} />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );
    await user.click(screen.getByTestId('wizard-kind-qr'));
    await user.type(screen.getByTestId('wizard-name'), 'Volunteer Night');
    await user.type(screen.getByTestId('wizard-budget'), '30');
    await user.click(screen.getByTestId('wizard-next'));
    await user.clear(screen.getByTestId('wizard-amount'));
    await user.type(screen.getByTestId('wizard-amount'), '1');
    expect(screen.getByTestId('wizard-new-wallet-warning')).toHaveTextContent('brand-new wallet will not be able to collect gifts under 3 XLM');
    expect(screen.getByTestId('wizard-next')).toBeEnabled(); // a warning, not a refusal
    await user.clear(screen.getByTestId('wizard-amount'));
    await user.type(screen.getByTestId('wizard-amount'), '3');
    expect(screen.queryByTestId('wizard-new-wallet-warning')).toBeNull();
    resetNewWalletMinimum();
  });

  it('finishes a remembered draft on its own project, creating none', async () => {
    rememberUnfinishedDraft({ id: 'proj_9', name: 'Volunteer Night', budget: '6' });
    const api = mockApi({
      'POST /api/qr/events': { body: { event: { id: 'evt_9' } } },
      'POST /api/qr/events/evt_9/codes': { body: { created: 2 } },
    });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <MemoryRouter>
            <NewProjectModal isOpen onClose={vi.fn()} resume={{ id: 'proj_9', name: 'Volunteer Night', budget: '6' }} />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByText('QR Event Details')).toBeInTheDocument();
    expect(screen.getByTestId('wizard-draft-note')).toBeInTheDocument();
    await user.clear(screen.getByTestId('wizard-pool-size'));
    await user.type(screen.getByTestId('wizard-pool-size'), '2');
    await user.clear(screen.getByTestId('wizard-amount'));
    await user.type(screen.getByTestId('wizard-amount'), '3');
    await user.click(screen.getByTestId('wizard-next'));
    await user.click(screen.getByTestId('wizard-submit'));

    await waitFor(() => expect(keys(api)).toContain('POST /api/qr/events/evt_9/codes'));
    expect(keys(api)).not.toContain('POST /api/qr/projects');
    expect(requestsOf(api).find((r) => r.key === 'POST /api/qr/events')?.body).toMatchObject({ projectId: 'proj_9', poolSize: 2 });
    expect(unfinishedDraft('proj_9')).toBeNull();
  });

  it('while the event is being made, the number of codes stays the one that was sent, and so does the design', async () => {
    const { api, user } = await reviewVolunteerNight({});
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/api/qr/projects')) await held;
      return api(input, init);
    });
    await user.click(screen.getByTestId('wizard-submit'));
    expect(await screen.findByText('Creating...')).toBeInTheDocument();
    await user.type(screen.getByTestId('wizard-code-count'), '{selectall}1');
    expect(screen.getByTestId('wizard-code-count')).toHaveValue(2);
    expect(screen.getByText('- Codes to Generate: 2')).toBeInTheDocument();
    expect(screen.getByTestId('wizard-skin')).toBeDisabled();
    act(() => answer());
    await waitFor(() => expect(requestsOf(api).find((r) => r.key === 'POST /api/qr/events/evt_1/codes')?.body).toEqual({ count: 2 }));
  });

  // The event exists from the moment its request was answered: what happens to its codes no longer makes it a draft.
  it.each([
    ['the request for the codes is lost', { 'POST /api/qr/events/evt_1/codes': networkDown }],
    ['the answer about the codes cannot be read', { 'POST /api/qr/events/evt_1/codes': 'unreadable' }],
    ['somebody on the way gave up waiting for the codes', { 'POST /api/qr/events/evt_1/codes': { status: 408, body: {} } }],
    ['the server stumbled over the codes', { 'POST /api/qr/events/evt_1/codes': { status: 500, body: { error: 'internal_server_error' } } }],
    ['the server did not answer about the codes in time', { 'POST /api/qr/events/evt_1/codes': { status: 504, body: {} } }],
  ])('once the event exists it is never made again nor deleted: %s', async (_, extra) => {
    const onClose = vi.fn();
    const broken = Object.values(extra)[0] === 'unreadable';
    const { api, user } = await reviewVolunteerNight(broken ? {} : (extra as Parameters<typeof mockApi>[0]), { onClose });
    if (broken)
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const answer = await api(input, init);
        return String(input).endsWith('/codes') ? new Response('{"created":', { status: 200, headers: { 'Content-Type': 'application/json' } }) : answer;
      });
    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.getByTestId('toasts')).toHaveTextContent('The event was created. Whether its codes were too could not be confirmed. Look at the tickets on its page before you generate more.');
    expect(keys(api).filter((k) => k === 'POST /api/qr/events')).toHaveLength(1);
    expect(keys(api).some((k) => k.startsWith('DELETE'))).toBe(false);
    expect(unfinishedDraft('proj_1')).toBeNull();
  });

  it('when the codes are clearly refused, the page says that they were not made', async () => {
    const onClose = vi.fn();
    const { api, user } = await reviewVolunteerNight({ 'POST /api/qr/events/evt_1/codes': { status: 429, body: { error: 'rate_limited' } } }, { onClose });
    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.getByTestId('toasts')).toHaveTextContent('Event created, but code generation failed. Please retry from the project page.');
    expect(keys(api).filter((k) => k === 'POST /api/qr/events')).toHaveLength(1);
    expect(unfinishedDraft('proj_1')).toBeNull();
  });

  it('a double click on Create sends one creation', async () => {
    const { api } = await reviewVolunteerNight({});
    const submit = screen.getByTestId('wizard-submit');
    act(() => {
      submit.click();
      submit.click();
    });
    await waitFor(() => expect(keys(api)).toContain('POST /api/qr/events/evt_1/codes'));
    expect(keys(api).filter((k) => k === 'POST /api/qr/projects')).toHaveLength(1);
    expect(keys(api).filter((k) => k === 'POST /api/qr/events')).toHaveLength(1);
  });
});

// Walk 1.8, 3.4, 2.15 and 4.18: the event step opened with a red error of its own making and with gifts no new wallet can take.
describe('NewProjectModal: the event step starts from values that work', () => {
  afterEach(() => {
    cleanup();
    resetNewWalletMinimum();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const open = async (budget: string, props: Partial<React.ComponentProps<typeof NewProjectModal>> = {}) => {
    const api = mockApi(routes);
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <MemoryRouter>
            <NewProjectModal isOpen onClose={vi.fn()} {...props} />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );
    if (!props.resume) {
      await user.click(screen.getByTestId('wizard-kind-qr'));
      await user.type(screen.getByTestId('wizard-name'), 'Volunteer Night');
      if (budget) await user.type(screen.getByTestId('wizard-budget'), budget);
      await user.click(screen.getByTestId('wizard-next'));
    }
    return { api, user };
  };
  const enter = async (user: ReturnType<typeof userEvent.setup>, id: string, value: string) => {
    await user.clear(screen.getByTestId(id));
    await user.type(screen.getByTestId(id), value);
  };

  it('offers 3 XLM for each guest, no error, no warning', async () => {
    rememberNewWalletMinimum('30000000');
    await open('');
    expect(screen.getByTestId('wizard-amount')).toHaveValue('3');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('wizard-new-wallet-warning')).toBeNull();
    expect(screen.getByTestId('wizard-next')).toBeEnabled();
  });

  it('the budget follows the gifts and the amount while the host types none, and is what the project is made with', async () => {
    const { api, user } = await open('');
    expect(screen.getByTestId('wizard-budget-follows')).toHaveTextContent('Budget: 30 XLM');
    await enter(user, 'wizard-pool-size', '4');
    await enter(user, 'wizard-amount', '5.5');
    expect(screen.getByTestId('wizard-budget-follows')).toHaveTextContent('Budget: 22 XLM');
    await user.click(screen.getByTestId('wizard-next'));
    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(requestsOf(api).map((r) => r.key)).toContain('POST /api/qr/events'));
    expect(requestsOf(api).find((r) => r.key === 'POST /api/qr/projects')?.body).toMatchObject({ budget: '22' });
  });

  it('a budget the host typed is kept: the wizard offers as many gifts as it pays for, and never changes gifts the host typed', async () => {
    const { user } = await open('6');
    expect(screen.getByTestId('wizard-pool-size')).toHaveValue(2);
    expect(screen.queryByTestId('wizard-budget-error')).toBeNull();
    expect(screen.queryByTestId('wizard-budget-follows')).toBeNull();
    await enter(user, 'wizard-pool-size', '3');
    expect(screen.getByTestId('wizard-budget-error')).toHaveTextContent('3 gifts of 3 XLM need 9 XLM, more than the 6 XLM budget.');
    await user.click(screen.getByText('Back'));
    await user.click(screen.getByTestId('wizard-next'));
    expect(screen.getByTestId('wizard-pool-size')).toHaveValue(3);
  });

  it('a draft finished later starts from gifts its budget pays for', async () => {
    await open('', { resume: { id: 'proj_9', name: 'Volunteer Night', budget: '6' } });
    expect(screen.getByTestId('wizard-pool-size')).toHaveValue(2);
    expect(screen.queryByTestId('wizard-budget-error')).toBeNull();
  });

  it('an amount that was cleared does not close the way back to it: Back, then Next, and the field says what it needs', async () => {
    const { user } = await open('');
    await user.clear(screen.getByTestId('wizard-amount'));
    expect(screen.getByTestId('wizard-next')).toBeDisabled();
    await user.click(screen.getByText('Back'));
    expect(screen.getByTestId('wizard-next')).toBeEnabled();
    await user.click(screen.getByTestId('wizard-next'));
    expect(screen.getByTestId('wizard-budget-error')).toHaveTextContent('Enter the amount each guest receives');
    await enter(user, 'wizard-amount', '2,5');
    expect(screen.getByTestId('wizard-budget-error'), 'an example shows the point').toHaveTextContent('such as 5 or 2.5');
    expect(screen.getByTestId('wizard-next')).toBeDisabled();
    await enter(user, 'wizard-amount', '4');
    expect(screen.getByTestId('wizard-budget-follows')).toHaveTextContent('Budget: 40 XLM');
    expect(screen.getByTestId('wizard-next')).toBeEnabled();
  });

  it('a Standard project still needs its budget', async () => {
    mockApi(routes);
    const { user } = await open('');
    await user.click(screen.getByText('Back'));
    await user.click(screen.getByTestId('wizard-kind-standard'));
    expect(screen.getByTestId('wizard-next')).toBeDisabled();
  });

  it('asks for no venue, which nobody would ever see, and names the limit of the grace period', async () => {
    await open('');
    expect(screen.queryByText(/venue/i)).toBeNull();
    expect(screen.getByTestId('wizard-grace').parentElement).toHaveTextContent('up to 120 minutes');
  });
});
