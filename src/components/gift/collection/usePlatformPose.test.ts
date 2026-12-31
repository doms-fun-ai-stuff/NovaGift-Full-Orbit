import { renderHook } from '@testing-library/react';
import { Group, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { families } from './designs';
import { initialView } from './stageModel';
import { usePlatformPose, bottom } from './usePlatformPose';

vi.mock('@react-three/fiber', () => ({
  useThree: () => ({
    viewport: { width: 5, height: 4.43 },
    camera: { position: { z: 14 } },
    invalidate: vi.fn(),
  }),
}));

describe('Gift platform', () => {
  it.each(families)('keeps %s on the surface as it turns, lifts and lands', (family) => {
    const model = new Group();
    const { result, rerender, unmount } = renderHook(
      (lifted: boolean) => usePlatformPose(family, { lifted, motion: true }),
      { initialProps: false }
    );
    const turn = { ...initialView, pitch: -Math.PI / 2, zoom: 1.1, yaw: Math.PI };
    const seated = () => {
      expect(model.rotation.x).toBeGreaterThan(0);
      expect(model.rotation.x).toBeLessThan(0.15);
      expect(model.rotation.y).toBeCloseTo(Math.PI);
      expect(model.rotation.z).toBe(0);
      const foot = model.localToWorld(new Vector3(0, bottom[family], 0));
      const landing = 0.5 - foot.y / (4.43 * (1 - foot.z / 14));
      expect(landing).toBeCloseTo(family === 'heirloom' ? 0.81 : 0.77, 5);
    };
    result.current(model, turn, 1000, 0);
    seated();
    rerender(true);
    result.current(model, turn, 1100, 0);
    result.current(model, turn, 1900, 0);
    expect(model.rotation.x).toBeCloseTo(-Math.PI / 2);
    rerender(false);
    result.current(model, turn, 2000, 0);
    result.current(model, turn, 2600, 0);
    seated();
    unmount();
  });
  it('skips animation and idle movement with motion off', () => {
    const { result } = renderHook(() =>
      usePlatformPose('present', { lifted: true, motion: false }, true)
    );
    const model = new Group();
    result.current(model, initialView, 100, 1);
    expect(model.rotation.x).toBe(initialView.pitch);
    const position = model.position.clone();
    result.current(model, initialView, 800, 1);
    expect(model.position.equals(position)).toBe(true);
  });
});
