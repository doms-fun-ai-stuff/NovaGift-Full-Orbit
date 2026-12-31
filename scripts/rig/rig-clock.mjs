#!/usr/bin/env node
// npm run rig:clock -- +2h | reset | show
// Moves the sim rig's business time (API, payout worker and scheduler read the
// offset from the clock file). The file is the one the launcher gives this copy:
// .rig/clock.sim, or .rig/clock.sim-<offset> for a copy started with RIG_PORT_OFFSET.
import { pathToFileURL } from 'node:url';
import { portOffset, rigFiles } from './lib/config.mjs';
import { runClock } from './clock.mjs';

/** The clock settings for the sim copy on this port offset (the same file the launcher passes). */
export function clockEnv(offset = portOffset()) {
  return { NOVAGIFT_CLOCK_FILE: rigFiles('sim', offset).clock, NOVAGIFT_TEST_CLOCK: '1' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, lines } = runClock(process.argv.slice(2), { ...process.env, ...clockEnv() });
  for (const line of lines) console.log(line);
  process.exitCode = code;
}
