import { useLayoutEffect, useRef } from 'react';
import { Check, LockKeyhole, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useAura } from '@/hooks/useAura';
import type { SkinId } from '@/lib/presentation';
import { skinName } from '@/store/skins';
import { AURA_DELAY_NOTE, earnSentence, giftsLabel, lockLabel, nextUnlockLabel, skinProgress } from '@/utils/rewards';
import { StaticGift } from '../gift/StaticGift';
import { rewardDesign } from '../SkinStudio/rewardDesign';
import AuraPointsChip from '../ui/AuraPointsChip';
import clover from '../ui/header/aura-clover.png';

const studio = (id: string) => '/skins?reward=' + id;

/**
 * The Aura panel under the clover in the header: the signed-in wallet's points, gifts delivered and next unlock,
 * and every design that needs points with its threshold, as GET /api/aura reports them (useAura). Each design
 * leads to itself in the studio page. Signed out it offers the header's own sign-in and shows no number.
 */
export default function StudioInsightsCard({ onConnect, close }: { onConnect: () => void; close: () => void }) {
  const { status, aura, refresh } = useAura();
  const { pointsPerGift } = useAppSettings();
  const region = useRef<HTMLDivElement>(null);
  // The panel is attached at the end of the page: focus moves into it, and back to the clover when it goes.
  useLayoutEffect(() => {
    const panel = region.current;
    panel?.focus({ preventScroll: true });
    return () => {
      if (panel?.contains(document.activeElement)) document.querySelector<HTMLElement>('.nova-wallet .nova-aura')?.focus({ preventScroll: true });
    };
  }, []);

  const next = aura?.nextUnlock;
  const rewards = (aura?.skins ?? []).filter((skin) => skin.minAuraPoints > 0).sort((a, b) => a.minAuraPoints - b.minAuraPoints);
  return (
    <div ref={region} role="region" aria-label="Aura Points" tabIndex={-1} className="nh-aura-panel" data-testid="aura-panel">
      <div className="nh-heading">
        <h2>Aura Points</h2>
        <button type="button" className="nh-icon" aria-label="Close Aura Points" onClick={close}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      {aura ? (
        <>
          <div className="nh-card nh-aura">
            <img src={clover} alt="" />
            <strong data-testid="aura-panel-points" data-long={aura.auraPoints > 999_999}>
              {aura.auraPoints} <small>AP</small>
            </strong>
            <span data-testid="aura-panel-gifts">{giftsLabel(aura.giftsDelivered)}</span>
            {next ? (
              <Link to={studio(next.skinId)} onClick={close} data-testid="aura-panel-next">
                {nextUnlockLabel(next, skinName)}
              </Link>
            ) : (
              <span data-testid="aura-panel-next">{nextUnlockLabel(null, skinName)}</span>
            )}
            {next && (
              <div
                className="nh-meter"
                role="progressbar"
                aria-label={'Progress to ' + skinName(next.skinId)}
                aria-valuemin={0}
                aria-valuemax={next.minAuraPoints}
                aria-valuenow={aura.auraPoints}
              >
                <i style={{ width: skinProgress(next.minAuraPoints, aura.auraPoints).percent + '%' }} />
              </div>
            )}
          </div>
          <h3>Designs to unlock</h3>
          <div className="nh-rewards">
            {rewards.map((skin) => (
              <Link
                key={skin.id}
                to={studio(skin.id)}
                onClick={close}
                data-testid="aura-design"
                data-skin-id={skin.id}
                data-unlocked={skin.unlocked}
                aria-label={skinName(skin.id) + ': ' + lockLabel(skin.minAuraPoints, aura.auraPoints)}
              >
                <StaticGift {...rewardDesign(skin.id as SkinId)} loading="lazy" />
                <span>{skinName(skin.id)}</span>
                <small>
                  {skin.unlocked ? <Check size={13} aria-hidden="true" /> : <LockKeyhole size={12} aria-hidden="true" />}
                  {skin.unlocked ? 'Unlocked' : skin.minAuraPoints + ' AP'}
                </small>
              </Link>
            ))}
          </div>
        </>
      ) : status === 'loading' ? (
        <p role="status">Checking your Aura Points…</p>
      ) : status === 'error' ? (
        <>
          <p>Aura Points are unavailable right now.</p>
          <button type="button" className="nh-primary" onClick={() => void refresh()}>
            Try again
          </button>
        </>
      ) : (
        <>
          <p>Your points and unlocked designs belong to your wallet, so they are shown only while it is signed in.</p>
          <AuraPointsChip onConnect={onConnect} />
        </>
      )}
      <p className="nh-aura-rule">
        {earnSentence(aura?.pointsPerGift ?? pointsPerGift ?? undefined)}
        {aura && ' ' + AURA_DELAY_NOTE}
      </p>
    </div>
  );
}
