import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTWORK_PATH, artworkVerified } from '../artwork.js';

/** The one file these tests let the server see, whatever path it asks for, and the paths it asked for. */
const disk = vi.hoisted(() => ({ file: null as { text: string; mtimeMs: number } | null, asked: [] as string[] }));

vi.mock('node:fs/promises', () => {
  const open = (name: unknown) => {
    disk.asked.push(String(name));
    if (!disk.file) throw new Error('no such file');
    return disk.file;
  };
  const calls = {
    stat: async (name: unknown) => {
      const { text, mtimeMs } = open(name);
      return { mtimeMs, size: text.length };
    },
    readFile: async (name: unknown) => Buffer.from(open(name).text),
  };
  return { ...calls, default: calls };
});

const recorded = (text: string) => ({ artworkSha256: crypto.createHash('sha256').update(text).digest('hex') });
/** The web app serves this folder of the checkout below its own origin. */
const PUBLIC = fileURLToPath(new URL('../../../../../../public/', import.meta.url));

beforeEach(() => {
  disk.asked = [];
});
afterEach(() => vi.unstubAllEnvs());

describe('the picture of a saved keepsake', () => {
  it('is verified as the very file the web app serves, whatever the settings say', async () => {
    vi.stubEnv('PASS_NFT_ARTWORK_FILE', 'package.json');
    disk.file = { text: 'the picture', mtimeMs: 1 };
    expect(await artworkVerified(recorded('the picture'))).toBe(true);
    expect(ARTWORK_PATH).toBe('pass-nft/after-hours-midnight-vinyl.png');
    expect(new Set(disk.asked)).toEqual(new Set([PUBLIC + ARTWORK_PATH]));
  });

  it('is not verified when it is another picture, also once it was replaced', async () => {
    disk.file = { text: 'the picture', mtimeMs: 2 };
    expect(await artworkVerified(recorded('another picture'))).toBe(false);
    expect(await artworkVerified(recorded('the picture'))).toBe(true);
    // Another one of the same size.
    disk.file = { text: 'THE PICTURE', mtimeMs: 3 };
    expect(await artworkVerified(recorded('the picture'))).toBe(false);
  });

  it('is not verified when it is missing, also after it was there', async () => {
    disk.file = { text: 'the picture', mtimeMs: 4 };
    expect(await artworkVerified(recorded('the picture'))).toBe(true);
    disk.file = null;
    expect(await artworkVerified(recorded('the picture'))).toBe(false);
  });
});
