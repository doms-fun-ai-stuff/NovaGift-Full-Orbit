/**
 * Step S27: every control on Settings does something a person can see and still does it after a reload; what did
 * nothing is gone (the network selector, the notifications switch, the export button, three links to "#", Save and
 * both resets). The first two tests are from queued item 5 and unchanged: Settings once promised an automatic
 * return of unclaimed funds, which does not exist, and says instead what really happens and where.
 * The username section has its own tests (Settings.names.test.tsx).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, makeQueryClient, render, screen, waitFor, within } from '@/test-utils';
import { mockApi, TEST_SETTINGS } from '@/test/apiMocks';
import { CONSENT_STORAGE_KEY, CONSENT_VERSION } from '@/contexts/ConsentContext.helpers';
import { DEFAULT_EXPIRY_MINUTES } from '@/api/standard.api';
import { Toast } from '@/components/ui/Toast';
import { Settings } from './Settings';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.className = '';
});

/** Everything the page held in memory is gone; only what the browser stored is left. */
function reload() {
  cleanup();
  document.documentElement.className = '';
  render(<Settings />);
}
function mayKeepPreferences() {
  const preferences = { necessary: true, functional: true, analytics: false, marketing: false };
  localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({ version: CONSENT_VERSION, preferences }));
}
const expiry = () => screen.getByLabelText('Default expiry');
const keep = () => screen.getByRole('group', { name: 'Keep my default expiry in this browser' });
const motion = () => screen.getByRole('group', { name: 'Reduce motion' });
const chosen = (group: HTMLElement) => within(group).getByRole('button', { pressed: true }).textContent;
const press = (group: HTMLElement, name: 'On' | 'Off') => userEvent.click(within(group).getByRole('button', { name }));

describe('Settings: what happens to a gift nobody collects', () => {
  it('makes no promise of an automatic return, in words or as a switch', () => {
    render(<Settings />);
    expect(screen.queryByText(/auto-return/i)).toBeNull();
    expect(screen.queryByText(/automatically return/i)).toBeNull();
    expect(document.body.textContent).not.toMatch(/return(s|ed)? (unclaimed|expired) funds/i);
  });

  it('says plainly that an unclaimed gift is taken back in Studio, with the way there, and offers nothing to switch', () => {
    render(<Settings />);
    const fact = screen.getByTestId('settings-unclaimed');
    expect(fact).toHaveTextContent('Unclaimed gifts');
    expect(fact).toHaveTextContent('A gift that is not collected does not come back to you by itself. After its link expires, you take it back on the gift’s page in Studio projects.');
    expect(within(fact).getByRole('link', { name: 'Studio projects' })).toHaveAttribute('href', '/studio/projects');
    expect(within(fact).queryByRole('button')).toBeNull();
    expect(within(fact).queryByRole('switch')).toBeNull();
  });
});

describe('Settings: what did nothing is gone', () => {
  it('offers no control without an effect, and gives every control a name', () => {
    render(<Settings />);
    const page = document.body.textContent ?? '';
    expect(page).not.toMatch(/coming soon|mainnet|export|notifications|reset|save settings|soroswap/i);
    for (const link of screen.getAllByRole('link')) expect(link.getAttribute('href')).toMatch(/^\/[a-z]/);
    for (const control of [...screen.getAllByRole('button'), ...screen.getAllByRole('combobox')])
      expect(control).toHaveAccessibleName();
    expect(screen.getAllByRole('combobox')).toEqual([expiry()]);
  });

  it('names the network the app runs on, as the server reports it, with nothing to choose', async () => {
    mockApi({ 'GET /api/qr/settings': { body: { ...TEST_SETTINGS, network: 'simulated' } } });
    render(<Settings />);
    await waitFor(() => expect(screen.getByTestId('settings-network')).toHaveTextContent('Local simulation'));
    expect(within(screen.getByTestId('settings-network')).queryByRole('button')).toBeNull();
  });
});

describe('Settings: what is left works and lasts', () => {
  it('changes the colours at once and keeps them after a reload', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    const theme = () => within(screen.getByRole('group', { name: 'Colour theme' }));
    expect(theme().getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(theme().getByRole('button', { name: 'Dark' }));
    expect(document.documentElement).toHaveClass('dark');
    // Pressing the one already chosen is not a toggle.
    await user.click(theme().getByRole('button', { name: 'Dark' }));
    expect(document.documentElement).toHaveClass('dark');
    reload();
    expect(document.documentElement).toHaveClass('dark');
    expect(theme().getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('reduces motion and keeps it after a reload', async () => {
    render(<Settings />);
    expect(chosen(motion())).toBe('Off');
    await press(motion(), 'On');
    expect(chosen(motion())).toBe('On');
    reload();
    expect(chosen(motion())).toBe('On');
    await press(motion(), 'Off');
    reload();
    expect(chosen(motion())).toBe('Off');
  });

  it('says that the device decides when it asks for reduced motion itself', () => {
    const none = window.matchMedia('');
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ ...none, media: query, matches: query.includes('reduced-motion') }));
    render(<Settings />);
    expect(chosen(motion())).toBe('On');
    for (const button of within(motion()).getAllByRole('button')) expect(button).toBeDisabled();
    expect(motion()).toHaveAccessibleDescription('Your device asks for reduced motion, so it is always on.');
  });

  it('keeps the default expiry after a reload once this browser may keep it', async () => {
    mayKeepPreferences();
    const user = userEvent.setup();
    render(<Settings />);
    expect(expiry()).toHaveValue('10080');
    await user.selectOptions(expiry(), '1 day');
    expect(chosen(keep())).toBe('On');
    expect(keep()).toHaveAccessibleDescription('Your default expiry is still here after you close NovaGift.');
    expect(screen.getByText("It also keeps your profile's photo and name, and whether the navigation is folded; switched off, that photo and name are removed.")).toBeVisible();
    reload();
    expect(expiry()).toHaveValue('1440');
  });

  it('does not pretend: without that permission it says the choice lasts for this visit, and offers to keep it', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.selectOptions(expiry(), '30 days');
    expect(chosen(keep())).toBe('Off');
    expect(keep()).toHaveAccessibleDescription('The default expiry goes back to 7 days when you close or reload NovaGift.');
    reload();
    expect(expiry()).toHaveValue('10080');

    await user.selectOptions(expiry(), '30 days');
    await press(keep(), 'On');
    expect(chosen(keep())).toBe('On');
    reload();
    expect(chosen(keep())).toBe('On');
    expect(expiry()).toHaveValue('43200');

    await press(keep(), 'Off');
    reload();
    expect(chosen(keep())).toBe('Off');
    expect(expiry()).toHaveValue('10080');
  });

  it('gives only the permission it names, and leaves the other privacy choices as they are', async () => {
    render(<Settings />);
    await press(keep(), 'On');
    expect(JSON.parse(localStorage.getItem(CONSENT_STORAGE_KEY) ?? '{}').preferences).toEqual({
      necessary: true, functional: true, analytics: false, marketing: false,
    });
  });

  it('says so when the browser refuses to store the choice', async () => {
    mayKeepPreferences();
    const user = userEvent.setup();
    render(<><Settings /><Toast /></>);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage unavailable'); });
    await user.selectOptions(expiry(), '1 day');
    expect(expiry()).toHaveValue('1440');
    expect(keep()).toHaveAccessibleDescription('This browser refuses to store it, so the default expiry lasts for this visit only.');
    expect(await screen.findByText('Your default expiry will last for this visit only.')).toBeVisible();
  });

  it('says that the default is for a gift from Create, and what a Studio project starts at', () => {
    render(<Settings />);
    expect(expiry()).toHaveAccessibleDescription(
      `How long a gift link from Create works. A Studio project starts at ${DEFAULT_EXPIRY_MINUTES / 1440} days. You can change it on the gift; one you already started keeps its own.`
    );
  });

  it('keeps the theme and the motion whether that switch is on or off', async () => {
    render(<Settings />);
    expect(chosen(keep())).toBe('Off');
    await userEvent.click(screen.getByRole('button', { name: 'Dark' }));
    await press(motion(), 'On');
    reload();
    expect(chosen(keep())).toBe('Off');
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
    expect(chosen(motion())).toBe('On');
  });
});

describe('Settings: clear cached data', () => {
  const cached = () => {
    const queryClient = makeQueryClient();
    queryClient.setQueryDefaults(['project'], { gcTime: Infinity });
    queryClient.setQueryData(['project', 'proj_1'], { id: 'proj_1' });
    return queryClient;
  };

  it('asks first, says what stays, and does nothing on Cancel', async () => {
    const user = userEvent.setup();
    const queryClient = cached();
    render(<Settings />, { queryClient });
    await user.click(screen.getByRole('button', { name: 'Clear cached data' }));
    const dialog = screen.getByRole('dialog', { name: 'Clear cached data?' });
    expect(dialog).toHaveTextContent('A gift you have started, a payment on its way, your replies, your choices on this page and your wallet sign-in all stay.');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(queryClient.getQueryData(['project', 'proj_1'])).toEqual({ id: 'proj_1' });
  });

  it('forgets what was read from the server, touches nothing stored in the browser, and says that it is reading again', async () => {
    mayKeepPreferences();
    localStorage.setItem('novagift.giftDraft.somebody', '{"amount":"5"}');
    const user = userEvent.setup();
    const queryClient = cached();
    render(<><Settings /><Toast /></>, { queryClient });
    const before = { ...localStorage };
    await user.click(screen.getByRole('button', { name: 'Clear cached data' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear cached data' }));
    expect(await screen.findByText('Reading everything again.')).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(queryClient.getQueryData(['project', 'proj_1'])).toBeUndefined();
    expect({ ...localStorage }).toEqual(before);
  });
});
