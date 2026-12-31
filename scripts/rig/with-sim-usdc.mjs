#!/usr/bin/env node
// node scripts/rig/with-sim-usdc.mjs <command> [args...]
// Runs a server process (API, payout worker, scheduler) with USDC_ISSUER set to
// the simulated Horizon's own USDC issuer, read from SIM_ASSETS_URL (the sim's
// GET /__sim/assets on loopback) every time the process starts: the issuer
// survives sim restarts but changes when the simulated ledger is reset.
// Without SIM_ASSETS_URL (Testnet) the command runs unchanged and USDC_ISSUER
// stays unset, so the server uses Circle's Testnet issuer.
// Used by the sim rig (scripts/rig/lib/processes.mjs) and the Docker sim
// profile (docker-compose.yml), where the sim shares the API's loopback.
import { spawn } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const ACCOUNT_ID = /^G[A-Z2-7]{55}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The assets URL must be plain loopback http: the issuer decides which USDC a guest receives. */
export function checkAssetsUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`SIM_ASSETS_URL is not a URL: ${raw}`);
  }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error(`SIM_ASSETS_URL must be an http URL on loopback (the simulated Horizon), not ${url.origin}`);
  }
  return url.href;
}

/** Waits for the simulated Horizon to publish its USDC issuer and returns it. */
export async function readSimIssuer(raw, { timeoutMs = 120_000, intervalMs = 500 } = {}) {
  const url = checkAssetsUrl(raw);
  const deadline = Date.now() + timeoutMs;
  let last = 'no answer yet';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (response.ok) {
        const issuer = (await response.json())?.usdc?.issuer;
        if (typeof issuer === 'string' && ACCOUNT_ID.test(issuer)) return issuer;
        throw new Error(`${url} answered without a valid usdc.issuer`);
      }
      last = `HTTP ${response.status}`;
    } catch (error) {
      if (/without a valid usdc.issuer/.test(error.message)) throw error;
      last = error.cause?.code ?? error.message;
    }
    await pause(intervalMs);
  }
  throw new Error(`The simulated Horizon did not publish its USDC issuer at ${url} within ${Math.round(timeoutMs / 1000)} s (${last})`);
}

async function main(argv) {
  if (!argv.length) throw new Error('usage: node scripts/rig/with-sim-usdc.mjs <command> [args...]');
  const env = { ...process.env };
  if (env.SIM_ASSETS_URL) {
    env.USDC_ISSUER = await readSimIssuer(env.SIM_ASSETS_URL);
    console.log(`[usdc] USDC_ISSUER ${env.USDC_ISSUER} (the simulated Horizon's USDC)`);
  }
  const child = spawn(argv[0], argv.slice(1), { env, stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
  child.on('error', (error) => {
    console.error(`[usdc] could not start ${argv[0]}: ${error.message}`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`[usdc] ${error.message}`);
    process.exit(1);
  });
}
