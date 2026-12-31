import { useId } from 'react';
import type { LucideIcon } from 'lucide-react';
import '@/pages/settings-page.css';

/** One of two, side by side. (Not a switch: the only switch in Settings is the username's lookup setting.) */
export function Choice<T extends string>({ label, hint, value, options, disabled, onChange }: {
  label: string;
  hint?: string;
  value: T;
  options: ReadonlyArray<{ id: T; label: string; icon?: LucideIcon }>;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="ns-row">
      <div>
        <strong id={id}>{label}</strong>
        {hint && <small id={id + 'hint'}>{hint}</small>}
      </div>
      <div className="ns-options" role="group" aria-labelledby={id} aria-describedby={hint && id + 'hint'}>
        {options.map(({ id: option, label: text, icon: Icon }) => (
          <button key={option} type="button" disabled={disabled} aria-pressed={value === option} onClick={() => onChange(option)}>
            {Icon && <Icon size={15} aria-hidden="true" />}
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}
