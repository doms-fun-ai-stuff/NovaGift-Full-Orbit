import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import jsQR from 'jsqr';

// pngjs ships no type declarations; this is the one call the test needs.
type PngSync = { sync: { read(buffer: Buffer): { width: number; height: number; data: Buffer } } };
const { PNG } = createRequire(import.meta.url)('pngjs') as { PNG: PngSync };

/** Decodes the QR code in an exported ticket PNG back to the URL it encodes. */
export function decodeQrPng(path: string): string {
  const image = PNG.sync.read(readFileSync(path));
  const pixels = new Uint8ClampedArray(image.data.buffer, image.data.byteOffset, image.data.length);
  const found = jsQR(pixels, image.width, image.height);
  if (!found) throw new Error(`no QR code found in ${path}`);
  return found.data;
}
