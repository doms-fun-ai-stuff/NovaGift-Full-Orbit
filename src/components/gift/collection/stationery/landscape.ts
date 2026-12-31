import { engraver, ink, frost, gilt } from './engraving';
import ridges from './ridges.json';

type Point = [number, number];
export function seed(initial: number) {
  let state = initial;
  return () => ((state = (Math.imul(state, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
}
function contour(path: number[][], x: number) {
  for (let j = 1; j < path.length; j++) {
    const [a, b] = path[j - 1],
      [u, v] = path[j];
    if (x <= u) return b + ((x - a) * (v - b)) / (u - a);
  }
  return path[path.length - 1][1];
}

export function terrain() {
  const { c, pen, line, star, dot, texture } = engraver(3072);
  const random = seed(8713);
  // Between the two rules, a string of gold punches catches light under magnification.
  for (let j = 0; j < 202; j++) for (const d of [-1, 1]) dot(-1.81 + j * 0.018, d * 1.169, 0.0027);
  for (let j = 0; j < 121; j++) for (const d of [-1, 1]) dot(d * 1.92, -1.08 + j * 0.018, 0.0027);
  for (let i = 0; i < 98; i++) {
    const x = random() * 3.56 - 1.78,
      y = 0.51 + random() * 0.565;
    if (Math.hypot(x - 0.664, y - 0.314) > 0.725)
      (i % 4 ? dot : star)(x, y, i % 4 ? 0.002 + random() * 0.003 : 0.005 + random() * 0.01);
  }
  // Cut rock rather than horizontal contour stripes. Vector hatching runs
  // from the summit down to an irregular sunlit face on each blade.
  for (let k = 0; k < 2; k++) {
    const path = ridges[k];
    c.save();
    c.beginPath();
    path.forEach(([x, y]) => c.lineTo(x, y));
    ridges[k + 1]
      .slice()
      .reverse()
      .forEach(([x, y]) => c.lineTo(x, y));
    c.closePath();
    c.clip();
    for (let j = 1; j < path.length; j++) {
      const [a, b] = path[j - 1],
        [x, y] = path[j];
      const n = Math.ceil((x - a) * 95),
        sign = b > y ? 1 : -1;
      for (let i = 0; i < n; i++) {
        const t = i / n;
        const px = a + (x - a) * t,
          py = b + (y - b) * t;
        const p: Point[] = [];
        const h = 0.042 + random() * 0.079 + Math.sin(t * Math.PI) * 0.158;
        for (let l = 0; l <= 11; l++) {
          const v = l / 11;
          p.push([
            px + sign * h * (0.51 * v + 0.047 * Math.sin(v * 9 + 2 * t) + 0.027 * random()),
            py - 0.013 - v * h,
          ]);
        }
        line(p, 0.0018 + random() * 0.0024, sign > 0 ? ink : frost);
        if (i % 13 === 0) line(p.slice(0, 4), 0.0029, frost);
      }
    }
    for (let i = 0; i < 14; i++) {
      const points: Point[] = [];
      for (let j = 0; j <= 350; j++) {
        const x = j * 0.0104 - 1.82;
        const v = contour(path, x);
        points.push([
          x,
          v - 0.025 * i - 0.014 + 0.005 * Math.sin(10 * x + i * 0.12) + random() * 0.003,
        ]);
      }
      line(points, 0.0019, frost);
    }
    c.restore();
  }
  for (let i = 0; i < 530; i++) {
    const x = random() * 3.55 - 1.79;
    const h = contour(ridges[2], x) - 0.026;
    const y = h - Math.pow(random(), 1.48) * 0.305;
    const w = Math.min(0.012 + random() * 0.109, 1.815 - x);
    if (y < -0.64) continue;
    line(
      [
        [x, y],
        [x + w * 0.43, y + 0.002],
        [x + w, y - 0.001],
      ],
      random() * 0.0027 + 0.0019,
      i % 13 ? frost : gilt
    );
  }
  for (const sign of [-1, 1])
    for (let j = 0; j < 4; j++) {
      const y = -0.965 + 0.012 * j;
      const wave = Array.from({ length: 71 }, (_, i): Point => [
        sign * (0.75 + i * 0.013),
        y + 0.015 * Math.cos(i * 0.19 + j * 0.5),
      ]);
      line(wave, 0.0025, j === 2 ? gilt : frost);
    }
  for (let i = 0; i < 140; i++) {
    const x = -1.814 + i * 0.026;
    const y = contour(ridges[2], x);
    c.beginPath();
    c.moveTo(x, y - 0.016);
    c.lineTo(x + 0.01, y - 0.017);
    pen(frost, 0.004);
    c.stroke();
  }
  return texture();
}

export function postmark(
  dies: ReturnType<typeof engraver>,
  place: string,
  number: string,
  region: string,
  series: string
) {
  const { c, ring, dot, type, star, clover } = dies;
  // A pierced postage margin and a round cancellation mark.
  const stampX = 1.402,
    stampY = 0.624;
  for (const d of [-1, 1]) {
    for (let i = 0; i <= 13; i++) dot(stampX - 0.194 + 0.0297 * i, stampY + d * 0.274, 0.0064, ink);
    for (let i = 0; i <= 16; i++) dot(stampX + d * 0.236, stampY - 0.23 + 0.029 * i, 0.0064, ink);
  }
  const sx = 0.925,
    sy = 0.673;
  ring(sx, sy, 0.219, 0.005, ink);
  ring(sx, sy, 0.204, 0.0026, ink);
  ring(sx, sy, 0.133, 0.003, ink);
  const post = (label: string, start: number, step: number) => {
    for (let j = 0; j < label.length; j++) {
      const a = start + (j - (label.length - 1) / 2) * step;
      c.save();
      c.translate(sx + Math.sin(a) * 0.17, sy + Math.cos(a) * 0.17);
      c.rotate(-a);
      type(label[j], 0, 0, 0.041, ink, false);
      c.restore();
    }
  };
  post(place, 0, 0.192);
  post('NOVA POST', Math.PI, 0.215);
  for (const side of [-1, 1]) star(sx + 0.17 * side, sy, 0.017, ink);
  type(number, sx, sy + 0.015, 0.081, ink);
  type(region, sx, sy - 0.052, 0.029, ink, false, 0.004);
  // Stationery maker's mark and delicate top rule.
  clover(-1.502, 0.762, 0.083, 0.008);
  type('NOVAGIFT', -1.135, 0.786, 0.06, ink, false, 0.011);
  type(series, -1.136, 0.694, 0.032, gilt, false, 0.009);
}

export function correspondence(winter = false) {
  const dies = engraver(2816);
  const { line, dot, type, star, texture } = dies;
  const random = seed(191);
  postmark(
    dies,
    winter ? 'NORTH POLE' : 'MOUNTAIN HIGH',
    winter ? '25' : '01',
    winter ? 'DEC' : 'ALPINE',
    winter ? 'WINTER SERIES' : 'ALPINE SERIES'
  );
  for (const side of [-1, 1]) {
    line(
      [
        [side * 0.126, 0.487],
        [side * 0.446, 0.487],
      ],
      0.003
    );
    star(side * 0.49, 0.487, 0.02);
  }
  for (let i = 0; i < 50; i++) {
    const x = -1.56 + random() * 3.12,
      y = 0.16 + random() * 0.194;
    if (Math.abs(x) > 0.55) dot(x, y, 0.0015 + random() * 0.004, gilt);
  }
  // A second, much smaller rendering of the same horizon in fine ink.
  for (let k = 0; k < 2; k++) {
    const p = ridges[k].map(([x, y]) => [x * 0.941, -0.782 + y * 0.34 + k * -0.03] as Point);
    line(p, 0.0053, k ? ink : gilt);
    for (let i = 0; i < 285; i++) {
      const x = i * 0.01195 - 1.694,
        y = contour(p, x),
        len = 0.02 + random() * 0.049;
      if (y < -0.914) continue;
      line(
        [
          [x, y - 0.006],
          [x + 0.026, y - len],
        ],
        0.00265,
        k ? ink : gilt
      );
    }
  }
  for (let i = 0; i < 126; i++) {
    const x = random() * 3.26 - 1.63,
      y = -0.927 + random() * 0.074;
    if (Math.abs(x) < 0.44) continue;
    line(
      [
        [x, y],
        [x + random() * 0.055, y + 0.001],
      ],
      0.003,
      i % 4 ? ink : gilt
    );
  }
  for (const d of [-1, 1])
    for (let i = 0; i < 12; i++) {
      const x = d * (1.12 + 0.047 * i),
        y = -0.833,
        h = 0.06 + random() * 0.161;
      line(
        [
          [x, y],
          [x, y + h],
        ],
        0.003,
        ink
      );
      for (const s of [-1, 1])
        for (let j = 0; j < 6; j++) {
          line(
            [
              [x, y + h * (0.98 - 0.126 * j)],
              [x + s * (0.008 + 0.004 * j), y + h * (0.78 - 0.139 * j)],
            ],
            0.0034,
            ink
          );
        }
    }
  type(winter ? 'CHRISTMAS EVE' : 'MOUNTAIN HIGH', 0, -0.983, 0.043, ink, false, 0.012);
  return texture();
}
