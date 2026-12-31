/**
 * The one public picture of a saved keepsake, and the check that it is the
 * recorded one.
 *
 * What is verified is what is served: the path is fixed here, metadata.ts
 * builds the public address from the same constant, and no setting can point
 * the check at another file.
 */
import crypto from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { NftConfigOn } from './config.js';

/** Where the web app serves the picture, below its own origin. */
export const ARTWORK_PATH = 'pass-nft/after-hours-midnight-vinyl.png';

/** The file behind that address: the checkout's public folder. This file is server/src/lib/tickets/nft/artwork.ts. */
const FILE = fileURLToPath(new URL(`../../../../../public/${ARTWORK_PATH}`, import.meta.url));

let hashed: { mtimeMs: number; size: number; sha256: string } | null = null;

/** Whether the published picture is the recorded one. It is hashed again only when the file changes. */
export async function artworkVerified(config: Pick<NftConfigOn, 'artworkSha256'>): Promise<boolean> {
  try {
    const { mtimeMs, size } = await stat(FILE);
    let known = hashed;
    if (!known || known.mtimeMs !== mtimeMs || known.size !== size) {
      const sha256 = crypto.createHash('sha256').update(await readFile(FILE)).digest('hex');
      known = { mtimeMs, size, sha256 };
      hashed = known;
    }
    return known.sha256 === config.artworkSha256;
  } catch {
    // Missing or unreadable: not verified.
    return false;
  }
}
