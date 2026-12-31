import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkNode } from './checks.mjs';

test('the doctor says of each Node which version was tried, and warns of one that nobody tried', () => {
  const says = (version) => {
    const { status, detail } = checkNode(version);
    return `${status} ${detail}`;
  };
  assert.equal(says('20.20.0'), 'PASS Node 20.20.0 (tried with 20.20.0)');
  assert.equal(says('26.16.0'), 'PASS Node 26.16.0 (tried with 26.15.1)');
  assert.equal(says('25.1.0'), 'WARN Node 25.1.0 is untested; use 20.20.0 from .nvmrc');
  assert.equal(says('20.18.3'), 'FAIL Node 20.18.3; need 20.19 or newer (.nvmrc pins 20.20.0)');
});
