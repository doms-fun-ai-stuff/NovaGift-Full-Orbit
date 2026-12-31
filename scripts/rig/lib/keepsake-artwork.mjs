// The tracked record of the keepsake's one public picture, and whether this checkout has that very picture. It only
// reads two files and starts nothing.
//
// It is here, with the rig's own library, because the launcher reads it at every start (envfile.mjs, launcher.mjs): a
// tree that holds scripts/rig alone must still start, and then simply has no record. scripts/pass-nft/artwork-record.mjs
// passes the same names on to the pilot's own programs.
//
// The server serves and verifies one file, public/pass-nft/after-hours-midnight-vinyl.png, against the hash in its
// setting PASS_NFT_ARTWORK_SHA256 (server/src/lib/tickets/nft/artwork.ts). That hash stands in
// scripts/pass-nft/artwork-record.json, under version control, so a fresh clone has it. The picture itself is large and
// comes in a commit of its own, which can be left out.
//
// Without the picture the keepsake is not offered, and nothing else in the demo breaks. This answers no hash then, so
// the rig has none to give to the server. The server switches "Save as NFT" off and says so once in its log (the code
// artwork_sha256), and the guest's page does not show it. Check-in, the stamped ticket and gifts work as before.
//
// There is a second record, .rig/pass-nft-artwork.json, which render-artwork.mjs writes when it has painted the picture
// on this computer. It is not under version control and is not read here.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './config.mjs';

export const RECORD = 'scripts/pass-nft/artwork-record.json';
/** The one file that the server serves (ARTWORK_PATH in artwork.ts). A record of any other file is no record. */
export const PICTURE = 'public/pass-nft/after-hours-midnight-vinyl.png';

/** The answer of `read`, or null when it fails: a file that is missing or cannot be read. */
function attempt(read) {
  try {
    return read();
  } catch {
    return null;
  }
}

/** The tracked record { sha256, bytes }, or null when it is missing, not JSON, or not in its form. */
function readRecord(root) {
  const record = attempt(() => JSON.parse(readFileSync(join(root, RECORD), 'utf8')));
  if (record?.file !== PICTURE) return null;
  const { sha256, bytes } = record;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  return Number.isSafeInteger(bytes) && bytes > 0 ? { sha256, bytes } : null;
}

/**
 * The hash to give to the server, { sha256 }, when this checkout has the recorded picture. Otherwise { reason }:
 *   no_record      the tracked record is missing or not in its form
 *   no_picture     the picture is not in this checkout, or cannot be read
 *   other_picture  there is a file in its place with another size or hash
 * It never throws for any of these. `root` is another folder than this checkout only in the test.
 */
export function recordedArtwork(root = ROOT) {
  const record = readRecord(root);
  if (!record) return { reason: 'no_record' };
  const picture = attempt(() => readFileSync(join(root, PICTURE)));
  if (!picture) return { reason: 'no_picture' };
  const same = picture.length === record.bytes && createHash('sha256').update(picture).digest('hex') === record.sha256;
  return same ? { sha256: record.sha256 } : { reason: 'other_picture' };
}
