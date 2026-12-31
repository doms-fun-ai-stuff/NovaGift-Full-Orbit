import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const PRELOAD = fileURLToPath(new URL('clock-ahead.cjs', import.meta.url));
const run = (code, days = '30') => spawnSync(process.execPath, ['--require', PRELOAD, '-e', code], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', CLOCK_AHEAD_DAYS: days } });
/** Asked of another process: this one may itself be running ahead. */
const realNow = () => Number(spawnSync('date', ['+%s'], { encoding: 'utf8' }).stdout) * 1000;
const near = (ms) => Math.abs(ms - realNow() - 30 * 86_400_000) < 60_000;

test('every way to ask for the time says the later one, in the process and in a worker', () => {
  const ask = '[Date.now(), new Date().getTime(), Date.parse(Date()), Reflect.construct(Date, []).getTime(), new (class extends Date {})().getTime()]';
  const { stdout } = run(`const { Worker } = require('node:worker_threads'); const { spawnSync } = require('node:child_process');
    new Worker("require('node:worker_threads').parentPort.postMessage(${ask})", { eval: true }).on('message', (inWorker) => console.log(JSON.stringify([...${ask}, ...inWorker])));`);
  const said = JSON.parse(stdout);
  assert.equal(said.length, 10);
  for (const ms of said) assert.ok(near(ms), new Date(ms).toISOString());
});

test('a date that is named stays what it is, and a date is still a Date', () => {
  const { stdout } = run("const d = new Date('2026-12-31T00:00:00Z'); console.log(JSON.stringify([d.toISOString(), new Date(0).getTime(), Date.UTC(2026, 11, 31), new Date(2026, 11, 31).getDate(), d instanceof Date, d.constructor === Date, Object.prototype.toString.call(d)]))");
  assert.deepEqual(JSON.parse(stdout), ['2026-12-31T00:00:00.000Z', 0, Date.UTC(2026, 11, 31), 31, true, true, '[object Date]']);
});

test('without a number of days it stops instead of running at the real time', () => {
  assert.match(run('1', 'soon').stderr, /needs CLOCK_AHEAD_DAYS/);
});
