// Docker health check of the web service (docker-compose.yml): node docker/health-web.mjs
// Healthy once a browser could load a guest page: the page and every module it imports answer
// 200 (scripts/rig/lib/app-ready.mjs). Vite answers its HTML at once but prepares the app's
// files on demand, so "the port answers" is not "a guest can open the app". After one full walk
// the check only asks for the page and its entry module, until the container starts again.
// Docker keeps a health check's output beside the container (docker inspect), not in its log, so the
// reason is also written to the container's own output: docker compose logs web shows why it is not up.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { walkApp } from '../scripts/rig/lib/app-ready.mjs';

const BASE = 'http://127.0.0.1:5173';
const MARK = process.env.NOVAGIFT_HEALTH_MARK || '/tmp/novagift-web-ready';
// PID 1's standard output is what docker logs shows for this container.
const CONTAINER_LOG = process.env.NOVAGIFT_HEALTH_LOG || '/proc/1/fd/1';
function say(line) {
  console.log(line);
  try {
    appendFileSync(CONTAINER_LOG, `[health] ${line}\n`);
  } catch {
    // no container log to write to: docker inspect still has the line above
  }
}
// PID 1's start time (field 22 of /proc/1/stat) changes when the container starts again.
const started = (() => {
  try {
    return readFileSync('/proc/1/stat', 'utf8').split(') ')[1].split(' ')[19];
  } catch {
    return 'unknown';
  }
})();
const readMark = () => {
  try {
    return readFileSync(MARK, 'utf8');
  } catch {
    return '';
  }
};

try {
  if (readMark() === started) {
    const quick = await Promise.all(['/qr-claim', '/src/main.tsx'].map((path) => fetch(BASE + path, { signal: AbortSignal.timeout(10_000) })));
    process.exit(quick.every((res) => res.status === 200) ? 0 : 1);
  }
  const walk = await walkApp(BASE, { path: '/qr-claim', concurrency: 8, requestTimeoutMs: 120_000 });
  if (walk.failed.length) {
    say(`web not ready: ${walk.failed.length} of ${walk.modules} modules failed (${walk.failed.slice(0, 3).join(', ')})`);
    process.exit(1);
  }
  writeFileSync(MARK, started);
  say(`web ready: ${walk.modules} modules`);
  process.exit(0);
} catch (error) {
  say(`web not ready: ${error.message}`);
  process.exit(1);
}
