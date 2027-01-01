import { useNavigate } from 'react-router-dom';
import { ChevronDown, ArrowRight, Bookmark, Heart, Check, Eye, LockKeyhole } from 'lucide-react';
import { selectedSkins } from '@/lib/presentation';
import { earnSentence } from '@/utils/rewards';
import { useAppSettings } from '@/hooks/useAppSettings';
import { GiftViewer } from '../gift/GiftViewer';
import type { Presentation } from '@/lib/presentation';
import { SkinSelect } from '../gift/SkinSelect';
import { DesignControls, WrapChoice } from '../gift/DesignControls';
import { finishes } from '../gift/finish';
import { familyOf, familyNames, finishKey, label } from '../gift/editions';
import type { Editor } from '../gift/useDesign';
import { lockReason } from './lockReason';
import { UnlockProgress } from './UnlockProgress';

const LOCK_REASON_ID = 'nv-lock-reason';

export function SkinPreviewPane({
  editor,
  preview,
  onUse,
}: {
  editor: Editor;
  preview: () => void;
  onUse?: (choice: Presentation) => void;
}) {
  const navigate = useNavigate();
  const { pointsPerGift } = useAppSettings();
  const { design, available, aura, allowed, save, notice, saved } = editor;
  const finish = label(design);
  const favourite = editor.favourites.includes(finishKey(design));
  const isDefault =
    saved?.assetVersion === design.assetVersion &&
    saved.skin === design.skin &&
    saved.initial === design.initial &&
    (saved.wrap ?? 'envelope') === (design.wrap ?? 'envelope') &&
    saved.inside === design.inside &&
    saved.celebration === design.celebration &&
    saved.reveal === design.reveal;
  // A locked finish can be inspected and rehearsed, but not used or saved as the default.
  const locked = selectedSkins(design).find((id) => !available.includes(id));
  const reason = locked && lockReason(aura, locked);
  return (
    <section className="nv-config" aria-label="Customize skin">
      <div className="nv-finish">
        <div aria-live="polite">
          <div className="nv-eyebrow">
            {design.assetVersion !== 1 ? familyNames[familyOf(design)] : 'Original design'}
          </div>
          <h2>{finish.name}</h2>
          <p>{finish.material}</p>
        </div>
        <span className="nv-state">
          {allowed ? <Check size={14} /> : <LockKeyhole size={13} />}
          {allowed ? 'Unlocked' : 'Locked'}
        </span>
        <button
          type="button"
          className="nova-icon nv-heart"
          disabled={!available.includes(design.skin)}
          aria-label="Favourite skin"
          aria-pressed={favourite}
          onClick={editor.toggleFavourite}
          title={
            !available.includes(design.skin)
              ? 'Unlock this skin to save it'
              : favourite
                ? 'Remove from favourites'
                : 'Add to favourites'
          }
        >
          <Heart size={18} fill={favourite ? 'currentColor' : 'none'} />
        </button>
      </div>
      <GiftViewer design={design} editor={editor} inspect />
      <div className="nv-actions">
        <button className="nv-button secondary" type="button" onClick={preview}>
          <Eye size={17} />
          Preview recipient experience
        </button>
        {locked && (
          <div className="nv-lock" id={LOCK_REASON_ID}>
            <b data-testid="skin-lock-reason">
              {locked !== design.skin && 'Inside · ' + finishes[locked].name + ' · '}
              {reason}
            </b>
            <UnlockProgress aura={aura} id={locked} />
            <p>{earnSentence(aura.aura?.pointsPerGift ?? pointsPerGift ?? undefined)}</p>
            {aura.status === 'signed-out' && (
              <button type="button" disabled={editor.checking} onClick={editor.check}>
                {editor.checking ? 'Connecting…' : 'Connect wallet'}
              </button>
            )}
          </div>
        )}
        <button
          className="nv-button"
          type="button"
          disabled={!!locked}
          title={reason || undefined}
          aria-describedby={locked ? LOCK_REASON_ID : undefined}
          onClick={() => (onUse ? onUse(design) : navigate('/create', { state: { presentation: design } }))}
        >
          {locked && <LockKeyhole size={16} />}
          Use for this gift <ArrowRight size={17} />
        </button>
        {notice && (
          <p className="nv-muted" role="status">
            {notice}
          </p>
        )}
      </div>
      <details className="nv-customize">
        <summary>
          Customize <ChevronDown size={18} />
        </summary>
        <div className="nv-settings">
          <SkinSelect editor={editor} inspect />
          {design.assetVersion === 1 && <WrapChoice editor={editor} />}
          <DesignControls editor={editor} />
          <div className="nv-actions">
            <button
              type="button"
              className="nv-link"
              disabled={isDefault || !!locked}
              aria-describedby={locked ? LOCK_REASON_ID : undefined}
              onClick={save}
            >
              {isDefault ? <Check size={15} /> : <Bookmark size={15} />}
              {isDefault ? 'Default for future gifts' : 'Set as default'}
            </button>
            {!notice && (
              <span className="nv-default-hint nv-muted">
                {locked ? 'Unlock this finish to make it your default' : 'For future gifts on this device'}
              </span>
            )}
          </div>
        </div>
      </details>
    </section>
  );
}
