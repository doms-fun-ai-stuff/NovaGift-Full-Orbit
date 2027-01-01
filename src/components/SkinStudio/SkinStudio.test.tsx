import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Routes, Route } from 'react-router-dom';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@/test-utils';
import { PRESET_SKINS, skinName } from '@/store/skins';
import { readPresentation, skinIds } from '@/lib/presentation';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { HOST } from '@/test/apiMocks';
import { makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { useWalletStore } from '@/stores/useWalletStore';
import { Create } from '@/pages/Create';
import { readDefault, starter } from '../gift/useDesign';
import SkinStudio from './SkinStudio';

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));

beforeEach(() => {
  localStorage.clear();
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  return () => {
    scroll.mockRestore();
  };
});
afterEach(() => {
  cleanup(); // unmount before the wallet store changes underneath
  localStorage.clear();
  signOutHost();
  vi.unstubAllGlobals();
});

describe('Gift Studio', () => {
  it('offers four gift types with the 22 current designs, each with its own picture, and a valid first choice', () => {
    render(<SkinStudio />);
    const pictures: string[] = [];
    for (const [name, wrap, count, edition] of [
      ['Blue Seal', 'wax', 6, '5'],
      ['Heirloom', 'heirloom', 5, '3'],
      ['Present', 'present', 6, '3'],
      ['Postcard / Card', 'card', 5, '3'],
    ] as const) {
      click(name);
      expect(button(name)).toHaveAttribute('aria-pressed', 'true');
      const cards = [...document.querySelectorAll('.nv-thumb')];
      expect(cards).toHaveLength(count);
      pictures.push(...cards.map((card) => card.querySelector('img')!.getAttribute('src')!));
      expect(document.querySelector('.nv-stage')).toHaveAttribute('data-wrap', wrap);
      expect(document.querySelector('.nv-stage')).toHaveAttribute('data-edition', edition);
      expect(button('Use for this gift')).toBeEnabled();
      expect(screen.getByText('Customize').closest('details')).not.toHaveAttribute('open');
    }
    expect(new Set(pictures).size).toBe(22);
    expect(pictures.every((src) => /^\/gifts\/editions\/(v[345]-(wax|heirloom|present|card)-|card-emerald\.webp$)/.test(src))).toBe(true);
    expect(readDefault()).toBeUndefined();
  });
  it('offers Present in the collection and preserves the finish without opening Customize', () => {
    const onReturn = vi.fn();
    render(<SkinStudio onReturn={onReturn} />);
    click('Present');
    click('Emerald, locked');
    expect(button('Use for this gift')).toBeDisabled();
    click('Midnight Vinyl');
    click('Use for this gift');
    expect(onReturn).toHaveBeenCalledWith({
      ...starter,
      assetVersion: 4,
      skin: 'silver',
      wrap: 'present',
    });
    expect(readDefault()).toBeUndefined();
  });
  it('keeps an original saved Heirloom intact while choosing a present', () => {
    localStorage.setItem('nova.gift.default', JSON.stringify({ ...starter, skin: 'heirloom' }));
    render(<SkinStudio />);
    expect(document.querySelector('.nv-stage')).toHaveAttribute('data-edition', '1');
    click('Present');
    expect(document.querySelector('.nv-stage')).toHaveAttribute('data-skin', 'vaporwave');
    expect(readDefault()).toEqual({ ...starter, skin: 'heirloom' });
  });
  it('saves the selected Heirloom enamel without carrying over the box', () => {
    render(<SkinStudio initial={{ ...starter, skin: 'iceglass', wrap: 'present' }} />);
    click('Heirloom');
    click('Royal Amethyst');
    fireEvent.click(screen.getByText('Customize'));
    expect(screen.queryByRole('group', { name: 'Gift wrapping' })).toBeNull();
    expect(button('Lift lid')).toBeVisible();
    click('Set as default');
    expect(readDefault()).toEqual({
      ...starter,
      assetVersion: 3,
      skin: 'amethyst',
      wrap: 'heirloom',
    });
    click('Blue Seal');
    expect(document.querySelector('.nv-stage')).toHaveAttribute('data-wrap', 'wax');
    expect(readDefault()?.skin).toEqual('amethyst');
  });
  it('keeps the chosen finish and lining on a card apart from later device changes', () => {
    render(<SkinStudio />);
    click('Postcard / Card');
    click('Mountain High');
    fireEvent.click(screen.getByText('Customize'));
    fireEvent.change(screen.getByLabelText('Inside finish'), { target: { value: 'coral' } });
    click('Set as default');
    const saved = readDefault();
    click('Blue Seal');
    click('Set as default');
    expect(readPresentation({ presentation: saved })).toMatchObject({
      skin: 'silver',
      wrap: 'card',
      assetVersion: 3,
      inside: 'coral',
    });
    expect(readDefault()?.skin).toBe('signature');
  });
  it('starts a fresh Create draft with red wax and returns from a card preview', () => {
    render(<Create />);
    expect(document.querySelector('.nv-stage')).toHaveAttribute('data-skin', 'signature');
    expect(button('Blue Seal')).toHaveAttribute('aria-pressed', 'true');
    click('Card');
    click('Preview recipient experience');
    expect(document.querySelector('.nv-stage')).toHaveAttribute('data-wrap', 'card');
    click('Back to design');
    expect(button('Card')).toHaveAttribute('aria-pressed', 'true');
    expect(readPresentation({ presentation: starter })).toEqual(starter);
    expect(readDefault()).toBeUndefined();
  });

  it('respects a saved present on Create', () => {
    localStorage.setItem(
      'nova.gift.default',
      JSON.stringify({ ...starter, skin: 'coral', wrap: 'present' })
    );
    render(<Create />);
    expect(button('Present')).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('.nv-stage')).toHaveAttribute('data-skin', 'coral');
  });

  it('persists family-specific favourites without losing original favourites', () => {
    localStorage.setItem('nova.gift.favourites', '["iceglass","unknown"]');
    const view = render(<SkinStudio />);
    click('Obsidian Gold Seal, locked');
    expect(button('Favourite skin')).toBeDisabled();
    click('Signature Ivory');
    click('Favourite skin');
    click('Postcard / Card');
    expect(button('Favourite skin')).toHaveAttribute('aria-pressed', 'false');
    expect(readDefault()).toBeUndefined();
    view.unmount();
    render(<SkinStudio />);
    click('Favourites');
    expect(document.querySelectorAll('.nv-thumb')).toHaveLength(1);
    expect(button('Signature Ivory')).toBeVisible();
    expect(button('Favourite skin')).toHaveAttribute('aria-pressed', 'true');
    click('Favourite skin');
    expect(document.querySelectorAll('.nv-thumb')).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem('nova.gift.favourites')!)).toEqual(['iceglass']);
  });

  it('preserves the catalogue while showing family progress', () => {
    render(<SkinStudio />);
    expect(screen.getByRole('heading', { name: 'Signature Ivory' })).toBeVisible();
    expect(screen.getByText('3 of 6 unlocked')).toBeVisible();
    expect(new Set(PRESET_SKINS.map((s) => s.id))).toEqual(new Set(skinIds));
    expect(readDefault()).toBeUndefined();
    expect(localStorage.getItem('soro.skin.sealed')).toBeNull();
  });
  // Unlocks are the server's: an unlock list stored by an earlier version grants nothing.
  it('preserves both existing equipped faces while browsing, without local unlocks', () => {
    localStorage.setItem('soro.skin.sealed', 'obsidian');
    localStorage.setItem('soro.skin.opened', 'coral');
    localStorage.setItem('soro.skin.linked', 'false');
    localStorage.setItem('soro.unlockedSkins', '["obsidian"]');
    render(<SkinStudio />);
    expect(screen.getByLabelText('Skin')).toHaveValue('original:obsidian');
    expect(screen.getByLabelText('Inside finish')).toHaveValue('coral');
    expect(document.querySelectorAll('optgroup[label="Original designs"] option')).toHaveLength(17);
    click('Unlocked');
    expect(document.querySelectorAll('.nv-thumb')).toHaveLength(8);
    click('Iceglass, original design');
    expect(readDefault()).toMatchObject({ skin: 'obsidian', inside: 'coral' });
    expect(localStorage.getItem('nova.gift.default')).toBeNull();
  });

  it('names a previously equipped locked inside finish and lets the user replace it', () => {
    localStorage.setItem('nova.gift.default', JSON.stringify({ ...starter, inside: 'obsidian' }));
    render(<SkinStudio />);
    const select = screen.getByLabelText('Inside finish');
    expect(select).toHaveDisplayValue('Obsidian Gold (locked)');
    expect(button('Use for this gift')).toBeDisabled();
    fireEvent.change(select, { target: { value: '' } });
    expect(select).toHaveDisplayValue('Match envelope');
    expect(button('Use for this gift')).toBeEnabled();
    expect(readDefault()?.inside).toBe('obsidian');
  });
  it('shows a locked finish for preview only, with the correct progress', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(3) } });
    signInHost();
    render(<SkinStudio />);
    click('Locked');
    click('Midnight Starlight Seal, locked');
    expect(screen.getByRole('heading', { name: 'Midnight Starlight Seal' })).toBeVisible();
    await waitFor(() =>
      expect(document.querySelector('.nv-lock')).toHaveTextContent('Unlocks at 70 AP: 40 to go')
    );
    expect(button('Use for this gift')).toBeDisabled();
    click('Preview recipient experience');
    expect(screen.getByRole('heading', { name: 'Recipient preview' })).toBeVisible();
    expect(document.querySelectorAll('.nv-stage')).toHaveLength(1);
    click('Back to design');
    expect(readDefault()).toBeUndefined();
  });
  it('saves only by request, and carries a different one-off selection into Create', () => {
    render(
      <Routes>
        <Route path="/skins" element={<SkinStudio />} />
        <Route path="/create" element={<Create />} />
      </Routes>,
      { routerProps: { initialEntries: ['/skins'] } }
    );
    click('Present');
    click('Midnight Vinyl');
    fireEvent.click(screen.getByText('Customize'));
    click('Confetti');
    fireEvent.change(screen.getByLabelText('Inside finish'), { target: { value: 'silver' } });
    click('Set as default');
    const sent = JSON.stringify({ presentation: readDefault() });
    expect(readDefault()).toEqual({
      ...starter,
      skin: 'silver',
      assetVersion: 4,
      wrap: 'present',
      inside: 'silver',
      celebration: 'confetti',
    });
    click('Blue Seal');
    click('Vaporwave Blue Seal');
    click('Instant');
    click('None');
    click('Set as default');
    click('Postcard / Card');
    click('Christmas Eve');
    click('Use for this gift');
    expect(screen.getByRole('heading', { name: 'Create a gift' })).toBeVisible();
    expect(document.querySelector('.nv-stage')).toHaveAttribute('data-skin', 'iceglass');
    expect(document.querySelector('.nv-stage')).toHaveAttribute('data-edition', '3');
    expect(readDefault()).toMatchObject({
      skin: 'vaporwave',
      wrap: 'wax',
      reveal: 'instant',
      celebration: 'none',
    });
    expect(readPresentation(JSON.parse(sent))).toMatchObject({
      wrap: 'present',
      skin: 'silver',
      assetVersion: 4,
      inside: 'silver',
      celebration: 'confetti',
    });
  });
  it('ignores corrupt and unsupported stored selections', () => {
    localStorage.setItem('nova.gift.default', JSON.stringify({ ...starter, assetVersion: 2 }));
    localStorage.setItem('soro.selectedSkin', 'unknown');
    render(<SkinStudio />);
    expect(button('Signature Ivory')).toHaveAttribute('aria-pressed', 'true');
    expect(readPresentation({ skinId: 'silver' })).toMatchObject({
      skin: 'silver',
      celebration: 'none',
      reveal: 'instant',
    });
    expect(readPresentation({ presentation: { ...starter, assetVersion: 2 } })).toEqual(
      readPresentation(null)
    );
  });
});

describe('the original designs (walk 3.16)', () => {
  const cards = () => screen.getAllByTestId('skin-card');
  const names = () => cards().map((el) => el.querySelector('b')!.textContent);

  it('have a place of their own beside the four kinds, where each stands under its name', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(3) } }); // 30 AP: Cameo
    signInHost();
    render(<SkinStudio />);
    click('Original designs');
    expect(button('Original designs')).toHaveAttribute('aria-pressed', 'true');
    const kinds = within(screen.getByRole('group', { name: 'Gift type' }));
    expect(kinds.getAllByRole('button').map((el) => el.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'false']);
    expect(screen.getByRole('heading', { name: 'Original designs 17' })).toBeVisible();
    expect(names()).toHaveLength(17);
    expect(names()).toEqual(expect.arrayContaining(['Cameo', 'Sunset', 'Emerald', 'Pixel Mint']));
    await waitFor(() => expect(cards().filter((el) => el.dataset.locked === 'false')).toHaveLength(10));
    // One of them has the name of a kind: said aloud, each is told from it.
    expect(button('Heirloom, original design')).toBeInTheDocument();
    click('Cameo, original design');
    expect(screen.getByRole('heading', { name: 'Cameo' })).toBeVisible();
    expect(button('Cameo, original design')).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('.nv-stage')).toHaveAttribute('data-edition', '1');
    expect(button('Use for this gift')).toBeEnabled();
    fireEvent.click(kinds.getByRole('button', { name: 'Present' }));
    expect(button('Original designs')).toHaveAttribute('aria-pressed', 'false');
    expect(cards()).toHaveLength(6);
  });

  it('are a grid of names at first, and a deck like the others on request', () => {
    render(<SkinStudio />);
    click('Original designs');
    expect(screen.queryByRole('group', { name: 'Skin deck' })).toBeNull();
    click('Show deck');
    const deck = screen.getByRole('group', { name: 'Skin deck' });
    expect(deck.querySelector('[data-front=true]')).toHaveAttribute('data-skin-id', 'silver');
    // Seventeen cards would not fit: the two nearest on each side show, the rest wait their turn unseen.
    expect(cards().filter((el) => el.dataset.far !== 'true')).toHaveLength(5);
    expect(within(deck).queryByRole('button', { name: 'Go to finish 1' })).toBeNull();
    click('Previous finish');
    expect(document.querySelector('.nv-config h2')).toHaveTextContent('Obsidian Gold');
    click('Blue Seal');
    expect(button('Show grid')).toBeEnabled();
  });

  it('can be filtered like a kind, and the design shown is always one of the list', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(3) } });
    signInHost();
    render(<SkinStudio />);
    click('Original designs');
    await waitFor(() => expect(cards().filter((el) => el.dataset.locked === 'false')).toHaveLength(10));
    click('Locked');
    expect(names()).toHaveLength(7);
    expect(cards().filter((el) => el.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
    expect(button('Use for this gift')).toBeDisabled();
    click('Favourites');
    expect(screen.queryAllByTestId('skin-card')).toHaveLength(0);
    expect(screen.getByText('Choose the heart on an unlocked finish to save it here.')).toBeVisible();
  });

  it('the count says what it counts, and counts what is shown', () => {
    render(<SkinStudio />);
    const count = () => document.querySelector('.nv-progress summary')!.textContent!.replace(/\s+/g, ' ').trim();
    expect(count()).toBe('Blue Seal: 3 of 6 unlocked');
    click('Postcard / Card');
    expect(count()).toBe('Postcard / Card: 3 of 5 unlocked');
    click('Original designs');
    expect(count()).toBe('Original designs: 8 of 17 unlocked');
  });

  it('a design has one name, in the bell, in the list of points and on its card', () => {
    render(<SkinStudio />);
    click('Present');
    expect(button('Emerald, locked')).toBeInTheDocument();
    expect(skinName('emerald')).toBe('Emerald');
  });

  it('"Unlock guide" opens the guide at Aura Points (walk 4.16)', () => {
    render(<SkinStudio />);
    expect(screen.getByText('Unlock guide').closest('a')).toHaveAttribute('href', '/guide?topic=aura');
  });
});

describe('Gift Studio with Aura Points', () => {
  const card = (id: string) =>
    screen.getAllByTestId('skin-card').find((el) => el.getAttribute('data-skin-id') === id)!;

  it('shows every card locked or unlocked as the server says, with threshold and progress', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(3) } }); // 30 AP
    signInHost();
    render(<SkinStudio />);
    click('Present'); // vaporwave, silver, emerald, coral, starlight, auroraUnique
    await screen.findAllByText('Unlocks at 50 AP: 20 to go');
    expect(card('silver')).toHaveAttribute('data-locked', 'false');
    expect(within(card('silver')).queryByTestId('skin-lock-reason')).toBeNull();
    expect(card('emerald')).toHaveAttribute('data-locked', 'true');
    expect(within(card('emerald')).getByTestId('skin-lock-reason')).toHaveTextContent('Unlocks at 50 AP: 20 to go');
    expect(within(card('emerald')).getByTestId('skin-unlock-progress')).toHaveAttribute('aria-valuenow', '30');
    expect(within(card('starlight')).getByTestId('skin-lock-reason')).toHaveTextContent('Unlocks at 70 AP: 40 to go');
    expect(within(card('auroraUnique')).getByTestId('skin-lock-reason')).toHaveTextContent('Unlocks at 100 AP: 70 to go');
    expect(screen.getByText('3 of 6 unlocked')).toBeVisible();
  });

  it('lets the host use a skin the server unlocked', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(5) } }); // 50 AP
    signInHost();
    const onReturn = vi.fn();
    render(<SkinStudio onReturn={onReturn} />);
    click('Present');
    await waitFor(() => expect(card('emerald')).toHaveAttribute('data-locked', 'false'));
    expect(screen.getByText('4 of 6 unlocked')).toBeVisible();
    click('Emerald');
    click('Use for this gift');
    expect(onReturn).toHaveBeenCalledWith(expect.objectContaining({ skin: 'emerald', wrap: 'present' }));
  });

  it('shows Holo Blue in the first family, locked for a host with no points and usable at 10', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(0) } });
    signInHost();
    const fresh = render(<SkinStudio />);
    await screen.findAllByText('Unlocks at 10 AP: 10 to go');
    expect(card('holoBlue')).toHaveAttribute('data-locked', 'true');
    expect(card('holoBlue').querySelector('img')).toHaveAttribute('src', '/gifts/editions/v3-wax-holoBlue.webp');
    click('Holo Blue, locked');
    expect(screen.getByRole('heading', { name: 'Holo Blue' })).toBeVisible();
    expect(button('Use for this gift')).toBeDisabled();
    fresh.unmount();

    mockApi({ 'GET /api/aura': { body: makeAura(1) } }); // one gift delivered: 10 AP
    const onReturn = vi.fn();
    render(<SkinStudio onReturn={onReturn} />);
    await waitFor(() => expect(card('holoBlue')).toHaveAttribute('data-locked', 'false'));
    click('Holo Blue');
    click('Use for this gift');
    expect(onReturn).toHaveBeenCalledWith({ ...starter, assetVersion: 3, skin: 'holoBlue', wrap: 'wax' });
  });

  it('lets a locked skin be inspected but not used or made the default, and says why', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(3) } });
    signInHost();
    render(<SkinStudio />);
    click('Present');
    await screen.findAllByText('Unlocks at 50 AP: 20 to go');
    click('Emerald, locked');
    expect(screen.getByRole('heading', { name: 'Emerald' })).toBeVisible();
    expect(document.querySelector('.nv-stage')).toHaveAttribute('data-skin', 'emerald');
    const use = button('Use for this gift');
    expect(use).toBeDisabled();
    expect(use).toHaveAccessibleDescription(/Unlocks at 50 AP: 20 to go/);
    fireEvent.click(screen.getByText('Customize'));
    expect(button('Set as default')).toBeDisabled();
    expect(screen.getByText('Unlock this finish to make it your default')).toBeVisible();
    expect(readDefault()).toBeUndefined();
  });

  it('with a wallet connected but not signed in, says to sign in rather than to connect', async () => {
    mockApi({});
    useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'xbull' });
    render(<SkinStudio />);
    click('Present');
    await waitFor(() =>
      expect(within(card('emerald')).getByTestId('skin-lock-reason')).toHaveTextContent('Sign in to unlock with Aura Points'),
    );
  });

  it('signed out, locks the skins that need points and invites the visitor to connect', () => {
    const api = mockApi({});
    render(<SkinStudio />);
    click('Present');
    expect(card('silver')).toHaveAttribute('data-locked', 'false');
    expect(card('emerald')).toHaveAttribute('data-locked', 'true');
    expect(within(card('emerald')).getByTestId('skin-lock-reason')).toHaveTextContent(
      'Connect your wallet to unlock with Aura Points'
    );
    click('Emerald, locked');
    expect(button('Use for this gift')).toBeDisabled();
    const lock = document.querySelector<HTMLElement>('.nv-lock')!;
    expect(within(lock).getByRole('button', { name: 'Connect wallet' })).toBeEnabled();
    expect(requestsOf(api)).toEqual([]); // only the public settings are read
  });

  it('celebrates a newly crossed threshold once per wallet on this device', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(1) } }); // 10 AP: Holo Blue
    signInHost();
    const first = render(<SkinStudio />);
    expect((await screen.findByTestId('skin-newly-unlocked')).querySelector('p')).toHaveTextContent(/^Holo Blue unlocked Your Aura Points crossed a new threshold\.$/);
    first.unmount();

    const again = render(<SkinStudio />);
    await screen.findByText('Unlocks at 1000 AP: 990 to go');
    expect(screen.queryByTestId('skin-newly-unlocked')).toBeNull();
    again.unmount();

    mockApi({ 'GET /api/aura': { body: makeAura(3) } }); // 30 AP: Cameo too
    render(<SkinStudio />);
    expect(await screen.findByTestId('skin-newly-unlocked')).toHaveTextContent('Cameo unlocked');
    expect(screen.getByTestId('skin-newly-unlocked')).not.toHaveTextContent('Holo Blue');
    click('Dismiss');
    expect(screen.queryByTestId('skin-newly-unlocked')).toBeNull();
  });
});
