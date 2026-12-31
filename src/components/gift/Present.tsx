import { useEffect, useMemo, type RefObject } from 'react';
import {
  BufferGeometry,
  CatmullRomCurve3,
  DoubleSide,
  Float32BufferAttribute,
  Vector3,
  type Texture,
  type Group,
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { SkinId } from '@/lib/presentation';
import { finishes } from './finish';
import { Surface } from './Surface';

type Point = [number, number, number];

// The box is hollow. Map each horizontal ring onto one length of paper,
// mirrored at the corners so the checks meet. The lid uses the same pitch.
function carton(w: number, h: number, d: number, lid = false) {
  const geo = new RoundedBoxGeometry(w, h, d, 3, 0.058);
  const { position, uv, normal } = geo.attributes;
  const indices: number[] = [];
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i) / w + 0.5,
      z = position.getZ(i) / d + 0.5,
      y = position.getY(i) + h / 2;
    const top = Math.abs(normal.getY(i)) > 0.7;
    const u = Math.abs(normal.getZ(i)) > 0.7 || top ? x : x < 0.5 ? 1 - z : z;
    const v = top ? z : (y + (lid ? 1.68 : 0)) / 2.12;
    uv.setXY(i, u, v);
    if (
      i % 3 === 0 &&
      (lid || normal.getY(i) < 0.999 || normal.getY(i + 1) < 0.999 || normal.getY(i + 2) < 0.999)
    )
      indices.push(i, i + 1, i + 2);
  }
  geo.setIndex(indices);
  return geo;
}

// A cupped strip along each loop and tail, with a rolled selvedge. The
// ribbon twists towards the knot and catches light along its two edges.
function silk(tail: boolean) {
  const path = tail
    ? [
        [0, 0.095, 0],
        [0.27, 0.093, 0.29],
        [0.52, 0.12, 0.64],
        [0.76, 0.12, 1.1],
        [0.83, 0.065, 1.32],
        [0.86, -0.24, 1.39],
        [0.99, -0.52, 1.49],
      ]
    : [
        [0.015, 0.15, 0.02],
        [0.3, 0.39, -0.014],
        [0.8, 0.666, -0.07],
        [1.045, 0.55, -0.055],
        [1.12, 0.39, 0.04],
        [1.01, 0.21, 0.102],
        [0.67, 0.113, 0.14],
        [0.32, 0.124, 0.108],
        [0.035, 0.16, 0.047],
      ];
  const curve = new CatmullRomCurve3(path.map(([x, y, z]) => new Vector3(x, y, z)));
  const shades: number[] = [],
    verts: number[] = [],
    index: number[] = [];
  const rows = 56,
    cols = 12;
  for (let i = 0; i <= rows; i++) {
    for (let j = 0; j <= cols; j++) {
      const s = (j * 2) / cols - 1;
      const t = i / rows - (tail ? Math.max(0, i / rows - 0.87) * 0.65 * (1 - Math.abs(s)) : 0);
      const point = curve.getPoint(t),
        tangent = curve.getTangent(t);
      const axis = tail ? new Vector3(1, 0, -0.26) : new Vector3(0, 0, 1);
      axis.addScaledVector(tangent, -axis.dot(tangent)).normalize();
      axis.applyAxisAngle(tangent, tail ? -0.14 : 0.41 * Math.cos(t * Math.PI) + 0.02);
      const up = new Vector3().crossVectors(axis, tangent);
      const width = tail ? 0.205 : 0.112 + 0.183 * Math.sin(t * Math.PI);
      const curl = 0.038 * (1 - s * s) + 0.017 * Math.pow(s, 10);
      point.addScaledVector(axis, s * width).addScaledVector(up, curl);
      verts.push(point.x, point.y, point.z);
      const light =
        (0.95 - 0.19 * s * s + 0.12 * Math.cos(5 * s)) *
        (tail ? 0.83 + 0.16 * Math.sin(t * 8) : 0.69 + 0.29 * Math.sin(t * 5.4));
      shades.push(light, light * 0.985, light + 0.035);
      const k = i * (cols + 1) + j;
      if (i && j) index.push(k - cols - 2, k - cols - 1, k, k - cols - 2, k, k - 1);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(verts, 3));
  geo.setAttribute('color', new Float32BufferAttribute(shades, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

function Satin({
  ribbon,
  size,
  at = [0, 0, 0],
  radius = 0.017,
}: {
  size: Point;
  at?: Point;
  radius?: number;
  ribbon?: string;
}) {
  const [w, h, d] = size;
  const geometry = useMemo(() => new RoundedBoxGeometry(w, h, d, 2, radius), [w, h, d, radius]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <mesh position={at} geometry={geometry}>
      <meshStandardMaterial
        color={ribbon ?? '#f6eff0'}
        roughness={ribbon ? 0.27 : 0.35}
        metalness={ribbon ? 0.31 : 0.18}
      />
    </mesh>
  );
}

export function Present({
  id,
  map,
  lid,
  ribbon,
}: {
  ribbon?: string;
  id: SkinId;
  map: Texture;
  lid: RefObject<Group | null>;
}) {
  const shapes = useMemo(
    () => ({
      base: carton(2.72, 1.68, 2.26),
      liner: carton(2.61, 1.62, 2.15),
      lid: carton(2.81, 0.44, 2.36, true),
      loop: silk(false),
      tail: silk(true),
    }),
    []
  );
  useEffect(() => () => Object.values(shapes).forEach((g) => g.dispose()), [shapes]);
  return (
    <>
      <group position-y={-0.46}>
        <Surface geometry={shapes.base} map={map} wrapping id={id} />
        <mesh geometry={shapes.liner} position-y={0.017}>
          <meshStandardMaterial color={finishes[id].colors[0]} side={DoubleSide} roughness={0.76} />
        </mesh>
        {[-1, 1].map((dir) => (
          <group key={dir}>
            <Satin ribbon={ribbon} size={[0.36, 1.686, 0.033]} at={[0, 0, dir * 1.133]} />
            <Satin ribbon={ribbon} size={[0.033, 1.686, 0.36]} at={[dir * 1.362, 0, 0]} />
          </group>
        ))}
        <Satin ribbon={ribbon} size={[0.36, 0.026, 2.291]} at={[0, -0.839, 0]} />
        <Satin ribbon={ribbon} size={[2.747, 0.03, 0.36]} at={[0, -0.843, 0]} />
      </group>
      <group ref={lid}>
        <Surface geometry={shapes.lid} map={map} id={id} wrapping />
        <Satin ribbon={ribbon} size={[0.364, 0.453, 2.39]} />
        <Satin ribbon={ribbon} size={[2.839, 0.46, 0.364]} />
        <group position-y={0.235}>
          {[-1, 1].map((dir) => (
            <group
              key={dir}
              scale={[dir, dir === 1 ? 1 : 0.91, 1]}
              rotation-y={dir === 1 ? 0.07 : -0.12}
            >
              {[shapes.loop, shapes.tail].map((geometry, i) => (
                <mesh key={i} geometry={geometry}>
                  <meshStandardMaterial
                    side={DoubleSide}
                    vertexColors
                    color={ribbon ?? '#fffaf4'}
                    roughness={0.27}
                    metalness={ribbon ? 0.26 : 0.16}
                  />
                </mesh>
              ))}
            </group>
          ))}
          <Satin ribbon={ribbon} radius={0.117} size={[0.42, 0.362, 0.5]} at={[0, 0.192, 0.04]} />
        </group>
      </group>
    </>
  );
}
