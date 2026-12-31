import assert from 'node:assert/strict';
import test from 'node:test';
import { BY_REQUEST, browserHands, firstWords } from './six-people-browsers.mjs';
import { stepsOf } from './six-people-plan.mjs';
import { requestHands } from './six-people-requests.mjs';

const world = { people: {} };

test('every step of the plan can be done by request, and every one by people in browsers', () => {
  const byRequest = requestHands(world);
  const onScreen = browserHands(world, byRequest);
  const missing = (hands, by, campaignA) => [...new Set(stepsOf({ campaignA, by }).map(({ does }) => does))].filter((does) => typeof hands[does] !== 'function');
  for (const paidWith of ['xlm', 'usdc']) {
    assert.deepEqual(missing(byRequest, 'request', paidWith), []);
    assert.deepEqual(missing(onScreen, 'browser', paidWith), []);
  }
});

test('in browsers only the helper works by request: nothing that the plan gives to one of the six', () => {
  const helpers = stepsOf({ campaignA: 'xlm', by: 'browser' }).filter(({ does }) => BY_REQUEST.includes(does));
  assert.deepEqual([...new Set(helpers.map(({ person }) => person))], ['helper']);
  assert.equal(helpers.length, BY_REQUEST.length);
});

test("a failure is told by its first line: what was waited for, without colours or what the page held", () => {
  const colour = String.fromCharCode(27) + '[31m';
  assert.equal(firstWords(new Error(colour + 'the gift to be emailed\n\nexpect(locator).toBeVisible() failed\nReceived: private words')), 'the gift to be emailed');
  assert.equal(firstWords('Error: plain'), 'plain');
});
