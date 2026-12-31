import type { SkinId } from '@/lib/presentation';
import type { AuraView } from '@/hooks/useAura';
import { skinProgress } from '@/utils/rewards';

/** A bar from 0 to the skin's threshold; nothing until the server's view is loaded. */
export function UnlockProgress({ aura, id }: { aura: AuraView; id: SkinId }) {
  const lock = aura.lockOf(id);
  if (!lock || !aura.aura || lock.unlocked) return null;
  const { auraPoints } = aura.aura;
  return (
    <span
      className="nv-meter"
      data-testid="skin-unlock-progress"
      role="progressbar"
      aria-label="Aura Points toward this skin"
      aria-valuemin={0}
      aria-valuemax={lock.minAuraPoints}
      aria-valuenow={Math.min(auraPoints, lock.minAuraPoints)}
    >
      <i style={{ width: skinProgress(lock.minAuraPoints, auraPoints).percent + '%' }} />
    </span>
  );
}
