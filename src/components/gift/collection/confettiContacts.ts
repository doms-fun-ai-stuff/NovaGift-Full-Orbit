import { Box3, Matrix4, Mesh, Object3D, Raycaster, Vector3 } from 'three';
import type { Presentation } from './designs';
import { familyOf, specialGift } from './designs';
import { box, wall } from './presentGeometry';

// Work in the fully opened model's coordinates. Sample once, then transform
// the contact points with the gift, even when the platform lifts or rotates.
function localBounds(object: Object3D, inverse: Matrix4) {
  const bounds = new Box3();
  const matrix = new Matrix4();
  object.traverseVisible((child) => {
    if (!(child instanceof Mesh)) return;
    const geometry = child.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    matrix.multiplyMatrices(inverse, child.matrixWorld);
    bounds.union(geometry.boundingBox.clone().applyMatrix4(matrix));
  });
  return bounds;
}

export function contactSampler(root: Object3D, design: Presentation) {
  const note = root.getObjectByName('Note');
  if (!note) return;
  root.updateWorldMatrix(true, true);
  const inverse = root.matrixWorld.clone().invert();
  const bounds = localBounds(note, inverse);
  if (bounds.isEmpty()) return;
  const ray = new Raycaster();
  const down = new Vector3(0, -1, 0).transformDirection(root.matrixWorld);
  const back = new Vector3(0, 0, -1).transformDirection(root.matrixWorld);
  const hit = (target: Object3D, from: Vector3, direction: Vector3) => {
    ray.set(from.applyMatrix4(root.matrixWorld), direction);
    return ray.intersectObject(target, true)[0]?.point.applyMatrix4(inverse);
  };
  const family = familyOf(design);
  const special = specialGift(design);
  const bowl = family === 'heirloom';
  const bloom = special === 'velvet-bloom';
  const vinyl = special === 'midnight-vinyl';
  const crystal = design.skin === 'auroraUnique';
  const round = bowl || bloom;
  const container = bowl || family === 'present';
  // Aim just inside each lip. The ray finds the actual trim, lining or
  // drawer surface instead of resting everything at the same height.
  const depth = bowl ? 1.19 : bloom ? 1.33 : vinyl ? 2.49 : crystal ? 1.07 : box.z - wall / 2;
  const width = vinyl ? 1.08 : crystal ? 1.46 : box.x;
  const rim = bowl ? 0.08 : bloom ? 0.02 : vinyl ? -0.61 : crystal ? 0.14 : box.top;

  return (i: number, spread: number) => {
    if (!container || i % 3 === 0) {
      const { min, max } = bounds;
      const x = (max.x + min.x) / 2 + spread * (max.x - min.x) * 0.45;
      // The front face can be several layers of relief in front of the core.
      const face = hit(note, new Vector3(x, max.y - 0.035, max.z + 0.2), back);
      const point = new Vector3(x, max.y + 0.006, (face?.z ?? max.z) + 0.012);
      return { point, yaw: 0, inside: false, clearance: 0 };
    }
    const inside = i % 3 === 1;
    const alongRim = Math.sin(2.72 * i);
    const yaw = round ? alongRim * 1.24 : 0;
    const x = round ? depth * Math.sin(yaw) : alongRim * width * 0.88;
    const z = depth * Math.cos(yaw);
    const target = inside
      ? new Vector3(x * 0.66, rim, vinyl ? 2.23 : z * 0.66)
      : new Vector3(x, rim, z);
    const surface = hit(root, target.clone().setY(rim + 0.28), down);
    if (surface) target.copy(surface);
    // Hang the front tail just outside the lip, or lie folded on the lining.
    if (!inside) {
      const overhang = round ? 0.069 : vinyl ? 0.068 : crystal ? 0.088 : wall / 2 + 0.012;
      target.x += Math.sin(yaw) * overhang;
      target.z += Math.cos(yaw) * overhang;
    }
    target.y += inside ? 0.04 : 0.012;
    return { point: target, yaw, inside, clearance: Math.max(0, rim - target.y) };
  };
}
