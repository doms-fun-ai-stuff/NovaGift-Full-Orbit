import type { View } from './models/view.js';

// Turning a bottle by hand: degrees for the camera, radians per second for the liquid.
export function bindOrbit(
  host: HTMLButtonElement,
  signal: AbortSignal,
  view: View,
  inspecting: () => boolean,
  wake: () => void,
) {
  const { homePitch, homeYaw } = view;
  const limit = (n: number) => Math.max(-76, Math.min(85, n));
  let pitch = homePitch, yaw = homeYaw, pitchTarget = pitch, yawTarget = yaw;
  let drag: { pointer: number; x: number; y: number; pitch: number; yaw: number; moved: boolean } | undefined;
  let manual = false;
  let skipClick = false;

  function reset() {
    drag = undefined;
    manual = false;
    // Return by the nearest revolution even after multiple full turns.
    yawTarget = homeYaw + 360 * Math.round((yaw - homeYaw) / 360);
    pitchTarget = homePitch;
    wake();
  }

  host.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    host.setPointerCapture(event.pointerId);
    skipClick = false;
    drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, pitch: pitchTarget, yaw: yawTarget, moved: false };
    wake();
  }, { signal });

  function track(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = manual = true;
    const rate = (inspecting() ? .16 : 1) * 180 / Math.max(190, Math.min(host.clientWidth * .67, host.clientHeight));
    yawTarget = drag.yaw + dx * rate;
    const next = drag.pitch + dy * rate;
    pitchTarget = limit(next);
    drag.pitch += pitchTarget - next;
    wake();
  }
  host.addEventListener('pointermove', track, { signal });
  host.addEventListener('pointerup', (event) => {
    if (drag?.pointer !== event.pointerId) return;
    track(event);
    skipClick = drag.moved || !view.hit(event);
    drag = undefined;
  }, { signal });
  function cancel(event: PointerEvent) {
    if (drag?.pointer === event.pointerId) {
      skipClick = true;
      drag = undefined;
    }
  }
  host.addEventListener('pointercancel', cancel, { signal });
  host.addEventListener('lostpointercapture', cancel, { signal });
  // The native button still handles Enter, Space and assistive technology.
  host.addEventListener('click', (event) => {
    if (event.detail && skipClick) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, { signal });
  host.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home') return reset();
    manual = true;
    pitchTarget = limit(pitchTarget + (Number(event.key === 'ArrowUp') - Number(event.key === 'ArrowDown')) * 10);
    yawTarget += (Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')) * 18;
    wake();
  }, { signal });

  function step(dt: number, still: boolean) {
    const ease = still ? 1 : 1 - Math.exp(-dt * (drag ? 32 : 14));
    const dp = (pitchTarget - pitch) * ease, dy = (yawTarget - yaw) * ease;
    pitch += dp;
    yaw += dy;
    if (Math.abs(pitch - pitchTarget) + Math.abs(yaw - yawTarget) <= .005) {
      pitch = pitchTarget;
      yaw = yawTarget;
    }
    const scale = manual && !still && dt > 0 ? Math.PI / (180 * dt) : 0;
    return { pitch, yaw, vx: -dy * scale, vy: dp * scale };
  }
  return { reset, step };
}
