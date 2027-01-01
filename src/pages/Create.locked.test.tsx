/**
 * A started gift whose design the sender's points do not unlock: its button cannot be pressed for nothing, and the
 * reason stands above it (after a reload the server's own refusal is no longer on the page).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { GUEST_A, HOST, makeFunding, mockApi, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { fakeSessionToken, makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { edition } from '@/components/gift/editions';
import { starter } from '@/components/gift/useDesign';
import { saveGiftDraft, type GiftDraft } from '@/lib/giftDraft';
import { createGiftProject } from '@/api/gift.api';
import { fetchProject, type ProjectDetail } from '@/api/projects.api';
import { prepareStandardFunding } from '@/api/standard.api';
import { ApiError } from '@/lib/api/errors';
import { loginWithWallet } from '@/lib/auth';
import { useWalletStore } from '@/stores/useWalletStore';
import { Create } from './Create';

vi.mock('@/hooks/useStudioAuthBootstrap', () => ({ useStudioAuthBootstrap: () => ({}) }));
vi.mock('@/api/gift.api', () => ({ createGiftProject: vi.fn() }));
vi.mock('@/api/projects.api', () => ({ fetchProject: vi.fn() }));
vi.mock('@/lib/auth', async (original) => ({ ...(await original<typeof import('@/lib/auth')>()), loginWithWallet: vi.fn() }));
vi.mock('@/api/standard.api', async (original) => ({
  ...(await original<typeof import('@/api/standard.api')>()),
  prepareStandardFunding: vi.fn(),
}));

const holoBlue = { ...starter, ...edition('wax', 'holoBlue') };
const started = (over: Partial<GiftDraft> = {}) =>
  saveGiftDraft({ amount: '5', email: 'bob@example.test', senderName: 'Jules', note: '', expiresInMinutes: 60, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: holoBlue, projectId: 'proj_gift', ...over });
const points = (gifts: number) => mockApi({ 'GET /api/aura': { body: makeAura(gifts) } });

const NETWORK = 'Test SDF Network ; September 2015';
const project = (to: object) =>
  ({ id: 'proj_gift', ownerWallet: HOST, funding: null, recipients: [{ id: 'rec_0', amount: '5', status: 'draft', gift: null, ...to }] }) as unknown as ProjectDetail;

beforeEach(() => {
  vi.mocked(createGiftProject).mockResolvedValue({ id: 'proj_gift', ownerWallet: HOST });
  vi.mocked(fetchProject).mockResolvedValue(project({ email: 'bob@example.test' }));
  vi.mocked(prepareStandardFunding).mockResolvedValue({ funding: makeFunding({ required: 5, funded: 0 }), totalAtomic: '50000000', recipients: 1 });
});
afterEach(() => {
  cleanup();
  signOutHost();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('a started gift with a design the points do not unlock', () => {
  it.each([
    ['by email', {}, { email: 'bob@example.test' }],
    ['to a username', { email: '', wallet: GUEST_A, network: NETWORK, recipientName: 'Maya', username: 'Maya_Lights' }, { email: '', wallet: GUEST_A, boundNetwork: NETWORK }],
  ])('%s: Continue cannot be pressed, and the reason stands above it', async (_how, over, recipient) => {
    vi.mocked(fetchProject).mockResolvedValue(project(recipient));
    signInHost();
    points(0);
    started(over);
    render(<Create />);
    await waitFor(() => expect(screen.getByTestId('gift-lock-reason'), 'the points were read').toHaveTextContent('10 to go'));
    const go = screen.getByTestId('gift-continue');
    expect(go).toBeDisabled();
    const why = screen.getByTestId('gift-continue-why');
    expect(why).toHaveTextContent(/^Holo Blue: Unlocks at 10 AP: 10 to go\s*Choose an unlocked finish to send this gift\.$/);
    expect(!!(why.compareDocumentPosition(go) & Node.DOCUMENT_POSITION_FOLLOWING), 'the reason is above the button').toBe(true);
  });

  it('goes on once an unlocked design is chosen', async () => {
    signInHost();
    points(0);
    started();
    const user = userEvent.setup();
    render(<Create />);
    await waitFor(() => expect(screen.getByTestId('gift-continue-why')).toHaveTextContent('10 to go'));
    await user.selectOptions(screen.getByLabelText('Skin'), 'signature');
    expect(screen.queryByTestId('gift-continue-why')).toBeNull();
    await user.click(screen.getByTestId('gift-continue'));
    await waitFor(() => expect(prepareStandardFunding).toHaveBeenCalledWith('proj_gift', expect.objectContaining({ presentation: expect.objectContaining({ skin: 'signature' }) })));
  });

  it('is not held up with the points for it', async () => {
    signInHost();
    points(1);
    started();
    render(<Create />);
    await waitFor(() => expect(screen.getByTestId('gift-continue')).toBeEnabled());
    expect(screen.queryByTestId('gift-continue-why')).toBeNull();
  });
});

// A sign-in lasts fifteen minutes. Without one nobody knows the points, so every design that needs points reads as
// locked, also one this wallet has unlocked. Continue is then what signs in ("Try again to sign in with your wallet").
describe('a started gift with such a design, when the sign-in has ended', () => {
  beforeEach(() => {
    useWalletStore.setState({ connected: true, publicKey: HOST });
    vi.mocked(loginWithWallet).mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST } as Awaited<ReturnType<typeof loginWithWallet>>);
  });

  it('Continue signs in and goes on with the design', async () => {
    points(1);
    started();
    const user = userEvent.setup();
    render(<Create />);
    expect(await screen.findByTestId('gift-lock-reason')).toHaveTextContent('Holo Blue: Sign in to unlock with Aura Points');
    await user.click(screen.getByTestId('gift-continue'));
    await waitFor(() => expect(prepareStandardFunding).toHaveBeenCalledWith('proj_gift', expect.objectContaining({ presentation: holoBlue })));
    expect(loginWithWallet).toHaveBeenCalledTimes(1);
  });

  // The hourly limit of username lookups refused the gift, and the sign-in ended while the sender waited.
  const limitReached = (gifts: number) => {
    mockApi({ 'GET /api/aura': { body: makeAura(gifts) }, [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true, verifiedNames: true } } });
    vi.mocked(fetchProject).mockResolvedValue(project({ email: '', wallet: GUEST_A, boundNetwork: NETWORK }));
    started({ email: '', wallet: GUEST_A, network: NETWORK, recipientName: 'Maya', username: 'Maya_Lights', usernameInput: 'maya_lights', usernameRefused: 'limit' });
    render(<Create />);
  };

  it('after the username limit the same wallet can be reviewed without the name; it signs in and goes on', async () => {
    limitReached(1);
    const user = userEvent.setup();
    await screen.findByTestId('gift-username');
    await user.click(screen.getByTestId('gift-review-address'));
    expect(screen.getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    await user.click(screen.getByTestId('bound-confirm-send'));
    await waitFor(() => expect(prepareStandardFunding).toHaveBeenCalledWith('proj_gift', expect.objectContaining({ presentation: holoBlue })));
    expect(loginWithWallet).toHaveBeenCalledTimes(1);
  });

  it('signed in without the points for the design, that way on is not offered', async () => {
    signInHost();
    limitReached(0);
    await waitFor(() => expect(screen.getByTestId('gift-lock-reason'), 'the points were read').toHaveTextContent('10 to go'));
    expect(screen.getByTestId('gift-username')).toBeInTheDocument();
    expect(screen.queryByTestId('gift-review-address')).toBeNull();
  });

  it('the server still decides: refused, the page says so and Continue stops', async () => {
    points(0);
    started();
    vi.mocked(prepareStandardFunding).mockRejectedValue(
      new ApiError({ code: 'skin_locked', status: 403, message: 'locked', details: { skinId: 'holoBlue', minAuraPoints: 10, auraPoints: 0 } }),
    );
    const user = userEvent.setup();
    render(<Create />);
    await user.click(await screen.findByTestId('gift-continue'));
    expect(await screen.findByTestId('gift-error')).toHaveTextContent('Holo Blue unlocks at 10 Aura Points and you have 0.');
    await waitFor(() => expect(screen.getByTestId('gift-continue')).toBeDisabled(), { timeout: 5000 });
  });
});

// The same for a gift that is not started yet: the form with Holo Blue in it, left open longer than a sign-in lasts.
describe('the form with such a design', () => {
  const chosen = { routerProps: { initialEntries: [{ pathname: '/create', state: { presentation: holoBlue } }] } };
  const fill = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(screen.getByTestId('gift-email'), 'bob@example.test');
    await user.type(screen.getByTestId('gift-sender-name'), 'Jules');
  };

  it('signed in with too few points: Send cannot be pressed, and the reason stands directly above it', async () => {
    signInHost();
    points(0);
    render(<Create />, chosen);
    await waitFor(() => expect(screen.getByTestId('gift-lock-reason'), 'the points were read').toHaveTextContent('10 to go'));
    const send = screen.getByTestId('gift-send');
    expect(send).toBeDisabled();
    const why = screen.getByTestId('gift-send-why');
    expect(why).toHaveTextContent(/^Holo Blue: Unlocks at 10 AP: 10 to go\s*Choose an unlocked finish to send this gift\.$/);
    expect(send.closest('.nv-actions')?.previousElementSibling, 'nothing stands between them').toBe(why);
  });

  it('with enough points there is no reason to give', async () => {
    signInHost();
    points(1);
    render(<Create />, chosen);
    await waitFor(() => expect(screen.getByTestId('gift-send')).toBeEnabled());
    expect(screen.queryByTestId('gift-send-why')).toBeNull();
  });

  describe('when the sign-in has ended', () => {
    beforeEach(() => {
      useWalletStore.setState({ connected: true, publicKey: HOST });
      vi.mocked(loginWithWallet).mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST } as Awaited<ReturnType<typeof loginWithWallet>>);
    });

    it('Send signs in and goes on with the design', async () => {
      points(1);
      const user = userEvent.setup();
      render(<Create />, chosen);
      expect(await screen.findByTestId('gift-lock-reason')).toHaveTextContent('Holo Blue: Sign in to unlock with Aura Points');
      await fill(user);
      await user.click(screen.getByTestId('gift-send'));
      await waitFor(() => expect(prepareStandardFunding).toHaveBeenCalledWith('proj_gift', expect.objectContaining({ presentation: holoBlue })));
      expect(loginWithWallet).toHaveBeenCalledTimes(1);
      expect(createGiftProject).toHaveBeenCalledTimes(1);
    });

    it('nothing on the page says that Send needs another finish', async () => {
      points(1);
      render(<Create />, chosen);
      expect(await screen.findByTestId('gift-lock-reason')).not.toHaveTextContent('Choose an unlocked finish');
      expect(screen.queryByTestId('gift-send-why')).toBeNull();
    });

    it('the server still decides: refused, the page says so and the gift cannot go on with it', async () => {
      points(0);
      vi.mocked(prepareStandardFunding).mockRejectedValue(
        new ApiError({ code: 'skin_locked', status: 403, message: 'locked', details: { skinId: 'holoBlue', minAuraPoints: 10, auraPoints: 0 } }),
      );
      const user = userEvent.setup();
      render(<Create />, chosen);
      await screen.findByTestId('gift-lock-reason');
      await fill(user);
      await user.click(screen.getByTestId('gift-send'));
      expect(await screen.findByTestId('gift-error')).toHaveTextContent('Holo Blue unlocks at 10 Aura Points and you have 0.');
      await waitFor(() => expect(screen.getByTestId('gift-continue')).toBeDisabled(), { timeout: 5000 });
      expect(screen.getByTestId('gift-continue-why')).toHaveTextContent('10 to go');
    });
  });
});
