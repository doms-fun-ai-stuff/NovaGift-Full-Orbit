#!/usr/bin/env node
// npm run docker:clock -- [--test] +2h | reset | show
// Moves business time for a Docker stack started with --sim: its API, payout worker and
// scheduler read the offset from the clock directory mounted at /clock. The stack is the one
// npm run docker:up would use (COMPOSE_PROJECT_NAME and the NOVAGIFT_* variables), or the test
// identity with --test. Same arguments as npm run rig:clock.
import { pathToFileURL } from 'node:url';
import { runClock } from './clock.mjs';
import { DEFAULT_STACK, TEST_STACK, dockerClockEnv, stackIdentity } from './lib/docker-stack.mjs';
import { ensurePrivateDir } from './lib/private-file.mjs';

/** The clock arguments without the stack flag, and which stack they are for. */
export function parseDockerClockArgs(argv) {
  return { test: argv.includes('--test'), args: argv.filter((arg) => arg !== '--test') };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { test, args } = parseDockerClockArgs(process.argv.slice(2));
  const id = stackIdentity(test ? TEST_STACK : DEFAULT_STACK);
  ensurePrivateDir(id.clockDir);
  const { code, lines } = runClock(args, { ...process.env, ...dockerClockEnv(id) });
  for (const line of lines) console.log(line);
  console.log(`(project ${id.project}; only a stack started with --sim reads this clock)`);
  process.exitCode = code;
}
