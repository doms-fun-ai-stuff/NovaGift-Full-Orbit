// S09: the header's control group. The theme switch and the pill's controls are one group, an open panel
// carries the menu class (and is still the div.fixed the browser journeys look for), and nothing the
// journeys find by class, by name or by test id has moved. Layout itself is measured in a browser; jsdom
// has none, so the stylesheet's rules are guarded as text.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, render, screen, waitFor, within } from '@/test-utils';
import { mockApi } from '@/test/apiMocks';
import { Link } from 'react-router-dom';
import { Header } from './Header';

const panels = () => [...document.querySelectorAll('div.fixed.nh-menu')];
const css = () => fs.readFileSync(path.resolve(__dirname, '../ui/header/controls.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

beforeEach(() => {
  localStorage.clear();
  mockApi({});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the header control group', () => {
  it('holds the theme switch and the pill, in the order a keyboard reaches them', () => {
    render(<Header />);
    const group = document.querySelector('header.nova-header .nova-header-actions.nh-controls') as HTMLElement;
    expect(group).not.toBeNull();
    expect(within(group.querySelector('.nh-theme') as HTMLElement).getByRole('button', { name: 'Toggle theme' })).toBeVisible();
    const names = within(group)
      .getAllByRole('button')
      .map((button) => (button.getAttribute('aria-label') ?? button.textContent ?? '').replace(/,.*/, ''));
    expect(names).toEqual(['Toggle theme', 'XLM price', 'Rewards. Connect a wallet to see your Aura Points', 'Balance', 'Notifications', 'Connect wallet']);
  });

  it('in the drawer Escape closes the results of the search first, and the drawer with the next press', async () => {
    const user = userEvent.setup();
    render(<Header />);
    await user.click(screen.getByRole('button', { name: 'Open navigation' }));
    const field = screen.getByRole('combobox', { name: 'Search projects' });
    await user.type(field, 'team');
    expect(screen.getByText('Connect your wallet to search your projects.')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
    expect(field).toHaveFocus();
    expect(field).toHaveValue('');
    expect(screen.queryByText('Connect your wallet to search your projects.')).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open navigation' })).toHaveFocus();
  });

  it('says whether motion is on, from the one motion setting', () => {
    const first = render(<Header />);
    expect(document.querySelector('.nh-controls')).toHaveAttribute('data-motion', 'true');
    first.unmount();
    localStorage.setItem('nova.motion', 'off');
    render(<Header />);
    expect(document.querySelector('.nh-controls')).toHaveAttribute('data-motion', 'false');
  });

  it('keeps every class, name and landmark the browser journeys find', async () => {
    render(<Header />);
    const pill = document.querySelector('header .nova-wallet') as HTMLElement; // tests/e2e/studio.spec.ts
    expect(pill.querySelector('.nova-aura')).not.toBeNull();
    const power = document.querySelector('.nova-connect') as HTMLElement; // personas.ts, account-switch.spec.ts
    expect(power).toHaveAttribute('aria-label', 'Connect wallet');
    expect(power.querySelector('.nova-power')).toHaveAttribute('data-connected', 'false');
    expect(document.querySelector('.nova-wallet-tip')).toHaveTextContent('Connect · Find a wallet');
    expect(document.querySelector('.nova-alerts')?.getAttribute('aria-label')).toMatch(/^Notifications, /); // first-exchange.spec.ts
    expect(screen.getByRole('button', { name: 'Open navigation' })).toBeInTheDocument();
    // Named as soon as the server has said which network it is (NetworkName.test.tsx).
    await waitFor(() => expect(document.querySelector('.nova-network')).toHaveTextContent(/Stellar Testnet|Local simulation|Stellar Mainnet/));
  });

  it('opens one panel at a time, as a div.fixed with the menu class; Escape closes it with focus on its control', async () => {
    const user = userEvent.setup();
    render(<Header />);
    await user.click(screen.getByRole('button', { name: /^XLM price/ }));
    expect(panels()).toHaveLength(1);
    expect(within(panels()[0] as HTMLElement).getByRole('heading', { name: 'Market prices' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: /^Notifications, / }));
    expect(panels()).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: 'Market prices' })).toBeNull();
    // thanks-kit.ts finds the bell's list as div.max-h-80 with the heading, first-exchange.spec.ts as div.fixed with it.
    expect(within(panels()[0].querySelector('div.max-h-80') as HTMLElement).getByRole('heading', { name: 'Notifications' })).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Balance' }));
    expect(panels()).toHaveLength(1);
    await user.keyboard('{Escape}');
    expect(panels()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Balance' })).toHaveFocus();
  });

  it.each([['XLM price', /^XLM price/], ['Notifications', /^Notifications, /], ['Balance', 'Balance']])('by the keyboard alone: %s closes when the menu opens, and is not back when the menu closes', async (_what, name) => {
    const user = userEvent.setup();
    render(<Header />);
    screen.getByRole('button', { name }).focus();
    await user.keyboard('{Enter}');
    expect(panels()).toHaveLength(1);
    screen.getByRole('button', { name: 'Open navigation' }).focus(); // no pointer: nothing was pressed outside the panel
    expect(panels()).toHaveLength(1);
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
    expect(panels()).toHaveLength(0);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(panels()).toHaveLength(0);
  });

  it('by the keyboard alone: an open panel closes when another page is opened', async () => {
    const user = userEvent.setup();
    render(<><Header /><Link to="/guide">A link of the page</Link></>);
    screen.getByRole('button', { name: /^XLM price/ }).focus();
    await user.keyboard('{Enter}');
    expect(panels()).toHaveLength(1);
    screen.getByRole('link', { name: 'A link of the page' }).focus();
    await user.keyboard('{Enter}');
    expect(panels()).toHaveLength(0);
  });

  it('has a sheet at 601 px and below, moves a panel in only when motion is on, and never covers the page', () => {
    const rules = css();
    const phone = rules.match(/@media \(max-width: 601px\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(phone).toMatch(/\.nh-menu \{[^}]*top: auto !important;[^}]*bottom: [^;]+;[^}]*\}/);
    expect(rules).toMatch(/body:has\(\.nh-controls\[data-motion='true'\]\) \.nh-menu \{[^}]*animation:/);
    // No scrim: a press outside an open panel closes it and still reaches what was pressed, as before.
    expect(rules).not.toMatch(/inset: 0/);
  });

  it('leaves alone what a journey reads from the page: the power dot, which controls are shown, and the letter case', () => {
    const rules = css();
    expect(rules).not.toMatch(/\.nova-power/); // tests/e2e/studio.spec.ts reads its colour
    expect(rules).not.toMatch(/text-transform/); // first-exchange.spec.ts reads the bell's innerText
    const hidden = [...rules.matchAll(/([^{}]+)\{[^{}]*display: none[^{}]*\}/g)].map((rule) => rule[1].trim());
    for (const selector of hidden) expect(selector).not.toMatch(/nova-(connect|alerts|price|balance|wallet-tip)\b(?!.*(::|>))/);
  });
});
