import { closedY } from './presentGeometry';

function ease(time: number, start: number, end: number) {
  const t = Math.min(1, Math.max(0, (time - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

// Lift past the entire overlap before travelling back. Turn in the clear,
// then lean the open tray against the far edge while the note rises.
export function presentPose(t: number) {
  const rise = ease(t, 0.025, 0.315);
  const slide = ease(t, 0.203, 0.602);
  const tilt = ease(t, 0.48, 0.87);
  const settle = ease(t, 0.59, 0.945);
  return {
    x: 1.49 * slide,
    y: closedY + 0.81 * rise - 1.48 * settle,
    z: -2.68 * slide + 1.125 * settle,
    angle: -1.36 * tilt,
    noteY: -0.38 + 1.56 * ease(t, 0.47, 1),
  };
}
