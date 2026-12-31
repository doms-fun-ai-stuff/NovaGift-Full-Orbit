export type DeckTransition = 'flip' | 'slide';

export function positionInFan(index: number, current: number, size: number) {
  const half = Math.floor(size / 2);
  return ((index - current + size + half) % size) - half;
}

// With six cards the centre has three neighbours on the left and two
// on the right. Match the reach of the two sides without moving the centre.
export function fanOffset(position: number, size: number) {
  return size === 6 && position > 0 ? position * 1.5 : position;
}

type Pose = {
  x: number;
  y: number;
  rotation: number;
  scale: number;
  turn?: number;
  tilt?: number;
  layer: number;
  opacity?: number;
};

// X uses card widths and Y uses card heights. Keep the lighting and type
// on the actual card so that the art and text turn together.
function frame(offset: number, pose: Pose): Keyframe {
  const { x, y, rotation, scale, turn = 0, tilt = 0, layer, opacity = 1 } = pose;
  return {
    offset,
    transform:
      'perspective(980px) translate3d(' +
      x * 100 +
      '%, ' +
      y * 100 +
      '%, 0)' +
      ' rotateZ(' +
      rotation +
      'deg) rotateX(' +
      tilt +
      'deg) rotateY(' +
      turn +
      'deg) scale(' +
      scale +
      ')',
    opacity,
    zIndex: layer,
  };
}

export function cardPath(
  mode: DeckTransition,
  from: number,
  to: number,
  direction: number,
  spread: number,
  size: number
): Keyframe[] {
  const slot = (p: number): Pose => ({
    x: fanOffset(p, size) * spread,
    y: Math.abs(p) * 0.09,
    rotation: p * 8,
    scale: 1 - Math.abs(p) * 0.06,
    layer: 30 - Math.abs(p) * 5,
  });
  const start = slot(from),
    end = slot(to);
  const middle = slot(0);

  if (mode === 'flip') {
    // Exchange the two real faces exactly edge-on. The inactive copy
    // travels behind the turning card, out of sight.
    const spine = {
      ...middle,
      y: -0.052,
      scale: 1.034,
      rotation: -direction * 3,
      tilt: 4,
      layer: 40,
    };
    const pocket = { ...middle, y: 0.06, scale: 0.73, layer: 12, opacity: 0 };
    if (from === 0) {
      return [
        frame(0, start),
        frame(0.46, { ...spine, turn: -direction * 82 }),
        frame(0.5, { ...spine, turn: -direction * 90 }),
        frame(0.501, { ...spine, turn: -direction * 90, opacity: 0 }),
        frame(0.73, pocket),
        frame(0.78, { ...pocket, layer: end.layer, opacity: 1 }),
        frame(1, end),
      ];
    }
    if (to === 0) {
      return [
        frame(0, start),
        frame(0.22, { ...pocket, layer: start.layer, opacity: 1 }),
        frame(0.27, pocket),
        frame(0.499, { ...spine, turn: direction * 90, opacity: 0 }),
        frame(0.5, { ...spine, turn: direction * 90 }),
        frame(0.54, { ...spine, turn: direction * 82 }),
        frame(1, end),
      ];
    }
  } else {
    // Leave a gap for the incoming card to clear the top of the stack.
    // Reverse depth only while the two edges are apart.
    if (from === 0) {
      const outgoing = {
        x: -direction * 0.563,
        y: 0.144,
        rotation: -direction * 12,
        turn: direction * 26,
        tilt: -6,
        scale: 0.91,
        layer: 38,
      };
      return [
        frame(0, { ...start, layer: 38 }),
        frame(0.39, outgoing),
        frame(0.4, { ...outgoing, layer: end.layer }),
        frame(0.65, {
          ...end,
          x: end.x * 0.84,
          y: end.y + 0.069,
          turn: direction * 11,
          scale: end.scale - 0.058,
        }),
        frame(1, end),
      ];
    }
    if (to === 0) {
      const far = Math.abs(from) > 1;
      const lift = {
        x: direction * (far ? 0.865 : 0.614),
        y: -0.058,
        rotation: direction * (far ? 7 : 4),
        turn: -direction * 14,
        tilt: 5,
        scale: 1.01,
        layer: 32,
      };
      return [
        frame(0, start),
        frame(0.39, lift),
        frame(0.4, { ...lift, layer: 40 }),
        frame(0.77, {
          ...end,
          x: direction * 0.088,
          y: -0.025,
          rotation: direction * 1.2,
          scale: 1.022,
          layer: 40,
        }),
        frame(1, end),
      ];
    }
  }

  const looping = Math.abs(from - to) > size / 2;
  const mid = (from + to) / 2;
  const tucked = mode === 'flip';
  const inside = !tucked && from === direction && to === -direction;
  const layer = looping ? 5 : Math.min(start.layer, end.layer);
  return [
    frame(0, { ...start, layer }),
    frame(inside ? 0.29 : 0.5, {
      ...slot(mid),
      layer,
      x: looping || inside ? 0 : mid * spread * (tucked ? 0.42 : 1),
      rotation: looping || inside ? 0 : mid * (tucked ? 4 : 8),
      y: looping ? 0.123 : tucked ? 0.07 : 0.11,
      scale: looping ? 0.73 : tucked ? 0.84 : 0.91,
    }),
    frame(1, { ...end, layer }),
  ];
}
