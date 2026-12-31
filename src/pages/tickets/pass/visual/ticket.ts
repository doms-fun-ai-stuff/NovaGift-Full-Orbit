import { initArt } from './artwork.js';

export interface Face {
  name: string;
  holder: string;
  venue: string;
  date: string;
  time: string;
  access: string;
  edition: string;
  artwork: number;
  admitted: boolean;
  colour?: number;
}

type Graphics = CanvasRenderingContext2D;
const colours = [
  ['#756aff', '#5140fa', '#3113d1'],
  ['#ffae61', '#ff7030', '#fb431d'],
  ['#e3ff80', '#bcf937', '#99ea18'],
];

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d')!;
}

export function artLayer(index: number, size = 480) {
  const g = surface(size, size);
  return { canvas: g.canvas, paint: initArt(g, [0, 1, 2, 3].includes(index) ? index : 0, size) };
}

function gradient(g: Graphics, x: number, y: number, w: number, h: number, colours: string[]) {
  const result = g.createLinearGradient(x, y, w, h);
  colours.forEach((colour, i) => result.addColorStop(i / (colours.length - 1), colour));
  return result;
}

// Headline, metadata and stub have independent bounds. The companion HTML includes full names.
function text(
  g: Graphics,
  value: string,
  x: number,
  y: number,
  width: number,
  size: number,
  min: number,
  weight: number,
  spacing: number,
  align: CanvasTextAlign = 'left',
  ellipsize = true
) {
  g.save();
  const setFont = (px: number) => {
    g.font = weight + ' ' + px + 'px PassInter, Arial, sans-serif';
    g.letterSpacing = px * spacing + 'px';
  };
  setFont(size);
  const scale = Math.min(1, width / g.measureText(value).width);
  size = Math.max(min, size * scale);
  setFont(size);
  if (ellipsize && g.measureText(value).width > width + 1) {
    const chars = Array.from(value);
    let lo = 0,
      hi = chars.length;
    while (lo + 1 < hi) {
      const n = Math.floor((lo + hi) / 2);
      if (g.measureText(chars.slice(0, n).join('') + '…').width < width) lo = n;
      else hi = n;
    }
    value = chars.slice(0, lo).join('') + '…';
  }
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  g.fillText(value, x, y + size * 0.35, width);
  g.restore();
}

function sparkle(g: Graphics, x: number, y: number, r: number) {
  g.save();
  g.translate(x, y);
  g.scale(r, r);
  g.fill(new Path2D('M1 0Q.11 .11 0 1Q-.11 .11 -1 0Q-.11 -.11 0 -1Q.11 -.11 1 0Z'));
  g.restore();
}

// Based on the perforated stock in layers/ticket.cjs. The back is deliberately blank where
// the separate QR image sits. No credential or link is ever drawn into an exportable layer.
// `publicStub` leaves the holder and the edition code off, for a picture that anyone may see.
export function stock(face: Face, back = false, ratio = 2, publicStub = false) {
  const g = surface(300 * ratio, 450 * ratio);
  g.scale(ratio, ratio);
  const shape = new Path2D(
    'M16 1 H284 Q299 1 299 16 V345 A8.5 8.5 0 0 0 299 362 V434 Q299 449 284 449 H16 Q1 449 1 434 V362 A8.5 8.5 0 0 0 1 345 V16 Q1 1 16 1 Z'
  );
  g.save();
  g.clip(shape);
  g.fillStyle = 'white';
  g.fillRect(0, 0, 300, 450);
  const colour = face.colour === 1 || face.colour === 2 ? face.colour : 0;
  g.fillStyle = gradient(g, 0, 0, 300, 356, colours[colour]);
  g.fillRect(0, 0, 300, back ? 75 : 354);
  g.fillStyle = colour === 0 ? '#fff' : '#14191a';
  if (back) {
    text(g, face.name, 18, 25, 264, 27, 15, 650, -0.045);
    text(g, face.access, 18, 54, 173, 14, 12, 550, -0.015);
    text(g, face.date, 282, 54, 82, 14, 12, 550, -0.015, 'right');
  } else {
    g.save();
    g.beginPath();
    g.rect(0, 0, 300, 353.5);
    g.clip();
    g.lineWidth = 0.59;
    g.strokeStyle = colour === 2 ? '#39661521' : '#ffffff29';
    g.translate(147, 204);
    for (let i = 0; i < 49; i++) {
      g.beginPath();
      g.ellipse(0, 0, 56 + 3.8 * i, 38 + 3.6 * i, 0.75 - 0.009 * i, 0, Math.PI * 2);
      g.stroke();
    }
    g.restore();
    text(g, face.name, 15, 36, 270, 54, 21, 650, -0.064);
    text(g, face.venue.toUpperCase(), 19, 79, 121, 12, 10, 550, 0.07);
    text(g, face.date, 281, 79, 112, 12, 10, 550, 0.066, 'right');
    sparkle(g, 151, 79, 6.5);
    text(g, face.access, 18, 327, 185, 16.5, 12, 550, -0.034);
    text(g, face.time, 282, 327, 74, 16.5, 12, 550, -0.022, 'right');
  }
  g.beginPath();
  g.moveTo(10, 354);
  g.lineTo(290, 354);
  g.strokeStyle = '#22223561';
  g.setLineDash([3, 4]);
  g.lineWidth = 0.78;
  g.stroke();
  g.setLineDash([]);
  if (!publicStub) {
    g.fillStyle = '#5b606e';
    text(g, 'PASS HOLDER', 21, 387, 136, 10.5, 10.5, 600, 0.08);
    text(g, 'EDITION', 279, 387, 110, 10.5, 10.5, 600, 0.08, 'right');
    g.fillStyle = '#141421';
    text(g, face.holder, 20, 413, 124, 21, 13, 650, -0.048);
    // Keep the complete edition on the stub, even for wide glyphs.
    text(g, face.edition, 280, 413, 126, 16, 11, 650, -0.035, 'right', false);
  }
  g.strokeStyle = '#ffffff64';
  g.lineWidth = 2.8;
  g.stroke(shape);
  g.restore();
  g.strokeStyle = '#1212341c';
  g.lineWidth = 0.67;
  g.stroke(shape);
  return g.canvas;
}

// Gold foil from layers/stamp.cjs, with a glint in place of the temporary study mark.
function seal(g: Graphics, progress: number) {
  if (progress <= 0) return;
  g.save();
  g.translate(245, 275);
  g.rotate(-0.23 + 0.2 * (1 - progress));
  const r = 0.86 * (1 + 0.7 * Math.exp(-6 * progress) * Math.cos(progress * 12));
  g.scale(r, r);
  g.globalAlpha *= Math.min(1, progress * 5);
  g.beginPath();
  g.arc(0, 0, 46, 0, Math.PI * 2);
  g.fillStyle = gradient(g, -38, -20, 34, 42, ['#fbe0a2', '#e7b267', '#fff0bf', '#d69c4a']);
  g.fill();
  g.strokeStyle = '#6a4817';
  for (const radius of [42, 38]) {
    g.beginPath();
    g.arc(0, 0, radius, 0, Math.PI * 2);
    g.lineWidth = radius === 42 ? 0.75 : 0.44;
    g.stroke();
  }
  g.fillStyle = '#523612';
  sparkle(g, 0, -17, 10);
  text(g, 'ADMITTED', 0, 4, 70, 12, 10, 700, -0.023, 'center');
  text(g, 'NOVA GIFT', 0, 18, 55, 7, 7, 650, 0.105, 'center');
  g.restore();
}

export function drawTicket(
  g: Graphics,
  base: HTMLCanvasElement,
  art: HTMLCanvasElement | undefined,
  stamp: number,
  shine = 0
) {
  g.drawImage(base, 0, 0, 300, 450);
  if (!art) return;
  g.drawImage(art, 28, 81, 244, 244);
  seal(g, stamp);
  if (shine > 0 && shine < 1) {
    const x = shine * 675 - 305;
    g.save();
    g.beginPath();
    g.roundRect(2, 2, 296, 446, 15);
    g.clip();
    g.fillStyle = gradient(g, x, 105, x + 220, 195, [
      '#ffffff00',
      '#e6edff06',
      '#ffffff53',
      '#d6ffff16',
      '#ffffff00',
    ]);
    g.fillRect(0, 0, 300, 450);
    g.restore();
  }
}

export async function souvenir(face: Face, { publicStub = false } = {}): Promise<Blob> {
  if (!face.admitted) throw new Error('Admission required');
  await document.fonts.ready;
  const g = surface(1200, 1800);
  const art = artLayer(face.artwork, 1030);
  art.paint(1.65);
  g.scale(4, 4);
  drawTicket(g, stock(face, false, 4, publicStub), art.canvas, 1);
  return new Promise((resolve, reject) =>
    g.canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Could not encode souvenir'))),
      'image/png'
    )
  );
}
