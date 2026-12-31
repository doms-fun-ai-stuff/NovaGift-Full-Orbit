import { it, expect, describe } from 'vitest';
import { cardPath, positionInFan } from './deckTransition';

describe('Gift Studio card transitions', () => {
  it.each([2, 3, 4, 5, 6, 7])('keeps every finish in its own slot with %i cards', (size) => {
    for (let current = 0; current < size; current++) {
      const slots = Array.from({ length: size }, (_, i) => positionInFan(i, current, size));
      expect(new Set(slots).size).toBe(size);
      expect(slots[current]).toBe(0);
      for (const mode of ['flip', 'slide'] as const) {
        for (const direction of [-1, 1]) {
          const next = (current + direction + size) % size;
          for (let i = 0; i < size; i++) {
            const from = slots[i];
            const to = positionInFan(i, next, size);
            const keys = cardPath(mode, from, to, direction, 0.4, size);
            expect(keys[0].offset).toBe(0);
            expect(keys.at(-1)?.offset).toBe(1);
            expect(keys.at(-1)?.transform).toBe(
              cardPath(mode, to, from, -direction, 0.4, size)[0].transform
            );
            expect(
              keys.every((frame, j) => j === 0 || Number(frame.offset) > Number(keys[j - 1].offset))
            ).toBe(true);
          }
        }
      }
    }
  });
  it.each([-1, 1])('switches faces edge-on when flipping in direction %i', (dir) => {
    const outgoing = cardPath('flip', 0, -dir, dir, 0.4, 5);
    const incoming = cardPath('flip', dir, 0, dir, 0.4, 5);
    const edge = (frames: Keyframe[]) => frames.find((frame) => frame.offset === 0.5);
    expect(edge(outgoing)?.transform).toContain('rotateY(' + -90 * dir + 'deg)');
    expect(edge(incoming)?.transform).toContain('rotateY(' + 90 * dir + 'deg)');
  });
  it('exchanges depth only while the two cards are apart', () => {
    const old = cardPath('slide', 0, -1, 1, 0.4, 5);
    const next = cardPath('slide', 1, 0, 1, 0.4, 5);
    expect(Number(old[1].zIndex)).toBeGreaterThan(Number(next[1].zIndex));
    expect(Number(old[2].zIndex)).toBeLessThan(Number(next[2].zIndex));
    expect(old[1].transform).toBe(old[2].transform);
    expect(next[1].transform).toBe(next[2].transform);
  });
});
