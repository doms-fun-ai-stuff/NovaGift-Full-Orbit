// docker-compose.yml as Docker Compose reads it (docker compose config; no container is touched).
// Skipped when Docker Compose is not installed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { ROOT } from './config.mjs';

function composeConfig(variables = {}) {
  const { RIG_SIM_IDLE_CLOSES: _shell, ...env } = process.env;
  const result = spawnSync('docker', ['compose', '-p', 'ng-config-check', '-f', 'docker-compose.yml', 'config', '--format', 'json'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...env, NOVAGIFT_ENV_FILE: '/dev/null', ...variables },
  });
  return result.status === 0 ? JSON.parse(result.stdout) : null;
}
const config = composeConfig();
const skip = config ? false : 'docker compose is not available';

test('the web service is healthy only once a guest page and every module it imports load', { skip }, () => {
  const check = config.services.web.healthcheck;
  assert.ok(check, 'the web service has no health check, so "up" means only that Vite answers its HTML');
  assert.deepEqual(check.test, ['CMD', 'node', 'docker/health-web.mjs']);
});

test('the stack starts on Docker engines older than 25: no health check uses start_interval', { skip }, () => {
  // Docker Compose refuses healthcheck.start_interval unless the engine is version 25 or later.
  const using = Object.entries(config.services).filter(([, service]) => service.healthcheck && 'start_interval' in service.healthcheck).map(([name]) => name);
  assert.deepEqual(using, [], `start_interval in ${using.join(', ')} needs Docker Engine 25 or later`);
});

test('the gateway, the guests\' front door, opens only after the web service is healthy', { skip }, () => {
  assert.equal(config.services.gateway.depends_on.web?.condition, 'service_healthy');
});

test('the simulated Horizon closes empty ledgers on its own unless RIG_SIM_IDLE_CLOSES=0 is in the shell', { skip }, () => {
  const idleCloses = (variables) => composeConfig({ COMPOSE_PROFILES: 'sim', ...variables }).services.sim.environment.RIG_SIM_IDLE_CLOSES;
  assert.equal(idleCloses({}), '1');
  assert.equal(idleCloses({ RIG_SIM_IDLE_CLOSES: '0' }), '0');
});

test('the gateway reads the route words its redacted access log keeps', { skip }, () => {
  const mounts = config.services.gateway.volumes.map((v) => [v.source.replace(ROOT, '.'), v.target, v.read_only]);
  assert.deepEqual(mounts.find(([, target]) => target === '/etc/nginx/novagift-route-words.map'), ['./docker/nginx-route-words.map', '/etc/nginx/novagift-route-words.map', true]);
});
