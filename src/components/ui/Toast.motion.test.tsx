// S03: the notices are still when motion is off in the app, not only when the device asks for it.
// They read the one motion setting (useMotionPreference) and the stylesheet follows the attribute.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '@/hooks/useToast';
import { useToast } from '@/hooks/useToast.helpers';
import { useMotionPreference } from '@/components/gift/useMotionPreference';
import { Toast } from './Toast';

function Raise() {
  const { addToast } = useToast();
  useState(() => queueMicrotask(() => addToast('Saved', 'success', 0)));
  return null;
}
const notices = async () => {
  render(
    <MemoryRouter>
      <ToastProvider>
        <Raise />
        <Toast />
      </ToastProvider>
    </MemoryRouter>
  );
  return screen.findByRole('region', { name: 'Notices' });
};

let device: { mockRestore: () => void } | undefined;
beforeEach(() => localStorage.clear());
afterEach(() => {
  device?.mockRestore(); // this spy alone: the shared stubs of the test setup stay in place
  device = undefined;
  localStorage.clear();
});

describe('the notices and the motion setting', () => {
  it('move when motion is on', async () => {
    expect(await notices()).toHaveAttribute('data-motion', 'on');
  });

  it('are still when motion was switched off in the app, and follow a change made while they are shown', async () => {
    localStorage.setItem('nova.motion', 'off');
    const region = await notices();
    expect(region).toHaveAttribute('data-motion', 'off');
    const elsewhere = renderHook(() => useMotionPreference('recipient'));
    act(() => elsewhere.result.current.setMotion(true));
    expect(region).toHaveAttribute('data-motion', 'on');
    act(() => elsewhere.result.current.setMotion(false));
    expect(region).toHaveAttribute('data-motion', 'off');
  });

  it('are still when the device asks for reduced motion', async () => {
    const original = window.matchMedia;
    device = vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      ...original(query),
      matches: query.includes('prefers-reduced-motion'),
    }));
    expect(await notices()).toHaveAttribute('data-motion', 'off');
  });

  it('have the same rule for the setting as for the device (jsdom has no animation, so this guards the rule)', () => {
    const css = fs.readFileSync(path.resolve(__dirname, './notifications.css'), 'utf8');
    const still = /\{\s*animation: none !important;\s*transition: none;\s*\}/.source;
    expect(css).toMatch(new RegExp('@media \\(prefers-reduced-motion: reduce\\) \\{\\s*\\.nv-toasts \\.nv-toast,\\s*\\.nv-toasts \\.nv-toast i ' + still));
    expect(css).toMatch(new RegExp("\\.nv-toasts\\[data-motion='off'\\] \\.nv-toast,\\s*\\.nv-toasts\\[data-motion='off'\\] \\.nv-toast i " + still));
  });
});
