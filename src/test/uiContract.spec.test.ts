/**
 * The browser journeys in tests/rig find controls by data-testid. This check
 * fails as soon as an id they use no longer appears anywhere in the app's
 * source, before the slower browser run would.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');

function filesUnder(dir: string, match: RegExp): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(full, match);
    return match.test(entry.name) ? [full] : [];
  });
}

const read = (file: string) => fs.readFileSync(file, 'utf8');

/** Ids the journeys ask for: getByTestId('…') and [data-testid="…"] selectors. */
function idsUsedBySpecs(): string[] {
  const text = filesUnder(path.join(ROOT, 'tests/rig'), /\.ts$/).map(read).join('\n');
  const ids = [
    ...text.matchAll(/getByTestId\(\s*['"`]([a-z0-9-]+)['"`]/g),
    ...text.matchAll(/data-testid=["']?([a-z0-9-]+)/g),
  ].map((m) => m[1]);
  return [...new Set(ids)].sort();
}

/** Ids the app renders: literal data-testid / testId values, both sides of a condition, and the fixed prefix of template ones. */
function idsInSource(): { literal: Set<string>; prefixes: string[] } {
  const text = filesUnder(path.join(ROOT, 'src'), /\.tsx?$/)
    .filter((file) => !/\.(test|spec)\.tsx?$/.test(file) && !file.includes(`${path.sep}test${path.sep}`))
    .map(read)
    .join('\n');
  const literal = new Set(
    [...text.matchAll(/(?:data-testid|testId)(?:=|:\s*)["']([a-z0-9-]+)["']/g), ...text.matchAll(/testId\s*=\s*\{?\s*["']([a-z0-9-]+)["']/g)].map((m) => m[1]),
  );
  // data-testid={gone ? 'one-id' : 'another-id'}: only what follows "?" and ":" is an id, not what the condition compares.
  for (const [, condition] of text.matchAll(/(?:data-testid|testId)=\{([^{}`]*\?[^{}`]*)\}/g)) {
    for (const [, id] of condition.matchAll(/[?:]\s*["']([a-z0-9-]+)["']/g)) literal.add(id);
  }
  const prefixes = [...text.matchAll(/(?:data-testid|testId)=\{`([a-z0-9-]+)\$\{/g)].map((m) => m[1]);
  return { literal, prefixes };
}

describe('data-testid values the browser journeys rely on', () => {
  it('finds every one of them in the app source', () => {
    const used = idsUsedBySpecs();
    expect(used.length).toBeGreaterThan(30); // the parser still sees the journeys
    const { literal, prefixes } = idsInSource();
    const missing = used.filter((id) => !literal.has(id) && !prefixes.some((prefix) => id.startsWith(prefix)));
    expect(missing).toEqual([]);
  });
});
