// The gateway's access log (docker/nginx.conf), checked in a throwaway nginx container with no
// network at all: requests are made from inside it, its upstreams do not answer (502), and its
// log must hold no ticket code, Claim Pass token or wallet address. Skipped when Docker or the
// nginx:1.27-alpine image is missing (this test never pulls).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from './config.mjs';
import { probePaths, probeValues } from './request-logs.mjs';

const IMAGE = 'nginx:1.27-alpine';
const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8', timeout: 60_000 });
const skip = docker('image', 'inspect', IMAGE).status === 0 ? false : `Docker or the ${IMAGE} image is not available`;

test('the gateway logs method, path shape and status, never a ticket code, Claim Pass token or wallet', { skip, timeout: 120_000 }, async (t) => {
  const name = 'ng-nginx-log-test-' + randomBytes(4).toString('hex');
  const started = docker('run', '-d', '--rm', '--pull', 'never', '--network', 'none', '--name', name,
    '--add-host', 'api:127.0.0.1', '--add-host', 'web:127.0.0.1',
    '-v', `${join(ROOT, 'docker/nginx.conf')}:/etc/nginx/conf.d/default.conf:ro`,
    '-v', `${join(ROOT, 'docker/nginx-route-words.map')}:/etc/nginx/novagift-route-words.map:ro`, IMAGE);
  assert.equal(started.status, 0, 'nginx did not start: ' + started.stderr.split('\n')[0]);
  t.after(() => docker('rm', '-f', name));
  for (let i = 0; i < 50 && docker('exec', name, 'wget', '-q', '-O', '/dev/null', '-T', '2', 'http://127.0.0.1/api/health').stderr.includes('refused'); i += 1) {
    await new Promise((done) => setTimeout(done, 100));
  }
  const values = probeValues();
  for (const path of probePaths(values)) docker('exec', name, 'wget', '-q', '-O', '/dev/null', '-T', '5', '--header', `Referer: http://localhost:5182/qr-claim?code=${values.code}`, 'http://127.0.0.1' + path);
  await new Promise((done) => setTimeout(done, 300));
  const logs = docker('logs', name);
  const log = logs.stdout + logs.stderr;
  const held = [[values.code, 'the ticket code'], [values.token, 'the Claim Pass token'], [values.wallet, 'the wallet address']].filter(([v]) => log.includes(v)).map(([, kind]) => kind);
  assert.deepEqual(held, [], 'the gateway log holds ' + held.join(', '));
  for (const line of ['GET /api/qr/:param 502', 'GET /api/qr/payout-options?... 502', 'GET /qr-claim?... 502', 'GET /claim-pass/:param 502', 'GET /api/qr/passes/:param 502']) {
    assert.ok(log.includes(line), `the gateway log lacks "${line}"`);
  }
});
