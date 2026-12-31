/**
 * Which model draws a design of the current collection. Browser only: the server knows a design's
 * shape, finish and edition (server/src/shared/presentation.ts), never its artwork. A model is chosen
 * from those three alone, so a free finish can never name the model of a locked design.
 *
 * Everything in this folder is the 3D code of editions 3 to 5, taken from the design reference
 * with its imports redirected. Gifts of editions 1 and 2 are
 * drawn by the files one folder up, which this step does not touch: an old gift keeps its drawing.
 */
import type { Presentation, SkinId } from '@/lib/presentation';

export type { Family, Presentation, SkinId } from '@/lib/presentation';
export { families } from '@/lib/presentation';
export { familyOf } from '../editions';

/** The five designs of edition 3 that are stationery with a model of their own. */
export const stationery = {
  'christmas-eve': { wrap: 'card', skin: 'iceglass', model: 'winter-cottage' },
  'mountain-high': { wrap: 'card', skin: 'silver', model: 'mountain-high' },
  toronto: { wrap: 'card', skin: 'starlight', model: 'toronto' },
  'make-a-wish': { wrap: 'card', skin: 'vaporwave', model: 'make-a-wish' },
  'holo-blue': { wrap: 'wax', skin: 'holoBlue', model: 'blue-folio' },
} as const satisfies Record<string, { wrap: 'wax' | 'card'; skin: SkinId; model: string }>;
export type StationeryModel = (typeof stationery)[keyof typeof stationery]['model'];
const pieces = Object.values(stationery);

export function stationeryModel(wrap: string | undefined, skin: SkinId) {
  return pieces.find((piece) => piece.wrap === wrap && piece.skin === skin)?.model;
}

/** The two gifts of edition 4: Velvet Bloom and Midnight Vinyl. */
export function atelierModel(wrap: string | undefined, skin: SkinId) {
  if (wrap !== 'present') return;
  if (skin === 'coral') return 'velvet-bloom';
  if (skin === 'silver') return 'midnight-vinyl';
}
export type AtelierModel = NonNullable<ReturnType<typeof atelierModel>>;

type Style = Pick<Presentation, 'skin' | 'assetVersion' | 'wrap'>;
export function specialGift(style: Style) {
  return style.assetVersion === 4 ? atelierModel(style.wrap, style.skin) : undefined;
}
