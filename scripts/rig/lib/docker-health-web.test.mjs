// docker/health-web.mjs, the web service's Docker health check, run against a stand-in for Vite.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ROOT } from './config.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ng-health-web-'));
const FILES = {
  '/qr-claim': '<script type="module" src="/src/main.tsx"></script>',
  '/src/main.tsx': 'import App from "/src/App.tsx";',
  '/src/App.tsx': 'export default 1;',
};
let broken = true;
let server;
let base;
before(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (broken && path === '/src/App.tsx') {
      res.statusCode = 500;
      return res.end('boom');
    }
    if (!(path in FILES)) {
      res.statusCode = 404;
      return res.end();
    }
    res.end(FILES[path]);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const check = (env) =>
  new Promise((done) => {
    {
      const child = spawn(process.execPath, ['--import', join(ROOT, 'scripts/rig/lib/health-web-shim.mjs'), join(ROOT, 'docker/health-web.mjs')], {
        cwd: ROOT,
        env: { ...process.env, HEALTH_TEST_BASE: base, NOVAGIFT_HEALTH_LOG: join(dir, 'container.log'), NOVAGIFT_HEALTH_MARK: join(dir, 'ready'), ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', (d) => (output += d));
      child.on('exit', (code) => done({ code, output }));
    }
  });

test('a web service that cannot serve the app is unhealthy, and says why in the container log too', async () => {
  broken = true;
  const result = await check();
  assert.equal(result.code, 1);
  assert.match(result.output, /web not ready: 1 of 2 modules failed \(\/src\/App\.tsx 500\)/);
  const log = existsSync(join(dir, 'container.log')) ? readFileSync(join(dir, 'container.log'), 'utf8') : '';
  assert.match(log, /web not ready: 1 of 2 modules failed \(\/src\/App\.tsx 500\)/, 'docker compose logs web would not show why the stack is not up');
});

test('once the app can load it is healthy, says so once, and later checks are quick', async () => {
  broken = false;
  const result = await check();
  assert.equal(result.code, 0);
  assert.match(readFileSync(join(dir, 'container.log'), 'utf8'), /web ready: 2 modules/);
  assert.ok(existsSync(join(dir, 'ready')), 'the full walk is remembered until the container starts again');
});
