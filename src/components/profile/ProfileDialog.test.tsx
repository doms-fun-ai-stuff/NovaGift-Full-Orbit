// "My profile": a photo and a name for the wallet that is connected, kept in this browser and sent nowhere. The theme and
// less motion in it are Settings' own two choices.
import userEvent from '@testing-library/user-event';
import { act, cleanup, render, screen, waitFor, within } from '@/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Header } from '@/components/layout/Header';
import { CONSENT_STORAGE_KEY, CONSENT_VERSION } from '@/contexts/ConsentContext.helpers';
import { Settings } from '@/pages/Settings';
import { GUEST_A, HOST, mockApi, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { useWalletStore } from '@/stores/useWalletStore';

const before = useWalletStore.getState();
const allow = (functional = true) =>
  localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({ version: CONSENT_VERSION, preferences: { necessary: true, functional, analytics: false, marketing: false }, timestamp: 1 }));
const connect = (publicKey: string, accountUnconfirmed = false) => act(() => useWalletStore.setState({ connected: !!publicKey, publicKey, accountUnconfirmed }));
const keyOf = (wallet: string) => 'nv.profile.' + wallet;
const stored = (wallet = HOST) => localStorage.getItem(keyOf(wallet));
/** As another tab of this browser does it. */
const elsewhere = (change: () => void) =>
  act(() => {
    change();
    window.dispatchEvent(new StorageEvent('storage', { key: null, storageArea: localStorage }));
  });
const entry = () => screen.getByRole('button', { name: 'My profile' });
const dialog = () => screen.getByRole('dialog', { name: 'My profile' });
const name = () => within(dialog()).getByRole('textbox', { name: 'Display name' });
const open = async () => {
  await userEvent.click(entry());
  return dialog();
};
const PHOTO = 'data:image/webp;base64,UExBQ0VIT0xERVI=';
const OTHER = 'data:image/webp;base64,T1RIRVI=';
/** The browser's own picture reading, which jsdom does not have. */
const canDraw = () => {
  const draw = vi.fn();
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1200, height: 800, close: vi.fn() })));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(PHOTO);
  return draw;
};
/** Pictures that are opened when the test says so. */
const slowly = () => {
  canDraw();
  const opened: Array<() => void> = [];
  vi.stubGlobal('createImageBitmap', vi.fn(() => new Promise((done) => void opened.push(() => done({ width: 1200, height: 800, close: vi.fn() })))));
  return (n: number) => act(async () => opened[n]());
};
const png = () => new File(['x'], 'me.png', { type: 'image/png' });
const shownPhoto = () => document.querySelector('header .nh-me img')?.getAttribute('src');
const pick = (file: File) => userEvent.upload(dialog().querySelector('input[type="file"]') as HTMLInputElement, file, { applyAccept: false });
let api: ReturnType<typeof mockApi>;

beforeEach(() => {
  localStorage.clear();
  api = mockApi({ 'POST /api/events': { body: {} } });
  useWalletStore.setState({ init: async () => {} });
});
afterEach(() => {
  cleanup();
  act(() => useWalletStore.setState(before, true));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('My profile', () => {
  it('is there only while a wallet is connected', () => {
    render(<Header />);
    expect(screen.queryByRole('button', { name: 'My profile' })).toBeNull();
    connect(HOST);
    expect(entry()).toBeVisible();
    connect('');
    expect(screen.queryByRole('button', { name: 'My profile' })).toBeNull();
  });

  it('is not there for an address that was only restored, until the wallet has confirmed it', async () => {
    allow();
    localStorage.setItem(keyOf(HOST), JSON.stringify({ name: 'Ana the host', photo: PHOTO }));
    connect(HOST, true);
    render(<Header />);
    const nothing = () => {
      expect(screen.queryByRole('button', { name: 'My profile' })).toBeNull();
      expect(document.body.innerHTML).not.toContain('Ana the host');
      expect(document.body.innerHTML).not.toContain(PHOTO);
    };
    nothing();
    await userEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    nothing();
    await userEvent.keyboard('{Escape}');
    connect(HOST);
    expect(entry()).toHaveAttribute('title', 'Ana the host');
    expect(shownPhoto()).toBe(PHOTO);
  });

  it('nor is anything written for such an address from the memory of this visit', async () => {
    connect(HOST);
    const first = render(<Header />);
    await open();
    await userEvent.type(name(), 'Ana');
    first.unmount();
    allow();
    connect(HOST, true);
    render(<Header />);
    expect(stored()).toBeNull();
    connect(HOST);
    await waitFor(() => expect(stored()).toContain('Ana'));
  });

  it('keeps the name for that wallet in this browser: another wallet sees nothing of it, and nothing of it is sent', async () => {
    allow();
    connect(HOST);
    const first = render(<Header />);
    await open();
    expect(dialog()).toHaveTextContent('Your photo and this name stay in this browser, for this wallet only. They are never sent to the server.');
    expect(name()).toHaveValue('');
    await userEvent.type(name(), 'Ana the host');
    first.unmount();

    const second = render(<Header />);
    await open();
    expect(name()).toHaveValue('Ana the host');
    second.unmount();

    connect(GUEST_A);
    const third = render(<Header />);
    await open();
    expect(name()).toHaveValue('');
    expect(document.body.innerHTML).not.toContain('Ana the host');
    third.unmount();
    for (const [url, init] of api.mock.calls) expect(String(url) + String(init?.body ?? '')).not.toContain('Ana');
  });

  it('without the permission to keep choices it lasts for this visit, says so, and is kept once that is allowed', async () => {
    connect(HOST);
    const first = render(<Header />);
    await open();
    expect(dialog()).toHaveTextContent('They go when you close or reload NovaGift, because this browser may not keep your choices.');
    await userEvent.type(name(), 'Ana');
    expect(JSON.stringify(localStorage)).not.toContain('Ana');
    first.unmount();
    allow();
    render(<Header />);
    await open();
    expect(name()).toHaveValue('Ana');
    expect(dialog()).not.toHaveTextContent('They go when you close');
    expect(JSON.stringify(localStorage)).toContain('Ana');
  });

  it('a browser that refuses to store it says that too', async () => {
    allow();
    connect(GUEST_A);
    render(<Header />);
    await open();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage unavailable');
    });
    await userEvent.type(name(), 'B');
    expect(name()).toHaveValue('B');
    expect(dialog()).toHaveTextContent('They go when you close or reload NovaGift, because this browser refuses to store them.');
  });

  it('a photo is made small in the browser, stands in the header, and can be taken away', async () => {
    allow();
    const draw = canDraw();
    connect(HOST);
    render(<Header />);
    await open();
    await pick(png());
    await waitFor(() => expect(within(dialog()).getByRole('button', { name: 'Change photo' })).toBeVisible());
    expect(draw.mock.calls.map(([, ...where]) => where), 'the middle square of 1200 by 800').toEqual([[200, 0, 800, 800, 0, 0, 192, 192]]);
    expect(document.querySelector('header .nh-me img')).toHaveAttribute('src', PHOTO);
    expect(JSON.stringify(localStorage)).toContain(PHOTO);
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Remove photo' }));
    expect(within(dialog()).getByRole('button', { name: 'Add a photo' })).toHaveFocus();
    expect(document.querySelector('header .nh-me img')).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain('base64');
  });

  it('a file that is no photo, or too large, or broken, is refused with the reason, and the photo there was stays', async () => {
    allow();
    localStorage.setItem(keyOf(HOST), JSON.stringify({ name: 'Ana', photo: OTHER }));
    connect(HOST);
    render(<Header />);
    await open();
    const stays = () => {
      expect(shownPhoto()).toBe(OTHER);
      expect(JSON.parse(stored()!)).toEqual({ name: 'Ana', photo: OTHER });
    };
    await pick(new File(['x'], 'notes.pdf', { type: 'application/pdf' }));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('Choose a JPG, PNG or WebP picture.');
    stays();
    const large = new File(['x'], 'large.png', { type: 'image/png' });
    Object.defineProperty(large, 'size', { value: 9 * 1024 * 1024 });
    await pick(large);
    await waitFor(() => expect(within(dialog()).getByRole('alert')).toHaveTextContent('Choose a picture smaller than 8 MB.'));
    stays();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('broken'); }));
    await pick(new File(['x'], 'broken.png', { type: 'image/png' }));
    await waitFor(() => expect(within(dialog()).getByRole('alert')).toHaveTextContent('This picture could not be opened. Try another one.'));
    stays();
  });

  it('the last thing done to the photo counts, however long a picture takes to open', async () => {
    allow();
    localStorage.setItem(keyOf(HOST), JSON.stringify({ name: '', photo: OTHER }));
    connect(HOST);
    render(<Header />);
    await open();
    const isOpened = slowly();
    await pick(png());
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Remove photo' }));
    await isOpened(0);
    expect(shownPhoto(), 'removed after it was chosen').toBeUndefined();
    expect(stored()).toBeNull();
    // Two pictures: the second is open first.
    vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValueOnce(OTHER).mockReturnValueOnce(PHOTO);
    await pick(png());
    await pick(png());
    await isOpened(2);
    await waitFor(() => expect(shownPhoto()).toBe(OTHER));
    await isOpened(1);
    expect(shownPhoto()).toBe(OTHER);
  });

  it('when the permission to keep choices is withdrawn, what was stored goes, for every wallet, and a photo on its way is not stored', async () => {
    allow();
    localStorage.setItem(keyOf(HOST), JSON.stringify({ name: 'Ana', photo: OTHER }));
    localStorage.setItem(keyOf(GUEST_A), JSON.stringify({ name: 'Bo' }));
    connect(HOST);
    render(<><Header /><main><Settings /></main></>);
    await open();
    const isOpened = slowly();
    await pick(png());
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Close' }));
    const keep = within(screen.getByRole('group', { name: 'Keep my default expiry in this browser' }));
    await userEvent.click(keep.getByRole('button', { name: 'Off' }));
    expect([stored(), stored(GUEST_A)]).toEqual([null, null]);
    expect(entry()).toHaveAttribute('title', 'My profile');
    expect(shownPhoto()).toBeUndefined();
    await isOpened(0);
    expect(shownPhoto()).toBeUndefined();
    expect(stored()).toBeNull();
    await userEvent.click(keep.getByRole('button', { name: 'On' }));
    expect(stored(), 'and it does not come back').toBeNull();
    expect(shownPhoto()).toBeUndefined();
  });

  it('withdrawn in another tab: this one shows it no more, and stores nothing', async () => {
    const HERE = 'G' + 'B'.repeat(55); // what is typed below lasts for the visit, so for the other tests too
    allow();
    localStorage.setItem(keyOf(HERE), JSON.stringify({ name: 'Ana', photo: OTHER }));
    connect(HERE);
    render(<Header />);
    await open();
    const isOpened = slowly();
    await pick(png());
    elsewhere(() => {
      allow(false);
      localStorage.removeItem(keyOf(HERE));
    });
    expect(name()).toHaveValue('');
    expect(shownPhoto()).toBeUndefined();
    await isOpened(0);
    await userEvent.type(name(), 'B');
    expect(stored(HERE)).toBeNull();
    expect(shownPhoto()).toBeUndefined();
    expect(dialog()).toHaveTextContent('They go when you close or reload NovaGift, because this browser may not keep your choices.');
  });

  it('opened from the header by keyboard, it closes the panel that was open there', async () => {
    connect(HOST);
    render(<Header />);
    const user = userEvent.setup();
    screen.getByRole('button', { name: 'Balance' }).focus();
    await user.keyboard('{Enter}');
    expect(document.querySelector('div.fixed.nh-menu')).not.toBeNull();
    entry().focus();
    await user.keyboard('{Enter}');
    expect(dialog()).toBeVisible();
    expect(document.querySelector('div.fixed.nh-menu')).toBeNull();
  });

  it('something else in that place of the storage is not shown as a photo', async () => {
    allow();
    localStorage.setItem('nv.profile.' + HOST, JSON.stringify({ name: 7, photo: 'https://example.invalid/me.png' }));
    connect(HOST);
    render(<Header />);
    expect(document.querySelector('header .nh-me img')).toBeNull();
    await open();
    expect(name()).toHaveValue('');
  });

  it("has Settings' own theme and motion: what is chosen in one place is chosen in the other", async () => {
    connect(HOST);
    render(<><Header /><main><Settings /></main></>);
    await open();
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Dark' }));
    await userEvent.click(within(within(dialog()).getByRole('group', { name: 'Reduce motion' })).getByRole('button', { name: 'On' }));
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Close' }));
    expect(entry()).toHaveFocus();
    const page = within(screen.getByRole('main'));
    expect(page.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(page.getByRole('group', { name: 'Reduce motion' })).getByRole('button', { name: 'On' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('leads to Settings for the username, and speaks of a username only where there are usernames', async () => {
    connect(HOST);
    const first = render(<Header />);
    await open();
    expect(within(dialog()).getByRole('link', { name: 'All settings' })).toHaveAttribute('href', '/settings');
    first.unmount();
    mockApi({ 'POST /api/events': { body: {} }, [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, verifiedNames: true } } });
    render(<Header />);
    await open();
    await userEvent.click(await within(dialog()).findByRole('link', { name: 'Username and all settings' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('on a phone it is an entry of the drawer; closed, it gives focus back to that entry', async () => {
    connect(HOST);
    render(<Header />);
    await userEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = screen.getByRole('dialog', { name: 'Navigation' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'My profile' }));
    expect(name()).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'My profile' })).toBeNull();
    expect(within(screen.getByRole('dialog', { name: 'Navigation' })).getByRole('button', { name: 'My profile' })).toHaveFocus();
  });
});
