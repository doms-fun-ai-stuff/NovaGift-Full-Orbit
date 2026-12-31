// Only controlled diagnostics cross the CLI boundary. SDK, Prisma, JSON and
// filesystem exceptions can contain private inputs, including entire requests.
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { realpathSync, statSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { portOffset, ROOT } from '../rig/lib/config.mjs';

export class EvidenceError extends Error {}
export function check(condition, reason) {
  if (!condition) throw new EvidenceError(reason);
}
// Output contains decimal amounts, static labels, numeric counts and short
// hex aliases only. Never forward an SDK payload in a diagnostic either.
export function safeText(text) {
  return !/S[A-Z2-7]{55}|[A-Za-z0-9+/_=-]{80,}|(?:secret|signature|seed|envelope_?xdr|result_?xdr)"\s*:/i.test(
    text
  );
}
export function reasonOf(error, fallback = 'invalid or unavailable evidence') {
  return error instanceof EvidenceError && safeText(error.message) ? error.message : fallback;
}
export async function cli(action) {
  try {
    await action();
  } catch (error) {
    console.error('[optc] ' + reasonOf(error, 'local rig or evidence unavailable'));
    process.exitCode = 1;
  }
}

export function options(extra = {}) {
  const { values, positionals } = parseArgs({
    options: { offset: { type: 'string' }, ...extra },
    allowPositionals: true,
  });
  const offset = values.offset ?? process.env.RIG_PORT_OFFSET;
  check(
    /^\d{1,5}$/.test(offset) && Number(offset) > 0 && Number(offset) <= 20000,
    'specify the assigned rig offset'
  );
  check(!process.env.RIG_PORT_OFFSET || portOffset() === Number(offset), 'conflicting offsets');
  check(positionals.length === 1, 'supply one private run directory');
  const dir = realpathSync(positionals[0]);
  check(
    dir !== ROOT && !dir.startsWith(ROOT + sep) && statSync(dir).isDirectory(),
    'keep private evidence outside the repository'
  );
  const build = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  check(/^[a-f0-9]{40,64}$/.test(build), 'cannot identify build');
  return { dir, build, ...values, offset: Number(offset) };
}

export function localFile(dir, name) {
  const path = join(dir, name);
  check(realpathSync(path) === path, 'unexpected file link');
  return path;
}
export function readJson(dir, name) {
  return JSON.parse(readFileSync(localFile(dir, name), 'utf8'));
}
export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const max = 9223372036854775807n;
export function atomic(value) {
  check(
    typeof value === 'string' && /^(0|[1-9]\d{0,18})$/.test(value) && BigInt(value) <= max,
    'invalid atomic amount'
  );
  return BigInt(value);
}
export function parse(value) {
  check(
    typeof value === 'string' && /^(0|[1-9]\d{0,11})(\.\d{1,7})?$/.test(value),
    'invalid decimal amount'
  );
  const [whole, fraction = ''] = value.split('.');
  const n = BigInt(whole) * 10000000n + BigInt(fraction.padEnd(7, '0'));
  check(n <= max, 'decimal amount overflow');
  return n;
}
export function fmt(n) {
  check(typeof n === 'bigint' && n >= -max && n <= max, 'amount out of range');
  const digits = (n < 0n ? -n : n).toString().padStart(8, '0');
  return (n < 0n ? '-' : '') + digits.slice(0, -7) + '.' + digits.slice(-7);
}