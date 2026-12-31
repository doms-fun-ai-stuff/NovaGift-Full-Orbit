#!/usr/bin/env node
// npm run evidence:publish -- test-results/rig-testnet.json [more files...]
// Copies run records into docs/evidence/ (committed, so a reader can open them),
// sanitized by scripts/rig/lib/evidence.mjs. Keeps each file's name.
import { existsSync } from 'node:fs';
import { relative } from 'node:path';
import { ROOT } from './lib/config.mjs';
import { publishEvidenceFile } from './lib/evidence.mjs';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('usage: npm run evidence:publish -- <test-results/file.json> [...]');
  process.exit(2);
}
for (const source of files) {
  if (!existsSync(source)) {
    console.error(`missing: ${source}`);
    process.exitCode = 1;
    continue;
  }
  console.log(`published ${relative(ROOT, publishEvidenceFile(source))}`);
}
