import { BufferGeometry, ExtrudeGeometry, Float32BufferAttribute, Shape } from 'three';

// Model units, Y up. Both trays are made mouth-up. The cap is turned over
// about its local X axis before the whole lid moves on its own pivot.
export const box = { x: 1.36, z: 1.13, bottom: -1.3, top: 0.64, floor: -1.125 };
export const cap = { x: 1.45, z: 1.22, bottom: -0.225, top: 0.225, floor: -0.145 };
export const wall = 0.062;
export const closedY = 0.595;

type Profile = typeof box;
type Ring = [inset: number, height: number, light?: number];

// Turn a cross section around four rounded corners. Keep the linen creases
// and the dark contact line at the bottom of the wall attached to the object.
function sweep(tray: Profile, rings: Ring[], underside = false) {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const segments = 6;
  const count = (segments + 1) * 4;
  const lid = tray === cap;
  const { x, z } = tray;
  rings.forEach(([inset, y, light = 1], row) => {
    const radius = Math.max(0.038, (lid ? 0.118 : 0.086) - inset);
    for (let j = 0; j < count; j++) {
      const corner = Math.floor(j / (segments + 1));
      const t = (j % (segments + 1)) / segments;
      const angle = ((corner + t) * Math.PI) / 2;
      const px = (corner < 2 ? 1 : -1) * (x - inset - radius) + radius * Math.sin(angle);
      const pz =
        (corner === 0 || corner === 3 ? 1 : -1) * (z - inset - radius) + radius * Math.cos(angle);
      positions.push(px, y, pz);
      const bend = Math.abs(2 * t - 1) * radius * 0.28;
      const u = corner % 2 ? bend : 1 - bend;
      uvs.push(u, (lid ? closedY - y : y) / 2.12 + 1.3 / 2.12);
      const tint = light * (1 - 0.12 * Math.sin(t * Math.PI));
      colors.push(tint, tint, tint);
      if (!row) continue;
      const a = (row - 1) * count + j,
        b = (row - 1) * count + ((j + 1) % count);
      indices.push(a, b, a + count, b, b + count, a + count);
    }
  });
  // The outer paper closes at the bottom, the lining closes at its inset
  // floor. No triangle may bridge the opening between opposite walls.
  const flat = underside ? 0 : rings.length - 1;
  const first = positions.length / 3;
  const [, , light = 1] = rings[flat];
  for (let i = 0; i < count; i++) {
    const k = (flat * count + i) * 3;
    const px = positions[k],
      pz = positions[k + 2];
    positions.push(px, rings[flat][1], pz);
    uvs.push(0.5 + px / (2 * x), 0.5 + pz / (2 * z));
    colors.push(light, light, light);
    const a = first + i,
      b = first + ((i + 1) % count);
    indices.push(first + count, underside ? b : a, underside ? a : b);
  }
  positions.push(0, rings[flat][1], 0);
  uvs.push(0.5, 0.5);
  colors.push(1.08, 1.08, 1.08);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function shell(tray: Profile) {
  const { bottom, top } = tray;
  return sweep(
    tray,
    [
      [0.045, bottom],
      [0.022, bottom + 0.005],
      [0.006, bottom + 0.021],
      [0, bottom + 0.045],
      [0, top - 0.021],
      [0.005, top - 0.006],
      [0.016, top],
    ],
    true
  );
}

function lining(tray: Profile) {
  const { top, floor } = tray;
  return sweep(tray, [
    [0.016, top, 0.88],
    [0.027, top, 1.4],
    [wall - 0.009, top, 1.15],
    [wall, top - 0.009, 0.88],
    [wall, top - 0.035, 1.02],
    [wall, top - 0.053, 0.68],
    [wall, top - 0.062, 0.98],
    [wall, floor + 0.11, 0.66],
    [wall, floor + 0.024, 0.28],
    [wall + 0.012, floor + 0.009, 0.22],
    [wall + 0.03, floor + 0.006, 0.24],
    [wall + 0.052, floor + 0.01, 0.54],
    [wall + 0.084, floor + 0.011, 0.76],
    [wall + 0.16, floor, 0.96],
  ]);
}

// A thin folded strap follows the top and both outside walls. Its ends
// return only a few millimetres under the rim, leaving the recess empty.
function band(half: number, offset: number) {
  const x = half + offset,
    y = -cap.bottom + offset,
    r = 0.05,
    lip = -cap.top - 0.005;
  const strip = new Shape();
  strip.moveTo(-x, lip);
  strip.lineTo(-x, y - r);
  strip.quadraticCurveTo(-x, y, -x + r, y);
  strip.lineTo(x - r, y);
  strip.quadraticCurveTo(x, y, x, y - r);
  strip.lineTo(x, lip);
  strip.lineTo(x - 0.05, lip);
  strip.lineTo(x - 0.05, lip + 0.01);
  strip.lineTo(x - 0.012, lip + 0.01);
  strip.lineTo(x - 0.012, y - r);
  strip.quadraticCurveTo(x - 0.012, y - 0.012, x - r, y - 0.012);
  strip.lineTo(-x + r, y - 0.012);
  strip.quadraticCurveTo(-x + 0.012, y - 0.012, -x + 0.012, y - r);
  strip.lineTo(-x + 0.012, lip + 0.01);
  strip.lineTo(-x + 0.05, lip + 0.01);
  strip.lineTo(-x + 0.05, lip);
  strip.closePath();
  return new ExtrudeGeometry(strip, {
    depth: 0.354,
    curveSegments: 5,
    bevelThickness: 0.004,
    bevelSize: 0.003,
    bevelSegments: 2,
  }).translate(0, 0, -0.177);
}

function border(x: number, z: number, r: number, width: number) {
  const outline = (inset: number) => {
    const w = x - inset,
      h = z - inset;
    const s = new Shape();
    s.moveTo(-w + r, -h);
    s.lineTo(w - r, -h);
    s.quadraticCurveTo(w, -h, w, -h + r);
    s.lineTo(w, h - r);
    s.quadraticCurveTo(w, h, w - r, h);
    s.lineTo(-w + r, h);
    s.quadraticCurveTo(-w, h, -w, h - r);
    s.lineTo(-w, -h + r);
    s.quadraticCurveTo(-w, -h, -w + r, -h);
    return s;
  };
  const outer = outline(0);
  outer.holes.push(outline(width));
  return outer;
}

function rim(tray: Profile, inset: number) {
  const fillet = border(tray.x - inset, tray.z - inset, 0.06, 0.013);
  return new ExtrudeGeometry(fillet, {
    depth: 0.004,
    curveSegments: 5,
    bevelSegments: 1,
    bevelThickness: 0.001,
    bevelSize: 0.001,
  }).rotateX(-Math.PI / 2);
}

// The four-leaf seal, its border and the corner stars share a single raised foil mesh.
function foil() {
  const shapes = [border(1.257, 1.027, 0.085, 0.012), border(1.213, 0.983, 0.064, 0.005)];
  const circle = new Shape();
  circle.absarc(0, 0, 0.335, 0, 2 * Math.PI, false);
  const hole = new Shape();
  hole.absarc(0, 0, 0.325, 0, 2 * Math.PI, true);
  circle.holes.push(hole);
  shapes.push(circle);
  for (let i = 0; i < 4; i++) {
    const c = Math.cos((i * Math.PI) / 2),
      s = Math.sin((i * Math.PI) / 2);
    const leaf = (scale: number) => {
      const p = new Shape();
      const xy = (x: number, y: number): [number, number] => {
        const u = x * scale,
          v = 0.16 + (y - 0.16) * scale;
        return [c * u - s * v, s * u + c * v];
      };
      p.moveTo(...xy(0, 0.024));
      p.bezierCurveTo(...xy(-0.044, 0.079), ...xy(-0.133, 0.151), ...xy(-0.104, 0.221));
      p.bezierCurveTo(...xy(-0.083, 0.278), ...xy(-0.022, 0.265), ...xy(0, 0.228));
      p.bezierCurveTo(...xy(0.022, 0.265), ...xy(0.083, 0.278), ...xy(0.104, 0.221));
      p.bezierCurveTo(...xy(0.133, 0.151), ...xy(0.044, 0.079), ...xy(0, 0.024));
      return p;
    };
    const rim = leaf(1);
    rim.holes.push(leaf(0.83));
    shapes.push(rim);
    const x = i % 2 ? 1.084 : -1.084,
      y = i < 2 ? 0.85 : -0.85;
    const star = new Shape();
    star.moveTo(x, y + 0.084);
    for (const [a, b] of [
      [0.019, 0.019],
      [0.065, 0],
      [0.019, -0.019],
      [0, -0.084],
      [-0.019, -0.019],
      [-0.065, 0],
      [-0.019, 0.019],
    ])
      star.lineTo(x + a, y + b);
    star.closePath();
    shapes.push(star);
  }
  return new ExtrudeGeometry(shapes, {
    depth: 0.004,
    curveSegments: 7,
    bevelThickness: 0.0015,
    bevelSize: 0.0015,
    bevelSegments: 1,
  }).rotateX(-Math.PI / 2);
}

export function presentTrays() {
  return {
    base: shell(box),
    liner: lining(box),
    lid: shell(cap),
    facing: lining(cap),
    widthBand: band(cap.x, 0.012),
    depthBand: band(cap.z, 0.025),
    foil: foil(),
    capRim: rim(cap, 0.029),
    baseRim: rim(box, 0.029),
    foot: rim(box, 0.17),
  };
}
