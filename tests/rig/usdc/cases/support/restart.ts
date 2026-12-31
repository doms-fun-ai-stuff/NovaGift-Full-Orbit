import { spawn, spawnSync } from 'node:child_process';
import { expect } from '@playwright/test';
import { portOffset, rigPorts } from '../../../../../scripts/rig/lib/config.mjs';
import { horizonJson } from '../../../support/ledger';
import { fundingFromUsdcIs } from '../../support/restart';
import type { Stage } from './case';

/** The processes that listen on the API's and the payout worker's ports of this rig. */
function serverProcesses(): number[] {
  const { api, worker } = rigPorts(portOffset());
  return [api, worker].flatMap((port) => [...spawnSync('ss', ['-H', '-ltnp', `sport = :${port}`], { encoding: 'utf8' }).stdout.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1])));
}

/**
 * The organizer closes the browser while the outcome is unknown, and the submitted transaction reaches the ledger on
 * its own. Nobody asks NovaGift about it. Then every process of the rig is stopped and started again with the switches
 * the runner started it with (they are in this process's environment). Never rig:reset: the database, the simulated
 * ledger and the session key stay; what a process only remembered is gone.
 */
export async function closeAndRestart(s: Stage): Promise<void> {
  const { rig, windows } = s.c;
  await s.step('close the browser while the outcome is unknown', async () => {
    const hash = windows[0].wire.handed.at(-1)!.hash;
    await windows[0].wire.releases(); // what this page was handed is read before it goes
    await windows[0].context.close();
    await expect.poll(async () => (await horizonJson<{ successful: boolean }>(rig, `/transactions/${hash}`))?.successful, { message: 'the submitted transaction reaches the ledger', timeout: 30_000 }).toBe(true);
  });
  await s.step('restart every server process', async () => {
    const before = serverProcesses();
    expect(before.length, 'the API and the payout worker run').toBeGreaterThanOrEqual(2);
    const npm = (...args: string[]) =>
      new Promise<number>((done) => spawn('npm', ['run', '--silent', ...args], { cwd: process.cwd(), stdio: 'ignore', env: process.env }).on('exit', (code) => done(code ?? 1)).on('error', () => done(1)));
    expect([await npm('rig:down', '--', '--mode', 'sim'), await npm('rig:up', '--', '--mode', 'sim', '--tmux')], 'rig:down, rig:up').toEqual([0, 0]);
    const after = serverProcesses();
    expect([after.length >= 2, after.filter((pid) => before.includes(pid))], 'other processes serve now').toEqual([true, []]);
    await expect.poll(() => fundingFromUsdcIs(rig), { message: 'the restarted server offers funding from USDC', timeout: 60_000 }).toBe(true);
  });
}
