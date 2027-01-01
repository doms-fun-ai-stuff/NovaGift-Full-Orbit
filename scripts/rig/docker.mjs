#!/usr/bin/env node
// npm run docker:up [-- --sim] [--test] [--rebuild]   start a Docker stack and print its URLs
//                                (Testnet; --sim: simulated ledger and test clock; --test: the test
//                                identity docker:verify uses, with its env file and image)
// npm run docker:down [-- --test] [--volumes]          stop it (volumes are kept unless --volumes)
// npm run docker:ledger [-- --test]                    the money-balance check inside its api container
// npm run docker:verify [-- --keep] [--rebuild]        the browser journeys and the money-balance check
//                                against the test identity (project novagift-orbit, image novagift-dev:orbit,
//                                web port 5282), then that stack and its volumes are removed (the image is kept)
// The image is built only when something it is built from changed (scripts/rig/lib/docker-stack.mjs,
// IMAGE_INPUTS) or with --rebuild; a test-identity build then removes the image it replaced.
// Identity comes from COMPOSE_PROJECT_NAME, NOVAGIFT_IMAGE, NOVAGIFT_ENV_FILE and the NOVAGIFT_*_PORT
// variables (see docker-compose.yml), or --test. A project or image tag another checkout uses is refused.
import { spawnSync } from 'node:child_process';
import { chromium } from '@playwright/test';
import { parseArgs } from 'node:util';
import { ROOT } from './lib/config.mjs';
import {
  DEFAULT_STACK,
  LEDGER_CHECK_EXEC,
  TEST_STACK,
  compose,
  composeVariables,
  guardStack,
  imageFingerprint,
  imageIdOf,
  readImageRecord,
  rebuildReason,
  removeImageIfPresent,
  stackIdentity,
  upFailureMessage,
  stackUrls,
  writeImageRecord,
} from './lib/docker-stack.mjs';
import { runJourneys } from './lib/journeys.mjs';
import { say } from './lib/output.mjs';
import { ensurePrivateDir } from './lib/private-file.mjs';
import { requestLogCheck } from './lib/request-logs.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    sim: { type: 'boolean', default: false },
    test: { type: 'boolean', default: false },
    rebuild: { type: 'boolean', default: false },
    volumes: { type: 'boolean', default: false },
    keep: { type: 'boolean', default: false },
  },
});

/** Writes (or completes) the stack's env file and makes the clock directory as this user. */
function prepare(id) {
  ensurePrivateDir(id.clockDir);
  const init = spawnSync(process.execPath, ['docker/init-env.mjs', id.envFile], {
    cwd: ROOT,
    env: { ...process.env, NOVAGIFT_WEB_PORT: String(id.web) },
    stdio: 'inherit',
  });
  if (init.status !== 0) throw new Error('docker/init-env.mjs failed');
}

/**
 * Builds the image only when something it is built from changed, and says which.
 * Returns the id of the image a build replaced when `removeReplaced` (the test
 * identity) and the tag moved, so it can be removed once the stack runs.
 */
function ensureImage(id, variables, { unrecorded, removeReplaced }) {
  const before = imageIdOf(id.image);
  const fingerprint = imageFingerprint();
  const record = readImageRecord(id);
  const reason = rebuildReason({ imageId: before, record, fingerprint, force: values.rebuild, unrecorded });
  if (!reason) {
    const why = record?.imageId === before ? 'nothing it is built from has changed' : 'it exists, but this checkout has no record of building it';
    say(`Reusing image ${id.image} (${why}; -- --rebuild forces a build)`);
    return null;
  }
  say(`Building image ${id.image}: ${reason}`);
  if (compose(id, ['build'], variables) !== 0) throw new Error('docker compose build failed');
  const after = imageIdOf(id.image);
  writeImageRecord(id, { image: id.image, imageId: after, fingerprint, builtAt: new Date().toISOString() });
  return removeReplaced && before && after && before !== after ? before : null;
}

/** Removes the image a test-identity build replaced: only that id, never by force; one already gone is nothing to do. */
function removeReplacedImage(imageId) {
  const short = imageId.replace('sha256:', '').slice(0, 12);
  const outcome = removeImageIfPresent(imageId);
  if (outcome === 'removed') say(`Removed the image this build replaced (${short})`);
  else if (outcome !== 'gone') say(`Kept the replaced image ${short}: ${outcome.kept}`);
}

function up(id, sim, { noReload = false, test = false } = {}) {
  guardStack(id);
  prepare(id);
  const variables = composeVariables(id, { sim, test: noReload });
  const replaced = ensureImage(id, variables, { unrecorded: noReload ? 'rebuild' : 'reuse', removeReplaced: test });
  say(`Starting project ${id.project} (image ${id.image}, ${sim ? 'simulated ledger' : 'Testnet'})`);
  if (compose(id, ['up', '-d', '--no-build', '--wait', '--wait-timeout', '600'], variables) !== 0) {
    throw new Error(upFailureMessage(id));
  }
  if (replaced) removeReplacedImage(replaced);
  const urls = stackUrls(id);
  const flag = test ? ' -- --test' : '';
  console.log(`
NovaGift is up in Docker (project ${id.project}, ${sim ? 'simulated ledger' : 'Stellar Testnet'})
  Welcome      ${urls.web}/welcome
  Studio       ${urls.web}/studio/projects
  Mail inbox   ${urls.mail}/
  API          ${urls.api}/api/health${sim ? `
  Sim Horizon  ${urls.sim}/` : ''}
Check: npm run doctor -- --docker${test ? ' --test' : ''}${sim ? '' : ' --online'}${sim ? `   Clock: npm run docker:clock --${test ? ' --test' : ''} +2h` : ''}   Money: npm run docker:ledger${flag}
Stop:  npm run docker:down${flag}${test ? '' : ' (with the same COMPOSE_PROJECT_NAME and ports)'}`);
}

function down(id, removeVolumes) {
  guardStack(id);
  const args = ['--profile', 'sim', 'down', '--remove-orphans', ...(removeVolumes ? ['--volumes'] : [])];
  if (compose(id, args, composeVariables(id)) !== 0) throw new Error('docker compose down failed');
}

/**
 * A fresh web container starts Vite cold: it optimizes dependencies on the
 * first page load and then reloads the page, and a page caught mid-reload can
 * sit on "Loading NovaGift…". One warm-up visit (reloaded if it stalls) lets
 * that happen before the journey starts.
 */
async function warmUp(url) {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
  try {
    const page = await browser.newPage();
    await page.goto(`${url}/studio/projects`);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await page.waitForFunction(() => !document.querySelector('.nv-boot'), undefined, { timeout: 30_000 });
        return;
      } catch {
        say(`The web app is still loading (attempt ${attempt}); reloading once more`);
        await page.reload();
      }
    }
    throw new Error('The web app did not finish loading after three tries');
  } finally {
    await browser.close();
  }
}

/** Where the journeys find the test stack (see tests/rig/support/rig.ts). */
function journeyEnv(id) {
  const urls = stackUrls(id);
  return {
    RIG_MODE: 'sim',
    RIG_WEB_URL: urls.web,
    RIG_MAIL_URL: urls.mail,
    RIG_HORIZON_URL: urls.sim,
    RIG_CLOCK_FILE: `${id.clockDir}/offset`,
    RIG_REMINDER_INTERVAL_MS: '5000',
  };
}

/**
 * A fresh API process gives the next journey its own claim limit. The worker,
 * scheduler, mail and sim share the api container's network, so they restart
 * after it and the stack is waited back to healthy.
 */
function restartApi(id, journey) {
  say(`Restarting the API before ${journey.name}`);
  const variables = composeVariables(id, { sim: true, test: true });
  for (const args of [['restart', 'api'], ['restart', 'worker', 'scheduler', 'mail', 'sim'], ['up', '-d', '--wait', '--wait-timeout', '300']]) {
    if (compose(id, args, variables) !== 0) throw new Error(`docker compose ${args.join(' ')} failed`);
  }
}

/**
 * express-rate-limit logs ERR_ERL_* when the proxy settings and the request
 * headers disagree (for example X-Forwarded-For arriving while TRUST_PROXY is
 * off), which would key every guest's limit on the gateway's address. Counts
 * them in the API container's log; the log itself is not printed.
 */
function containerLog(id, service) {
  const logs = spawnSync('docker', ['logs', `${id.project}-${service}-1`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return logs.status === 0 ? `${logs.stdout}${logs.stderr}` : null;
}

function rateLimitWarnings(id) {
  const log = containerLog(id, 'api');
  if (log === null) return { code: 1, failed: 'api-log (docker logs failed)' };
  const count = log.split('ERR_ERL_').length - 1;
  say(count ? `API log: ${count} express-rate-limit validation error(s) (ERR_ERL_*)` : 'API log: no express-rate-limit validation errors (ERR_ERL_*)');
  return { code: count ? 1 : 0, failed: count ? 'api-log' : null };
}

/**
 * Sim stack: the API, worker and scheduler must each have started with the
 * simulator's own USDC issuer (with-sim-usdc.mjs logs it; it is public).
 */
async function simUsdcIssuer(id) {
  const published = (await (await fetch(`${stackUrls(id).sim}/__sim/assets`, { signal: AbortSignal.timeout(10_000) })).json())?.usdc?.issuer;
  const seen = ['api', 'worker', 'scheduler'].map((service) => {
    const matches = [...(containerLog(id, service) ?? '').matchAll(/\[usdc\] USDC_ISSUER (G[A-Z2-7]{55})/g)];
    return [service, matches.at(-1)?.[1] ?? null];
  });
  const wrong = seen.filter(([, issuer]) => !published || issuer !== published).map(([service]) => service);
  say(wrong.length ? `USDC issuer: ${wrong.join(', ')} did not start with the simulator's issuer` : `USDC issuer: api, worker and scheduler use the simulator's ${published}`);
  return { code: wrong.length ? 1 : 0, failed: wrong.length ? 'usdc-issuer' : null };
}

/**
 * No container log may hold a ticket code, Claim Pass token or wallet address from a request:
 * test values sent through the gateway and every ticket code of the run are searched for in
 * every container's log (lib/request-logs.mjs). Only the kind and the container are printed.
 */
async function requestLogs(id) {
  const check = await requestLogCheck({ project: id.project, webUrl: stackUrls(id).web });
  say(check.summary);
  return { code: check.ok ? 0 : 1, failed: check.ok ? null : 'request-logs' };
}

/**
 * The money-balance check inside the api container: its settings come from the
 * container's environment and its simulated Horizon selects sim mode. Exit 0
 * means every event's money matches the ledger. Its plain output is shown (the
 * container's test-results directory may not be writable, so no --json).
 */
function moneyBalances(id) {
  say('Checking that the money balances (scripts/rig/ledger-check.mjs in the api container)');
  const code = compose(id, [...LEDGER_CHECK_EXEC], composeVariables(id, { sim: true, test: true }));
  return { code: code === 0 ? 0 : 1, failed: code === 0 ? null : 'ledger:check' };
}

async function verify() {
  const id = stackIdentity(TEST_STACK);
  let outcome = { code: 1, failed: 'setup' };
  try {
    up(id, true, { noReload: true, test: true });
    await warmUp(stackUrls(id).web);
    outcome = await runJourneys(journeyEnv(id), async (journey) => restartApi(id, journey));
    if (outcome.code === 0) outcome = rateLimitWarnings(id);
    if (outcome.code === 0) outcome = await simUsdcIssuer(id);
    if (outcome.code === 0) outcome = await requestLogs(id);
    if (outcome.code === 0) outcome = moneyBalances(id);
  } finally {
    if (!values.keep) down(id, true);
  }
  say(outcome.code === 0
    ? `docker:verify passed every journey, the money-balance check, a clean rate-limit log and request logs without ticket codes (project ${id.project})`
    : `docker:verify FAILED in ${outcome.failed} (exit ${outcome.code}); rerun with -- --keep to inspect: docker compose -p ${id.project} logs`);
  return outcome.code;
}

try {
  const command = positionals[0];
  const selected = () => stackIdentity(values.test ? TEST_STACK : DEFAULT_STACK);
  if (command === 'up') up(selected(), values.sim, { test: values.test });
  else if (command === 'down') down(selected(), values.volumes);
  else if (command === 'ledger') process.exitCode = moneyBalances(selected()).code;
  else if (command === 'verify') process.exitCode = await verify();
  else {
    console.error('usage: node scripts/rig/docker.mjs up [--sim] [--test] [--rebuild] | down [--test] [--volumes] | ledger [--test] | verify [--keep] [--rebuild]');
    process.exitCode = 2;
  }
} catch (error) {
  say(error.message);
  process.exitCode = 1;
}
