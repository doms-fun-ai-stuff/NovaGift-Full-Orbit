import { Ban, PartyPopper, Sparkles, MailOpen, Zap } from 'lucide-react';
import { finishes } from './finish';
import { families, studio3D, type SkinId } from '@/lib/presentation';
import { edition, familyNames, familyOf } from './editions';
import type { Editor } from './useDesign';

export function WrapChoice({ editor }: { editor: Editor }) {
  const { design, change } = editor;
  if (design.assetVersion === 1) {
    if (design.skin === 'heirloom') return null;
    return (
      <div role="group" aria-label="Gift wrapping" className="nv-options nv-wrap">
        {(['envelope', 'wax', 'present'] as const).map((wrap) => (
          <button
            type="button"
            key={wrap}
            aria-pressed={(design.wrap ?? 'envelope') === wrap}
            onClick={() => change({ wrap })}
          >
            {wrap === 'envelope' ? 'Envelope' : wrap === 'wax' ? 'Red seal' : 'Present'}
          </button>
        ))}
      </div>
    );
  }
  return (
    <div role="group" aria-label="Gift type" className="nv-options nv-wrap">
      {families.map((f) => (
        <button
          type="button"
          key={f}
          aria-pressed={familyOf(design) === f}
          onClick={() => {
            if (familyOf(design) !== f) change(edition(f));
          }}
        >
          {f === 'card' ? 'Card' : familyNames[f]}
        </button>
      ))}
    </div>
  );
}

export function DesignControls({ editor }: { editor: Editor }) {
  const { design, change, available } = editor;
  const keepsake = familyOf(design) === 'heirloom';
  const card = design.wrap === 'card';
  const lid = keepsake || design.wrap === 'present';
  return (
    <>
      <label className="nv-row-label">
        Inside finish
        <select
          value={design.inside ?? ''}
          onChange={(e) => change({ inside: (e.target.value || undefined) as SkinId | undefined })}
        >
          <option value="">
            {keepsake
              ? 'Match keepsake'
              : lid
                ? 'Match box'
                : card
                  ? 'Match card'
                  : 'Match envelope'}
          </option>
          {design.inside && !available.includes(design.inside) && (
            <option value={design.inside} disabled>
              {finishes[design.inside].name} (locked)
            </option>
          )}
          {available.map((id) => (
            <option key={id} value={id}>
              {finishes[id].name}
            </option>
          ))}
        </select>
      </label>
      {studio3D ? (
        <>
          <fieldset className="nv-opening-mode">
            <legend>Opening</legend>
            <div className="nv-options">
              {(
                [
                  ['unfold', lid ? 'Lift lid' : card ? 'Turn over' : 'Unfold', MailOpen],
                  ['instant', 'Instant', Zap],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={design.reveal === id}
                  onClick={() => change({ reveal: id })}
                >
                  <Icon size={17} />
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend>Celebration</legend>
            <div className="nv-options nv-effects">
              {(
                [
                  ['none', 'None', Ban],
                  ['confetti', 'Confetti', PartyPopper],
                  ['starlight', 'Starlight', Sparkles],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={design.celebration === id}
                  onClick={() => change({ celebration: id })}
                >
                  <Icon size={19} />
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
        </>
      ) : (
        <p className="nv-muted">Static preview · motion and effects are off.</p>
      )}
    </>
  );
}
