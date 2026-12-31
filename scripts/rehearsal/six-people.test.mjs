import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { campaignProblem, moneyLines, optionsOf } from './six-people.mjs';

const env = { RIG_PORT_OFFSET: '5600' };

test('the whole run by default: plain XLM, by request, waiting for the observer; --browser gives it to six browsers', () => {
  assert.deepEqual(optionsOf([], env), { offset: 5600, by: 'request', campaignA: 'xlm', only: undefined, wait: true });
  assert.deepEqual(optionsOf(['--campaign-a', 'usdc', '--only', '4', '--no-wait'], env), { offset: 5600, by: 'request', campaignA: 'usdc', only: '4', wait: false });
  assert.equal(optionsOf(['--browser'], env).by, 'browser');
});

test('it refuses the demo rig, a real network, an unknown way to pay and an unknown word, each with a sentence', () => {
  assert.throws(() => optionsOf([], {}), /demo rig/);
  assert.throws(() => optionsOf([], { ...env, RIG_MODE: 'testnet' }), /simulated ledger only/);
  assert.throws(() => optionsOf(['--campaign-a', 'eur'], env), /xlm or usdc/);
  assert.throws(() => optionsOf(['--fast'], env), /--fast/);
});

test('campaign A by conversion is refused plainly on a copy that does not offer it, and the sentence names the switch', () => {
  assert.equal(campaignProblem('xlm', {}), null);
  assert.match(campaignProblem('usdc', { usdcPayouts: true }), /does not offer to pay an event by converting USDC.*RIG_STUDIO_USDC_FUNDING=1/);
  assert.equal(campaignProblem('usdc', { studioUsdcFunding: true }), null);
});

test("the money check's answer is told by its counts and by what it could not credit, without an address", () => {
  const lines = moneyLines({ exitCode: 0, stdout: 'PASS  event one\nWARN  a note\nPASS  event two\n18 passed, 1 warning, 0 failed; credited to no project: 0\n' });
  assert.deepEqual(lines, { result: 'passed', last: '18 passed, 1 warning, 0 failed; credited to no project: 0', uncredited: 0 });
  assert.equal(moneyLines({ exitCode: 1, stdout: 'FAIL  x\n' }).result, 'FAILED (exit 1)');
  assert.equal(moneyLines({ exitCode: 3, stdout: '' }).result, 'no stable reading (exit 3)');
});

test("the copy's clock is looked at before the rig starts, and goes back only from then on, whatever ends the run", () => {
  const code = readFileSync(new URL('./six-people.mjs', import.meta.url), 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\/?\*)/.test(line)).join('\n');
  const at = (words) => {
    assert.equal(code.split(words).length, 2, words + ' stands in the run once');
    return code.indexOf(words);
  };
  // A moved clock belongs to somebody else's work until this run has started its own rig: it is named and left alone.
  assert.ok(at('clockProblem(clock, offset)') < at('await startRig('));
  assert.ok(at('await startRig(') < at('clockGoesBackAtTheEnd(clock, offset, say)'));
  assert.ok(at('clockGoesBackAtTheEnd(clock, offset, say)') < at('async moveClock('), 'before anything can move it');
});
