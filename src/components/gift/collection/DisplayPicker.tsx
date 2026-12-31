import './personal.css';

// What the gift stands on while the sender looks at it: nothing (White) or the pale platform
// (Alabaster). It is a way of looking only: it is not part of the design and is never sent with a gift.
export function DisplayPicker({
  platform,
  change,
}: {
  platform: boolean;
  change: (value: boolean) => void;
}) {
  return (
    <div className="nv-personal">
      <div className="nv-detail ng-display" role="group" aria-label="Preview background">
        <span>Display</span>
        <div>
          {['White', 'Alabaster'].map((name, i) => (
            <button
              key={name}
              type="button"
              aria-pressed={platform === !!i}
              onClick={() => change(!!i)}
            >
              <i aria-hidden="true" />
              {name}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
