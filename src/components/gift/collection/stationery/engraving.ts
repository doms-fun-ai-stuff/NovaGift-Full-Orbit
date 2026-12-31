import { CanvasTexture } from 'three';
type Point = [number, number];

// Three inks on one plate. The shader uses their individual coverages for
// burnished metal, coloured ink and a much shallower blind impression.
export const gilt = '#ff0000',
  ink = '#00ff00',
  frost = '#0000ff';
export function engraver(width = 2560) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = width * 0.625;
  const c = canvas.getContext('2d')!;
  c.fillStyle = 'black';
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.translate(width * 0.5, canvas.height * 0.5);
  c.scale(width * 0.25, -width * 0.25);
  c.lineCap = 'round';
  c.lineJoin = 'round';
  const pen = (colour: string, w: number) => {
    c.strokeStyle = colour;
    c.lineWidth = w;
  };
  function line(points: Point[], w = 0.004, colour = gilt, close = false) {
    c.beginPath();
    points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    if (close) c.closePath();
    pen(colour, w);
    c.stroke();
  }
  function ring(x: number, y: number, r: number, w = 0.004, colour = gilt) {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    pen(colour, w);
    c.stroke();
  }
  function dot(x: number, y: number, r: number, colour = gilt) {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = colour;
    c.fill();
  }
  function star(x: number, y: number, r: number, colour = gilt) {
    c.save();
    c.translate(x, y);
    c.beginPath();
    c.moveTo(r, 0);
    for (let i = 0; i < 4; i++) {
      c.quadraticCurveTo(0.109 * r, 0.109 * r, 0, r);
      c.rotate(Math.PI / 2);
    }
    c.fillStyle = colour;
    c.fill();
    c.restore();
  }
  function type(
    text: string,
    x: number,
    y: number,
    size: number,
    colour = gilt,
    serif = true,
    spacing = 0
  ) {
    c.save();
    c.translate(x, y);
    c.scale(1, -1);
    c.fillStyle = colour;
    c.font =
      '500 ' +
      size * 1000 +
      'px ' +
      (serif ? 'Georgia,"DejaVu Serif",serif' : '"Inter Variable",Arial,sans-serif');
    c.scale(0.001, 0.001);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.letterSpacing = spacing * 1000 + 'px';
    c.fillText(text, 0, 0);
    c.restore();
  }
  function frame(w: number, h: number, r: number, stroke = 0.005, colour = gilt) {
    c.beginPath();
    c.roundRect(-w / 2, -h / 2, w, h, r);
    pen(colour, stroke);
    c.stroke();
  }
  function clover(x: number, y: number, r: number, w: number, colour = gilt) {
    c.save();
    c.translate(x, y);
    c.rotate(Math.PI / 4);
    for (let i = 0; i < 4; i++) {
      c.beginPath();
      c.moveTo(0, 0);
      c.bezierCurveTo(-r * 0.118, r * 0.14, -r * 0.77, r * 0.97, -r * 0.22, r * 0.97);
      c.quadraticCurveTo(-r * 0.056, r * 0.97, 0, r * 0.843);
      c.quadraticCurveTo(r * 0.056, r * 0.97, r * 0.22, r * 0.97);
      c.bezierCurveTo(r * 0.77, r * 0.97, r * 0.118, r * 0.14, 0, 0);
      pen(colour, w);
      c.stroke();
      c.rotate(Math.PI * 0.5);
    }
    c.restore();
  }
  function texture() {
    const t = new CanvasTexture(canvas);
    t.anisotropy = 4;
    return t;
  }
  return { c, line, ring, dot, star, type, frame, clover, texture, pen };
}

export function reversePlate() {
  const { c, line, ring, dot, star, type, frame, clover, texture } = engraver();
  // Thin double rule with a hand-turned rosette in each corner.
  frame(3.788, 2.283, 0.087, 0.007);
  frame(3.739, 2.232, 0.071, 0.003);
  for (const sx of [-1, 1])
    for (const sy of [-1, 1]) {
      c.save();
      c.scale(sx, sy);
      line(
        [
          [1.869, 0.848],
          [1.827, 0.894],
          [1.827, 0.981],
          [1.741, 1.074],
          [1.647, 1.074],
          [1.609, 1.116],
        ],
        0.005
      );
      star(1.783, 1.03, 0.032);
      for (let i = 0; i < 7; i++) dot(1.7 - i * 0.044, 1.035, 0.0048 - i * 0.0003);
      c.restore();
    }
  const cy = 0.153;
  for (let j = 0; j < 36; j++) {
    const a = (j * Math.PI) / 18;
    const path: Point[] = [];
    for (let k = 0; k <= 74; k++) {
      const t = (k * Math.PI) / 37,
        x = 0.458 + 0.158 * Math.cos(t),
        y = 0.122 * Math.sin(t);
      path.push([Math.cos(a) * x - Math.sin(a) * y, cy + Math.sin(a) * x + Math.cos(a) * y]);
    }
    line(path, 0.0027, j % 3 ? frost : gilt);
  }
  ring(0, cy, 0.391, 0.01);
  ring(0, cy, 0.357, 0.0038);
  for (let j = 0; j < 96; j++) {
    const a = (j * Math.PI) / 48;
    dot(0.372 * Math.cos(a), cy + 0.372 * Math.sin(a), 0.0049);
  }
  clover(0, cy, 0.267, 0.022);
  star(0, cy, 0.045);
  type('NovaGift', 0, -0.653, 0.201, gilt, true, 0.003);
  for (const d of [-1, 1]) {
    c.save();
    c.scale(d, 1);
    star(0.818, cy, 0.054);
    star(1.415, cy, 0.027);
    dot(0.713, cy, 0.009);
    line(
      [
        [0.916, cy],
        [1.338, cy],
      ],
      0.004
    );
    for (let j = 0; j < 7; j++) {
      const pts: Point[] = [];
      for (let i = 0; i <= 90; i++) {
        const t = i / 90;
        pts.push([0.66 + t * 1.023, cy + (0.08 + 0.028 * j) * Math.sin(t * Math.PI * 2)]);
      }
      line(pts, 0.003, frost);
    }
    line(
      [
        [0.59, -0.654],
        [0.901, -0.654],
      ],
      0.005
    );
    star(0.973, -0.654, 0.026);
    c.restore();
  }
  return texture();
}
export function frontPlate() {
  const { c, line, star, clover, dot, texture } = engraver(2048);
  star(-0.704, 1.004, 0.069);
  star(-0.867, 0.89, 0.021);
  star(0.897, 0.903, 0.081);
  star(-1.645, 0.369, 0.064);
  star(-1.521, -0.339, 0.072);
  star(1.558, 0.424, 0.059);
  star(1.703, -0.362, 0.034);
  star(-1.174, -0.968, 0.035);
  star(1.174, -0.968, 0.035);
  for (const d of [-1, 1]) {
    c.save();
    c.scale(d, 1);
    for (let i = 0; i < 3; i++) {
      c.beginPath();
      c.moveTo(0.19, -0.949 + i * 0.027);
      c.bezierCurveTo(
        0.676,
        -0.698 + i * 0.066,
        1.023,
        -1.044 - i * 0.06,
        1.435,
        -1.072 - i * 0.026
      );
      c.strokeStyle = i === 1 ? gilt : frost;
      c.lineWidth = i === 1 ? 0.005 : 0.0035;
      c.stroke();
    }
    for (let i = 0; i < 6; i++) dot(0.3 + 0.037 * i, -0.957, 0.006 - i * 0.00055);
    line(
      [
        [1.67, -1.093],
        [1.768, -1.093],
        [1.846, -1.013],
        [1.846, -0.94],
      ],
      0.006
    );
    c.restore();
  }
  clover(0, -0.927, 0.121, 0.012);
  return texture();
}
