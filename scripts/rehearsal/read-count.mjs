#!/usr/bin/env node
// RIG_PORT_OFFSET=... node scripts/rehearsal/read-count.mjs [--reset] [--json]
import { mkdir, writeFile } from 'node:fs/promises';
import { loopbackUrl, rigPorts } from '../rig/lib/config.mjs';
import { kinds, senders } from '../rig/lib/sim-requests.mjs';

const allowance = 3600;
const target = 1500;
const note = 'Docker sim requests from server processes are unmarked and normally appear under other.';
const number = value => value.toLocaleString('en-US');
const percent = (value, limit) => (100 * value / limit).toFixed(2) + '%';

function table({ total, bySender }) {
  const rows = [['sender', 'requests', ...kinds, 'max 1s', 'max 60m', 'of 3,600', 'of 1,500']];
  for (const name of [...senders, 'total']) {
    const row = name === 'total' ? total : bySender[name];
    rows.push([name, number(row.requests), ...kinds.map(kind => number(row.byKind[kind])),
      number(row.peakSecond), number(row.peakHour), percent(row.peakHour, allowance), percent(row.peakHour, target)]);
  }
  const widths = rows[0].map((_, i) => Math.max(...rows.map(row => row[i].length)));
  return rows.map(row => row.map((cell, i) => i ? cell.padStart(widths[i]) : cell.padEnd(widths[i])).join(' ')).join('\n');
}

async function report() {
  const reset = process.argv.includes('--reset');
  const endpoint = loopbackUrl(rigPorts().sim, '/__sim/requests');
  const response = await fetch(endpoint, {
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
    ...(reset ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reset: true }) } : {}),
  });
  if (!response.ok) throw Error('HTTP ' + response.status);
  const counts = await response.json();
  if (reset) console.log('Simulator request counts reset.');
  console.log('Requests since start or reset. Peak rolling hour compared with the public Horizon allowance per address (3,600) and the combined NovaGift target (1,500).');
  console.log(table(counts));
  console.log(note);
  if (process.argv.includes('--json')) {
    try {
      await mkdir('test-results', { recursive: true });
      await writeFile('test-results/read-count.json', JSON.stringify({ ...counts, allowance, target, note }, null, 2) + '\n');
      console.log('Wrote test-results/read-count.json');
    } catch {
      console.error('Could not write test-results/read-count.json');
    }
  }
}

report().catch(() => {
  console.error('Could not reach the simulator request counter. Check the sim rig and RIG_PORT_OFFSET.');
  process.exitCode = 1;
});
