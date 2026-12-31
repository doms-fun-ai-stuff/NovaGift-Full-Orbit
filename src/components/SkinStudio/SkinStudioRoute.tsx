import { useLocation, useSearchParams } from 'react-router-dom';
import { currentDesigns, skinIds } from '@/lib/presentation';
import { edition, finishKey } from '../gift/editions';
import { starter } from '../gift/useDesign';
import SkinStudio from './SkinStudio';
import { rewardDesign } from './rewardDesign';

/**
 * The studio page at its own address. /skins?reward=<finish> opens it with that design in front (the links of the
 * Aura panel), /skins?finish=<gift>:<finish> with one design of the current collection (the links of the Overview).
 * Only what the catalogue knows is taken; anything else is ignored. The design is a
 * starting point to look at, handed over as `initial` like any draft: nothing is saved, and the lock is the
 * page's and the server's as ever. A reload starts from the address again.
 */
export default function SkinStudioRoute() {
  const { key } = useLocation();
  const [params] = useSearchParams();
  const asked = params.get('reward');
  const reward = skinIds.find((id) => id === asked);
  const finish = params.get('finish');
  const design = currentDesigns.find((one) => finishKey(one) === finish);
  // `initial` is read once, when the page mounts: each visit to a link is a fresh start.
  if (design) return <SkinStudio key={key} initial={{ ...starter, ...edition(design.wrap, design.skin) }} />;
  return reward ? <SkinStudio key={key} initial={rewardDesign(reward)} /> : <SkinStudio />;
}
