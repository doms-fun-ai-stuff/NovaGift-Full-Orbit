// The page's list against the evidence documents it was taken from: it may not drift from them.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import records from './records.json';

const HASH = /\b[0-9a-f]{64}\b/;
const read = (path: string) => readFileSync(path, 'utf8');
/** The rows of a document's numbered tables, with the heading ("## …") each stands under. */
function numberedRows(path: string) {
  let heading = '';
  return read(path)
    .split('\n')
    .flatMap((line) => {
      if (line.startsWith('## ')) heading = line.slice(3);
      return /^\| \d+ \|/.test(line) && HASH.test(line) ? [{ heading, line, cells: line.split('|').map((cell) => cell.trim()) }] : [];
    });
}
const JANUARY = 'docs/evidence/TESTNET-RUNS-2027-01-01.md';
const DECEMBER = 'docs/evidence/TESTNET-RUNS-2026-12-31.md';

describe('the newest runs, shown whole', () => {
  it.each(records.full)('$title has the rows of its table, no more and no fewer', (run) => {
    const rows = numberedRows(run.document).filter(({ heading }) => run.document === JANUARY || heading.startsWith(run.title));
    expect(run.transactions.map((one) => one.hash)).toEqual(rows.map(({ line }) => HASH.exec(line)![0]));
    run.transactions.forEach((one, i) => {
      for (const fact of [one.what, one.amount, String(one.ledger), one.time]) expect(rows[i].cells).toContain(fact);
    });
  });

  it('add up to the totals that the documents state', () => {
    const count = (path: string) => records.full.filter((run) => run.document === path).reduce((sum, run) => sum + run.transactions.length, 0);
    expect(read(JANUARY)).toContain(`The table lists ${count(JANUARY)} transactions.`);
    expect(read(DECEMBER)).toContain(`The tables list ${count(DECEMBER)} transactions.`);
  });

  it('name the commits that the documents name', () => {
    for (const run of records.full) {
      for (const commit of run.version.match(/\b[0-9a-f]{8}\b/g)!) expect(read(run.document)).toContain(`\`${commit}\``);
    }
  });
});

describe('the earlier entries', () => {
  it.each(records.earlier)('$id: its last transaction, its count and its archived copy', (run) => {
    const document = read(run.document);
    expect(document).toContain(run.lastHash);
    expect(existsSync(run.archive)).toBe(true);
    const number = /^run-(\d+)$/.exec(run.id)?.[1];
    if (number) {
      const rows = numberedRows(run.document).filter(({ heading }) => heading.startsWith(`Run ${number}.`));
      expect(rows).toHaveLength(run.count);
      expect(HASH.exec(rows.at(-1)!.line)![0]).toBe(run.lastHash);
      const section = document.split(/^## /m).find((part) => part.startsWith(`Run ${number}.`))!;
      expect(section).toMatch(new RegExp(`All ${run.count} (transactions )?succeeded`));
    } else {
      const said = read(`${run.archive}/README.md`);
      expect(said).toMatch(new RegExp(`each of the ${run.count} transaction(s| hashes)`));
    }
  });

  it('are all the runs that the documents number, 1 to 20, each once', () => {
    const numbers = records.earlier.flatMap(({ id }) => /^run-(\d+)$/.exec(id)?.slice(1).map(Number) ?? []);
    expect(numbers.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });
});
