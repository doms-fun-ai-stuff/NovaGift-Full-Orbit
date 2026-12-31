import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { probeValues } from './request-logs.mjs';
import { spawnChildren } from './processes.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ng-redact-log-'));
after(() => rmSync(dir, { recursive: true, force: true }));

test('the rig writes Vite proxy errors to its web log without a ticket code, token or wallet', async () => {
  const { code, token, wallet } = probeValues();
  // What Vite prints when the API cannot be reached (it names the request it was proxying), on both streams.
  const script = [
    `console.error('6:34:09 PM [vite] http proxy error: /api/qr/${code}');`,
    "console.error('Error: connect ECONNREFUSED 127.0.0.1:25800');",
    `console.error('6:34:10 PM [vite] http proxy error: /api/qr/payout-options?address=${wallet}&code=${code}&amountAtomic=30000000');`,
    `console.log('[vite] http proxy error: /api/wallet/balances/${wallet}');`,
    `console.log('[vite] http proxy error: /api/qr/passes/${token}/redeem');`,
    `console.log('page http://127.0.0.1:26973/qr-claim?code=${code} and http://127.0.0.1:26973/claim-pass/${token}');`,
    "console.log('[rig] signed in GAPWPEZ5IMHAH7KO5QVJENKN2PMRC6ILAFX75RLF52C6EG6ULPFP23JP');",
  ].join('\n');
  const [entry] = spawnChildren([{ name: 'web', command: [process.execPath, '-e', script] }], process.env, { logDir: dir, quiet: true });
  await new Promise((done) => entry.child.on('exit', done));
  await new Promise((done) => setTimeout(done, 200));
  const log = readFileSync(join(dir, 'web.log'), 'utf8');
  const held = [[code, 'the ticket code'], [token, 'the Claim Pass token'], [wallet, 'the wallet address']].filter(([v]) => log.includes(v)).map(([, kind]) => kind);
  assert.deepEqual(held, [], 'the rig web log holds ' + held.join(', '));
  for (const line of ['http proxy error: /api/qr/:param', 'http proxy error: /api/qr/payout-options?...', 'http proxy error: /api/wallet/balances/:param', 'http proxy error: /api/qr/passes/:param/redeem', 'http://127.0.0.1:26973/qr-claim?...', 'http://127.0.0.1:26973/claim-pass/:param', 'ECONNREFUSED 127.0.0.1:25800']) {
    assert.ok(log.includes(line), `the web log lacks "${line}"`);
  }
  assert.ok(log.includes('[rig] signed in GAPWPEZ5IMHAH7KO5QVJENKN2PMRC6ILAFX75RLF52C6EG6ULPFP23JP'), 'the co-pilot still reads who signed in');
});
