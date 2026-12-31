import { lazy, Suspense } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { GiftViewer } from '@/components/gift/GiftViewer';
import type { Presentation } from '@/lib/presentation';

const Pendant = lazy(() => import('./Pendant'));

// One harmless, reloadable review URL. No editor, wallet, send or API callback.
export default function Atelier() {
  const [params, update] = useSearchParams();
  const egg = params.get('study') === 'heirloom';
  const choice = params.get('charm');
  const charm = choice === 'star' || choice === 'heart' ? choice : 'none';
  const effect = params.get('celebration');
  const design: Presentation = {
    version: 1,
    assetVersion: 1,
    skin: egg ? 'heirloom' : 'signature',
    wrap: egg ? undefined : 'wax',
    reveal: params.get('reveal') === 'instant' ? 'instant' : 'unfold',
    celebration: effect === 'none' || effect === 'confetti' ? effect : 'starlight',
  };
  const study = {
    attachment: charm !== 'none' && (
      <Suspense fallback={null}>
        <Pendant kind={charm} />
      </Suspense>
    ),
  };
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    next.set(key, value);
    update(next, { replace: true });
  };
  return (
    <div className="nv-studio nv-config" style={{ maxWidth: 630, margin: '0 auto' }}>
      <p className="nv-eyebrow">Design study · No funds</p>
      <h1 className="text-3xl font-semibold">{egg ? 'Heirloom' : 'Signature'}</h1>
      <GiftViewer design={design} study={study} />
      <details className="nv-customize">
        <summary>
          Customize <ChevronDown size={18} />
        </summary>
        <div className="nv-settings">
          <label className="nv-row-label">
            Gift shape
            <select
              value={egg ? 'heirloom' : 'signature'}
              onChange={(e) => set('study', e.target.value)}
            >
              <option value="heirloom">Heirloom keepsake</option>
              <option value="signature">Signature envelope</option>
            </select>
          </label>
          <label className="nv-row-label">
            Charm
            <select value={charm} onChange={(e) => set('charm', e.target.value)}>
              <option value="none">None</option>
              <option value="star">Nova Star</option>
              <option value="heart">Ruby heart</option>
            </select>
          </label>
          <label className="nv-row-label">
            Opening
            <select value={design.reveal} onChange={(e) => set('reveal', e.target.value)}>
              <option value="unfold">{egg ? 'Lift lid' : 'Unfold'}</option>
              <option value="instant">Instant</option>
            </select>
          </label>
          <label className="nv-row-label">
            Celebration
            <select value={design.celebration} onChange={(e) => set('celebration', e.target.value)}>
              <option value="none">None</option>
              <option value="confetti">Confetti</option>
              <option value="starlight">Starlight</option>
            </select>
          </label>
        </div>
      </details>
    </div>
  );
}
