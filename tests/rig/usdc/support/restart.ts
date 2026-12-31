import { spawn, spawnSync } from 'node:child_process';
import { expect } from '@playwright/test';
import { portOffset, rigPorts } from '../../../../scripts/rig/lib/config.mjs';
import type { Rig } from '../../support/rig';
import { localRig } from './local';

/** How long a quote lives on a restarted rig: the restart itself takes most of a minute. The runner starts this journey's rig with the same. */
export const RESTART_QUOTE_SECONDS = 180;

export const fundingFromUsdcIs = async (rig: Rig): Promise<boolean | null> =>
  fetch(`${rig.web}/api/qr/settings`).then(async (res) => ((await res.json()) as { studioUsdcFunding?: boolean }).studioUsdcFunding ?? null, () => null);

/** The processes that listen on the API's and the payout worker's ports of this rig. */
function serverProcesses(): number[] {
  const { api, worker } = rigPorts(portOffset());
  return [api, worker].flatMap((port) => [...spawnSync('ss', ['-H', '-ltnp', `sport = :${port}`], { encoding: 'utf8' }).stdout.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1])));
}

/**
 * What an operator does: the rig's processes are stopped and started again, with USDC funding on or off. Never
 * rig:reset, so the database, the simulated ledger and the settings (the session key among them) stay; whatever a
 * process only remembered is gone. The runner started this rig, in this folder, at this offset, and started it
 * alone for the journey that calls this.
 */
export async function restartRig(funding: 'on' | 'off'): Promise<{ rig: Rig; seconds: number }> {
  const began = Date.now();
  const before = serverProcesses();
  expect(before.length, 'the API and the payout worker run').toBeGreaterThanOrEqual(2);
  const env: NodeJS.ProcessEnv = { ...process.env, RIG_DEV_WALLET_PROMPT: '1', STUDIO_USDC_QUOTE_SECONDS: String(RESTART_QUOTE_SECONDS) };
  delete env.RIG_STUDIO_USDC_DEMO;
  delete env.RIG_USDC_PAYOUTS; // guests offered USDC, as the runner started this journey's rig
  delete env.RIG_STUDIO_USDC_FUNDING;
  if (funding === 'on') env.RIG_STUDIO_USDC_FUNDING = '1';
  const npm = (...args: string[]) =>
    new Promise<number>((done) => spawn('npm', ['run', '--silent', ...args], { cwd: process.cwd(), stdio: 'ignore', env }).on('exit', (code) => done(code ?? 1)).on('error', () => done(1)));
  expect(await npm('rig:down', '--', '--mode', 'sim'), 'rig:down').toBe(0);
  expect(await npm('rig:up', '--', '--mode', 'sim', '--tmux'), 'rig:up').toBe(0);
  const after = serverProcesses();
  expect([after.length >= 2, after.filter((pid) => before.includes(pid))], 'other processes serve now: nothing is left of what the old ones remembered').toEqual([true, []]);
  const rig = localRig();
  await expect.poll(() => fundingFromUsdcIs(rig), { message: `the restarted server has funding from USDC ${funding}`, timeout: 60_000 }).toBe(funding === 'on');
  return { rig, seconds: Math.round((Date.now() - began) / 1000) };
}
