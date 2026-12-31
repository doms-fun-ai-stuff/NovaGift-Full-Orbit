#!/usr/bin/env node
// npm run doctor [-- --online] [--mode sim|testnet] [--json]
// npm run doctor -- --docker [--test] [--online]   checks the Docker stack named by
//                                          COMPOSE_PROJECT_NAME and the NOVAGIFT_* variables,
//                                          or with --test the identity npm run docker:verify uses
// One PASS, WARN, FAIL or SKIP line per check; exits 1 when any check fails.
// --json also writes test-results/doctor.json. Values are never printed.
import './lib/needs-linux.mjs'; // first: on Windows itself it says so and ends
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT, parseMode, portOffset } from './lib/config.mjs';
import { checkContext, runDockerChecks, runOfflineChecks, runOnlineChecks, summarise } from './lib/checks.mjs';
import { DEFAULT_STACK, TEST_STACK, stackIdentity } from './lib/docker-stack.mjs';
import { formatCheck } from './lib/output.mjs';

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'sim' },
    online: { type: 'boolean', default: false },
    docker: { type: 'boolean', default: false },
    test: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
});

async function rigChecks() {
  const mode = parseMode(values.mode);
  const ctx = checkContext(mode, portOffset());
  console.log(`NovaGift doctor: ${mode} mode, ${values.online ? 'offline + online' : 'offline'} checks`);
  const results = await runOfflineChecks(ctx);
  if (values.online) results.push(...(await runOnlineChecks(ctx)));
  return { target: mode, results };
}

async function dockerChecks() {
  const id = stackIdentity(values.test ? TEST_STACK : DEFAULT_STACK);
  console.log(`NovaGift doctor: Docker project ${id.project}, ${values.online ? 'offline + online' : 'offline'} checks`);
  return { target: `docker:${id.project}`, results: await runDockerChecks(id, { online: values.online }) };
}

const { target, results } = values.docker ? await dockerChecks() : await rigChecks();
for (const result of results) console.log(formatCheck(result));

const counts = summarise(results);
console.log(`${counts.PASS} pass, ${counts.WARN} warn, ${counts.FAIL} fail, ${counts.SKIP} skip`);
if (values.json) {
  const dir = join(ROOT, 'test-results');
  mkdirSync(dir, { recursive: true });
  const report = { generatedAt: new Date().toISOString(), target, online: values.online, node: process.versions.node, counts, checks: results };
  writeFileSync(join(dir, 'doctor.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('Wrote test-results/doctor.json');
}
process.exitCode = counts.FAIL ? 1 : 0;
