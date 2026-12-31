import { families, type Presentation, type SkinId } from '@/lib/presentation';
import { currentSkins, edition } from '../gift/editions';
import { starter } from '../gift/useDesign';

/**
 * One design to show for a finish: the first gift of the current collection made in it (Holo Blue is a seal,
 * Aurora a present), or the original design when no gift of the collection has that finish.
 */
export function rewardDesign(skin: SkinId): Presentation {
  const family = families.find((f) => currentSkins(f).includes(skin));
  return family ? { ...starter, ...edition(family, skin) } : { ...starter, skin, wrap: 'envelope' };
}
