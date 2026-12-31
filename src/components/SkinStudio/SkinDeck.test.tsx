/**
 * The studio page's deck of designs (UI integration, step S22).
 *
 * The page keeps what it did: the same designs, the same lock, the same two actions. What is new is how
 * a family's designs are laid out (a deck with previous and next, or the grid) and the banner. These
 * tests pin the new layout and that the lock did not move with it: a design the sender has not the
 * points for can be brought to the front and looked at, and can neither be used nor made the default.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@/test-utils';
import { newPresentationSchema } from '@/lib/presentation';
import { mockApi } from '@/test/apiMocks';
import { makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { readDefault, starter } from '../gift/useDesign';
import SkinStudio from './SkinStudio';

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const deck = () => screen.getByRole('group', { name: 'Skin deck' });
const cards = () => screen.getAllByTestId('skin-card');
const card = (id: string) => cards().find((el) => el.getAttribute('data-skin-id') === id)!;
const front = () => deck().querySelector('[data-front=true]')!;
const heading = () => document.querySelector('.nv-config h2')!.textContent;
const stage = () => document.querySelector('.nv-stage')!;

beforeEach(() => {
  localStorage.clear();
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  return () => scroll.mockRestore();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  signOutHost();
  vi.unstubAllGlobals();
});

describe('the banner', () => {
  it('carries the page\'s name as its one top heading, and the count of unlocked designs', () => {
    render(<SkinStudio />);
    const banner = document.querySelector('header.nv-skin-banner')!;
    const top = screen.getAllByRole('heading', { level: 1 });
    expect(top).toHaveLength(1);
    expect(banner).toContainElement(top[0]);
    expect(top[0]).toHaveTextContent('Gift Studio');
    expect(within(banner as HTMLElement).getByText('3 of 6 unlocked')).toBeVisible();
  });

  it('keeps "Back to gift" above it when the studio is opened from the gift form', () => {
    const onReturn = vi.fn();
    render(<SkinStudio onReturn={onReturn} />);
    click('Back to gift');
    expect(onReturn).toHaveBeenCalledWith();
  });
});

describe('the deck', () => {
  it('deals the family\'s designs, the chosen one in front, numbered in catalogue order', () => {
    render(<SkinStudio />);
    expect(cards()).toHaveLength(6);
    expect(cards().map((el) => el.getAttribute('data-skin-id'))).toEqual(['signature', 'vaporwave', 'obsidian', 'iceglass', 'starlight', 'holoBlue']);
    expect(front()).toHaveAttribute('data-skin-id', 'signature');
    expect(front()).toHaveAttribute('aria-pressed', 'true');
    expect(deck().querySelector('.nv-deck-position')).toHaveTextContent('Signature Ivory0106');
    expect(heading()).toBe('Signature Ivory');
    // Every card but the front one sits in its own place in the fan.
    expect(new Set(cards().map((el) => el.getAttribute('data-position'))).size).toBe(6);
  });

  it('"Next finish" and "Previous finish" move through the family and round its ends', () => {
    render(<SkinStudio />);
    click('Next finish');
    expect(heading()).toBe('Vaporwave Blue Seal');
    expect(front()).toHaveAttribute('data-skin-id', 'vaporwave');
    expect(stage()).toHaveAttribute('data-skin', 'vaporwave');
    click('Previous finish');
    click('Previous finish');
    expect(heading()).toBe('Holo Blue');
    click('Next finish');
    expect(heading()).toBe('Signature Ivory');
  });

  it('the left and right arrow keys do the same, and a dot goes straight to a design', () => {
    render(<SkinStudio />);
    fireEvent.keyDown(deck(), { key: 'ArrowRight' });
    expect(front()).toHaveAttribute('data-skin-id', 'vaporwave');
    fireEvent.keyDown(deck(), { key: 'ArrowLeft' });
    expect(front()).toHaveAttribute('data-skin-id', 'signature');
    click('Go to finish 4');
    expect(heading()).toBe('Iceglass Seal');
    expect(button('Go to finish 4')).toHaveAttribute('aria-current', 'true');
  });

  it('a card behind is chosen by pressing it; the front card turns over for its details and back', () => {
    render(<SkinStudio />);
    fireEvent.click(card('obsidian'));
    expect(heading()).toBe('Obsidian Gold Seal');
    expect(front()).toHaveAttribute('data-skin-id', 'obsidian');
    expect(front()).toHaveAttribute('data-back', 'false');
    fireEvent.click(front());
    expect(front()).toHaveAttribute('data-back', 'true');
    expect(heading()).toBe('Obsidian Gold Seal'); // turning a card over chooses nothing
    fireEvent.keyDown(deck(), { key: 'Escape' });
    expect(front()).toHaveAttribute('data-back', 'false');
  });

  it('has one card for a family filtered down to one, with nothing to step to', () => {
    localStorage.setItem('nova.gift.favourites', JSON.stringify(['wax:iceglass']));
    render(<SkinStudio />);
    click('Favourites');
    expect(cards()).toHaveLength(1);
    expect(heading()).toBe('Iceglass Seal'); // the stage shows what the deck shows
    expect(button('Next finish')).toBeDisabled();
    expect(button('Previous finish')).toBeDisabled();
  });

  it('follows the application\'s one motion setting', () => {
    render(<SkinStudio />);
    expect(deck()).toHaveAttribute('data-motion', 'true');
    cleanup();
    localStorage.setItem('nova.motion', 'off');
    render(<SkinStudio />);
    expect(deck()).toHaveAttribute('data-motion', 'false');
    click('Next finish'); // and still works without it
    expect(heading()).toBe('Vaporwave Blue Seal');
  });

  it('leaves the arrow keys with a modifier to the browser: Alt and Left is its Back', () => {
    render(<SkinStudio />);
    for (const held of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      // fireEvent answers false when the page took the key for itself.
      expect(fireEvent.keyDown(front(), { key: 'ArrowLeft', ...held })).toBe(true);
      expect(front()).toHaveAttribute('data-skin-id', 'signature');
    }
    expect(fireEvent.keyDown(front(), { key: 'ArrowLeft' })).toBe(false);
    expect(front()).toHaveAttribute('data-skin-id', 'holoBlue');
  });

  it('the arrow keys take the keyboard along: on to the new front card, or on to its dot, and it stays on a button', () => {
    render(<SkinStudio />);
    const arrow = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
    act(() => (front() as HTMLElement).focus());
    arrow('ArrowRight');
    expect(front()).toHaveAttribute('data-skin-id', 'vaporwave');
    expect(front()).toHaveFocus(); // so Enter turns this card over, and does not bring the last one back
    arrow('ArrowLeft');
    arrow('ArrowLeft'); // round the end
    expect(card('holoBlue')).toHaveFocus();
    act(() => button('Go to finish 6').focus());
    arrow('ArrowRight');
    expect(button('Go to finish 1')).toHaveFocus();
    act(() => button('Next finish').focus());
    arrow('ArrowRight');
    expect(heading()).toBe('Vaporwave Blue Seal');
    expect(button('Next finish')).toHaveFocus();
  });

  it('has no dots for one card: there is nowhere for them to go', () => {
    localStorage.setItem('nova.gift.favourites', JSON.stringify(['wax:iceglass']));
    render(<SkinStudio />);
    expect(screen.getAllByRole('button', { name: /^Go to finish/ })).toHaveLength(6);
    click('Favourites');
    expect(screen.queryByRole('button', { name: /^Go to finish/ })).toBeNull();
    expect(deck().querySelector('.nv-deck-position')).toHaveTextContent('Iceglass Seal0101');
  });

  it('an original design on the stage stands in front of the deck of the originals, not beside a deck of another kind', () => {
    localStorage.setItem('nova.gift.default', JSON.stringify({ ...starter, skin: 'obsidian' })); // an original design
    render(<SkinStudio />);
    expect(stage()).toHaveAttribute('data-edition', '1');
    expect(front()).toHaveAttribute('data-skin-id', 'obsidian');
    expect(front()).toHaveAttribute('aria-pressed', 'true');
    click('Blue Seal');
    expect(heading()).toBe('Signature Ivory');
    expect(front()).toHaveAttribute('aria-pressed', 'true');
  });

  // A finger or a held mouse button, moved over the front card and let go. A mouse then also sends a click.
  // jsdom has no PointerEvent here: a mouse event of that name, with the two fields a pointer adds.
  const drag = (dx: number, dy = 0) => {
    const el = front();
    const send = (type: string, clientX: number, clientY: number) =>
      fireEvent(el, Object.assign(new MouseEvent(type, { bubbles: true, clientX, clientY }), { pointerId: 1, isPrimary: true }));
    send('pointerdown', 100, 100);
    send('pointermove', 100 + dx, 100 + dy);
    send('pointerup', 100 + dx, 100 + dy);
    fireEvent.click(el, { detail: 1 });
  };

  it.each(['on', 'off'])('a swipe deals the next or the previous card and turns none over, with motion %s', (motion) => {
    localStorage.setItem('nova.motion', motion);
    render(<SkinStudio />);
    drag(-120);
    expect(front()).toHaveAttribute('data-skin-id', 'vaporwave');
    drag(120);
    drag(120);
    expect(front()).toHaveAttribute('data-skin-id', 'holoBlue');
    drag(20, -120); // that is a scroll of the page
    expect(front()).toHaveAttribute('data-skin-id', 'holoBlue');
  });

  it('a drag let go early puts the card back and does not turn it over; a still press does', () => {
    render(<SkinStudio />);
    drag(-14);
    expect(front()).toHaveAttribute('data-skin-id', 'signature');
    expect(front()).toHaveAttribute('data-back', 'false');
    drag(-2); // a hand is never quite still
    expect(front()).toHaveAttribute('data-back', 'true');
  });
});

describe('deck and grid', () => {
  it('switches to the grid and back, with the same designs and the same choice', () => {
    render(<SkinStudio />);
    click('Next finish');
    click('Show grid');
    expect(screen.queryByRole('group', { name: 'Skin deck' })).toBeNull();
    expect(document.querySelectorAll('#nv-skins .nv-thumb')).toHaveLength(6);
    expect(card('vaporwave')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(card('iceglass'));
    click('Show deck');
    expect(front()).toHaveAttribute('data-skin-id', 'iceglass');
  });

  it('a filter that leaves the chosen design out moves the stage to the first design it shows', () => {
    render(<SkinStudio />);
    click('Locked'); // signed out: Obsidian, Starlight and Holo Blue need points
    expect(cards().map((el) => el.getAttribute('data-skin-id'))).toEqual(['obsidian', 'starlight', 'holoBlue']);
    expect(heading()).toBe('Obsidian Gold Seal');
    expect(button('Use for this gift')).toBeDisabled();
    click('Unlocked');
    expect(heading()).toBe('Signature Ivory');
    expect(button('Use for this gift')).toBeEnabled();
  });

  it('a filter with nothing in it shows the usual sentence, no deck, and keeps the stage as it was', () => {
    render(<SkinStudio />);
    click('Favourites');
    expect(screen.queryByRole('group', { name: 'Skin deck' })).toBeNull();
    expect(screen.getByText('Choose the heart on an unlocked finish to save it here.')).toBeVisible();
    expect(heading()).toBe('Signature Ivory');
  });

  it('offers no switch of layout while the filter shows nothing: there is nothing to lay out', () => {
    render(<SkinStudio />);
    click('Favourites');
    expect(button('Show grid')).toBeDisabled();
    click('All');
    expect(button('Show grid')).toBeEnabled();
  });

  // jsdom draws nothing, so this guards the rule itself, as UnlockCelebration.layout.test.ts does.
  it('shows the switch, and previous and next, as off while they are off', () => {
    const css = fs.readFileSync(path.resolve(__dirname, 'deck.css'), 'utf8');
    expect(css).toMatch(/\.nv-deck-nav > button:disabled,\s*\.nv-collection-header \.nova-icon:disabled \{[^}]*opacity: 0\.45;/);
  });
});

describe('a locked design in the deck (check H-4)', () => {
  it('a fresh sender at zero points sees Holo Blue locked with the reason and the points needed, and can neither use it nor make it the default', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(0) } });
    signInHost();
    const onReturn = vi.fn();
    render(<SkinStudio onReturn={onReturn} />);
    await screen.findAllByText('Unlocks at 10 AP: 10 to go');
    const locked = card('holoBlue');
    expect(locked).toHaveAttribute('data-locked', 'true');
    expect(locked).toHaveAccessibleName('Holo Blue, locked');
    expect(locked).toHaveAccessibleDescription('Unlocks at 10 AP: 10 to go');
    expect(within(locked).getByTestId('skin-lock-reason')).toHaveTextContent('Unlocks at 10 AP: 10 to go');
    expect(within(locked).getByTestId('skin-unlock-progress')).toHaveAttribute('aria-valuemax', '10');
    // It can be brought to the front and looked at like any other.
    click('Previous finish');
    expect(heading()).toBe('Holo Blue');
    expect(stage()).toHaveAttribute('data-skin', 'holoBlue');
    const pane = document.querySelector('.nv-config') as HTMLElement;
    expect(pane.querySelector('.nv-state')).toHaveTextContent('Locked');
    expect(within(pane).getByTestId('skin-lock-reason')).toHaveTextContent('Unlocks at 10 AP: 10 to go');
    const use = button('Use for this gift');
    expect(use).toBeDisabled();
    expect(use).toHaveAccessibleDescription(/Unlocks at 10 AP: 10 to go/);
    fireEvent.click(use);
    expect(onReturn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Customize'));
    expect(button('Set as default')).toBeDisabled();
    fireEvent.click(button('Set as default'));
    expect(readDefault()).toBeUndefined();
    expect(localStorage.getItem('nova.gift.default')).toBeNull();
    // A free design beside it is unchanged.
    expect(card('signature')).toHaveAttribute('data-locked', 'false');
    expect(within(card('signature')).queryByTestId('skin-lock-reason')).toBeNull();
  });

  it('at ten points the same card is unlocked and can be used', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(1) } });
    signInHost();
    const onReturn = vi.fn();
    render(<SkinStudio onReturn={onReturn} />);
    await waitFor(() => expect(card('holoBlue')).toHaveAttribute('data-locked', 'false'));
    fireEvent.click(card('holoBlue'));
    click('Use for this gift');
    expect(onReturn).toHaveBeenCalledWith({ ...starter, assetVersion: 3, skin: 'holoBlue', wrap: 'wax' });
  });
});

describe('"Set as default" and the ribbon initial', () => {
  it('a default that differs only by its initial can be saved, and is read back with it', () => {
    localStorage.setItem('nova.gift.default', JSON.stringify({ ...starter, assetVersion: 4, wrap: 'present', skin: 'silver' }));
    render(<SkinStudio />);
    expect(heading()).toBe('Midnight Vinyl');
    fireEvent.click(screen.getByText('Customize'));
    expect(button('Default for future gifts')).toBeDisabled();
    click('Initial');
    click('Initial M');
    click('Set as default');
    expect(readDefault()).toEqual({ ...starter, assetVersion: 4, wrap: 'present', skin: 'silver', initial: 'M' });
    expect(newPresentationSchema.safeParse(readDefault()).success).toBe(true);
    expect(button('Default for future gifts')).toBeDisabled();
  });
});
