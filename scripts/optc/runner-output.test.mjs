// The files a runner leaves in a case folder, read back by the batch export: whatever is missing, cut short, edited or
// from somewhere else is a blocked case with a reason, and never a row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from './export-evidence.mjs';
import { build, scenario } from './test-fixture.mjs';

const json = (value) => JSON.stringify(value);
const lines = (trace) => trace.map((m) => json(m) + '\n').join('');

/** A finished and closed case in a folder of its own, changed by `spoil`, then exported. */
async function exported(spoil) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'optc-output-')));
  const log = [console.log, console.error];
  console.log = console.error = () => {};
  try {
    const s = await scenario({ id: 'direct' });
    s.deposit();
    s.mark('funded');
    s.event.project.status = 'ACTIVE'; // still active at the close, so no active.json is needed
    s.mark('active');
    const folder = join(dir, 'direct');
    mkdirSync(folder);
    const put = (name, text) => writeFileSync(join(folder, name), text);
    put('fixture.json', json(s.f));
    put('milestones.jsonl', lines(s.trace));
    const { closing, fingerprint } = s.result();
    put('closing.json', json({ closing, fingerprint }));
    put('browser.json', json(s.browser()));
    await spoil({ s, dir, folder, put, drop: (name) => rmSync(join(folder, name)) });
    await run({ dir, offset: s.ctx.offset, build }, { sample: async () => s.snap });
    const read = (name) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
    return { rows: read('observed.json').cases, blocked: read('blocked.json').find((b) => b.id === 'direct'), code: process.exitCode };
  } finally {
    [console.log, console.error] = log;
    process.exitCode = 0;
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a complete case folder is exported as one row', async () => {
  const { rows, blocked, code } = await exported(() => {});
  assert.deepEqual([rows.length, rows[0].id, blocked, code], [1, 'direct', undefined, 2]);
});

test('incomplete or malformed runner output gives a reason and no row', async () => {
  const spoiled = {
    'no milestones file': [({ drop }) => drop('milestones.jsonl'), 'missing milestones'],
    'an empty milestones file': [({ put }) => put('milestones.jsonl', '\n'), 'missing milestones'],
    'a last line cut short': [({ s, put }) => put('milestones.jsonl', lines(s.trace).slice(0, -9)), 'invalid or unavailable evidence'],
    'a milestone nobody defined': [({ s, put }) => put('milestones.jsonl', lines([...s.trace, { t: s.trace.at(-1).t, name: 'done', seen: 'screen' }])), 'invalid or out-of-order milestone 4'],
    'a milestone nobody saw': [({ s, put }) => put('milestones.jsonl', lines([...s.trace, { t: s.trace.at(-1).t, name: 'paid', seen: 'assumed' }])), 'invalid or out-of-order milestone 4'],
    'a milestone with a figure in it': [({ s, put }) => put('milestones.jsonl', lines([{ ...s.trace[0], amount: '6' }, ...s.trace.slice(1)])), 'invalid or out-of-order milestone 1'],
    'a milestone without a time': [({ s, put }) => put('milestones.jsonl', lines([{ name: 'deposit', seen: 'screen' }, ...s.trace.slice(1)])), 'invalid or out-of-order milestone 1'],
    'milestones that go back in time': [({ s, put }) => put('milestones.jsonl', lines([...s.trace].reverse())), 'invalid or out-of-order milestone 2'],
    'a step left out': [({ s, put }) => put('milestones.jsonl', lines(s.trace.slice(1))), 'funded contradicts ledger or persisted state'],
    'a step too many': [({ s, put }) => put('milestones.jsonl', lines([...s.trace, { t: s.trace.at(-1).t, name: 'paid', seen: 'screen' }])), 'paid milestone lacks matching ledger operation in order'],
    'no fixture': [({ drop }) => drop('fixture.json'), 'missing fixture'],
    'a fixture cut short': [({ s, put }) => put('fixture.json', json(s.f).slice(0, -5)), 'invalid or unavailable evidence'],
    'a fixture without its opening': [({ s, put }) => put('fixture.json', json({ ...s.f, opening: undefined })), 'missing opening checkpoint, use --open after setup'],
    'a fixture of another build': [({ s, put }) => put('fixture.json', json({ ...s.f, build: 'def4321abc' })), 'case, build or offset mismatch'],
    'a fixture of another copy': [({ s, put }) => put('fixture.json', json({ ...s.f, rigOffset: 720 })), 'case, build or offset mismatch'],
    'a fixture of another case': [({ s, put }) => put('fixture.json', json({ ...s.f, case: 'maya' })), 'case, build or offset mismatch'],
    'a fixture with an expected value': [({ s, put }) => put('fixture.json', json({ ...s.f, expected: { replies: 1 } })), 'unknown fixture field'],
    'a closing file that was edited': [
      ({ s, put }) => {
        const { closing, fingerprint } = s.result();
        put('closing.json', json({ closing: { ...closing, at: new Date(+s.snap.at + 1).toISOString() }, fingerprint }));
      },
      'evidence changed since final checkpoint',
    ],
    'a closing file without its fingerprint': [({ s, put }) => put('closing.json', json({ closing: s.result().closing })), 'evidence changed since final checkpoint'],
    'no record of the pages': [({ drop }) => drop('browser.json'), 'missing browser record'],
    'a record of the pages cut short': [({ s, put }) => put('browser.json', json(s.browser()).slice(0, -4)), 'invalid or unavailable evidence'],
    'a record of the pages written again after the close': [
      ({ s, put }) => {
        const record = s.browser();
        record.network[0].requests.push({ method: 'GET', path: '/api/notifications', status: 200, error: null });
        put('browser.json', json(record));
      },
      'evidence changed since final checkpoint',
    ],
    'a folder that is a link to another one': [
      ({ dir, folder }) => {
        renameSync(folder, join(dir, '..', 'optc-elsewhere-' + process.pid));
        symlinkSync(join(dir, '..', 'optc-elsewhere-' + process.pid), folder);
      },
      'unexpected file link',
    ],
    'a blocker beside a closing file': [({ put }) => put('blocked.json', json({ reason: 'pending' })), 'invalid or contradictory blocker'],
    'a blocker in words of its own': [
      ({ put, drop }) => {
        drop('closing.json');
        put('blocked.json', json({ reason: 'Error: connect ECONNREFUSED' }));
      },
      'invalid or contradictory blocker',
    ],
  };
  try {
    for (const [name, [spoil, reason]] of Object.entries(spoiled)) {
      const { rows, blocked, code } = await exported(spoil);
      assert.deepEqual([rows.length, blocked, code], [0, { id: 'direct', status: 'blocked', reason }, 1], name);
    }
  } finally {
    rmSync(join(tmpdir(), 'optc-elsewhere-' + process.pid), { recursive: true, force: true });
  }
});

test('a folder that is no case stops the whole export', async () => {
  await assert.rejects(exported(({ dir }) => mkdirSync(join(dir, 'direct-2'))), /unknown case folder/);
});
