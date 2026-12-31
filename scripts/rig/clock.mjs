#!/usr/bin/env node
/**
 * Test clock for the local rig. Moves business time for the API, outbox worker
 * and scheduler together by writing an offset in milliseconds to the file named
 * by NOVAGIFT_CLOCK_FILE; server/src/lib/clock.ts reads it (only when those
 * processes run with NOVAGIFT_TEST_CLOCK=1 outside production).
 *
 *   node scripts/rig/clock.mjs +61m    move forward 61 minutes (units s, m, h, d; "-" moves back)
 *   node scripts/rig/clock.mjs +5d     shifts add up: +61m then +5d is 5 days and 61 minutes ahead
 *   node scripts/rig/clock.mjs reset   back to real time
 *   node scripts/rig/clock.mjs show    print the offset and the business time
 *
 * Refuses to run when NODE_ENV is production.
 */

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const USAGE = 'usage: node scripts/rig/clock.mjs <+N|-N><s|m|h|d> | reset | show';

/** "+61m" -> 3660000, "-2h" -> -7200000; null when the text is not a shift. */
export function parseShift(text) {
  const match = /^([+-])(\d+)([smhd])$/.exec(text ?? '');
  if (!match) return null;
  const ms = Number(match[2]) * UNIT_MS[match[3]];
  return match[1] === '-' ? -ms : ms;
}

/** 90061000 -> "+1d 1h 1m 1s"; 0 -> "none". */
export function describeOffset(ms) {
  if (ms === 0) return 'none';
  let rest = Math.abs(ms);
  const parts = [];
  for (const [unit, size] of [['d', UNIT_MS.d], ['h', UNIT_MS.h], ['m', UNIT_MS.m], ['s', UNIT_MS.s]]) {
    const count = Math.floor(rest / size);
    rest -= count * size;
    if (count) parts.push(count + unit);
  }
  return (ms < 0 ? '-' : '+') + (parts.join(' ') || rest + 'ms');
}

/** The offset currently in the file; a missing or unreadable file means real time. */
export function readOffset(file) {
  try {
    const value = Number.parseInt(readFileSync(file, 'utf8').trim(), 10);
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

/** Atomic replace, so a process reading the file never sees half a number. */
function writeOffset(file, ms) {
  const temp = file + '.' + process.pid + '.tmp';
  writeFileSync(temp, String(ms) + '\n');
  renameSync(temp, file);
}

/** Runs one command; returns { code, lines } instead of printing so tests can call it. */
export function runClock(args, env) {
  if (env.NODE_ENV === 'production') return { code: 1, lines: ['clock: refusing to change time with NODE_ENV=production'] };
  const file = env.NOVAGIFT_CLOCK_FILE;
  if (!file) return { code: 1, lines: ['clock: NOVAGIFT_CLOCK_FILE is not set (the rig writes it to .rig/<mode>.env)'] };
  const [command] = args;
  const current = readOffset(file);
  let offset = current;
  if (command === 'reset') offset = 0;
  else if (command !== 'show') {
    const shift = parseShift(command);
    if (shift === null || args.length !== 1) return { code: 2, lines: [USAGE] };
    offset = current + shift;
  }
  if (command !== 'show') writeOffset(file, offset);
  const lines = ['offset ' + describeOffset(offset) + ' (' + offset + ' ms); business time ' + new Date(Date.now() + offset).toISOString()];
  if (env.NOVAGIFT_TEST_CLOCK !== '1') {
    lines.push('note: NOVAGIFT_TEST_CLOCK is not 1 here; the app applies the offset only to processes started with it');
  }
  return { code: 0, lines };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, lines } = runClock(process.argv.slice(2), process.env);
  (code === 0 ? console.log : console.error)(lines.join('\n'));
  process.exitCode = code;
}
