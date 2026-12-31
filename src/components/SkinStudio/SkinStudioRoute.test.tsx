/**
 * /skins?reward=<design>: the studio page opened at one design (S24; the links of the Aura panel). The address
 * chooses what is LOOKED AT, never what is saved, used or unlocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Link, useNavigate } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { cleanup, fireEvent, render, screen, waitFor } from '@/test-utils';
import { mockApi } from '@/test/apiMocks';
import { makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { skinIds } from '@/lib/presentation';
import { readDefault, starter } from '../gift/useDesign';
import { rewardDesign } from './rewardDesign';
import SkinStudioRoute from './SkinStudioRoute';

const button = (name: string | RegExp) => screen.getByRole('button', { name });
/** The design on the stage: its heading in the page's own words. */
const shown = () => document.querySelector('.nv-config h2')?.textContent;
const stage = () => document.querySelector('.nv-stage')!;

function Walk() {
  const go = useNavigate();
  return (
    <>
      <Link to="/skins">plain</Link>
      <Link to="/skins?reward=holoBlue">to Holo Blue</Link>
      <Link to="/skins?reward=cameo">to Cameo</Link>
      <button type="button" onClick={() => go(-1)}>
        back
      </button>
      <SkinStudioRoute />
    </>
  );
}
const visit = (url: string) => render(<Walk />, { routerProps: { initialEntries: [url] } });

beforeEach(() => {
  localStorage.clear();
  mockApi({});
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  return () => scroll.mockRestore();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  signOutHost();
  vi.unstubAllGlobals();
});

describe('the design an address can ask for', () => {
  it('brings Holo Blue to the front, a design of the current collection', () => {
    visit('/skins?reward=holoBlue');
    expect(shown()).toBe('Holo Blue');
    expect(stage()).toHaveAttribute('data-wrap', 'wax');
    expect(stage()).toHaveAttribute('data-edition', '3');
    expect(button('Blue Seal')).toHaveAttribute('aria-pressed', 'true');
  });

  it('gives every design the catalogue knows: in the collection when it has the finish, else as an original design', () => {
    const seen = skinIds.map((id) => {
      const { skin, wrap, assetVersion } = rewardDesign(id);
      return `${skin === id ? '' : 'WRONG '}${id} ${wrap} ${assetVersion === 1 ? 'original' : 'current'}`;
    });
    expect(seen).toEqual([
      'silver present current', 'amethyst heirloom current', 'vaporwave wax current', 'coral heirloom current',
      'iceglass wax current', 'pixelMint envelope original', 'signature wax current', 'heirloom heirloom current',
      'holoBlue wax current', 'cameo envelope original', 'emerald present current', 'sunset envelope original',
      'starlight wax current', 'auroraUnique present current', 'solarFlare envelope original', 'lumenBeam envelope original',
      'obsidian wax current',
    ]);
    visit('/skins?reward=cameo');
    expect(shown()).toBe('Cameo');
    expect(screen.getByText('Original design')).toBeVisible();
    // It stands in front of the deck beside it, under its name.
    expect(button('Original designs')).toHaveAttribute('aria-pressed', 'true');
    expect(button(/^Cameo/)).toHaveAttribute('aria-pressed', 'true');
    expect(button(/^Cameo/)).toHaveAttribute('data-front', 'true');
  });

  it.each(['', 'HOLOBLUE', 'holoBlue ', 'nosuch', 'constructor', '__proto__', '<img src=x onerror=alert(1)>', 'wax:holoBlue'])(
    'ignores %j: the page opens as it does without it, and shows none of it',
    (asked) => {
      const plain = visit('/skins');
      const usual = shown();
      plain.unmount();
      visit('/skins?reward=' + encodeURIComponent(asked));
      expect(shown()).toBe(usual);
      expect(screen.queryByRole('alert')).toBeNull();
      if (asked.length > 2) expect(document.body.innerHTML).not.toContain(asked);
    }
  );

  it('opens a locked design for looking only: not usable, not the default, nothing stored', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(0) } });
    signInHost();
    localStorage.setItem('nova.gift.default', JSON.stringify({ ...starter, skin: 'silver', wrap: 'present', assetVersion: 4 }));
    // What any first visit keeps (the theme) is there before the link is used.
    visit('/skins').unmount();
    const before = JSON.stringify({ ...localStorage });
    visit('/skins?reward=holoBlue');
    await waitFor(() => expect(document.querySelector('.nv-lock')).toHaveTextContent('Unlocks at 10 AP: 10 to go'));
    expect(shown()).toBe('Holo Blue');
    expect(button('Use for this gift')).toBeDisabled();
    expect(button('Favourite skin')).toBeDisabled();
    fireEvent.click(screen.getByText('Customize'));
    expect(button('Set as default')).toBeDisabled();
    expect(readDefault()).toMatchObject({ skin: 'silver', wrap: 'present' });
    expect(JSON.stringify({ ...localStorage })).toBe(before);
  });

  it('once it is unlocked the same address gives a design that can be used', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(1) } });
    signInHost();
    visit('/skins?reward=holoBlue');
    await waitFor(() => expect(button('Use for this gift')).toBeEnabled());
    expect(shown()).toBe('Holo Blue');
  });

  it('after another design is chosen, a reload shows the design of the address again; the choice was never saved', async () => {
    const first = visit('/skins?reward=holoBlue');
    await userEvent.click(button('Signature Ivory'));
    expect(shown()).toBe('Signature Ivory');
    first.unmount();
    visit('/skins?reward=holoBlue');
    expect(shown()).toBe('Holo Blue');
    expect(readDefault()).toBeUndefined();
  });

  it('follows a link pressed while the page is open, also the same link again, and Back returns to the design before', async () => {
    visit('/skins');
    const usual = shown();
    await userEvent.click(screen.getByText('to Holo Blue'));
    expect(shown()).toBe('Holo Blue');
    await userEvent.click(button('Signature Ivory'));
    await userEvent.click(screen.getByText('to Holo Blue'));
    expect(shown()).toBe('Holo Blue');
    await userEvent.click(screen.getByText('to Cameo'));
    expect(shown()).toBe('Cameo');
    await userEvent.click(button('back'));
    expect(shown()).toBe('Holo Blue');
    await userEvent.click(screen.getByText('plain'));
    expect(shown()).toBe(usual);
  });
});
