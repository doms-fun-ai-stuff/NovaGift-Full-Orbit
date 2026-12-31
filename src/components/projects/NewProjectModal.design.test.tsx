import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '@/hooks/useToast';
import { heldDesign } from '@/lib/heldDesign';
import type { Presentation } from '@/lib/presentation';
import type { WizardSuggestion } from '@/lib/runAgain';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { NewProjectModal } from './NewProjectModal';

// A free postcard of the collection, a present that needs 50 points, and one with an initial on its ribbon.
const POSTCARD = { version: 1, assetVersion: 3, wrap: 'card', skin: 'silver', reveal: 'unfold', celebration: 'confetti' } as const;
const EMERALD = { version: 1, assetVersion: 3, wrap: 'present', skin: 'emerald', reveal: 'unfold', celebration: 'starlight' } as const;
const RIBBON = { version: 1, assetVersion: 4, wrap: 'present', skin: 'silver', reveal: 'unfold', celebration: 'confetti', initial: 'J' } as const;

const setDefault = (design: Presentation) => localStorage.setItem('nova.gift.default', JSON.stringify(design));
const picker = () => screen.getByTestId('wizard-skin');
const options = () => within(picker()).getAllByRole<HTMLOptionElement>('option');
const option = (value: string) => options().find((o) => o.value === value)!;

function openWizard(auraGifts: number | null = null, suggested?: WizardSuggestion) {
  if (auraGifts !== null) signInHost();
  const api = mockApi({
    'POST /api/qr/projects': { body: { project: { id: 'proj_1' } } },
    'POST /api/qr/events': { body: { event: { id: 'evt_1' } } },
    'POST /api/qr/events/evt_1/codes': { body: { created: 2 } },
    ...(auraGifts !== null ? { 'GET /api/aura': { body: makeAura(auraGifts) } } : {}),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <MemoryRouter>
          <NewProjectModal
            isOpen
            onClose={vi.fn()}
            suggested={suggested}
            resume={suggested ? { id: 'proj_1', name: 'Book club', budget: '9' } : undefined}
          />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  const sent = (key: string) => requestsOf(api).filter((r) => r.key === key).map((r) => r.body);
  return { user: userEvent.setup(), sent };
}

/** The kind, a name and a budget, up to the step that offers the designs. */
async function toDesigns(user: ReturnType<typeof userEvent.setup>, kind: 'STANDARD' | 'QR_EVENT') {
  await user.click(kind === 'STANDARD' ? screen.getByRole('radio', { name: 'Standard Gift' }) : screen.getByTestId('wizard-kind-qr'));
  await user.type(screen.getByTestId('wizard-name'), 'Book club');
  await user.type(screen.getByTestId('wizard-budget'), '10');
  await user.click(screen.getByTestId('wizard-next'));
  if (kind === 'QR_EVENT') await user.click(screen.getByTestId('wizard-next'));
}

describe('the design of a new project (walk 3.5 and 2.13)', () => {
  afterEach(() => {
    cleanup();
    signOutHost();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('a Standard project: the choice an event has, with the locked designs and their points, kept for the project it makes', async () => {
    const { user, sent } = openWizard(3); // 30 points
    await toDesigns(user, 'STANDARD');
    expect(screen.getByLabelText('Gift design')).toBe(picker());
    // Nobody has to choose: it starts at the design such a project always had.
    expect(picker()).toHaveValue('silver');
    await waitFor(() => expect(option('cameo')).toBeEnabled());
    expect(option('emerald')).toBeDisabled();
    expect(option('emerald')).toHaveTextContent('Emerald (locked · 50 AP, 20 to go)');
    expect(screen.getByText(/^Everyone sees this design when they open their gift\. Locked designs unlock with Aura Points/)).toBeVisible();

    await user.selectOptions(picker(), 'cameo');
    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(heldDesign('proj_1')).toMatchObject({ assetVersion: 1, skin: 'cameo' }));
    // The server learns the design with the funding, not here.
    expect(sent('POST /api/qr/projects')).toEqual([{ name: 'Book club', kind: 'STANDARD', assetCode: 'XLM', budget: '10' }]);
  });

  it('a Standard project whose design nobody chose is made as before: nothing is kept for it', async () => {
    const { user, sent } = openWizard();
    await toDesigns(user, 'STANDARD');
    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(sent('POST /api/qr/projects')).toHaveLength(1));
    expect(heldDesign('proj_1')).toBeUndefined();
    expect(Object.keys(localStorage).filter((key) => key.includes('design'))).toEqual([]);
  });

  it.each(['STANDARD', 'QR_EVENT'] as const)('the default set in Gift Studio is where a new project starts (%s)', async (kind) => {
    setDefault(POSTCARD);
    const { user, sent } = openWizard();
    await toDesigns(user, kind);
    expect(picker()).toHaveDisplayValue('Your default: Mountain High');
    expect(options()[0]).toHaveTextContent('Your default: Mountain High');
    await user.click(screen.getByTestId('wizard-submit'));
    if (kind === 'STANDARD') await waitFor(() => expect(heldDesign('proj_1')).toEqual(POSTCARD));
    else {
      await waitFor(() => expect(sent('POST /api/qr/events')).toHaveLength(1));
      expect(sent('POST /api/qr/events')[0]).toMatchObject({ presentation: POSTCARD });
    }
  });

  it('another design can be chosen instead of the default', async () => {
    setDefault(POSTCARD);
    const { user, sent } = openWizard();
    await toDesigns(user, 'QR_EVENT');
    await user.selectOptions(picker(), 'coral');
    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(sent('POST /api/qr/events')).toHaveLength(1));
    expect((sent('POST /api/qr/events')[0] as { presentation: unknown }).presentation).toEqual({
      version: 1, assetVersion: 1, skin: 'coral', reveal: 'unfold', celebration: 'starlight',
    });
  });

  it('a default this wallet has not unlocked is listed with its points and not used', async () => {
    setDefault(EMERALD);
    const { user, sent } = openWizard(3);
    await toDesigns(user, 'QR_EVENT');
    await waitFor(() => expect(options()[0]).toHaveTextContent(/^Your default: Emerald.*\(locked · 50 AP, 20 to go\)$/));
    expect(options()[0]).toBeDisabled();
    expect(picker()).toHaveValue('vaporwave');
    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(sent('POST /api/qr/events')).toHaveLength(1));
    expect(sent('POST /api/qr/events')[0]).toMatchObject({ presentation: { assetVersion: 1, skin: 'vaporwave' } });
  });

  it('an initial on the ribbon of the default is one person\'s: a project for many goes without it', async () => {
    setDefault(RIBBON);
    const { user, sent } = openWizard();
    await toDesigns(user, 'QR_EVENT');
    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(sent('POST /api/qr/events')).toHaveLength(1));
    const { presentation } = sent('POST /api/qr/events')[0] as { presentation: Presentation };
    expect(presentation).toMatchObject({ assetVersion: 4, wrap: 'present', skin: 'silver' });
    expect(presentation).not.toHaveProperty('initial');
  });

  it('Run it again starts from the design of the project before, whatever the default is', async () => {
    setDefault(EMERALD);
    const { user, sent } = openWizard(null, { poolSize: 3, perClaimAmount: '3', presentation: POSTCARD });
    await user.click(screen.getByTestId('wizard-next'));
    expect(picker()).toHaveDisplayValue('As before: Mountain High');
    expect(options().map((o) => o.textContent)).not.toContainEqual(expect.stringContaining('Your default'));
    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(sent('POST /api/qr/events')).toHaveLength(1));
    expect(sent('POST /api/qr/events')[0]).toMatchObject({ presentation: POSTCARD });
  });

  it('Run it again of a project that had no design of its own starts at the standard one, not at the default', async () => {
    setDefault(POSTCARD);
    const { user } = openWizard(null, { poolSize: 3, perClaimAmount: '3' });
    await user.click(screen.getByTestId('wizard-next'));
    expect(picker()).toHaveValue('vaporwave');
  });
});
