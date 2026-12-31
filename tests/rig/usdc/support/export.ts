import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect } from '@playwright/test';
import { EVIDENCE, fixtureOf } from './fixture';
import type { Case } from './kit';
import { Seen, guestName } from './seen';

/**
 * A journey's evidence through the repository's own exporter (scripts/optc/export-evidence.mjs), which reads the
 * ledger and the database for itself and takes nothing of this spec's word for the money. Only when USDC_EXPORT
 * names a private folder outside the checkout; without it nothing is exported and nothing changes.
 *
 * One run folder per journey: <USDC_EXPORT>/<journey>/crowd. "crowd" is the exporter's own name for one conversion
 * and every ticket of the event claimed, whatever their number.
 */
const ID = 'crowd';
const target = process.env.USDC_EXPORT;

const exporter = (run: string, ...args: string[]) =>
  new Promise<string>((done) =>
    execFile(process.execPath, ['scripts/optc/export-evidence.mjs', run, ...args], { env: { ...process.env, RIG_MODE: 'sim' }, timeout: 120_000 }, (error, stdout, stderr) =>
      done(`${error ? `exit ${String(error.code ?? 1)}` : 'exit 0'} ${stdout}${stderr}`.replace(/\s+/g, ' ').trim()),
    ),
  );

/**
 * After setup, before anything is quoted. Returns the record of what the pages show, which the journey fills, and what to
 * call once every guest is paid; or null when nothing is exported.
 */
export async function openExport(c: Case): Promise<{ seen: Seen; close(): Promise<void> } | null> {
  if (!target) return null;
  const run = resolve(target, c.record.name);
  const dir = resolve(run, ID);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const fixture = fixtureOf(ID, c.rig, c.who, c.books, { projectId: c.projectId });
  const guests = Object.fromEntries(c.guestWallets.map((wallet, i) => [guestName(i), wallet]));
  const tickets = Object.fromEntries(c.event.tickets.map((ticket, i) => [String(i + 1), ticket.id]));
  writeFileSync(resolve(dir, 'fixture.json'), `${JSON.stringify({ ...fixture, identities: { ...fixture.identities, ...guests }, tickets }, null, 2)}\n`, { mode: 0o600 });
  expect(await exporter(run, '--open', ID), 'the exporter takes its opening readings').toContain(`${ID} open recorded`);
  const seen = new Seen(c);
  return {
    seen,
    async close() {
      await seen.write(dir, c.page);
      copyFileSync(resolve(EVIDENCE, c.record.name, 'milestones.jsonl'), resolve(dir, 'milestones.jsonl'));
      expect(await exporter(run, '--close', ID), "the exporter's own reading of ledger and database agrees with what was seen").toContain(`${ID} close recorded`);
      // Exit 2: this case is observed, and the exporter's other cases were not run.
      expect(await exporter(run), 'exported').toMatch(/^exit [02] .*1 observed/);
    },
  };
}
