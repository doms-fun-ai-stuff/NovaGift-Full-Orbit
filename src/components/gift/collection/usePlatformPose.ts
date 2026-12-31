import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import type { Group } from 'three';
import type { Family, AtelierModel } from './designs';
import { clamp, vinylPitch, type StageModel } from './stageModel';

// The standard Blender plate is framed six units high. Its top face is centred
// 81% down the photo, or 68% for the LP (art/gifts/displays.py). Bottom includes the
// plinth under the enamel and the crossed ribbons under the present.
export const bottom = { heirloom: -1.73, present: -1.32, card: -1.25, wax: -1.25 };
const standAngle = (11 * Math.PI) / 180;
const riseMs = 520;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
function smooth(value: number, start: number, end: number) {
  const u = clamp((value - start) / (end - start), 0, 1);
  return u * u * (3 - 2 * u);
}

export function usePlatformPose(
  family: Family,
  platform: StageModel['platform'],
  crystal = false,
  art?: AtelierModel
) {
  const { viewport, camera, invalidate } = useThree();
  const lift = useRef({ from: 0, target: 0, progress: 0, start: 0, pitch: 0 });
  const enabled = platform !== undefined;
  const lifted = platform?.lifted;
  const motion = platform?.motion;
  useEffect(() => {
    if (!enabled) lift.current.from = lift.current.progress = lift.current.target = 0;
    invalidate();
  }, [enabled, lifted, motion, invalidate]);

  return (group: Group, view: StageModel['view'], now: number, t: number) => {
    if (!enabled) return;
    const state = lift.current;
    const target = lifted ? 1 : 0;
    if (target !== state.target) {
      state.from = state.progress;
      state.start = now;
      state.target = target;
    }
    if (lifted) state.pitch = view.pitch;
    const elapsed = now - state.start;
    const u = motion ? smooth(elapsed, 0, riseMs) : 1;
    state.progress = mix(state.from, target, u);
    const up = state.progress;
    const contact = group.children.find((child) => child.name === 'Contact');
    if (contact) contact.visible = up < 0.015 && !(family === 'card' && t > 0.06 && t < 0.95);
    // Straighten before landing. Keep the last inspection angle through a reversal.
    const tilt = smooth(up, 0.42, 1);
    const { height, width } = viewport;
    const vinyl = art === 'midnight-vinyl';
    const landing = (vinyl ? -0.18 : family === 'heirloom' ? -0.31 : -0.27) * height;
    const seatedPitch = (vinyl ? vinylPitch : standAngle) + Math.atan(landing / camera.position.z);
    const pitch = mix(seatedPitch, state.pitch, tilt);
    group.rotation.set(pitch, view.yaw, 0);

    const box = family === 'present' && !crystal && !art;
    const egg = family === 'heirloom';
    const envelope = family === 'wax';
    const open = family === 'card' ? 0 : smooth(t, 0.04, box ? 0.56 : 0.51);
    // Fit the whole footprint as it turns, including the lid beside an open box.
    let rest, free, span;
    if (art) {
      rest = vinyl ? mix(0.203, 0.157, open) : mix(0.2, 0.139, open);
      free = vinyl ? mix(0.182, 0.144, open) : mix(0.166, 0.114, open);
      span = vinyl ? 4.07 + 0.98 * open : 3.39 + 1.01 * open;
    } else if (crystal) {
      rest = mix(0.174, 0.151, open);
      free = mix(0.153, 0.12, open);
      span = 3.9 + 1.1 * open;
    } else if (egg) {
      rest = mix(0.166, 0.139, open);
      free = mix(0.148, 0.112, open);
      span = 2.65 + 2.12 * open;
    } else if (box) {
      rest = mix(0.17, 0.121, open);
      free = mix(0.14, 0.098, open);
      span = 3.86 + 1.84 * open;
    } else {
      const reach = Math.abs(Math.sin(pitch) * Math.sin(view.yaw));
      rest = mix(0.181, 0.147, open);
      free = Math.min(0.21 - 0.059 * open, 0.6 / (2.5 + open + 2.3 * reach));
      span = 4.15 + 0.48 * open;
    }
    const scale = Math.min(height * mix(rest, free, up), (width * 0.82) / span) * view.zoom;
    group.scale.setScalar(scale);

    // The box lid slides to the right and back. Rotate around the combined
    // footprint, then move the pivot to the object's centre for free inspection.
    const x = box ? 0.72 * open : 0;
    const z =
      (art
        ? (vinyl ? 0.5 : -0.53) * tilt
        : box
          ? -0.5
          : crystal
            ? -0.3 * tilt
            : egg
              ? -0.97 * tilt
              : 0) * open;
    const y = mix(
      bottom[family],
      (art ? (vinyl ? -0.47 : 0.033 + 0.55 * open) : egg ? 0.13 : 0) +
        (envelope || crystal ? 0.52 : 0.24) * open,
      up
    );
    const offset = group.position.set(-x, -y, -z).applyEuler(group.rotation).multiplyScalar(scale);
    // In perspective, the anchor's depth changes its projection onto the photograph.
    const hover = motion ? 0.008 * Math.sin(elapsed * 0.0023) : 0;
    const projected = mix(landing, height * ((art ? 0.123 : 0.088) + hover), up);
    offset.y += projected * (1 + offset.z / camera.position.z);
    offset.z = 0;
    if (motion && (u < 1 || lifted)) invalidate();
  };
}
