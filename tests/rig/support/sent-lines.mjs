// What the BROWSERS of a guarded journey sent, line by line on the disk BEFORE it left (judge-plan.mjs, note). The journey's own
// record is written at its end; after a kill or a crash this file says what of theirs may be on the ledger. The two payments of
// NovaGift's own server are not in it: those are in the copy's database (judge-testnet/halt.mjs). It holds transaction hashes,
// public account addresses, names of steps and times, and nothing secret.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RIG_DIR } from '../../../scripts/rig/lib/config.mjs';

/** Of the one run on Stellar Testnet: beside the note that it was started (judge-testnet/ready.mjs), in .rig, which git ignores. */
export const SENT = join(RIG_DIR, 'judge-testnet-sent.jsonl');

/**
 * Opens a NEW file, for its owner alone, and answers what writes one line into it and has it on the disk when it returns. A file
 * that is there already is another run's: it is never added to, and this throws.
 */
export function linesOnDisk(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, 'wx', 0o600));
  return (line) => {
    const text = Buffer.from(`${JSON.stringify(line)}\n`);
    const file = openSync(path, 'a');
    try {
      if (writeSync(file, text) !== text.length) throw new Error('only a part of it reached the disk');
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
  };
}

/** The lines of such a file. A last line that was cut off by a kill is left out: what it was about had not left yet. */
export function readLines(path) {
  const lines = readFileSync(path, 'utf8').split('\n');
  return lines.slice(0, -1).map((line) => JSON.parse(line));
}
