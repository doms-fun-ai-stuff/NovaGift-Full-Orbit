import { Color, Mesh, ShaderMaterial, type Group } from 'three';
import type { StationeryModel } from '../designs';
import { holoBlue } from './folio';
import { mountainHigh } from './stock';
import { christmas } from './winter';
import { illustrated } from './illustrated';

// Blender owns the geometry and motion. These dies add grain and reflective
// foil in local paper coordinates so the print stays registered while turning.
export function dressStationery(root: Group, model: StationeryModel, tint?: string) {
  const finish =
    model === 'blue-folio'
      ? holoBlue(root)
      : model === 'toronto' || model === 'make-a-wish'
        ? illustrated(root, model)
        : { dispose: model === 'winter-cottage' ? christmas(root) : mountainHigh(root) };
  if (tint) {
    const color = new Color(tint).convertLinearToSRGB().lerp(new Color(0xffffff), 0.55);
    root.traverse((node) => {
      if (node instanceof Mesh && node.material instanceof ShaderMaterial) {
        node.material.uniforms.liningTint.value = color.toArray();
      }
    });
  }
  return finish;
}
