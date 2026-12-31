import jsQR from 'jsqr';
import { PNG } from 'pngjs';

/** Test helper: decodes a PNG data URL back to the text its QR code carries. */
export function decodeQrDataUrl(dataUrl: string): string | null {
  const png = PNG.sync.read(Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));
  return jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data ?? null;
}
