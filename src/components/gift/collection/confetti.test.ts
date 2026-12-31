import { act, renderHook } from '@testing-library/react';
import { BoxGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contactSampler } from './confettiContacts';
import { box, presentTrays } from './presentGeometry';
import { shakeYaw } from './stageModel';
import { fallTime, lastSlip, useConfetti } from './useConfetti';

describe('confetti on the gift', () => {
  afterEach(() => vi.useRealTimers());

  it('finds the note, rim and lining in local coordinates even for a rotated, scaled gift', () => {
    const root = new Group();
    const parts = presentTrays();
    const material = new MeshBasicMaterial({ side: DoubleSide });
    const paper = new BoxGeometry(2, 1.4, 0.05);
    try {
      const note = new Mesh(paper, material);
      note.name = 'Note';
      note.position.y = 1;
      root.add(note, new Mesh(parts.base, material), new Mesh(parts.liner, material));
      root.scale.setScalar(0.53);
      root.position.set(0.6, -0.32, 0.77);
      root.rotation.set(0.25, 2.3, 0.15);
      const contact = contactSampler(root, {
        version: 1,
        assetVersion: 3,
        skin: 'starlight',
        wrap: 'present',
        celebration: 'confetti',
        reveal: 'unfold',
      })!;
      expect(contact(0, 0.3).point.y).toBeCloseTo(1.706);
      const trapped = contact(1, -0.1);
      expect(trapped.inside).toBe(true);
      expect(trapped.point.y).toBeCloseTo(box.floor + 0.04, 1);
      expect(trapped.point.z).toBeLessThan(box.z);
      const rim = contact(2, 0.55);
      expect(rim.inside).toBe(false);
      expect(rim.point.y).toBeCloseTo(box.top, 1);
      expect(rim.point.z).toBeGreaterThan(box.z);
    } finally {
      Object.values(parts).forEach((part) => part.dispose());
      material.dispose();
      paper.dispose();
    }
  });

  it('reserves a shake for a deliberate reversal and settles the gift back upright', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useConfetti(1));
    act(() => result.current.launch(performance.now()));
    expect(result.current.shake).toBeUndefined();
    act(() => vi.advanceTimersByTime(2000));
    act(() => {
      result.current.drag(100, 0, true);
      result.current.drag(154, 80);
      result.current.drag(148, 110);
      result.current.drag(93, 550);
    });
    expect(result.current.shake).toBeDefined();
    act(() => {
      result.current.drag(126, 650);
      result.current.drag(87, 725);
    });
    const run = result.current.active!;
    expect(result.current.shake).toBeUndefined();
    expect(shakeYaw(run, run.shake + 40)).toBeGreaterThan(0.1);
    expect(shakeYaw(run, run.shake + 720)).toBe(0);
    act(() => vi.advanceTimersByTime(fallTime * 1000 + 1));
    expect(result.current.active).toBeUndefined();
  });

  it('sheds the last pieces unaided and retires old timers on skip or replay', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook((play) => useConfetti(play), { initialProps: 1 });
    act(() => result.current.launch(performance.now()));
    act(() => vi.advanceTimersByTime(2200));
    expect(result.current.shake).toBeDefined();
    rerender(0);
    expect(result.current.active).toBeUndefined();
    expect(result.current.shake).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    rerender(2);
    act(() => result.current.launch(performance.now()));
    act(() => vi.advanceTimersByTime((lastSlip + fallTime) * 1000 + 2));
    expect(result.current.active).toBeUndefined();
    expect(result.current.shake).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
