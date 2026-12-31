import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BudgetExhausted, RateLimited, createHorizonClient } from './horizon-client.mjs';

/** A fake clock whose sleep moves time, and a fetch that answers from a script. */
function harness(answers) {
  let t = 0;
  const starts = [];
  const calls = [];
  const fetchImpl = async (url, init) => {
    starts.push(t);
    calls.push({ url, method: init.method });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status, headers: next.headers ?? {} });
  };
  return { starts, calls, opts: { baseUrl: 'http://127.0.0.1:1', fetchImpl, now: () => t, sleep: async (ms) => { t += ms; } } };
}

test('starts at most 2 requests a second', async () => {
  const h = harness([{ status: 200 }]);
  const client = createHorizonClient({ ...h.opts });
  await Promise.all([client.get('/a'), client.get('/b'), client.get('/c'), client.get('/d'), client.get('/e')]);
  for (let i = 1; i < h.starts.length; i += 1) assert.ok(h.starts[i] - h.starts[i - 1] >= 500, `gap ${h.starts[i] - h.starts[i - 1]}ms`);
  assert.equal(client.used, 5);
});

test('refuses the request past the budget without sending it', async () => {
  const h = harness([{ status: 200 }]);
  const client = createHorizonClient({ ...h.opts, budget: 2 });
  await client.get('/a');
  await client.get('/b');
  await assert.rejects(client.get('/c'), BudgetExhausted);
  assert.equal(h.calls.length, 2);
});

test('a 429 on a read waits and reads again', async () => {
  const h = harness([{ status: 429, headers: { 'retry-after': '3' } }, { status: 200, body: { ok: 1 } }]);
  const client = createHorizonClient({ ...h.opts });
  const answer = await client.get('/x');
  assert.equal(answer.status, 200);
  assert.ok(h.starts[1] - h.starts[0] >= 3000, 'waited for Retry-After');
  assert.equal(client.used, 2);
});

test('repeated 429s stop the client instead of hammering Horizon', async () => {
  const h = harness([{ status: 429 }]);
  const client = createHorizonClient({ ...h.opts, max429: 3 });
  await assert.rejects(client.get('/x'), RateLimited);
  assert.equal(h.calls.length, 3);
});

test('404 is an answer, not an error', async () => {
  const h = harness([{ status: 404 }]);
  assert.equal((await createHorizonClient(h.opts).get('/transactions/x')).status, 404);
});

test('a submission is sent exactly once: a 429 or a lost answer goes back to the caller', async () => {
  const h = harness([{ status: 429 }]);
  const client = createHorizonClient(h.opts);
  assert.equal((await client.submit('AAAA')).status, 429);
  assert.equal(h.calls.filter((c) => c.method === 'POST').length, 1);
  const lost = harness([new TypeError('fetch failed')]);
  const answer = await createHorizonClient(lost.opts).submit('AAAA');
  assert.equal(answer.lost, true);
  assert.equal(lost.calls.length, 1);
});
