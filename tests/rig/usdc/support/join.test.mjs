// node --import tsx --test tests/rig/usdc/support/join.test.mjs
// Only a case that passed counts, and nothing counts twice (the review of 24 December 2026, points 1 and 2).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { digest } from '../../../../scripts/optc/common.mjs';
import { join } from './join.mjs';

const GIFTS = { tickets: 2, each: '3.0000000' };
const BUILD = 'a'.repeat(40);
/** The provenance names its row, as the exporter writes it. Called again after a change to the row that is meant to be the exporter's. */
const bind = (result) => {
  if (result.row) result.provenance.row = digest(result.row);
  return result;
};
const sound = (id, over = {}) =>
  bind({
    id,
    played: 'ran',
    exporter: 'exported',
    moneyCheck: 'passed',
    after: 'passed',
    close: `close-${id}`,
    trace: ['quote', 'swap'],
    missing: [],
    row: { id, swapAttempts: [{ tx: `tx-${id}-1` }], deposits: [{ tx: `tx-${id}-2` }], credits: [], refunds: [], trace: ['quote', 'swap'] },
    provenance: {
      id,
      build: BUILD,
      close: `close-${id}`,
      gifts: GIFTS,
      setupDeposits: [],
      pages: { outside: [], typed: '2 gifts of 3.0000000 XLM', network: {}, eventPage: { deposits: 1 } },
      identity: { run: `run-${id}`, event: `event-${id}`, project: `project-${id}`, tickets: [`ticket-${id}-1`, `ticket-${id}-2`] },
    },
    ...over,
  });
const joined = (...results) => join(results, () => GIFTS, BUILD);
const ids = (rows) => rows.map((r) => r.id);

test('cases that passed are joined, with the count of everything that must be different', () => {
  const { rows, aside, nothingTwice } = joined(sound('maya'), sound('repeat'));
  assert.deepEqual([ids(rows), aside, nothingTwice.repeated], [['maya', 'repeat'], [], []]);
  assert.deepEqual(nothingTwice.counted, {
    transaction: { all: 4, different: 4 },
    event: { all: 2, different: 2 },
    project: { all: 2, different: 2 },
    ticket: { all: 4, different: 4 },
    run: { all: 2, different: 2 },
  });
});

test('a case that did not pass is listed with its reason and its row, and is not joined', () => {
  for (const [over, reason] of [
    [{ played: 'FAILED' }, /the journey: FAILED/],
    [{ moneyCheck: 'FAILED: the money check said FAIL' }, /the money check: FAILED/],
    [{ moneyCheck: null }, /the money check: not made/],
    [{ after: 'FAILED: something new' }, /the last look: FAILED/],
    [{ after: undefined }, /the last look: not made/],
    [{ exporter: 'refused: missing browser record' }, /the exporter: refused/],
    [{ row: null, exporter: 'refused: pending' }, /the exporter: refused/],
  ]) {
    const { rows, aside } = joined(sound('maya', over), sound('repeat'));
    assert.deepEqual(ids(rows), ['repeat']);
    assert.equal(aside.length, 1);
    assert.match(aside[0].reasons.join('; '), reason);
    assert.equal(aside[0].row?.id, over.row === null ? undefined : 'maya');
  }
});

test('a thing that stands in two cases takes both out, whatever it is', () => {
  const shared = {
    transaction: (r) => (r.row.credits = [{ tx: 'tx-maya-1' }]),
    event: (r) => (r.provenance.identity.event = 'event-maya'),
    project: (r) => (r.provenance.identity.project = 'project-maya'),
    ticket: (r) => (r.provenance.identity.tickets[1] = 'ticket-maya-2'),
    run: (r) => (r.provenance.identity.run = 'run-maya'),
  };
  for (const [kind, change] of Object.entries(shared)) {
    const second = sound('repeat');
    change(second);
    bind(second);
    const { rows, aside, nothingTwice } = joined(sound('maya'), second, sound('direct'));
    assert.deepEqual([ids(rows), aside.map((a) => a.id)], [['direct'], ['maya', 'repeat']], kind);
    assert.match(aside[0].reasons.join(), new RegExp(`same ${kind} stands in maya and repeat`));
    assert.deepEqual(nothingTwice.repeated.map((r) => [r.kind, r.cases]), [[kind, ['maya', 'repeat']]]);
  }
  // Also twice inside one case.
  const twice = sound('maya');
  twice.row.credits = [{ tx: 'tx-maya-1' }];
  assert.deepEqual(ids(joined(bind(twice)).rows), []);
  // A payment that set up one case and funds another, and the same payment in capitals.
  for (const tx of ['tx-maya-2', 'TX-MAYA-2']) {
    const setup = sound('already-funded');
    setup.provenance.setupDeposits = [tx];
    assert.deepEqual(joined(sound('maya'), setup).aside.map((a) => a.id), ['maya', 'already-funded']);
  }
});

test('a row counts only with the provenance, the last look, the commit and the milestones it came with', () => {
  const changes = [
    [(r) => (r.row.hostDeltaXlm = '-1'), /written for another row/],
    [(r) => (r.provenance = sound('repeat').provenance), /of another case.*another row.*another close/],
    [(r) => delete r.provenance.row, /written for another row/],
    [(r) => (r.close = 'close-of-an-earlier-try'), /another close/],
    [(r) => Object.assign(r, { close: undefined, provenance: { ...r.provenance, close: undefined } }), /another close/],
    [(r) => (r.provenance.build = 'b'.repeat(40)), /another commit/],
    [(r) => (r.trace = ['quote']), /other milestones/],
    [(r) => delete r.trace, /other milestones/],
    [(r) => (r.missing = ['thank-you']), /could not do everything: thank-you/],
    [(r) => delete r.missing, /could not do everything: not said/],
    [(r) => r.provenance.identity.tickets.pop(), /every ticket/],
    [(r) => (r.provenance.identity = { run: 'run-maya' }), /every ticket/],
    [(r) => (r.provenance.pages = {}), /no record of what the pages showed/],
    [(r) => delete r.provenance.pages.network, /no record of what the pages showed/],
    [(r) => (r.provenance.pages.typed = '1 gifts of 6.0000000 XLM'), /no record of what the pages showed/],
  ];
  for (const [change, reason] of changes) {
    const result = sound('maya');
    change(result);
    const { rows, aside } = joined(result);
    assert.deepEqual(ids(rows), [], String(change));
    assert.match(aside[0].reasons.join('; '), reason);
  }
  assert.match(join([sound('maya')], () => GIFTS).aside[0].reasons.join(), /another commit/); // the runner must say which
});

test('a row of another case, or of an event of another size than the case was set up with, is not joined', () => {
  const other = sound('maya');
  other.row.id = 'repeat';
  assert.match(joined(bind(other)).aside[0].reasons.join(), /of another case/);
  // The review's direct: one ticket of 6 XLM where two of 3 belong.
  const one = sound('direct');
  one.provenance.gifts = { tickets: 1, each: '6.0000000' };
  assert.match(joined(one).aside[0].reasons.join(), /1 of 6\.0000000, and this case was set up with: 2 of 3\.0000000/);
  // A payment nobody made in the app: the exporter takes it and says so, but no case of the kit has one.
  const outside = sound('maya');
  outside.provenance.pages.outside = ['tx-maya-2'];
  assert.match(joined(outside).aside[0].reasons.join(), /tx-maya-2 was paid from outside the app/);
  const unseen = sound('maya');
  delete unseen.provenance.pages;
  assert.match(joined(unseen).aside[0].reasons.join(), /no record of what the pages showed/);
  const walletOnly = sound('wallet-only');
  walletOnly.provenance = { id: 'wallet-only', build: BUILD, close: walletOnly.close, identity: { run: 'r', event: null, project: null, tickets: [] } };
  bind(walletOnly);
  assert.deepEqual(ids(join([walletOnly], () => null, BUILD).rows), ['wallet-only']);
  assert.match(join([walletOnly], () => GIFTS, BUILD).aside[0].reasons.join(), /set up with: 2 of/);
});

test('the case stale reads nothing of the event itself between the quote and the end of it', () => {
  const source = readFileSync(new URL('../cases/stale.spec.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bapi\b|fetch\(/);
});
