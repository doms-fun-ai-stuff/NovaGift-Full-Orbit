import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Color, DoubleSide, Euler, InstancedMesh, Object3D, Quaternion, Vector3 } from 'three';
import type { Presentation } from './designs';
import { fireAt, muzzle, palette } from './cannon';
import { contactSampler } from './confettiContacts';
import { fallTime, lastSlip, type ConfettiRun } from './useConfetti';
import { clamp } from './stageModel';

// One draw call for the part of the charge close enough to touch the gift.
// A rolled lip over the edge and a longer, twisted tail catch the light.
const count = 22;
const folds = [
  [-0.026, -0.083, 0.84],
  [0.01, -0.048, 1.25],
  [0, 0, 1],
  [-0.03, 0.01, 0.78],
  [-0.083, 0.02, 1.16],
  [-0.119, 0.047, 1.36],
  [-0.153, 0.056, 0.88],
];
const vertices = folds.flatMap(([y, z], i) => {
  const curl = Math.max(0, i - 2) ** 2 * 0.0026;
  return [-0.04 + curl, y, z, 0.04 + curl, y + curl * 0.54, z + curl];
});
// Use the same softbox on every finish, including the unlit paper models.
const reflection = new Vector3(-0.26, 0.41, 0.87).normalize();
const highlight = new Color('#fff8df');
const colors = folds.flatMap(([, , light]) => [
  light,
  light,
  light,
  light * 0.72,
  light * 0.72,
  light * 0.72,
]);
const triangles = folds.slice(1).flatMap((_, i) => {
  const v = 2 * i;
  return [v, v + 1, v + 2, v + 2, v + 1, v + 3];
});
const jitter = (n: number) => (n * 0.618034 + 0.112) % 1;

function makeFoil(sample: NonNullable<ReturnType<typeof contactSampler>>) {
  return Array.from({ length: count }, (_, i) => {
    const spread = jitter(i) * 2 - 1;
    const { point, yaw, inside, clearance } = sample(i, spread);
    const seed = jitter(i * 2 + 3);
    const fired = fireAt + 0.19 * seed;
    const land = fired + 0.78 + 0.64 * jitter(i * 3 + 1);
    const glance = !inside && i >= 9;
    const twist = Math.sin(11.23 * i + 2.71);
    // A few ends hook over the edge. The rest slip immediately or ricochet.
    let slip = land + 0.31 + seed * 0.78;
    if (inside) slip = lastSlip;
    else if (glance) slip = land;
    else if (i < 4) slip = lastSlip - i * 1.27;
    const tilt = new Euler(inside ? -1.34 : -0.06 * Math.abs(twist), yaw, twist * 0.93, 'YXZ');
    return {
      point,
      inside,
      clearance,
      // A second wave rattles out after the axis reverses.
      delay: inside ? 0.04 + 0.25 * jitter(i * 9 + 5) ** 1.5 : seed * 0.065,
      terminal: 4.7 + 1.5 * jitter(i * 4 + 2),
      seed,
      fired,
      land,
      glance,
      slip,
      fold: new Quaternion().setFromEuler(tilt),
      width: 0.78 + 0.6 * jitter(i * 4 + 1),
      length: 0.53 + 0.87 * jitter(i * 5 + 7),
      speed: (i % 2 ? 1 : -1) * (0.65 + seed),
      color: new Color(palette[(i + Math.floor(i / palette.length)) % palette.length][1]),
      depart: new Vector3(),
      orientation: new Quaternion(),
      up: new Vector3(),
      loose: false,
      releaseScale: 1,
    };
  });
}

export function ConfettiFoil({ design, run }: { design: Presentation; run: ConfettiRun }) {
  const mesh = useRef<InstancedMesh>(null);
  const source = useRef<Vector3 | undefined>(undefined);
  const pieces = useRef<ReturnType<typeof makeFoil> | undefined>(undefined);
  const wake = useRef<number | undefined>(undefined);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    invalidate();
    return () => clearTimeout(wake.current);
  }, [run, invalidate]);

  useFrame(({ scene, viewport, camera, gl }) => {
    const gift = scene.getObjectByName('GiftBody');
    const foil = mesh.current;
    if (!foil || !gift) return;
    if (!pieces.current) {
      const sample = contactSampler(gift, design);
      if (!sample) return;
      pieces.current = makeFoil(sample);
    }
    const t = (performance.now() - run.launch) / 1000;
    const shake = run.shake ? (run.shake - run.launch) / 1000 : Infinity;
    gift.updateWorldMatrix(true, false);
    // Some displays inset the 3D canvas inside the burst. Project once at
    // launch so the foil actually leaves the same mouth as the 2D jet.
    if (!source.current) {
      const canvas = gl.domElement.getBoundingClientRect();
      if (!canvas.width || !canvas.height) return;
      const frame = gl.domElement.closest('.nv-interact')?.getBoundingClientRect() ?? canvas;
      const { x, y } = muzzle(frame.width, frame.height);
      const depth = 2.4;
      const perspective = 1 - depth / camera.position.z;
      source.current = new Vector3(
        ((x + frame.left - canvas.left) / canvas.width - 0.5) * viewport.width * perspective,
        (0.5 - (y + frame.top - canvas.top) / canvas.height) * viewport.height * perspective,
        depth
      );
    }
    const origin = source.current;
    const transform = new Object3D();
    const spin = new Quaternion();
    const normal = new Vector3();
    const tint = new Color();
    let next = Infinity;
    let visible = 0;
    for (const [i, p] of pieces.current.entries()) {
      const release = Math.min(p.slip, shake + p.delay);
      const age = t - release;
      if (age >= fallTime) continue;
      if (t < p.fired) {
        next = Math.min(next, p.fired);
        continue;
      }
      const { position, quaternion, scale } = transform;
      position.copy(p.point).applyMatrix4(gift.matrixWorld);
      quaternion.multiplyQuaternions(gift.quaternion, p.fold);
      let factor = 1;
      if (t < p.land) {
        const u = (t - p.fired) / (p.land - p.fired);
        const arc = u * (1 - u);
        const wave = Math.sin(15 * u + i);
        position.lerp(origin, (1 - u) ** 2.1);
        position.x += arc * (wave * 0.34 + p.speed * 0.57);
        position.y += arc * (5.9 + p.seed * 3.1 + wave * 0.18);
        spin.setFromEuler(new Euler(u * 14 * p.speed, u * 7, i + u * 9));
        quaternion.slerp(spin, clamp((1 - u) * 7, 0, 1));
        next = t;
      } else if (age < 0) {
        const hit = t - p.land;
        if (hit < 0.42) {
          // Two short, progressively softer skips before the strip drapes.
          const skip = Math.abs(Math.sin(hit * 19)) * Math.exp(-hit * 10);
          position.y += 0.29 * skip;
          transform.rotateX(p.speed * skip);
          next = t;
        } else {
          next = Math.min(next, release);
        }
      } else if (p.inside && shake >= p.slip) {
        // Left alone, trapped paper settles into the lining. It takes
        // an actual shake to send it back out over the lip.
        if (age > 0.42) continue;
        factor = 1 - age / 0.42;
        next = t;
      } else {
        if (!p.loose) {
          p.loose = true;
          p.releaseScale = gift.scale.x;
          p.depart.copy(position);
          p.orientation.copy(quaternion);
          p.up.set(0, 1, 0).applyQuaternion(gift.quaternion);
        }
        // Detach into world space. First clear the walls of a deep gift
        // along its own up axis, then drift and tumble under gravity.
        const shaken = shake < p.slip;
        const impulse = p.inside
          ? 6.9 + 5 * p.clearance * p.releaseScale + 4.9 * p.seed
          : shaken
            ? 3.1 + 4.2 * p.seed
            : p.glance
              ? 2 + 3 * p.seed
              : 0.12;
        const travel = (1 - Math.exp(-3.5 * age)) / 3.5;
        const drift = Math.max(0, age - (p.inside ? 0.18 : 0));
        const spread = 1 - Math.exp(-3.1 * drift);
        position.copy(p.depart).addScaledVector(p.up, impulse * travel);
        position.y -= (age - travel) * p.terminal;
        position.x +=
          spread * (p.speed * (shaken || p.glance ? 1.24 : 0.21) + 0.13 * Math.sin(age * 9 + i));
        position.z += spread * (0.83 + p.seed);
        if (position.y < -viewport.height * 0.65) continue;
        spin.setFromEuler(new Euler(9 * age * p.speed, age * 5, age * p.speed * 4));
        quaternion.copy(p.orientation).multiply(spin);
        factor = clamp((fallTime - age) * 4, 0, 1);
        next = t;
      }
      const unit =
        factor * Math.sqrt(p.loose ? p.releaseScale : gift.scale.x) * (0.94 + p.seed * 0.47);
      scale.set(unit * p.width, unit * p.length, unit);
      transform.updateMatrix();
      foil.setMatrixAt(visible, transform.matrix);
      const facing = Math.abs(normal.set(0, 0, 1).applyQuaternion(quaternion).dot(reflection));
      tint
        .copy(p.color)
        .multiplyScalar(0.5 + 0.67 * facing)
        .lerp(highlight, 0.76 * facing ** 24);
      foil.setColorAt(visible, tint);
      visible++;
    }
    foil.count = visible;
    foil.instanceMatrix.needsUpdate = true;
    if (foil.instanceColor) foil.instanceColor.needsUpdate = true;
    // Stop drawing while all remaining pieces are at rest. User input
    // still invalidates the canvas and carries them with their anchors.
    clearTimeout(wake.current);
    if (next <= t) invalidate();
    else if (Number.isFinite(next))
      wake.current = window.setTimeout(() => invalidate(), (next - t) * 1000);
  });
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, count]} frustumCulled={false}>
      <bufferGeometry>
        <float32BufferAttribute attach="attributes-position" args={[vertices, 3]} />
        <float32BufferAttribute attach="attributes-color" args={[colors, 3]} />
        <uint16BufferAttribute attach="index" args={[triangles, 1]} />
      </bufferGeometry>
      <meshBasicMaterial vertexColors side={DoubleSide} toneMapped={false} />
    </instancedMesh>
  );
}
