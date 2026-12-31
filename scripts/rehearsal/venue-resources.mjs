// CPU is expressed in percent of one logical processor. Linux /proc and docker cgroup v2.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { rigFiles, rigNames } from '../rig/lib/config.mjs';
import { offset, read } from './venue-run.mjs';
export function stats(input) {
  const s = input.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  return {
    n: s.length,
    min: s[0],
    median: (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2,
    p95: s[Math.ceil(0.95 * s.length) - 1],
    max: s.at(-1),
  };
}
const asText = (file) => readFileSync(file, 'utf8').trim();
const round = (x) => Math.round(x * 100) / 100;
function processTotals(pid) {
  const base = '/proc/' + pid;
  const stat = asText(base + '/stat').split(' ');
  const p = { cpu: (+stat[13] + +stat[14]) / 100, bytes: Number(stat[23]) * 4096 };
  for (const child of asText(base + '/task/' + pid + '/children')
    .split(/\s+/)
    .filter(Boolean)) {
    const c = processTotals(child);
    p.cpu += c.cpu;
    p.bytes += c.bytes;
  }
  return p;
}
async function databaseTotals(db) {
  const [r] = await db.$queryRawUnsafe(
    'SELECT xact_commit::float8 commits,xact_rollback::float8 rollbacks,blks_hit::float8 hits,blks_read::float8 reads,deadlocks::int deadlocks, pg_database_size(current_database())::float8 bytes FROM pg_stat_database WHERE datname=current_database()'
  );
  return r;
}
export async function observe(db) {
  const started = Date.now(),
    opening = await databaseTotals(db);
  const id = execFileSync(
    'docker',
    ['inspect', '--format', '{{.Id}}', rigNames('sim', offset).container],
    { encoding: 'utf8' }
  ).trim();
  if (!/^[0-9a-f]{64}$/.test(id)) throw Error('db identifier');
  const group = '/sys/fs/cgroup/system.slice/docker-' + id + '.scope';
  const samples = [];
  let missing = 0,
    reading;
  async function take() {
    const now = Date.now();
    const row = { ms: now - started };
    const state = read(rigFiles('sim', offset).run);
    const processes = {};
    for (const p of state.processes.filter((x) => ['api', 'worker', 'sim'].includes(x.name)))
      processes[p.name] = processTotals(p.pid);
    processes.db = {
      cpu: Number(asText(group + '/cpu.stat').match(/^usage_usec (\d+)/m)[1]) / 1000000,
      bytes: Number(asText(group + '/memory.current')),
    };
    const previous = samples.at(-1);
    for (const [k, v] of Object.entries(processes)) {
      row[k + 'CpuSeconds'] = v.cpu;
      row[k + 'MiB'] = round(v.bytes / 1048576);
      if (previous && row.ms > previous.ms && previous[k + 'CpuSeconds'] <= v.cpu)
        row[k + 'CpuPct'] = round(
          ((v.cpu - previous[k + 'CpuSeconds']) * 100000) / (row.ms - previous.ms)
        );
    }
    const [q] = await db.$queryRawUnsafe(
      'SELECT count(*)::int connections,count(*) FILTER(WHERE wait_event_type=\'Lock\')::int waiters,(SELECT count(*)::int FROM "Outbox" WHERE type=\'QR_PAYOUT\' AND "confirmedAt" is null AND "failedAt" is null) AS pending,(SELECT count(*)::int FROM "Outbox" WHERE type=\'QR_PAYOUT\' AND "confirmedAt" is not null) AS paid FROM pg_stat_activity WHERE datname=current_database()'
    );
    samples.push({ ...row, ...q, readMs: Date.now() - now });
  }
  const sample = () => {
    if (!reading)
      reading = take()
        .catch(() => {
          missing++;
        })
        .finally(() => {
          reading = null;
        });
  };
  await take();
  const timer = setInterval(sample, 600);
  return {
    samples,
    async stop() {
      clearInterval(timer);
      await reading;
      await take();
      const closing = await databaseTotals(db);
      return {
        started,
        samples: samples.length,
        missed: missing,
        summary: Object.fromEntries(
          [
            'apiCpuPct',
            'workerCpuPct',
            'dbCpuPct',
            'simCpuPct',
            'apiMiB',
            'workerMiB',
            'dbMiB',
            'simMiB',
            'connections',
            'waiters',
            'pending',
            'readMs',
          ].map((key) => [key, stats(samples.map((r) => r[key]))])
        ),
        delta: Object.fromEntries(Object.keys(opening).map((k) => [k, closing[k] - opening[k]])),
      };
    },
  };
}
