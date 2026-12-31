import { describe, it, expect, vi, afterEach } from 'vitest';
import { decodeQrDataUrl } from '@/test/qrDecode';
import jsQR from 'jsqr';
import { publicOrigin, ticketFileName, ticketPngDataUrl, ticketUrl } from './qrTicket';

describe('publicOrigin', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('uses VITE_PUBLIC_ORIGIN when set, so a phone can open a QR shown on a laptop', () => {
    vi.stubEnv('VITE_PUBLIC_ORIGIN', 'http://192.168.1.20:25173/');
    expect(publicOrigin()).toBe('http://192.168.1.20:25173');
    expect(ticketUrl('AB12CD')).toBe('http://192.168.1.20:25173/qr-claim?code=AB12CD');
  });

  it("keeps the page's own origin when unset", () => {
    vi.stubEnv('VITE_PUBLIC_ORIGIN', '');
    expect(publicOrigin()).toBe(window.location.origin);
    expect(ticketUrl('AB12CD')).toBe(`${window.location.origin}/qr-claim?code=AB12CD`);
  });

  it('ignores a value that is not an absolute URL', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(publicOrigin({ VITE_PUBLIC_ORIGIN: 'phone-friendly' })).toBe(window.location.origin);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('ticket QR images', () => {
  it('builds the claim URL the server emails', () => {
    expect(ticketUrl('AB12CD', 'http://127.0.0.1:25173')).toBe('http://127.0.0.1:25173/qr-claim?code=AB12CD');
  });

  it('renders a real PNG that scans back to the ticket URL', async () => {
    const url = ticketUrl('AB12CD', 'http://127.0.0.1:25173');
    const dataUrl = await ticketPngDataUrl(url);
    expect(dataUrl).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
    expect(decodeQrDataUrl(dataUrl)).toBe(url);
  });

  it('names files after the event and ticket', () => {
    expect(ticketFileName('Volunteer Night!', 0, 'AB12CD')).toBe('volunteer-night-ticket-001-AB12CD.png');
  });
});

// Walk 2.4: the home page says "type the code printed under it", and nothing was printed under it.
describe('the ticket image a host prints', () => {
  afterEach(() => vi.restoreAllMocks());

  /** jsdom draws nothing: this canvas keeps the rectangles as pixels and the texts as a list. */
  function canvasThatKeeps() {
    const texts: { text: string; y: number }[] = [];
    const image = { width: 0, height: 0, pixels: new Uint8ClampedArray() };
    const ctx = {
      font: '', fillStyle: '', textAlign: '', textBaseline: '',
      measureText: (text: string) => ({ width: text.length * 14 }),
      fillText: (text: string, _x: number, y: number) => texts.push({ text, y }),
      fillRect(this: { fillStyle: string }, x: number, y: number, w: number, h: number) {
        const canvas = made[0];
        if (image.width !== canvas.width || image.height !== canvas.height) Object.assign(image, { width: canvas.width, height: canvas.height, pixels: new Uint8ClampedArray(canvas.width * canvas.height * 4) });
        const shade = this.fillStyle === '#ffffff' ? 255 : 0;
        for (let row = y; row < y + h; row += 1) for (let col = x; col < x + w; col += 1) image.pixels.set([shade, shade, shade, 255], (row * image.width + col) * 4);
      },
    };
    const made: HTMLCanvasElement[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      made.push(this);
      return ctx as never;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,drawn');
    return { texts, image };
  }

  it('carries the name of the event and the code in letters under a QR that still scans', async () => {
    const { texts, image } = canvasThatKeeps();
    const url = ticketUrl('AB12CD34', 'http://127.0.0.1:25173');
    expect(await ticketPngDataUrl(url, { eventName: 'Volunteer Night', code: 'AB12CD34' })).toBe('data:image/png;base64,drawn');
    expect(texts.map((t) => t.text)).toEqual(['Volunteer Night', 'Ticket code', 'AB12CD34']);
    expect(jsQR(image.pixels, image.width, image.height)?.data).toBe(url);
    // The letters are under the code and on the picture.
    expect(Math.min(...texts.map((t) => t.y))).toBeGreaterThanOrEqual(image.width);
    expect(Math.max(...texts.map((t) => t.y))).toBeLessThan(image.height);
  });

  it('a long event name takes two lines at most', async () => {
    const { texts } = canvasThatKeeps();
    await ticketPngDataUrl(ticketUrl('AB12CD34'), { eventName: 'The yearly thank-you evening for every volunteer of the northern neighbourhood houses', code: 'AB12CD34' });
    expect(texts).toHaveLength(4);
    expect(texts[1].text).toMatch(/…$/);
    for (const { text } of texts) expect(text.length * 14).toBeLessThanOrEqual(512 - 2 * 32);
  });

  it('a browser that cannot draw still gives the QR code alone', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const url = ticketUrl('AB12CD34');
    expect(decodeQrDataUrl(await ticketPngDataUrl(url, { eventName: 'Volunteer Night', code: 'AB12CD34' }))).toBe(url);
  });
});
