// The header's wallet control: a person who opens the application for the first time sees where to begin, and a
// connected one sees which wallet it is. What it does stays one press, and its two names stay on one button each
// (the browser journeys find it by button[aria-label=...], tests/rig/rehearsal/thanks-kit.ts).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { act, cleanup, render, screen, within } from '@/test-utils';
import { HOST, mockApi } from '@/test/apiMocks';
import { shortAddress } from '@/lib/stellarAddress';
import { useWalletStore } from '@/stores/useWalletStore';
import { Header } from '@/components/layout/Header';

const named = (name: string) => document.querySelectorAll(`button[aria-label="${name}"]`);
const control = () => document.querySelector('.nova-wallet-switch') as HTMLElement;
const live = () => document.querySelector('body > [aria-live="polite"]') as HTMLElement;
/** The words a person sees in the button, without what is drawn or only said (.nh-rest: shell.css takes it out of sight). */
const words = (button: Element) => {
  const seen = button.querySelector('.nh-words')?.cloneNode(true) as Element | undefined;
  seen?.querySelectorAll('.nh-rest').forEach((rest) => rest.remove());
  return seen?.textContent;
};
const connected = { connected: true, publicKey: HOST };
const before = useWalletStore.getState();

beforeEach(() => {
  localStorage.clear();
  mockApi({ 'POST /api/events': { body: {} } });
  useWalletStore.setState({ init: async () => {} });
});
afterEach(() => {
  cleanup();
  act(() => useWalletStore.setState(before, true));
  vi.unstubAllGlobals();
});

describe('the wallet control in the header', () => {
  it('shows the word "Connect", is named "Connect wallet", to somebody with no wallet connected, and connects in one press', async () => {
    const connect = vi.fn(async () => ({ publicKey: '', connected: false, outcome: 'cancelled' as const }));
    useWalletStore.setState({ connect });
    render(<Header />);
    expect(named('Connect wallet')).toHaveLength(1);
    expect(named('Disconnect wallet')).toHaveLength(0);
    expect(words(named('Connect wallet')[0])).toBe('Connect');
    expect(screen.getByRole('button', { name: 'Connect wallet' })).toBe(named('Connect wallet')[0]);
    expect(control().querySelector('.nh-address')).toBeNull();
    await userEvent.click(named('Connect wallet')[0]);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('shows the short address of a connected wallet as text, and one button beside it that disconnects in one press', async () => {
    const disconnect = vi.fn(async () => {});
    useWalletStore.setState({ ...connected, disconnect });
    render(<Header />);
    const address = control().querySelector('.nh-address') as HTMLElement;
    expect(address).toHaveTextContent(`Connected wallet ${shortAddress(HOST)}`);
    expect(address.closest('button, a')).toBeNull();
    expect(named('Disconnect wallet')).toHaveLength(1);
    expect(named('Connect wallet')).toHaveLength(0);
    const button = named('Disconnect wallet')[0];
    // No menu behind it, and the full address is not put into a hint that today's control does not have.
    for (const attribute of ['aria-haspopup', 'aria-expanded', 'title']) expect(button).not.toHaveAttribute(attribute);
    expect(control().outerHTML).not.toContain(HOST);
    await userEvent.click(button);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps the hint for a browser without a wallet, and Copy address for a connected one', () => {
    const first = render(<Header />);
    expect(within(control()).getByRole('link', { name: 'Find a wallet', hidden: true })).toHaveAttribute('href', 'https://stellar.org/ecosystem/projects?tag=wallet');
    first.unmount();
    useWalletStore.setState(connected);
    render(<Header />);
    expect(within(control()).getByRole('button', { name: 'Copy address', hidden: true })).toBeInTheDocument();
  });

  it('says that it is connecting, in the button and to a screen reader, and takes no second press', () => {
    useWalletStore.setState({ connecting: true });
    render(<Header />);
    const button = screen.getByRole('button', { name: 'Connecting wallet' });
    expect(button).toBeDisabled();
    expect(words(button)).toBe('Connecting…');
    expect(live()).toHaveTextContent('Connecting wallet');
    // Not a role="status": the browser journeys write down every status line a page says.
    expect(live()).not.toHaveAttribute('role');
  });

  it('reads out why a wallet did not connect, and is ready for the next press', async () => {
    let answer = (_: { publicKey: string; connected: false; outcome: 'error' | 'cancelled'; error?: string }) => {};
    const connect = vi.fn(() => {
      useWalletStore.setState({ connecting: true });
      return new Promise<Awaited<ReturnType<typeof before.connect>>>((resolve) => {
        answer = (result) => {
          useWalletStore.setState({ connecting: false });
          resolve(result);
        };
      });
    });
    useWalletStore.setState({ connect });
    render(<Header />);
    expect(live()).toBeEmptyDOMElement();
    await userEvent.click(named('Connect wallet')[0]);
    expect(live()).toHaveTextContent('Connecting wallet');
    await act(async () => answer({ publicKey: '', connected: false, outcome: 'error', error: 'The wallet is locked' }));
    expect(live()).toHaveTextContent(/^The wallet is locked$/);
    expect(named('Connect wallet')[0]).toBeEnabled();
    await userEvent.click(named('Connect wallet')[0]);
    expect(live()).toHaveTextContent(/^Connecting wallet$/);
    await act(async () => answer({ publicKey: '', connected: false, outcome: 'cancelled' }));
    expect(live()).toHaveTextContent(/^Wallet selection cancelled$/);
  });

  it('gives up words where the header is narrow, never the word Connect, a control or the hint', () => {
    const css = fs.readFileSync(path.resolve(__dirname, './wallet.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const hidden = [...css.matchAll(/([^{}]+)\{[^{}]*(display: none|clip-path)[^{}]*\}/g)].map((rule) => rule[1].trim());
    expect(hidden).toEqual(['.nova-wallet .nova-total', '.nova-wallet .nova-balance span', '.nh-address']);
  });
});
