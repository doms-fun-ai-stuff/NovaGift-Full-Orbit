import { describe, expect, it } from 'vitest';
import { DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { box, cap, closedY, presentTrays, wall } from './presentGeometry';
import { presentPose } from './presentPose';

describe('fitted Present lid', () => {
  it('has a real open recess, a closed outer face and room for the wrapped base', () => {
    const parts = presentTrays();
    const material = new MeshBasicMaterial({ side: DoubleSide });
    try {
      const centre = new Raycaster(new Vector3(0, cap.top + 0.01, 0), new Vector3(0, -1, 0));
      const depth = (part: keyof typeof parts) =>
        centre.intersectObject(new Mesh(parts[part], material))[0]?.point.y;
      expect(depth('facing')).toBeCloseTo(cap.floor, 5);
      expect(depth('lid')).toBeCloseTo(cap.bottom, 5);
      expect(cap.top - cap.floor).toBeGreaterThan(0.35);
      for (const part of [parts.widthBand, parts.depthBand]) {
        // The satin goes over the outside, never across the inside face.
        const ray = new Raycaster(new Vector3(0, -cap.top - 0.01, 0), new Vector3(0, 1, 0));
        expect(ray.intersectObject(new Mesh(part, material))[0].point.y).toBeGreaterThanOrEqual(
          -cap.bottom - 0.005
        );
      }
      expect(cap.x - wall).toBeGreaterThan(box.x + 0.016);
      expect(cap.z - wall).toBeGreaterThan(box.z + 0.016);
      expect(closedY - cap.top).toBeLessThan(box.top);
      expect(closedY - cap.floor).toBeGreaterThan(box.top);
    } finally {
      Object.values(parts).forEach((geometry) => geometry.dispose());
      material.dispose();
    }
  });

  it('lifts before sliding and clears the rear wall as the lid leans back', () => {
    const rim = box.top + 0.007;
    for (let frame = 0; frame <= 180; frame++) {
      const pose = presentPose(frame / 180);
      if (pose.z === 0) continue;
      const s = Math.sin(pose.angle),
        c = Math.cos(pose.angle);
      const lip = cap.top + 0.01;
      if (pose.y - c * lip + s * cap.z > rim) continue;
      // Highest local Z below the rim, including the fold under the band.
      const edge = Math.min(cap.z, (pose.y - c * lip - rim) / s);
      expect(pose.z - s * lip + c * edge).toBeLessThan(-box.z - 0.016);
    }
    expect(presentPose(1).noteY).toBeGreaterThan(box.top);
  });
});
