import { useState } from 'react';
import { ArrowLeft, ChevronDown, Layers3 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { skinIds, type Presentation } from '@/lib/presentation';
import type { AuraView } from '@/hooks/useAura';
import { skinName } from '@/store/skins';
import { AURA_DELAY_NOTE, earnSentence, giftsLabel, nextUnlockLabel } from '@/utils/rewards';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useDesign, type Editor } from '../gift/useDesign';
import { currentSkins, familyNames, familyOf } from '../gift/editions';
import { Preview } from '../gift/GiftExperience';
import { SkinCatalog } from './SkinCatalog';
import { SkinPreviewPane } from './SkinPreviewPane';
import { UnlockCelebration } from './UnlockCelebration';
import './astra-skins.css';

type Props = { initial?: Presentation; onReturn?: (choice?: Presentation) => void };
export default function SkinStudio({ initial, onReturn }: Props) {
  const editor = useDesign(initial);
  const { design, available } = editor;
  const original = design.assetVersion === 1;
  const collection = original ? skinIds : currentSkins(familyOf(design));
  const [preview, showPreview] = useState(false);
  if (preview)
    return (
      <Preview
        close={() => showPreview(false)}
        design={design}
        amount="100"
        asset="XLM"
        message="Here’s to your next adventure!"
      />
    );
  return (
    <div className="nv-studio ng-skins">
      {onReturn && (
        <button type="button" className="nv-link nv-back" onClick={() => onReturn()}>
          <ArrowLeft size={16} /> Back to gift
        </button>
      )}
      <header className="nv-skin-banner">
        <h1>Gift <em>Studio</em></h1>
        <details className="nv-progress">
          <summary>
            <Layers3 size={16} />
            <span>{original ? 'Original designs' : familyNames[familyOf(design)]}:</span>{' '}
            {collection.filter((id) => available.includes(id)).length} of {collection.length}{' '}
            unlocked <ChevronDown size={15} />
          </summary>
          <AuraPanel editor={editor} />
        </details>
      </header>
      {!onReturn && (
        <Link to="/blends" className="mb-4 inline-flex min-h-11 items-center gap-2 rounded-full border border-[var(--nv-line)] px-4 text-sm font-semibold hover:underline">
          Blend Collection <span className="text-xs font-medium">· Preview only</span>
        </Link>
      )}
      <UnlockCelebration aura={editor.aura.aura} />
      <div className="nv-showcase nv-shop">
        <SkinCatalog editor={editor} />
        <SkinPreviewPane editor={editor} preview={() => showPreview(true)} onUse={onReturn} />
      </div>
    </div>
  );
}

/** Signed out, still loading or failed: what the Aura panel says instead of numbers. */
function auraStatusText(aura: AuraView): string {
  if (aura.status === 'loading') return 'Checking your Aura Points…';
  if (aura.status === 'error') return aura.error ?? 'Aura Points are unavailable right now.';
  return aura.wallet ? 'Sign in to see your Aura Points.' : 'Connect your wallet to see your Aura Points.';
}

/** The host's Aura Points, gifts delivered and next unlock, as the server reports them. */
function AuraPanel({ editor }: { editor: Editor }) {
  const { aura } = editor;
  const { pointsPerGift } = useAppSettings();
  const data = aura.aura;
  return (
    <div className="nv-panel">
      <b>Aura Points</b>
      {data ? (
        <>
          <p>
            {data.auraPoints} AP · {giftsLabel(data.giftsDelivered)}
          </p>
          <p>{nextUnlockLabel(data.nextUnlock, skinName)}</p>
        </>
      ) : (
        <p>{auraStatusText(aura)}</p>
      )}
      <p>
        {earnSentence(data?.pointsPerGift ?? pointsPerGift ?? undefined)}
        {data && ' ' + AURA_DELAY_NOTE}
      </p>
      {aura.status === 'signed-out' && (
        <button type="button" className="nv-link" onClick={editor.check} disabled={editor.checking}>
          {editor.checking ? 'Connecting…' : 'Connect wallet'}
        </button>
      )}
      {aura.status === 'error' && (
        <button type="button" className="nv-link" onClick={() => void aura.refresh()}>
          Try again
        </button>
      )}
      <Link to="/guide?topic=aura">Unlock guide</Link>
    </div>
  );
}
