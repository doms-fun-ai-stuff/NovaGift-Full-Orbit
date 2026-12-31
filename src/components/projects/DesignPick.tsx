import type { useDesignPick } from './useDesignPick';

/** The wizard's choice of design, the same for an event's tickets and for the gifts of a Standard project. */
export function DesignPick({ look, title, hint, disabled }: { look: ReturnType<typeof useDesignPick>; title: string; hint: string; disabled?: boolean }) {
  return (
    <div>
      <label htmlFor="wizard-skin" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
        {title}
      </label>
      <select
        id="wizard-skin"
        data-testid="wizard-skin"
        value={look.value}
        disabled={disabled}
        onChange={(e) => look.pick(e.target.value)}
        className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-purple-500"
      >
        {look.options.map(({ value, name, locked }) => (
          <option key={value} value={value} disabled={locked}>
            {name}
          </option>
        ))}
      </select>
      <p className="text-xs text-slate-500 mt-1">
        {hint} Locked designs unlock with Aura Points, earned for each gift that reaches someone.
      </p>
    </div>
  );
}
