import { runClock } from '../../../scripts/rig/clock.mjs';
import type { Rig } from './rig';

/** Runs scripts/rig/clock.mjs against the sim rig's clock file. */
function clock(rig: Rig, command: string): void {
  if (!rig.clockFile) throw new Error('The test clock exists in sim mode only');
  const { code, lines } = runClock([command], { NOVAGIFT_CLOCK_FILE: rig.clockFile, NOVAGIFT_TEST_CLOCK: '1' });
  if (code !== 0) throw new Error(`clock ${command} failed: ${lines.join(' ')}`);
}

/** Business time back to real time for the API, worker and scheduler. */
export const resetClock = (rig: Rig) => clock(rig, 'reset');

/** Moves business time forward so that it reads `target` plus a margin. */
export function moveClockPast(rig: Rig, target: Date, marginMs = 60_000): void {
  const seconds = Math.ceil((target.getTime() - Date.now() + marginMs) / 1000);
  clock(rig, `+${seconds}s`);
}
