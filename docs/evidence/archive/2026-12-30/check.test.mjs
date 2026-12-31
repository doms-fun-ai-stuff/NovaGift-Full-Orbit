// The page of 2026-12-30 as it is, and each of its data cells changed once: every change has to be found.
//   node --test docs/evidence/archive/2026-12-30/check.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PAGE, checkDay, folder } from './check.mjs';

const page = readFileSync(PAGE, 'utf8');
const kept = folder();
const problems = (text) => checkDay(text, kept).problems;

test('the page agrees with the records', () => assert.deepEqual(problems(page), []));

test('a change in any cell of any table is found', () => {
  const lines = page.split('\n');
  let cells = 0;
  lines.forEach((line, at) => {
    if (!line.startsWith('|') || /^\|(---\|)+$/.test(line)) return;
    const parts = line.split('|');
    for (let cell = 1; cell < parts.length - 1; cell += 1) {
      const text = parts[cell], place = text.search(/[A-Za-z0-9]/), other = text[place] === '7' ? '8' : '7';
      const changed = [...lines.slice(0, at), [...parts.slice(0, cell), text.slice(0, place) + other + text.slice(place + 1), ...parts.slice(cell + 1)].join('|'), ...lines.slice(at + 1)].join('\n');
      assert.notEqual(problems(changed).length, 0, `line ${at + 1}, cell ${cell}: ${text}`);
      cells += 1;
    }
  });
  assert.ok(cells > 40, 'the page has tables');
});

test('a row, a balance or a whole run that is missing is found, and so is a wrong count', () => {
  const lines = page.split('\n');
  lines.forEach((line, at) => {
    if (/^\| \d+ \|/.test(line) || / \| yes \|$/.test(line)) assert.notEqual(problems([...lines.slice(0, at), ...lines.slice(at + 1)].join('\n')).length, 0, line);
  });
  assert.notEqual(problems(page.replace(/\n## Run (\d+)\.[^]*?(?=\n## )/, '')).length, 0);
  for (const words of ['The tables list', "Horizon's records of all"]) assert.notEqual(problems(page.replace(new RegExp(`${words} (\\d+)`), (_, count) => `${words} ${Number(count) + 1}`)).length, 0, words);
});
