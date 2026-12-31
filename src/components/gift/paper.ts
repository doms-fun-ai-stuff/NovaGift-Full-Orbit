import { ExtrudeGeometry, Shape } from 'three';

// The same 960 × 600 coordinate space as the skin plates. The sleeve is
// hollow, with a folded seam down each side and along the bottom.
const x = (n: number) => (n - 480) / 240;
const y = (n: number) => (300 - n) / 240;

function outline() {
  const shape = new Shape();
  const path = {
    start(a: number, b: number) {
      shape.moveTo(x(a), y(b));
      return path;
    },
    line(a: number, b: number) {
      shape.lineTo(x(a), y(b));
      return path;
    },
    bend(a: number, b: number, c: number, d: number) {
      shape.quadraticCurveTo(x(a), y(b), x(c), y(d));
      return path;
    },
    shape,
  };
  return path;
}
function rounded() {
  return outline()
    .start(2, 30)
    .bend(2, 2, 30, 2)
    .line(930, 2)
    .bend(958, 2, 958, 30)
    .line(958, 570)
    .bend(958, 598, 930, 598)
    .line(30, 598)
    .bend(2, 598, 2, 570).shape;
}
function paper(shape: Shape, depth: number, bevel = 0.002) {
  const mesh = new ExtrudeGeometry(shape, {
    depth: depth - 2 * bevel,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 3,
    curveSegments: 10,
  });
  mesh.translate(0, 0, bevel);
  const { position, uv } = mesh.attributes;
  for (let i = 0; i < position.count; i++)
    uv.setXY(i, 0.5 + position.getX(i) / 4, 0.5 + position.getY(i) / 2.5);
  return mesh;
}
export function makeEnvelope() {
  const seam = outline()
    .start(2, 29)
    .bend(2, 2, 30, 2)
    .line(30, 14)
    .line(20, 22)
    .line(20, 556)
    .bend(20, 580, 44, 580)
    .line(916, 580)
    .bend(940, 580, 940, 556)
    .line(940, 22)
    .line(930, 14)
    .line(930, 2)
    .bend(958, 2, 958, 29)
    .line(958, 570)
    .bend(958, 598, 930, 598)
    .line(30, 598)
    .bend(2, 598, 2, 570).shape;
  const pocket = outline()
    .start(2, 29)
    .line(454, 340)
    .bend(480, 357, 506, 340)
    .line(958, 29)
    .line(958, 570)
    .bend(958, 598, 930, 598)
    .line(30, 598)
    .bend(2, 598, 2, 570).shape;
  const flap = outline()
    .start(2, 29)
    .bend(2, 2, 32, 2)
    .line(928, 2)
    .bend(958, 2, 958, 29)
    .line(522, 333)
    .bend(480, 362, 438, 333).shape;
  return {
    rear: paper(rounded(), 0.013),
    fold: paper(outline().start(29, 2).line(931, 2).line(931, 9).line(29, 9).shape, 0.056),
    seam: paper(seam, 0.045, 0.001),
    pocket: paper(pocket, 0.011),
    flap: paper(flap, 0.011),
    note: paper(rounded(), 0.016),
  };
}
